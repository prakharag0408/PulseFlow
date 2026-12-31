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
import { universalMcpClient } from './universalMcpClient.js';
import { isMcxSymbol, fetchMcxChart, fetchMcxOptionChain } from './mcxService.js';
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
} from './updateService.js';
import {
  normalizeNseOptionChain,
  normalizeDhanOptionChain,
} from './optionChainNormalizer.js';
import {
  normalizeAnyBrokerCandles,
  normalizeAnyBrokerOptionChain,
} from './brokerOptionAdapter.js';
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
    if (rawUrl && !/^https:\/\//i.test(rawUrl)) {
      return res.status(400).json({ ok: false, error: 'Update feed URL must start with https://' });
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

  app.get('/api/fno/movers', async (_req, res) => {
    try {
      res.json(await getFnoMovers(kiteMcpClient));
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

  // -------------------------------------------------------------------------
  // Scalable Universal Broker MCP Hub (additive; Zerodha Kite routes untouched)
  // -------------------------------------------------------------------------
  app.get('/api/mcp/brokers', (_req, res) => {
    res.json({
      ok: true,
      activeBrokerId: universalMcpClient.activeBrokerId,
      activeBroker: universalMcpClient.getActiveBroker(),
      status: universalMcpClient.getStatusSync(),
      brokers: universalMcpClient.listBrokers(),
    });
  });

  app.get('/api/mcp/status', async (_req, res) => {
    if (universalMcpClient.activeBrokerId === 'zerodha-kite') {
      const ks = await kiteMcpClient.getStatus();
      return res.json({ ...ks, activeBrokerId: 'zerodha-kite', activeBroker: universalMcpClient.getActiveBroker(), builtin: true });
    }
    res.json(universalMcpClient.getStatusSync());
  });

  app.post('/api/mcp/select', (req, res) => {
    const { brokerId, transport, url, command, authHeader, resetDefault } = req.body || {};
    const override = resetDefault
      ? { resetDefault: true }
      : url !== undefined || command !== undefined || transport !== undefined || authHeader !== undefined
        ? { transport, url, command, authHeader }
        : null;
    const out = universalMcpClient.selectBroker(String(brokerId || 'zerodha-kite'), override);
    if (!out.ok) return res.status(400).json(out);
    res.json(out);
  });

  app.post('/api/mcp/connect', async (req, res) => {
    const { brokerId, transport, url, command, authHeader } = req.body || {};
    const override =
      url !== undefined || command !== undefined || transport !== undefined || authHeader !== undefined
        ? { transport, url, command, authHeader }
        : null;
    const targetId = String(brokerId || universalMcpClient.activeBrokerId || 'zerodha-kite');
    if (targetId === 'zerodha-kite') {
      universalMcpClient.selectBroker('zerodha-kite');
      try {
        const ks = await kiteMcpClient.login();
        return res.json({ ...ks, activeBrokerId: 'zerodha-kite', activeBroker: universalMcpClient.getActiveBroker(), builtin: true });
      } catch (err) {
        return res.status(500).json({ ok: false, connected: false, error: err instanceof Error ? err.message : 'Kite login failed' });
      }
    }
    const out = await universalMcpClient.connect(targetId, override);
    res.status(out.ok ? 200 : 400).json(out);
  });

  app.post('/api/mcp/disconnect', async (req, res) => {
    const clearAuth = Boolean(req.body?.clearAuth);
    const targetId = String(req.body?.brokerId || universalMcpClient.activeBrokerId || 'zerodha-kite');
    if (targetId === 'zerodha-kite') {
      return res.json(await kiteMcpClient.logout());
    }
    res.json(universalMcpClient.disconnect(clearAuth, targetId));
  });

  app.get('/api/mcp/chart', async (req, res) => {
    const symbol = String(req.query.symbol || 'NIFTY').toUpperCase().trim();
    if (!isValidSymbol(symbol)) return res.status(400).json({ ok: false, error: 'Invalid symbol format.' });
    const tf = String(req.query.tf || '5m');
    const broker = universalMcpClient.getActiveBroker();
    try {
      if (broker.builtin) {
        if (isMcxSymbol(symbol)) {
          return res.json(await fetchMcxChart(symbol, tf, (m, p) => kiteMcpClient.callTool('market', { mode: m, ...p })));
        }
        return res.json(await kiteMcpClient.getChart(symbol, tf));
      }
      if (isMcxSymbol(symbol)) {
        return res.json(await fetchMcxChart(symbol, tf, (m, p) => universalMcpClient.callMarketAction(m, p)));
      }
      const exchange = symbol === 'SENSEX' ? 'BSE' : 'NSE';
      await universalMcpClient.ensureConnected();
      const st = universalMcpClient.getStatusSync();
      let candles = [];
      let spot = 0;
      let prevClose = 0;

      if (st.hasHistoryTool) {
        try {
          const hRes = await universalMcpClient.callMarketAction('historical', { symbol, exchange, tf });
          candles = normalizeAnyBrokerCandles(hRes);
          if (candles.length) {
            spot = candles[candles.length - 1].close;
            const todayIst = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
            const prevDayBars = candles.filter(
              (c) => new Date(c.time * 1000).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }) < todayIst
            );
            prevClose = prevDayBars.length ? prevDayBars[prevDayBars.length - 1].close : candles[0].open;
          }
        } catch {
          // continue to quote check below
        }
      }

      if (st.hasQuoteTool || !spot) {
        try {
          const qRes = await universalMcpClient.callMarketAction('quote', { instruments: [`${exchange}:${symbol}`, symbol] });
          const dataObj = qRes?.data || qRes || {};
          const q = dataObj[`${exchange}:${symbol}`] || dataObj[symbol] || Object.values(dataObj)[0];
          const qSpot = Number(q?.last_price || q?.ltp || q?.price || 0);
          if (qSpot > 0) {
            spot = qSpot;
            prevClose = Number(q?.ohlc?.close || q?.prev_close || q?.prevClose || prevClose || qSpot);
          }
        } catch {
          // keep candle spot if available
        }
      }

      if (!spot && !candles.length) {
        throw new Error(`${broker.name} returned no live price or candles for ${symbol}.`);
      }
      res.json({
        ok: true,
        source: broker.id,
        symbol,
        ticker: symbol,
        tf,
        spot,
        prevClose: prevClose || spot,
        currency: 'INR',
        exchangeName: exchange,
        candles,
        fetchedAt: new Date().toISOString(),
      });
    } catch (err) {
      res.status(502).json({
        ok: false,
        source: broker.id,
        symbol,
        error: err instanceof Error ? err.message : `${broker.name} chart failed`,
      });
    }
  });

  app.get('/api/mcp/option-chain', async (req, res) => {
    const symbol = String(req.query.symbol || 'NIFTY').toUpperCase().trim();
    if (!isValidSymbol(symbol)) return res.status(400).json({ ok: false, error: 'Invalid symbol format.' });
    const tf = String(req.query.tf || '5m');
    const lotSize = Number(req.query.lotSize || 0);
    const broker = universalMcpClient.getActiveBroker();
    try {
      if (broker.builtin) {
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
        return res.json({ ok: true, source: 'kite-mcp', symbol, normalized });
      }
      if (isMcxSymbol(symbol)) {
        const normalized = await fetchMcxOptionChain(
          symbol,
          15,
          tf,
          (m, p) => universalMcpClient.callMarketAction(m, p),
          broker.id
        );
        return res.json({ ok: true, source: broker.id, exchange: 'MCX', symbol, normalized });
      }
      await universalMcpClient.ensureConnected();
      const st = universalMcpClient.getStatusSync();
      if (st.connected && !st.hasOptionChainTool) {
        return res.status(502).json({
          ok: false,
          source: broker.id,
          symbol,
          reason: 'NO_OPTION_CHAIN_TOOL',
          error: `${broker.name} does not expose an option chain tool (${st.tools.length} tool${st.tools.length === 1 ? '' : 's'} discovered). Use NSE Public Chain or switch to Zerodha Kite / DhanHQ for live option chains.`,
        });
      }
      const reqExpiry = req.query.expiry ? String(req.query.expiry) : '';
      const raw = await universalMcpClient.callMarketAction('option_chain', {
        symbol,
        underlying: symbol,
        exchange: symbol === 'SENSEX' ? 'BFO' : 'NFO',
        strikeCount: 15,
        expiry: reqExpiry,
      });
      const cachedChart = chartCache.get(`${symbol}:${tf}`)?.payload;
      const normalized = normalizeAnyBrokerOptionChain(raw, {
        brokerId: broker.id,
        symbol,
        strikeCount: 15,
        lotSize,
        expiry: reqExpiry,
        prevClose: cachedChart?.prevClose,
        spotCandles: cachedChart?.candles,
      });
      if (!normalized || !Array.isArray(normalized.optionChain) || !normalized.optionChain.length) {
        const toolName = universalMcpClient.getStatusSync().optionChainTool || 'option_chain';
        const keys = raw && typeof raw === 'object' ? Object.keys(raw).slice(0, 8).join(', ') : typeof raw;
        return res.status(502).json({
          ok: false,
          source: broker.id,
          symbol,
          reason: 'UNSUPPORTED_SCHEMA',
          error: `${broker.name} tool "${toolName}" returned no recognizable option chain strikes (keys: ${keys || 'none'}).`,
        });
      }
      res.json({ ok: true, source: broker.id, symbol, normalized });
    } catch (err) {
      res.status(502).json({
        ok: false,
        source: broker.id,
        symbol,
        error: err instanceof Error ? err.message : `${broker.name} option chain failed`,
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

      const candles = aggregateCandles(raw, group).slice(-140);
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

  app.get('/api/dhan/option-chain', async (req, res) => {
    const symbol = String(req.query.symbol || 'NIFTY').toUpperCase().trim();
    if (!isValidSymbol(symbol)) {
      return res.status(400).json({ ok: false, error: 'Invalid symbol format.' });
    }
    const expiry = req.query.expiry ? String(req.query.expiry) : undefined;
    const tf = String(req.query.tf || '5m');
    const lotSize = Number(req.query.lotSize || 0);
    const cachedChart = chartCache.get(`${symbol}:${tf}`)?.payload;
    try {
      const data = await dhanClient.getOptionChain(symbol, expiry);
      const normalized = normalizeDhanOptionChain(data.raw, data.expiry, 15, {
        symbol,
        lotSize,
        prevClose: cachedChart?.prevClose,
        spotCandles: cachedChart?.candles,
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
      resolve({ server, wss, port, dhanClient, kiteMcpClient, universalMcpClient });
    });
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  void startBridgeServer();
}
