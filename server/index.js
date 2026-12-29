/**
 * PulseFlow Backend Bridge Server (Express + WebSocket)
 * Connects the desktop / web UI to:
 *   1. Real Live Chart & Spot Data (/api/chart)
 *   2. NSE India MCP / Live Client (/api/nse/option-chain) — normalized
 *   3. DhanHQ v2 Data API (/api/dhan/*) — normalized + Token Renew + 401 diagnostics
 */

import express from 'express';
import cors from 'cors';
import http from 'http';
import { WebSocketServer } from 'ws';
import path from 'path';
import { fileURLToPath } from 'url';
import fs from 'fs';
import { nseClient } from './nseClient.js';
import { dhanClient, DHAN_SECURITY_MAP } from './dhanClient.js';
import { getDeviceInfo, saveDeviceFeedUrl } from './deviceInfo.js';
import {
  readLocalManifest,
  findLocalInstaller,
  recordDeviceCheckIn,
  listRegisteredDevices,
  fetchManifestForDevice,
  downloadAndInstallUpdate,
  downloadState,
} from './updateService.js';
import {
  normalizeNseOptionChain,
  normalizeDhanOptionChain,
} from './optionChainNormalizer.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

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
    case '1m':
      return { interval: '1m', range: '1d', group: 1 };
    case '3m':
      return { interval: '1m', range: '1d', group: 3 };
    case '5m':
      return { interval: '5m', range: '5d', group: 1 };
    case '15m':
      return { interval: '15m', range: '5d', group: 1 };
    case '1h':
      return { interval: '60m', range: '1mo', group: 1 };
    default:
      return { interval: '5m', range: '5d', group: 1 };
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

export function createBridgeApp() {
  const app = express();
  app.use(cors());
  app.use(express.json());

  let activeSource = 'nse-mcp';
  const chartCache = new Map();

  const pkgPath = path.resolve(__dirname, '../package.json');
  const getCurrentVersion = () => {
    try {
      return JSON.parse(fs.readFileSync(pkgPath, 'utf8')).version || '1.0.0';
    } catch {
      return '1.0.0';
    }
  };

  app.get('/api/device', (_req, res) => {
    res.json({ ok: true, device: getDeviceInfo(getCurrentVersion()) });
  });

  app.post('/api/device/feed', (req, res) => {
    const saved = saveDeviceFeedUrl(req.body?.updateFeedUrl || '');
    res.json({ ok: true, updateFeedUrl: saved, device: getDeviceInfo(getCurrentVersion()) });
  });

  // Multi-device update manifest server (other PCs point to this URL or a GitHub/HTTPS host)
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
    if (!manifest) {
      return res.status(404).json({ ok: false, error: 'No published manifest found.' });
    }
    const host = req.get('host');
    const protocol = req.protocol || 'http';
    const computedDownloadUrl = manifest.downloadUrl || `${protocol}://${host}/api/updates/download`;
    res.json({
      ...manifest,
      downloadUrl: computedDownloadUrl,
    });
  });

  // Stream latest PulseFlow-Setup.exe directly over HTTP to any requesting device
  app.get('/api/updates/download', (_req, res) => {
    const manifest = readLocalManifest();
    const file = findLocalInstaller(manifest);
    if (!file) {
      return res.status(404).send('Installer file not found.');
    }
    const stat = fs.statSync(file);
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Length', stat.size);
    res.setHeader('Content-Disposition', `attachment; filename="PulseFlow-Setup-v${manifest?.version || getCurrentVersion()}.exe"`);
    fs.createReadStream(file).pipe(res);
  });

  // Fleet view for Antigravity: every device that has checked in
  app.get('/api/updates/devices', (_req, res) => {
    res.json({ ok: true, devices: listRegisteredDevices() });
  });

  app.get('/api/updates/check', async (_req, res) => {
    try {
      const result = await fetchManifestForDevice(getCurrentVersion());
      res.json(result);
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

  app.get('/api/chart', async (req, res) => {
    const symbol = String(req.query.symbol || 'NIFTY').toUpperCase();
    const tf = String(req.query.tf || '5m');
    const ticker = toYahooTicker(symbol);
    const { interval, range, group } = tfToYahooParams(tf);
    const cacheKey = `${symbol}:${tf}`;
    const cached = chartCache.get(cacheKey);
    if (cached && Date.now() - cached.ts < 8000) {
      return res.json(cached.payload);
    }

    try {
      const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(
        ticker
      )}?interval=${interval}&range=${range}&includePrePost=false`;

      const response = await fetch(url, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
          Accept: 'application/json',
        },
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
        if (opens[i] == null || highs[i] == null || lows[i] == null || closes[i] == null) {
          continue;
        }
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
      res.json(payload);
    } catch (err) {
      res.status(502).json({
        ok: false,
        symbol,
        tf,
        error: err instanceof Error ? err.message : 'Chart fetch failed',
      });
    }
  });

  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      service: 'pulseflow-bridge',
      activeSource,
      timestamp: new Date().toISOString(),
      nse: nseClient.getStatus(),
      dhan: dhanClient.getStatus(),
      dhanMappedSymbols: Object.keys(DHAN_SECURITY_MAP),
    });
  });

  app.post('/api/source', (req, res) => {
    const { source } = req.body || {};
    if (!['nse-mcp', 'dhan', 'sim'].includes(source)) {
      return res.status(400).json({ ok: false, error: 'Invalid source.' });
    }
    activeSource = source;
    res.json({ ok: true, activeSource });
  });

  app.get('/api/nse/status', (_req, res) => {
    res.json({ ok: true, ...nseClient.getStatus() });
  });

  app.get('/api/nse/option-chain', async (req, res) => {
    const symbol = String(req.query.symbol || 'NIFTY').toUpperCase();
    try {
      const result = await nseClient.getOptionChain(symbol);
      const normalized = normalizeNseOptionChain(result.data, 15);
      res.json({
        ok: Boolean(normalized),
        source: 'nse-india-mcp',
        symbol,
        cached: result.cached,
        normalized,
      });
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
    const result = await dhanClient.testConnection();
    res.json(result);
  });

  app.post('/api/dhan/renew', async (_req, res) => {
    const result = await dhanClient.renewToken();
    res.json(result);
  });

  app.get('/api/dhan/option-chain', async (req, res) => {
    const symbol = String(req.query.symbol || 'NIFTY').toUpperCase();
    const expiry = req.query.expiry ? String(req.query.expiry) : undefined;
    try {
      const data = await dhanClient.getOptionChain(symbol, expiry);
      const normalized = normalizeDhanOptionChain(data.raw, data.expiry, 15);
      res.json({
        ok: Boolean(normalized),
        source: 'dhan-data-api',
        symbol,
        expiry: data.expiry,
        normalized,
      });
    } catch (err) {
      res.status(502).json({
        ok: false,
        source: 'dhan-data-api',
        symbol,
        error: err instanceof Error ? err.message : 'Dhan option chain fetch failed',
      });
    }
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

export function startBridgeServer(port = Number(process.env.PORT || 8787)) {
  const app = createBridgeApp();
  const server = http.createServer(app);
  const wss = new WebSocketServer({ server, path: '/ws' });

  wss.on('connection', (ws) => {
    ws.send(JSON.stringify({ type: 'connected', ts: Date.now() }));
    const hb = setInterval(() => {
      if (ws.readyState === 1) ws.send(JSON.stringify({ type: 'heartbeat', ts: Date.now() }));
    }, 5000);
    ws.on('close', () => clearInterval(hb));
  });

  return new Promise((resolve) => {
    server.listen(port, '127.0.0.1', () => {
      console.log(`[PulseFlow Bridge] listening on http://127.0.0.1:${port}`);
      resolve({ server, port });
    });
  });
}

// Start directly when run via `node server/index.js`
if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  void startBridgeServer();
}
