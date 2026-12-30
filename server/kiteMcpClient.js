/**
 * Lightweight stdio JSON-RPC client for Zerodha Kite MCP (`mcp-remote`).
 * Reuses the user's already-authenticated Kite MCP session on this PC.
 */

import { spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import readline from 'readline';
import { calcGreeks, computeMaxPain, estimateDaysToExpiry } from './quant.js';

// Isolate each user's Kite MCP OAuth tokens in their own AppData folder (never shares another user's/tool's session)
function getKiteAuthDir() {
  const base = process.env.APPDATA || process.env.HOME || os.tmpdir();
  const dir = path.join(base, 'PulseFlow', 'kite-auth');
  try {
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  } catch {
    return path.join(os.tmpdir(), 'pulseflow-kite-auth');
  }
  return dir;
}

const SPOT_INSTRUMENT_MAP = {
  NIFTY: { id: 'NSE:NIFTY 50', token: 256265, exch: 'NFO', underlying: 'NIFTY' },
  SENSEX: { id: 'BSE:SENSEX', token: 265, exch: 'BFO', underlying: 'SENSEX' },
  BANKNIFTY: { id: 'NSE:NIFTY BANK', token: 260105, exch: 'NFO', underlying: 'BANKNIFTY' },
  FINNIFTY: { id: 'NSE:NIFTY FIN SERVICE', token: 257801, exch: 'NFO', underlying: 'FINNIFTY' },
  MIDCPNIFTY: { id: 'NSE:NIFTY MID SELECT', token: 288009, exch: 'NFO', underlying: 'MIDCPNIFTY' },
};

function mapTf(tf) {
  switch (tf) {
    case '1m': return { interval: 'minute', days: 1 };
    case '3m': return { interval: '3minute', days: 2 };
    case '5m': return { interval: '5minute', days: 3 };
    case '15m': return { interval: '15minute', days: 5 };
    case '1h': return { interval: '60minute', days: 14 };
    default: return { interval: '5minute', days: 3 };
  }
}

function fmtISTDate(d) {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
  });
  const p = Object.fromEntries(fmt.formatToParts(d).map((x) => [x.type, x.value]));
  const hh = p.hour === '24' ? '00' : p.hour;
  return `${p.year}-${p.month}-${p.day} ${hh}:${p.minute}:${p.second}`;
}

export class KiteMcpClient {
  constructor() {
    this.proc = null;
    this.ready = false;
    this.initPromise = null;
    this.nextId = 1;
    this.pending = new Map();
    this.cache = new Map();
    this.lastError = null;
  }

  getSpec(symbol) {
    const clean = String(symbol || 'NIFTY').toUpperCase().trim();
    if (SPOT_INSTRUMENT_MAP[clean]) return SPOT_INSTRUMENT_MAP[clean];
    return { id: `NSE:${clean}`, token: null, exch: 'NFO', underlying: clean };
  }

  ensureStarted() {
    if (this.ready && this.proc && !this.proc.killed) return Promise.resolve();
    if (this.initPromise) return this.initPromise;

    this.initPromise = new Promise((resolve, reject) => {
      const cmd = process.platform === 'win32' ? 'npx.cmd' : 'npx';
      const proc = spawn(cmd, ['-y', 'mcp-remote', 'https://mcp.kite.trade/mcp', '--silent'], {
        stdio: ['pipe', 'pipe', 'pipe'],
        shell: process.platform === 'win32',
        windowsHide: true,
        env: { ...process.env, MCP_REMOTE_CONFIG_DIR: getKiteAuthDir() },
      });
      this.proc = proc;

      const rl = readline.createInterface({ input: proc.stdout, terminal: false });
      rl.on('line', (line) => {
        const trimmed = line.trim();
        if (!trimmed.startsWith('{')) return;
        try {
          const msg = JSON.parse(trimmed);
          const entry = this.pending.get(msg.id);
          if (!entry) return;
          this.pending.delete(msg.id);
          clearTimeout(entry.timer);
          if (msg.error) entry.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
          else entry.resolve(msg.result);
        } catch {
          // ignore non-JSON log lines
        }
      });

      proc.on('exit', () => {
        this.ready = false;
        this.initPromise = null;
        for (const [, entry] of this.pending) {
          clearTimeout(entry.timer);
          entry.reject(new Error('Kite MCP process exited'));
        }
        this.pending.clear();
      });

      proc.on('error', (err) => {
        this.lastError = err.message;
        this.ready = false;
        this.initPromise = null;
        reject(err);
      });

      // Initialize MCP handshake
      this.rawRequest('initialize', {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'pulseflow', version: '1.5.0' },
      }, 20000)
        .then(() => {
          this.proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
          this.ready = true;
          this.lastError = null;
          resolve();
        })
        .catch((err) => {
          this.lastError = err.message;
          this.initPromise = null;
          reject(err);
        });
    });

    return this.initPromise;
  }

  rawRequest(method, params, timeoutMs = 15000) {
    return new Promise((resolve, reject) => {
      if (!this.proc || this.proc.killed) return reject(new Error('Kite MCP not running'));
      const id = this.nextId++;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Kite MCP timeout (${method})`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
  }

  async callTool(name, args, timeoutMs = 18000) {
    await this.ensureStarted();
    const res = await this.rawRequest('tools/call', { name, arguments: args }, timeoutMs);
    const text = res?.content?.[0]?.text || '';
    if (res?.isError) throw new Error(text || 'Kite MCP tool error');
    return text ? JSON.parse(text) : {};
  }

  async getStatus() {
    try {
      const s = await this.callTool('session', { mode: 'status' }, 10000);
      return { ok: true, connected: Boolean(s?.authenticated), ...s };
    } catch (err) {
      return { ok: false, connected: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  getCached(key, ttlMs) {
    const item = this.cache.get(key);
    return item && Date.now() - item.ts < ttlMs ? item.data : null;
  }

  setCached(key, data) {
    this.cache.set(key, { data, ts: Date.now() });
    if (this.cache.size > 60) {
      const first = this.cache.keys().next().value;
      if (first !== undefined) this.cache.delete(first);
    }
  }

  async getChart(symbol = 'NIFTY', tf = '5m') {
    const key = `chart:${symbol}:${tf}`;
    const cached = this.getCached(key, 4000);
    if (cached) return cached;

    const spec = this.getSpec(symbol);
    const quoteRes = await this.callTool('market', { mode: 'quote', instruments: [spec.id] });
    const q = quoteRes?.data?.[spec.id];
    if (!q) throw new Error(`Kite quote missing for ${spec.id}`);

    const token = spec.token || q.instrument_token;
    const { interval, days } = mapTf(tf);
    const toDate = fmtISTDate(new Date());
    const fromDate = fmtISTDate(new Date(Date.now() - days * 24 * 60 * 60 * 1000));

    let candles = [];
    if (token) {
      const histRes = await this.callTool('market', {
        mode: 'historical',
        instrument_token: token,
        interval,
        from_date: fromDate,
        to_date: toDate,
        oi: false,
      });
      const raw = histRes?.data?.candles || histRes?.data || [];
      if (Array.isArray(raw)) {
        candles = raw.slice(-140).map((row) => {
          const t = Array.isArray(row) ? row[0] : row.date;
          const open = Array.isArray(row) ? row[1] : row.open;
          const high = Array.isArray(row) ? row[2] : row.high;
          const low = Array.isArray(row) ? row[3] : row.low;
          const close = Array.isArray(row) ? row[4] : row.close;
          const volume = Array.isArray(row) ? row[5] : row.volume;
          return {
            time: Math.floor(new Date(t).getTime() / 1000),
            open: Number(open),
            high: Number(high),
            low: Number(low),
            close: Number(close),
            volume: Number(volume || 0),
          };
        });
      }
    }

    const spot = Number(q.last_price || candles[candles.length - 1]?.close || 0);
    const prevClose = Number(q.ohlc?.close || spot);
    const payload = {
      ok: true,
      source: 'kite-mcp',
      symbol: symbol.toUpperCase(),
      ticker: spec.id,
      tf,
      spot,
      prevClose,
      timestamp: q.timestamp || new Date().toISOString(),
      currency: 'INR',
      exchangeName: spec.id.startsWith('BSE:') ? 'BSE' : 'NSE',
      candles,
      fetchedAt: new Date().toISOString(),
    };
    this.setCached(key, payload);
    return payload;
  }

  async getOptionChain(symbol = 'NIFTY', strikeCount = 15) {
    const key = `oc:${symbol}`;
    const cached = this.getCached(key, 6000);
    if (cached) return cached;

    const spec = this.getSpec(symbol);
    // Fetch spot quote + INDIA VIX + ALL option chain pages (fixes SENSEX pagination stopping at 76500!)
    const spotQuoteRes = await this.callTool('market', { mode: 'quote', instruments: [spec.id, 'NSE:INDIA VIX'] });
    const spotQuote = spotQuoteRes?.data?.[spec.id];
    const vixQuote = spotQuoteRes?.data?.['NSE:INDIA VIX'];
    const spot = Number(spotQuote?.last_price || 0);
    if (!spot) throw new Error(`Kite spot quote missing for ${spec.id}`);

    const strikes = [];
    let expiry = '';
    let snapshot;
    let from = 0;
    const pageLimit = 200;
    for (let page = 0; page < 5; page++) {
      const args = {
        mode: 'option_chain',
        underlying: spec.underlying,
        exchange: spec.exch,
        from,
        limit: pageLimit,
      };
      if (snapshot) args.snapshot = snapshot;
      const ocRes = await this.callTool('market', args);
      if (!expiry) expiry = ocRes?.data?.expiry || '';
      if (!snapshot && ocRes?.meta?.catalog_revision) snapshot = ocRes.meta.catalog_revision;
      const pageStrikes = Array.isArray(ocRes?.data?.strikes) ? ocRes.data.strikes : [];
      strikes.push(...pageStrikes);
      if (!ocRes?.pagination?.has_more || !pageStrikes.length) break;
      from += pageStrikes.length;
    }

    if (!strikes.length) throw new Error(`Kite option chain empty for ${symbol}`);

    // Find true ATM strike across ALL fetched strikes
    let atmIdx = 0;
    let minDiff = Infinity;
    strikes.forEach((s, i) => {
      const diff = Math.abs(Number(s.strike) - spot);
      if (diff < minDiff) {
        minDiff = diff;
        atmIdx = i;
      }
    });

    // Enrich ±20 strikes around true ATM (41 strikes × 2 = 82 instruments — well within Kite's 500/call limit!)
    const calcStart = Math.max(0, atmIdx - 20);
    const calcSlice = strikes.slice(calcStart, atmIdx + 21);
    const ids = [];
    calcSlice.forEach((s) => {
      if (s.call?.id) ids.push(s.call.id);
      if (s.put?.id) ids.push(s.put.id);
    });

    const qRes = await this.callTool('market', { mode: 'quote', instruments: ids });
    const quotes = qRes?.data || {};
    const dte = estimateDaysToExpiry(expiry);

    let totalCallOI = 0;
    let totalPutOI = 0;
    const atmStrike = Number(strikes[atmIdx]?.strike || 0);

    const fullRows = calcSlice.map((s) => {
      const strike = Number(s.strike);
      const ceQ = (s.call?.id && quotes[s.call.id]) || {};
      const peQ = (s.put?.id && quotes[s.put.id]) || {};
      const callOI = Number(ceQ.oi || 0);
      const putOI = Number(peQ.oi || 0);
      totalCallOI += callOI;
      totalPutOI += putOI;

      const ceG = calcGreeks(spot, strike, dte, 0.14);
      const peG = calcGreeks(spot, strike, dte, 0.14);

      return {
        strike,
        isATM: strike === atmStrike,
        isMaxPain: false,
        callOI,
        callChgOI: 0,
        callVol: Number(ceQ.volume || 0),
        callIV: 14.0,
        callLTP: Number(Number(ceQ.last_price || 0).toFixed(2)),
        callOpen: Number(Number(ceQ.ohlc?.open || ceQ.last_price || 0).toFixed(2)),
        callDelta: ceG.callDelta,
        callGamma: ceG.gamma,
        callTheta: ceG.callTheta,
        callVega: ceG.vega,
        callSignal: callOI > 0 ? 'WRITING' : 'NEUTRAL',
        putLTP: Number(Number(peQ.last_price || 0).toFixed(2)),
        putOpen: Number(Number(peQ.ohlc?.open || peQ.last_price || 0).toFixed(2)),
        putIV: 14.0,
        putVol: Number(peQ.volume || 0),
        putChgOI: 0,
        putOI,
        putDelta: peG.putDelta,
        putGamma: peG.gamma,
        putTheta: peG.putTheta,
        putVega: peG.vega,
        putSignal: putOI > 0 ? 'WRITING' : 'NEUTRAL',
        strikePCR: Number((putOI / Math.max(1, callOI)).toFixed(2)),
      };
    });

    const maxPain = computeMaxPain(fullRows);
    fullRows.forEach((r) => { r.isMaxPain = r.strike === maxPain; });

    const dispAtm = fullRows.findIndex((r) => r.strike === atmStrike);
    const half = Math.floor(strikeCount / 2);
    const dispStart = Math.max(0, (dispAtm >= 0 ? dispAtm : 0) - half);

    const payload = {
      spot,
      expiry,
      vix: Number(vixQuote?.last_price || 0),
      timestamp: spotQuote?.timestamp || new Date().toISOString(),
      pcr: Number((totalPutOI / Math.max(1, totalCallOI)).toFixed(2)),
      totalCallOI,
      totalPutOI,
      maxPain,
      fullStrikeCount: fullRows.length,
      totalStrikesInCatalog: strikes.length,
      optionChain: fullRows.slice(dispStart, dispStart + strikeCount),
    };
    this.setCached(key, payload);
    return payload;
  }

  async login() {
    this.stop();
    this.cache.clear();
    // Starting the isolated mcp-remote process opens Zerodha Kite login in the user's browser
    await this.ensureStarted();
    return this.getStatus();
  }

  async logout() {
    try {
      if (this.ready) await this.callTool('session', { mode: 'logout' }, 5000);
    } catch {
      // ignore if already expired
    }
    this.stop();
    this.cache.clear();
    try {
      const dir = getKiteAuthDir();
      if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore cleanup errors
    }
    return { ok: true, connected: false, message: 'Signed out. Click Connect My Kite Account to sign in.' };
  }

  stop() {
    try { this.proc?.kill(); } catch { /* ignore */ }
    this.proc = null;
    this.ready = false;
  }
}

export const kiteMcpClient = new KiteMcpClient();
