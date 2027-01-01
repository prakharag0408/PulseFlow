/**
 * PulseFlow Backend Bridge Server (Express + WebSocket)
 * Hardened:
 *   - Strict CORS allowlist (no wildcard '*')
 *   - Origin guard on all state-changing POST /api/* routes
 *   - Input validation on symbol & feed URL
 *   - Bounded caches & AbortController timeouts
 *   - JSON 404 for unknown /api/* paths
 */

import express from 'express';
import http from 'http';
import { WebSocketServer } from 'ws';
import path from 'path';
import { fileURLToPath } from 'url';
import fs from 'fs';
import { nseClient } from './nseClient.js';
import { dhanClient, DHAN_SECURITY_MAP } from './dhanClient.js';
import { kiteMcpClient } from './kiteMcpClient.js';
import { isMcxSymbol, fetchMcxChart, fetchMcxOptionChain } from './mcxService.js';
import { fetchKiteFutures } from './futuresService.js';
import { getFnoCatalog, getFnoMovers } from './fnoService.js';
import { getDeviceInfo, saveDeviceFeedUrl } from './deviceInfo.js';
import {
  readLocalManifest,
  findLocalInstaller,
  recordDeviceCheckIn,
  listRegisteredDevices,
  fetchManifestForDevice,
  downloadAndInstallUpdate,
  downloadState,
  setQuitHandler,
  isAllowedUpdateUrl,
} from './updateService.js';
import {
  normalizeNseOptionChain,
  normalizeDhanOptionChain,
} from './optionChainNormalizer.js';
import { isValidSymbol } from './quant.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const MAX_CHART_CACHE = 60;
const ALLOWED_DEV_ORIGINS = new Set(['http://localhost:5173', 'http://127.0.0.1:5173']);

const YAHOO_SYMBOL_MAP = {
  NIFTY: '^NSEI',
  SENSEX: '^BSESN',
  BANKNIFTY: '^NSEBANK',
  FINNIFTY: 'NIFTY_FIN_SERVICE.NS',
  MIDCPNIFTY: '^NSEMDCP50',
};

function toYahooTicker(symbol) {
  const clean = symbol.toUpperCase().trim();
  if (YAHOO_SYMBOL_MAP[clean]) return YAHOO_SYMBOL_MAP[clean];
  return `${clean}.NS`;
}

function tfToYahooParams(tf) {
  switch (tf) {
    case '1m': return { interval: '1m', range: '1d', group: 1 };
    case '3m': return { interval: '1m', range: '1d', group: 3 };
    case '5m': return { interval: '5m', range: '5d', group: 1 };
    case '15m': return { interval: '15m', range: '5d', group: 1 };
    case '1h': return { interval: '60m', range: '1mo', group: 1 };
    default: return { interval: '5m', range: '5d', group: 1 };
  }
}

function aggregateCandles(candles, group) {
  if (group <= 1) return candles;
  const out = [];
  for (let i = 0; i < candles.length; i += group) {
    const chunk = candles.slice(i, i + group);
    if (!chunk.length) continue;
    out.push({
      time: chunk[0].time,
      open: chunk[0].open,
      high: Math.max(...chunk.map((c) => c.high)),
      low: Math.min(...chunk.map((c) => c.low)),
      close: chunk[chunk.length - 1].close,
      volume: chunk.reduce((acc, c) => acc + c.volume, 0),
    });
  }
  return out;
}

/**
 * Strips Yahoo Finance ^BSESN bad-tick glitch candles (where open/low suddenly snaps ~0.5%+
 * down to the day's opening print while close stays normal right next to adjacent candles).
 */
export function sanitizeYahooCandles(candles) {
  if (!Array.isArray(candles) || candles.length < 3) return candles || [];
  return candles.map((c, i, arr) => {
    const win = [];
    for (let j = Math.max(0, i - 3); j <= Math.min(arr.length - 1, i + 3); j++) {
      if (j !== i && arr[j].close > 0) win.push(arr[j].close);
    }
    if (!win.length) return c;
    win.sort((a, b) => a - b);
    const ref = win[Math.floor(win.length / 2)];
    const maxSpike = ref * 0.0045; // 0.45% single-bar glitch threshold against neighboring closes
    let { open, high, low, close } = c;
    if (Math.abs(close - ref) > maxSpike && i > 0) {
      close = arr[i - 1].close;
    }
    if (Math.abs(open - close) > maxSpike && Math.abs(open - ref) > maxSpike) {
      open = i > 0 ? arr[i - 1].close : close;
    }
    const bodyHi = Math.max(open, close);
    const bodyLo = Math.min(open, close);
    if (bodyLo - low > maxSpike && ref - low > maxSpike) {
      low = bodyLo;
    }
    if (high - bodyHi > maxSpike && high - ref > maxSpike) {
      high = bodyHi;
    }
    return {
      ...c,
      open: Number(open.toFixed(2)),
      high: Number(Math.max(high, open, close).toFixed(2)),
      low: Number(Math.min(low, open, close).toFixed(2)),
      close: Number(close.toFixed(2)),
    };
  });
}

export function createBridgeApp(port = 8787) {
  const app = express();
  app.use(express.json({ limit: '100kb' }));

  const allowedOrigins = new Set([
    ...ALLOWED_DEV_ORIGINS,
    `http://127.0.0.1:${port}`,
    `http://localhost:${port}`,
  ]);

  // Strict same-origin / dev-origin CORS & CSRF protection (blocks arbitrary websites!)
  app.use((req, res, next) => {
    const origin = req.headers.origin;
    if (origin && allowedOrigins.has(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    }
    if (req.method === 'OPTIONS') {
      return origin && allowedOrigins.has(origin) ? res.sendStatus(204) : res.sendStatus(403);
    }
    if (req.method === 'POST' && origin && !allowedOrigins.has(origin)) {
      return res.status(403).json({ ok: false, error: 'Cross-origin POST blocked.' });
    }
    next();
  });

  let activeSource = 'kite';
  const chartCache = new Map();

  const pruneChartCache = () => {
    const now = Date.now();
    for (const [k, v] of chartCache) {
      if (now - v.ts > 60_000) chartCache.delete(k);
    }
    while (chartCache.size > MAX_CHART_CACHE) {
      const oldest = chartCache.keys().next().value;
      if (oldest === undefined) break;
      chartCache.delete(oldest);
    }
  };

  const pkgPath = path.resolve(__dirname, '../package.json');
  const getCurrentVersion = () => {
    try {
      return JSON.parse(fs.readFileSync(pkgPath, 'utf8')).version || '1.4.0';
    } catch {
      return '1.4.0';
    }
  };

  app.get('/api/device', (_req, res) => {
    res.json({ ok: true, device: getDeviceInfo(getCurrentVersion()) });
  });

  app.post('/api/device/feed', (req, res) => {
    const rawUrl = String(req.body?.updateFeedUrl || '').trim();
    if (rawUrl && !isAllowedUpdateUrl(rawUrl)) {
      return res.status(400).json({ ok: false, error: 'Update feed URL must point to official PulseFlow GitHub Releases.' });
    }
    const saved = saveDeviceFeedUrl(rawUrl);
    res.json({ ok: true, updateFeedUrl: saved, device: getDeviceInfo(getCurrentVersion()) });
  });

  app.get('/api/updates/manifest', (req, res) => {
    if (req.query.deviceId) {
      recordDeviceCheckIn({
        deviceId: String(req.query.deviceId),
        hostname: String(req.query.hostname || 'remote'),
        appVersion: String(req.query.version || 'unknown'),
        platform: String(req.query.platform || 'unknown'),
        arch: String(req.query.arch || 'unknown'),
      });
    }
    const manifest = readLocalManifest();
    if (!manifest) return res.status(404).json({ ok: false, error: 'No manifest found.' });
    res.json(manifest);
  });

  app.get('/api/updates/download', (_req, res) => {
    const manifest = readLocalManifest();
    const file = findLocalInstaller(manifest);
    if (!file) return res.status(404).send('Installer not found.');
    const stat = fs.statSync(file);
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Length', stat.size);
    res.setHeader('Content-Disposition', `attachment; filename="PulseFlow-Setup-v${manifest?.version || getCurrentVersion()}.exe"`);
    fs.createReadStream(file).pipe(res);
  });

  app.get('/api/updates/devices', (_req, res) => {
    res.json({ ok: true, devices: listRegisteredDevices() });
  });

  app.get('/api/updates/check', async (_req, res) => {
    try {
      res.json(await fetchManifestForDevice(getCurrentVersion()));
    } catch (err) {
      res.json({
        ok: false,
        currentVersion: getCurrentVersion(),
        updateAvailable: false,
        error: err instanceof Error ? err.message : 'Update check failed',
      });
    }
  });

  app.post('/api/updates/install', async (_req, res) => {
    try {
      const result = await downloadAndInstallUpdate(getCurrentVersion());
      res.json({ ...result, downloadState });
    } catch (err) {
      downloadState.status = 'error';
      downloadState.error = err instanceof Error ? err.message : 'Update failed';
      res.status(500).json({ ok: false, error: downloadState.error });
    }
  });

  app.get('/api/updates/progress', (_req, res) => {
    res.json({ ok: true, ...downloadState });
  });

  app.get('/api/fno/catalog', async (_req, res) => {
    try {
      res.json(await getFnoCatalog());
    } catch (err) {
      res.status(502).json({ ok: false, error: err instanceof Error ? err.message : 'F&O catalog failed' });
    }
  });

  app.get('/api/fno/movers', async (req, res) => {
    const source = String(req.query.source || 'kite').toLowerCase().trim();
    try {
      res.json(await getFnoMovers(kiteMcpClient, source, dhanClient));
    } catch (err) {
      res.status(502).json({ ok: false, error: err instanceof Error ? err.message : 'F&O movers failed' });
    }
  });

  app.get('/api/kite/status', async (_req, res) => {
    res.json(await kiteMcpClient.getStatus());
  });

  app.post('/api/kite/login', async (_req, res) => {
    try {
      res.json(await kiteMcpClient.login());
    } catch (err) {
      res.status(500).json({ ok: false, connected: false, error: err instanceof Error ? err.message : 'Kite login failed' });
    }
  });

  app.post('/api/kite/logout', async (_req, res) => {
    res.json(await kiteMcpClient.logout());
  });

  app.get('/api/kite/chart', async (req, res) => {
    const symbol = String(req.query.symbol || 'NIFTY').toUpperCase().trim();
    if (!isValidSymbol(symbol)) return res.status(400).json({ ok: false, error: 'Invalid symbol format.' });
    if (!kiteMcpClient.ready && kiteMcpClient.initPromise) {
      return res.status(503).json({ ok: false, source: 'kite-mcp', symbol, error: 'Waiting for Kite browser login to finish...' });
    }
    const tf = String(req.query.tf || '5m');
    try {
      if (isMcxSymbol(symbol)) {
        return res.json(await fetchMcxChart(symbol, tf, (m, p) => kiteMcpClient.callTool('market', { mode: m, ...p })));
      }
      res.json(await kiteMcpClient.getChart(symbol, tf));
    } catch (err) {
      res.status(502).json({
        ok: false,
        source: 'kite-mcp',
        symbol,
        error: err instanceof Error ? err.message : 'Kite MCP chart failed',
      });
    }
  });

  app.get('/api/kite/option-chain', async (req, res) => {
    const symbol = String(req.query.symbol || 'NIFTY').toUpperCase().trim();
    if (!isValidSymbol(symbol)) return res.status(400).json({ ok: false, error: 'Invalid symbol format.' });
    if (!kiteMcpClient.ready && kiteMcpClient.initPromise) {
      return res.status(503).json({ ok: false, source: 'kite-mcp', symbol, error: 'Waiting for Kite browser login to finish...' });
    }
    const tf = String(req.query.tf || '5m');
    const lotSize = Number(req.query.lotSize || 0);
    try {
      if (isMcxSymbol(symbol)) {
        const normalized = await fetchMcxOptionChain(
          symbol,
          15,
          tf,
          (m, p) => kiteMcpClient.callTool('market', { mode: m, ...p }),
          'kite'
        );
        return res.json({ ok: true, source: 'kite-mcp', exchange: 'MCX', symbol, normalized });
      }
      const normalized = await kiteMcpClient.getOptionChain(symbol, 15, tf, lotSize);
      res.json({ ok: true, source: 'kite-mcp', symbol, normalized });
    } catch (err) {
      res.status(502).json({
        ok: false,
        source: 'kite-mcp',
        symbol,
        error: err instanceof Error ? err.message : 'Kite MCP option chain failed',
      });
    }
  });

  app.get('/api/kite/futures', async (req, res) => {
    const symbol = String(req.query.symbol || 'NIFTY').toUpperCase().trim();
    if (!isValidSymbol(symbol)) return res.status(400).json({ ok: false, error: 'Invalid symbol format.' });
    if (!kiteMcpClient.ready && kiteMcpClient.initPromise) {
      return res.status(503).json({ ok: false, source: 'kite-mcp', mode: 'FUTURES', symbol, error: 'Waiting for Kite browser login to finish...' });
    }
    const tf = String(req.query.tf || '5m');
    const lotSize = Number(req.query.lotSize || 0);
    const rawContract = String(req.query.contract || '').toUpperCase().trim();
    const contract = rawContract && /^(NFO|BFO|MCX):[A-Z0-9&-]{1,25}FUT$/.test(rawContract) ? rawContract : '';
    try {
      const normalized = await fetchKiteFutures(symbol, tf, lotSize, kiteMcpClient, contract);
      res.json({ ok: true, source: 'kite-mcp', mode: 'FUTURES', symbol, normalized });
    } catch (err) {
      res.status(502).json({
        ok: false,
        source: 'kite-mcp',
        mode: 'FUTURES',
        symbol,
        error: err instanceof Error ? err.message : 'Kite MCP futures feed failed',
      });
    }
  });

  app.get('/api/chart', async (req, res) => {
    const symbol = String(req.query.symbol || 'NIFTY').toUpperCase().trim();
    if (!isValidSymbol(symbol)) {
      return res.status(400).json({ ok: false, error: 'Invalid symbol format.' });
    }
    if (isMcxSymbol(symbol)) {
      return res.status(400).json({ ok: false, error: 'MCX symbols require live MCX MCP/API feed (never Yahoo Finance).' });
    }
    const tf = String(req.query.tf || '5m');
    const ticker = toYahooTicker(symbol);
    const { interval, range, group } = tfToYahooParams(tf);
    const cacheKey = `${symbol}:${tf}`;
    const cached = chartCache.get(cacheKey);
    if (cached && Date.now() - cached.ts < 8000) {
      return res.json(cached.payload);
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
      const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(
        ticker
      )}?interval=${interval}&range=${range}&includePrePost=false`;

      const response = await fetch(url, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
          Accept: 'application/json',
        },
        signal: controller.signal,
      });
      if (!response.ok) throw new Error(`Yahoo chart HTTP ${response.status}`);

      const json = await response.json();
      const result = json?.chart?.result?.[0];
      if (!result) throw new Error('Empty chart response');

      const meta = result.meta || {};
      const timestamps = result.timestamp || [];
      const quote = result.indicators?.quote?.[0] || {};
      const opens = quote.open || [];
      const highs = quote.high || [];
      const lows = quote.low || [];
      const closes = quote.close || [];
      const volumes = quote.volume || [];

      const raw = [];
      for (let i = 0; i < timestamps.length; i++) {
        if (opens[i] == null || highs[i] == null || lows[i] == null || closes[i] == null) continue;
        raw.push({
          time: timestamps[i],
          open: Number(opens[i].toFixed(2)),
          high: Number(highs[i].toFixed(2)),
          low: Number(lows[i].toFixed(2)),
          close: Number(closes[i].toFixed(2)),
          volume: Number(volumes[i] || 0),
        });
      }

      const candles = sanitizeYahooCandles(aggregateCandles(raw, group).slice(-140));
      const spot = Number((meta.regularMarketPrice || candles[candles.length - 1]?.close || 0).toFixed(2));
      const prevClose = Number((meta.chartPreviousClose || meta.previousClose || spot).toFixed(2));

      const payload = {
        ok: true,
        symbol,
        ticker,
        tf,
        spot,
        prevClose,
        currency: 'INR',
        exchangeName: meta.exchangeName || 'NSE',
        candles,
        fetchedAt: new Date().toISOString(),
      };

      chartCache.set(cacheKey, { ts: Date.now(), payload });
      pruneChartCache();
      res.json(payload);
    } catch (err) {
      res.status(502).json({
        ok: false,
        symbol,
        tf,
        error: err instanceof Error ? err.message : 'Chart fetch failed',
      });
    } finally {
      clearTimeout(timer);
    }
  });

  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      service: 'pulseflow-bridge',
      version: getCurrentVersion(),
      activeSource,
      timestamp: new Date().toISOString(),
      nse: nseClient.getStatus(),
      dhan: dhanClient.getStatus(),
      dhanMappedSymbols: Object.keys(DHAN_SECURITY_MAP),
    });
  });

  app.post('/api/source', (req, res) => {
    const { source } = req.body || {};
    if (!['kite', 'nse-mcp', 'dhan', 'sim'].includes(source)) {
      return res.status(400).json({ ok: false, error: 'Invalid source.' });
    }
    activeSource = source;
    res.json({ ok: true, activeSource });
  });

  app.get('/api/nse/status', (_req, res) => {
    res.json({ ok: true, ...nseClient.getStatus() });
  });

  app.get('/api/nse/option-chain', async (req, res) => {
    const symbol = String(req.query.symbol || 'NIFTY').toUpperCase().trim();
    if (!isValidSymbol(symbol)) {
      return res.status(400).json({ ok: false, error: 'Invalid symbol format.' });
    }
    const tf = String(req.query.tf || '5m');
    const lotSize = Number(req.query.lotSize || 0);
    const cachedChart = chartCache.get(`${symbol}:${tf}`)?.payload;
    try {
      const result = await nseClient.getOptionChain(symbol);
      const normalized = normalizeNseOptionChain(result.data, 15, {
        symbol,
        lotSize,
        prevClose: cachedChart?.prevClose,
        spotCandles: cachedChart?.candles,
      });
      res.json({ ok: Boolean(normalized), source: 'nse-india-mcp', symbol, cached: result.cached, normalized });
    } catch (err) {
      res.status(502).json({
        ok: false,
        source: 'nse-india-mcp',
        symbol,
        error: err instanceof Error ? err.message : 'NSE option chain fetch failed',
      });
    }
  });

  app.get('/api/dhan/status', (_req, res) => {
    res.json({ ok: true, ...dhanClient.getStatus() });
  });

  app.post('/api/dhan/config', (req, res) => {
    const { clientId, accessToken, autoRenew, persistLocal } = req.body || {};
    const status = dhanClient.configure({ clientId, accessToken, autoRenew, persistLocal });
    res.json({ ok: true, ...status });
  });

  app.post('/api/dhan/test', async (_req, res) => {
    res.json(await dhanClient.testConnection());
  });

  app.post('/api/dhan/renew', async (_req, res) => {
    res.json(await dhanClient.renewToken());
  });

  app.get('/api/dhan/chart', async (req, res) => {
    const symbol = String(req.query.symbol || 'NIFTY').toUpperCase().trim();
    if (!isValidSymbol(symbol)) {
      return res.status(400).json({ ok: false, error: 'Invalid symbol format.' });
    }
    const tf = String(req.query.tf || '5m');
    const cacheKey = `dhan:${symbol}:${tf}`;
    const cached = chartCache.get(cacheKey);
    if (cached && Date.now() - cached.ts < 5000) {
      return res.json(cached.payload);
    }
    try {
      const payload = await dhanClient.getIntradayChart(symbol, tf);
      chartCache.set(cacheKey, { ts: Date.now(), payload });
      chartCache.set(`${symbol}:${tf}`, { ts: Date.now(), payload });
      pruneChartCache();
      res.json(payload);
    } catch (err) {
      res.status(502).json({
        ok: false,
        source: 'dhan-data-api',
        symbol,
        tf,
        error: err instanceof Error ? err.message : 'Dhan intraday chart fetch failed',
      });
    }
  });

  app.get('/api/dhan/option-chain', async (req, res) => {
    const symbol = String(req.query.symbol || 'NIFTY').toUpperCase().trim();
    if (!isValidSymbol(symbol)) {
      return res.status(400).json({ ok: false, error: 'Invalid symbol format.' });
    }
    const expiry = req.query.expiry ? String(req.query.expiry) : undefined;
    const tf = String(req.query.tf || '5m');
    const lotSize = Number(req.query.lotSize || 0);
    const cachedChart = chartCache.get(`dhan:${symbol}:${tf}`)?.payload || chartCache.get(`${symbol}:${tf}`)?.payload;
    try {
      let chartPayload = cachedChart;
      if (!chartPayload?.candles?.length) {
        try {
          chartPayload = await dhanClient.getIntradayChart(symbol, tf);
          chartCache.set(`dhan:${symbol}:${tf}`, { ts: Date.now(), payload: chartPayload });
          chartCache.set(`${symbol}:${tf}`, { ts: Date.now(), payload: chartPayload });
          pruneChartCache();
        } catch {
          // continue without chart if intraday endpoint unavailable
        }
      }
      const data = await dhanClient.getOptionChain(symbol, expiry);
      if (data.futuresOnly) {
        const spot = Number(chartPayload?.spot || 0);
        const prevClose = Number(chartPayload?.prevClose || spot);
        return res.json({
          ok: true,
          source: 'dhan-data-api',
          symbol,
          expiry: '',
          normalized: {
            spot,
            prevClose,
            strikeStep: 10,
            lotSize: lotSize || 1,
            expiry: '',
            pcr: 0,
            totalCallOI: 0,
            totalPutOI: 0,
            maxPain: 0,
            optionChain: [],
            analytics: {
              regime: 'BALANCED',
              regimeSubtitle: 'futures-only MCX contract (no exchange options listed)',
              biasScore: 0,
              speedMultiple: 0,
              normalBandPct: 0,
              normalLotsApprox: 0,
              callWriters: [],
              putWriters: [],
              callSummary: { entered: 0, trapped: 0, exited: 0 },
              putSummary: { entered: 0, trapped: 0, exited: 0 },
              trendMeter: {
                mainTrend: 'NEUTRAL',
                shortTrend: 'NEUTRAL',
                mainScore: 0,
                shortScore: 0,
                mainPrevScore: 0,
                shortPrevScore: 0,
                callAction: 'CALL WRITING',
                putAction: 'PUT WRITING',
                callSpeed: 0,
                putSpeed: 0,
                speedDelta: 0,
              },
              baselines: [],
              candles: (chartPayload?.candles || []).map((c) => ({
                ...c,
                label: new Date(c.time * 1000).toLocaleTimeString('en-IN', {
                  timeZone: 'Asia/Kolkata',
                  hour: '2-digit',
                  minute: '2-digit',
                  hour12: false,
                }),
                ceOiFlow: 0,
                peOiFlow: 0,
                netOiFlow: 0,
                deltaLots15m: 0,
                deltaMultiple: 0,
              })),
            },
          },
        });
      }
      const [spotVix, intradayByStrike] = await Promise.all([
        dhanClient.getSpotAndVix(symbol).catch(() => ({ spot: 0, prevClose: 0, vix: 0 })),
        dhanClient.fetchBandIntradayOi(symbol, data.expiry, data.raw).catch(() => new Map()),
      ]);
      const normalized = normalizeDhanOptionChain(data.raw, data.expiry, 15, {
        symbol,
        lotSize,
        prevClose: spotVix.prevClose || chartPayload?.prevClose,
        vix: spotVix.vix,
        intradayByStrike,
        spotCandles: chartPayload?.candles,
      });
      res.json({ ok: Boolean(normalized), source: 'dhan-data-api', symbol, expiry: data.expiry, normalized });
    } catch (err) {
      res.status(502).json({
        ok: false,
        source: 'dhan-data-api',
        symbol,
        error: err instanceof Error ? err.message : 'Dhan option chain fetch failed',
      });
    }
  });

  app.get('/api/dhan/futures', async (req, res) => {
    const symbol = String(req.query.symbol || 'NIFTY').toUpperCase().trim();
    if (!isValidSymbol(symbol)) {
      return res.status(400).json({ ok: false, error: 'Invalid symbol format.' });
    }
    const tf = String(req.query.tf || '5m');
    const lotSize = Number(req.query.lotSize || 0);
    const rawContract = String(req.query.contract || '').toUpperCase().trim();
    const contract = rawContract && /^(NFO|BFO|MCX):[A-Z0-9&-]{1,25}FUT$/.test(rawContract) ? rawContract : '';
    try {
      const normalized = await dhanClient.getFuturesOrderFlow(symbol, tf, lotSize, contract);
      res.json({ ok: true, source: 'dhan-data-api', mode: 'FUTURES', symbol, normalized });
    } catch (err) {
      res.status(502).json({
        ok: false,
        source: 'dhan-data-api',
        mode: 'FUTURES',
        symbol,
        error: err instanceof Error ? err.message : 'Dhan futures feed failed',
      });
    }
  });

  // Always return JSON 404 for unknown /api/* routes (never index.html 200!)
  app.use('/api', (_req, res) => {
    res.status(404).json({ ok: false, error: 'API endpoint not found.' });
  });

  const distPath = path.resolve(__dirname, '../dist');
  if (fs.existsSync(distPath)) {
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  return app;
}

export function startBridgeServer(port = Number(process.env.PORT || 8787), onQuit) {
  if (onQuit) setQuitHandler(onQuit);
  const app = createBridgeApp(port);
  const server = http.createServer(app);
  const wss = new WebSocketServer({ server, path: '/ws' });

  wss.on('connection', (ws) => {
    ws.send(JSON.stringify({ type: 'connected', ts: Date.now() }));
    const hb = setInterval(() => {
      if (ws.readyState === 1) ws.send(JSON.stringify({ type: 'heartbeat', ts: Date.now() }));
    }, 5000);
    hb.unref?.();
    ws.on('close', () => clearInterval(hb));
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      console.log(`[PulseFlow Bridge] listening on http://127.0.0.1:${port}`);
      resolve({ server, wss, port, dhanClient, kiteMcpClient });
    });
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  void startBridgeServer();
}
