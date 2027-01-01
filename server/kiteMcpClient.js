/**
 * Lightweight stdio JSON-RPC client for Zerodha Kite MCP (`mcp-remote`).
 * Isolates each user's Kite MCP OAuth tokens in %APPDATA%\PulseFlow\kite-auth
 * and computes 100% real Change-in-OI, solved IV, Theta Carry, Dual-Gauge Trend Meter,
 * Writer Lifecycles, and OI-backed Chart Signals from real 5-minute historical OI bars.
 */

import { execFileSync, spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import readline from 'readline';
import { computeMaxPain, estimateDaysToExpiry } from './quant.js';
import { nseClient } from './nseClient.js';
import {
  analyzeMarketFlow,
  enrichChainWithGreeksAndTheta,
  recordRollingBandPoint,
  splitHistoricalOiBars,
} from './oiAnalytics.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function cleanMcpError(raw) {
  const s = String(raw || 'Kite MCP error');
  if (s.includes('<!DOCTYPE') || s.includes('<html') || s.includes('challenges.cloudflare.com')) {
    return 'Kite MCP rate-limited — cooling down automatically';
  }
  return s.slice(0, 220);
}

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
  NIFTY: { id: 'NSE:NIFTY 50', token: 256265, exch: 'NFO', underlying: 'NIFTY', defaultLot: 65, defaultStep: 50 },
  SENSEX: { id: 'BSE:SENSEX', token: 265, exch: 'BFO', underlying: 'SENSEX', defaultLot: 20, defaultStep: 100 },
  BANKNIFTY: { id: 'NSE:NIFTY BANK', token: 260105, exch: 'NFO', underlying: 'BANKNIFTY', defaultLot: 30, defaultStep: 100 },
  FINNIFTY: { id: 'NSE:NIFTY FIN SERVICE', token: 257801, exch: 'NFO', underlying: 'FINNIFTY', defaultLot: 60, defaultStep: 50 },
  MIDCPNIFTY: { id: 'NSE:NIFTY MID SELECT', token: 288009, exch: 'NFO', underlying: 'MIDCPNIFTY', defaultLot: 120, defaultStep: 25 },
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
    this.prevDayOiCache = new Map(); // `${sessionDate}:${token}` -> prevDayOI
    this.histCooldownUntil = 0;
    this.lastError = null;
    this.lastAuthUrl = null;
  }

  getSpec(symbol) {
    const clean = String(symbol || 'NIFTY').toUpperCase().trim();
    if (SPOT_INSTRUMENT_MAP[clean]) return SPOT_INSTRUMENT_MAP[clean];
    return { id: `NSE:${clean}`, token: null, exch: 'NFO', underlying: clean, defaultLot: 1, defaultStep: 10 };
  }

  ensureStarted() {
    if (this.ready && this.proc && !this.proc.killed) return Promise.resolve();
    if (this.initPromise) return this.initPromise;

    this.initPromise = new Promise((resolve, reject) => {
      const proc =
        process.platform === 'win32'
          ? spawn('cmd.exe', ['/d', '/s', '/c', 'npx -y mcp-remote https://mcp.kite.trade/mcp'], {
              stdio: ['pipe', 'pipe', 'pipe'],
              windowsHide: true,
              env: { ...process.env, MCP_REMOTE_CONFIG_DIR: getKiteAuthDir() },
            })
          : spawn('npx', ['-y', 'mcp-remote', 'https://mcp.kite.trade/mcp'], {
              stdio: ['pipe', 'pipe', 'pipe'],
              env: { ...process.env, MCP_REMOTE_CONFIG_DIR: getKiteAuthDir() },
            });
      this.proc = proc;
      this.lastAuthUrl = null;
      // Prevent unhandled EPIPE crash if mcp-remote exits right before stdin.write()
      proc.stdin.on('error', () => {});

      let stderrTail = '';
      proc.stderr.on('data', (chunk) => {
        if (this.proc !== proc) return;
        stderrTail = `${stderrTail}${chunk.toString()}`.slice(-900);
        if (!this.lastAuthUrl) {
          const m = stderrTail.match(/https:\/\/[^\s"'<>]+(?:oauth|authorize|connect\/login|auth)[^\s"'<>]*/i);
          if (m) this.lastAuthUrl = m[0];
        }
      });

      const rl = readline.createInterface({ input: proc.stdout, terminal: false });
      rl.on('line', (line) => {
        if (this.proc !== proc) return;
        const trimmed = line.trim();
        if (!trimmed.startsWith('{')) return;
        try {
          const msg = JSON.parse(trimmed);
          const entry = this.pending.get(msg.id);
          if (!entry) return;
          this.pending.delete(msg.id);
          clearTimeout(entry.timer);
          if (msg.error) {
            const cleaned = cleanMcpError(msg.error.message || JSON.stringify(msg.error));
            if (cleaned.includes('rate-limited')) this.histCooldownUntil = Date.now() + 45_000;
            entry.reject(new Error(cleaned));
          } else {
            entry.resolve(msg.result);
          }
        } catch {
          // ignore non-JSON log lines
        }
      });

      proc.on('exit', () => {
        // Ignore exit events from superseded/stopped processes so they never kill a fresh login
        if (this.proc !== proc) return;
        this.proc = null;
        this.ready = false;
        this.initPromise = null;
        this.lastAuthUrl = null;
        const reason = cleanMcpError(stderrTail.trim() || 'Kite MCP process exited');
        for (const [, entry] of this.pending) {
          clearTimeout(entry.timer);
          entry.reject(new Error(reason));
        }
        this.pending.clear();
      });

      proc.on('error', (err) => {
        if (this.proc !== proc) return;
        this.lastError = err.message;
        this.ready = false;
        this.initPromise = null;
        reject(err);
      });

      this.rawRequest('initialize', {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'pulseflow', version: '1.7.7' },
      }, 180_000)
        .then(() => {
          if (this.proc !== proc || proc.killed) {
            throw new Error('Kite MCP login was cancelled');
          }
          proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
          this.ready = true;
          this.lastError = null;
          this.lastAuthUrl = null;
          resolve();
        })
        .catch((err) => {
          if (this.proc === proc) {
            this.lastError = err.message;
            this.initPromise = null;
            this.stop();
          }
          reject(err);
        });
    });

    return this.initPromise;
  }

  rawRequest(method, params, timeoutMs = 15000) {
    return new Promise((resolve, reject) => {
      if (!this.proc || this.proc.killed || !this.proc.stdin?.writable) {
        return reject(new Error('Kite MCP not running'));
      }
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
    if (res?.isError) {
      const cleaned = cleanMcpError(text);
      if (cleaned.includes('rate-limited')) this.histCooldownUntil = Date.now() + 45_000;
      throw new Error(cleaned);
    }
    return text ? JSON.parse(text) : {};
  }

  async getStatus() {
    // If OAuth login is currently in progress, return non-blocking status with authUrl instead of spawning another process
    if (!this.ready && this.initPromise) {
      return { ok: true, connected: false, connecting: true, authUrl: this.lastAuthUrl };
    }
    try {
      const s = await this.callTool('session', { mode: 'status' }, 10000);
      return { ok: true, connected: Boolean(s?.authenticated), authUrl: this.lastAuthUrl, ...s };
    } catch (err) {
      return { ok: false, connected: false, authUrl: this.lastAuthUrl, error: err instanceof Error ? err.message : String(err) };
    }
  }

  getCached(key, ttlMs) {
    const item = this.cache.get(key);
    if (!item || Date.now() - item.ts >= ttlMs) return null;
    // Invalidate any pre-open cache entry the instant the clock crosses 09:15:00 IST market open!
    const nowIst = fmtISTDate(new Date());
    const todayOpenMs = Date.parse(`${nowIst.slice(0, 10)}T09:15:00+05:30`);
    if (Number.isFinite(todayOpenMs) && Date.now() >= todayOpenMs && item.ts < todayOpenMs) {
      this.cache.delete(key);
      return null;
    }
    return item.data;
  }

  setCached(key, data) {
    this.cache.set(key, { data, ts: Date.now() });
    if (this.cache.size > 90) {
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

  /**
   * Gently backfills 5-minute intraday OI history (with previous trading day closing OI)
   * for the core ±4 ATM strikes (9 strikes = 18 contracts) at low concurrency (2 at a time,
   * 220ms pacing) once every 5 minutes, while live quotes update the current 5m bar every poll
   * with ZERO extra historical requests. Never throws even if rate-limited.
   */
  async fetchBandIntradayOi(symbol, bandSlice, quotes) {
    const bandKey = `oiband:${symbol}:${bandSlice[0]?.strike || 0}-${bandSlice[bandSlice.length - 1]?.strike || 0}`;
    const cached = this.getCached(bandKey, 5 * 60 * 1000); // 5m cache; live quote.oi updates real-time in between!
    if (cached) return cached;
    if (Date.now() < this.histCooldownUntil) return new Map();

    const toDate = fmtISTDate(new Date());
    const fromDate = fmtISTDate(new Date(Date.now() - 5 * 24 * 60 * 60 * 1000));

    const jobs = [];
    for (const s of bandSlice) {
      const strike = Number(s.strike);
      const ceQ = (s.call?.id && quotes[s.call.id]) || null;
      const peQ = (s.put?.id && quotes[s.put.id]) || null;
      if (ceQ?.instrument_token) jobs.push({ strike, side: 'CE', token: ceQ.instrument_token });
      if (peQ?.instrument_token) jobs.push({ strike, side: 'PE', token: peQ.instrument_token });
    }

    const rawByToken = new Map();
    const BATCH_SIZE = 2;
    for (let i = 0; i < jobs.length; i += BATCH_SIZE) {
      if (Date.now() < this.histCooldownUntil) break;
      if (i > 0) await sleep(220);
      const chunk = jobs.slice(i, i + BATCH_SIZE);
      const settled = await Promise.allSettled(
        chunk.map((j) =>
          this.callTool(
            'market',
            {
              mode: 'historical',
              instrument_token: j.token,
              interval: '5minute',
              from_date: fromDate,
              to_date: toDate,
              oi: true,
            },
            14000
          )
        )
      );
      settled.forEach((res, idx) => {
        if (res.status === 'fulfilled') {
          const bars = res.value?.data?.candles || res.value?.data || [];
          if (Array.isArray(bars) && bars.length) {
            rawByToken.set(chunk[idx].token, bars);
          }
        }
      });
    }

    // Determine latest trading session date across all returned bars.
    // If today is an active weekday session (>= 09:15 IST), anchor to today's IST date immediately
    // so between 09:15 and 09:20 (before the first 5m bar closes), yesterday's close becomes prevDayOI!
    let latestSessionDate = '';
    for (const bars of rawByToken.values()) {
      const { sessionDate } = splitHistoricalOiBars(bars);
      if (sessionDate > latestSessionDate) latestSessionDate = sessionDate;
    }
    const nowIstStr = fmtISTDate(new Date());
    const todayDateIst = nowIstStr.slice(0, 10);
    const nowHmIst = nowIstStr.slice(11, 16);
    const istDay = new Date(`${todayDateIst}T12:00:00+05:30`).getUTCDay();
    if (istDay >= 1 && istDay <= 5 && nowHmIst >= '09:15' && nowHmIst <= '15:35' && todayDateIst > latestSessionDate) {
      // Only promote to todayDateIst if today is not a holiday (i.e. at least one quote traded today or bars exist)
      const anyQuoteToday = Object.values(quotes || {}).some((q) => String(q?.timestamp || q?.last_trade_time || '').startsWith(todayDateIst));
      if (anyQuoteToday) latestSessionDate = todayDateIst;
    }

    const byStrike = new Map();
    for (const s of bandSlice) {
      const strike = Number(s.strike);
      const ceQ = (s.call?.id && quotes[s.call.id]) || {};
      const peQ = (s.put?.id && quotes[s.put.id]) || {};
      const ceToken = ceQ.instrument_token;
      const peToken = peQ.instrument_token;

      const ceSplit = ceToken && rawByToken.has(ceToken)
        ? splitHistoricalOiBars(rawByToken.get(ceToken), latestSessionDate)
        : { prevDayOI: null, todayBars: [] };
      const peSplit = peToken && rawByToken.has(peToken)
        ? splitHistoricalOiBars(rawByToken.get(peToken), latestSessionDate)
        : { prevDayOI: null, todayBars: [] };

      if (ceToken && ceSplit.prevDayOI != null && latestSessionDate) {
        this.prevDayOiCache.set(`${latestSessionDate}:${ceToken}`, ceSplit.prevDayOI);
      }
      if (peToken && peSplit.prevDayOI != null && latestSessionDate) {
        this.prevDayOiCache.set(`${latestSessionDate}:${peToken}`, peSplit.prevDayOI);
      }

      const cePrevOI =
        ceSplit.prevDayOI ??
        (ceToken && latestSessionDate ? this.prevDayOiCache.get(`${latestSessionDate}:${ceToken}`) : null) ??
        null;
      const pePrevOI =
        peSplit.prevDayOI ??
        (peToken && latestSessionDate ? this.prevDayOiCache.get(`${latestSessionDate}:${peToken}`) : null) ??
        null;

      byStrike.set(strike, {
        sessionDate: latestSessionDate,
        cePrevOI,
        pePrevOI,
        ceBars: ceSplit.todayBars,
        peBars: peSplit.todayBars,
        ceAllBars: ceSplit.allBars,
        peAllBars: peSplit.allBars,
        ceLiveOI: Number(ceQ.oi || 0),
        peLiveOI: Number(peQ.oi || 0),
        ceQuote: ceQ,
        peQuote: peQ,
      });
    }

    // Bound prevDayOiCache size
    if (this.prevDayOiCache.size > 1200) this.prevDayOiCache.clear();

    if (rawByToken.size > 0) {
      this.setCached(bandKey, byStrike);
    }
    return byStrike;
  }

  async getOptionChain(symbol = 'NIFTY', strikeCount = 15, tf = '5m', lotSizeOverride = 0) {
    const key = `oc:${symbol}:${strikeCount}:${tf}:${lotSizeOverride}`;
    const cached = this.getCached(key, 5000);
    if (cached) return cached;

    const spec = this.getSpec(symbol);
    // For NFO symbols, also grab NSE official changeinOpenInterest in parallel (0 Kite requests, covers all outer strikes!)
    const nseSupplementPromise =
      spec.exch === 'NFO'
        ? nseClient.getOptionChain(symbol).then((r) => r?.data || null).catch(() => null)
        : Promise.resolve(null);

    const [spotQuoteRes, chartData, nseRaw] = await Promise.all([
      this.callTool('market', { mode: 'quote', instruments: [spec.id, 'NSE:INDIA VIX'] }),
      this.getChart(symbol, tf).catch(() => null),
      nseSupplementPromise,
    ]);

    const spotQuote = spotQuoteRes?.data?.[spec.id];
    const vixQuote = spotQuoteRes?.data?.['NSE:INDIA VIX'];
    const spot = Number(spotQuote?.last_price || chartData?.spot || 0);
    if (!spot) throw new Error(`Kite spot quote missing for ${spec.id}`);
    const prevClose = Number(spotQuote?.ohlc?.close || chartData?.prevClose || spot);
    const vix = Number(vixQuote?.last_price || 0);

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

    let atmIdx = 0;
    let minDiff = Infinity;
    strikes.forEach((s, i) => {
      const diff = Math.abs(Number(s.strike) - spot);
      if (diff < minDiff) {
        minDiff = diff;
        atmIdx = i;
      }
    });

    const strikeStep =
      strikes.length > 1 && atmIdx + 1 < strikes.length
        ? Math.abs(Number(strikes[atmIdx + 1].strike) - Number(strikes[atmIdx].strike)) || spec.defaultStep
        : spec.defaultStep;
    const lotSize = Number(lotSizeOverride) > 0 ? Number(lotSizeOverride) : spec.defaultLot;

    // Fetch live quotes across ±20 strikes around ATM (41 strikes = 82 instruments)
    const calcStart = Math.max(0, atmIdx - 20);
    const calcSlice = strikes.slice(calcStart, atmIdx + 21);
    const ids = [];
    calcSlice.forEach((s) => {
      if (s.call?.id) ids.push(s.call.id);
      if (s.put?.id) ids.push(s.put.id);
    });

    const qRes = await this.callTool('market', { mode: 'quote', instruments: ids });
    const quotes = qRes?.data || {};

    // Build NSE official ChgOI lookup map by strike when available (instant 0-Kite-cost ChgOI for all NFO strikes)
    const nseChgByStrike = new Map();
    if (nseRaw?.records?.data) {
      const nseExp = nseRaw?.records?.expiryDates?.[0];
      for (const row of nseRaw.records.data) {
        if (nseExp && row.expiryDate !== nseExp) continue;
        nseChgByStrike.set(Number(row.strikePrice), {
          ceChg: row.CE?.changeinOpenInterest !== undefined ? Number(row.CE.changeinOpenInterest) : null,
          peChg: row.PE?.changeinOpenInterest !== undefined ? Number(row.PE.changeinOpenInterest) : null,
        });
      }
    }

    // Gently backfill 5m historical OI for ±4 core ATM strikes (cached 5m), and update live 5m bucket from fresh quote.oi!
    const bandStart = Math.max(0, atmIdx - 4);
    const bandSlice = strikes.slice(bandStart, atmIdx + 5);
    const intradayByStrike = await this.fetchBandIntradayOi(symbol, bandSlice, quotes).catch(() => new Map());

    const nowBucketSec = Math.floor(Date.now() / 300000) * 300;
    const nowHm = fmtISTDate(new Date(nowBucketSec * 1000)).slice(11, 16);
    const nowDate = fmtISTDate(new Date(nowBucketSec * 1000)).slice(0, 10);

    for (const s of bandSlice) {
      const st = Number(s.strike);
      const rec = intradayByStrike.get(st);
      if (!rec) continue;
      const ceQ = (s.call?.id && quotes[s.call.id]) || {};
      const peQ = (s.put?.id && quotes[s.put.id]) || {};
      const ceLive = Number(ceQ.oi || 0);
      const peLive = Number(peQ.oi || 0);
      rec.ceLiveOI = ceLive;
      rec.peLiveOI = peLive;
      rec.ceQuote = ceQ;
      rec.peQuote = peQ;

      // Append/update live 5m bar from quote so velocity & signals stay zero-delay (including 09:15-09:20 open!)
      if (ceLive > 0 && rec.sessionDate === nowDate && nowHm >= '09:15' && nowHm <= '15:30') {
        const px = Number(ceQ.last_price || 0);
        if (!rec.ceBars?.length) {
          const openPx = Number(ceQ.ohlc?.open || px);
          rec.ceBars = [{ timeSec: nowBucketSec, date: nowDate, hm: nowHm, open: openPx, high: Math.max(openPx, px), low: Math.min(openPx, px), close: px, volume: Number(ceQ.volume || 0), oi: ceLive }];
        } else if (rec.ceBars[rec.ceBars.length - 1].date === nowDate) {
          const last = rec.ceBars[rec.ceBars.length - 1];
          const curPx = px || last.close;
          if (last.timeSec === nowBucketSec) {
            last.oi = ceLive;
            last.close = curPx;
            last.high = Math.max(last.high, curPx);
            last.low = Math.min(last.low, curPx);
          } else if (nowBucketSec > last.timeSec) {
            rec.ceBars.push({ timeSec: nowBucketSec, date: nowDate, hm: nowHm, open: last.close, high: curPx, low: curPx, close: curPx, volume: 0, oi: ceLive });
          }
        }
      }
      if (peLive > 0 && rec.sessionDate === nowDate && nowHm >= '09:15' && nowHm <= '15:30') {
        const px = Number(peQ.last_price || 0);
        if (!rec.peBars?.length) {
          const openPx = Number(peQ.ohlc?.open || px);
          rec.peBars = [{ timeSec: nowBucketSec, date: nowDate, hm: nowHm, open: openPx, high: Math.max(openPx, px), low: Math.min(openPx, px), close: px, volume: Number(peQ.volume || 0), oi: peLive }];
        } else if (rec.peBars[rec.peBars.length - 1].date === nowDate) {
          const last = rec.peBars[rec.peBars.length - 1];
          const curPx = px || last.close;
          if (last.timeSec === nowBucketSec) {
            last.oi = peLive;
            last.close = curPx;
            last.high = Math.max(last.high, curPx);
            last.low = Math.min(last.low, curPx);
          } else if (nowBucketSec > last.timeSec) {
            rec.peBars.push({ timeSec: nowBucketSec, date: nowDate, hm: nowHm, open: last.close, high: curPx, low: curPx, close: curPx, volume: 0, oi: peLive });
          }
        }
      }
    }

    const dte = estimateDaysToExpiry(expiry);
    let totalCallOI = 0;
    let totalPutOI = 0;
    const atmStrike = Number(strikes[atmIdx]?.strike || 0);

    const rawRows = calcSlice.map((s) => {
      const strike = Number(s.strike);
      const ceQ = (s.call?.id && quotes[s.call.id]) || {};
      const peQ = (s.put?.id && quotes[s.put.id]) || {};
      const callOI = Number(ceQ.oi || 0);
      const putOI = Number(peQ.oi || 0);
      totalCallOI += callOI;
      totalPutOI += putOI;

      const hist = intradayByStrike.get(strike);
      const nseChg = nseChgByStrike.get(strike);

      let callChgOI = 0;
      if (hist?.cePrevOI != null) {
        callChgOI = callOI - hist.cePrevOI;
      } else if (nseChg?.ceChg != null) {
        callChgOI = nseChg.ceChg;
      } else if (hist?.ceBars?.length) {
        callChgOI = callOI - hist.ceBars[0].oi;
      } else if (Number(ceQ.oi_day_low) > 0 && Number(ceQ.oi_day_high) > 0) {
        callChgOI =
          callOI - Number(ceQ.oi_day_low) >= Number(ceQ.oi_day_high) - callOI
            ? callOI - Number(ceQ.oi_day_low)
            : callOI - Number(ceQ.oi_day_high);
      }

      let putChgOI = 0;
      if (hist?.pePrevOI != null) {
        putChgOI = putOI - hist.pePrevOI;
      } else if (nseChg?.peChg != null) {
        putChgOI = nseChg.peChg;
      } else if (hist?.peBars?.length) {
        putChgOI = putOI - hist.peBars[0].oi;
      } else if (Number(peQ.oi_day_low) > 0 && Number(peQ.oi_day_high) > 0) {
        putChgOI =
          putOI - Number(peQ.oi_day_low) >= Number(peQ.oi_day_high) - putOI
            ? putOI - Number(peQ.oi_day_low)
            : putOI - Number(peQ.oi_day_high);
      }

      const callLTP = Number(Number(ceQ.last_price || 0).toFixed(2));
      const putLTP = Number(Number(peQ.last_price || 0).toFixed(2));
      const callOpen = Number(Number(ceQ.ohlc?.open || ceQ.ohlc?.close || callLTP).toFixed(2));
      const putOpen = Number(Number(peQ.ohlc?.open || peQ.ohlc?.close || putLTP).toFixed(2));

      return {
        strike,
        isATM: strike === atmStrike,
        isMaxPain: false,
        callOI,
        callChgOI,
        callVol: Number(ceQ.volume || 0),
        callLTP,
        callOpen,
        callPriceChg: callLTP - Number(ceQ.ohlc?.close || callOpen),
        putLTP,
        putOpen,
        putPriceChg: putLTP - Number(peQ.ohlc?.close || putOpen),
        putVol: Number(peQ.volume || 0),
        putChgOI,
        putOI,
        strikePCR: Number((putOI / Math.max(1, callOI)).toFixed(2)),
      };
    });

    const fullRows = enrichChainWithGreeksAndTheta(rawRows, spot, dte, vix);
    const maxPain = computeMaxPain(fullRows);
    fullRows.forEach((r) => { r.isMaxPain = r.strike === maxPain; });

    const dispAtm = fullRows.findIndex((r) => r.strike === atmStrike);
    const half = Math.floor(strikeCount / 2);
    const dispStart = Math.max(0, (dispAtm >= 0 ? dispAtm : 0) - half);
    const displayedRows = fullRows.slice(dispStart, dispStart + strikeCount);

    // Ensure MAX Θ badge highlights the top theta-carry strike among displayed rows
    if (displayedRows.length && !displayedRows.some((r) => r.isMaxTheta)) {
      let bestRow = displayedRows[0];
      for (const r of displayedRows) {
        if ((r.thetaPoolLakhs || 0) > (bestRow.thetaPoolLakhs || 0)) bestRow = r;
      }
      if ((bestRow.thetaPoolLakhs || 0) > 0) bestRow.isMaxTheta = true;
    }

    const pcr = Number((totalPutOI / Math.max(1, totalCallOI)).toFixed(2));
    const bandRowsForRoll = fullRows.filter((r) => Math.abs(r.strike - spot) <= strikeStep * 8.5);
    const rollingPoints = recordRollingBandPoint(
      `kite:${symbol.toUpperCase()}`,
      bandRowsForRoll.reduce((s, r) => s + r.callOI, 0),
      bandRowsForRoll.reduce((s, r) => s + r.putOI, 0),
      spot
    );
    const analytics = analyzeMarketFlow({
      symbol: symbol.toUpperCase(),
      spot,
      prevClose,
      lotSize,
      strikeStep,
      pcr,
      totalCallOI,
      totalPutOI,
      fullRows,
      intradayByStrike,
      rollingPoints,
      spotCandles: chartData?.candles || [],
    });

    const payload = {
      spot,
      prevClose,
      strikeStep,
      lotSize,
      expiry,
      vix,
      timestamp: spotQuote?.timestamp || new Date().toISOString(),
      pcr,
      totalCallOI,
      totalPutOI,
      maxPain,
      fullStrikeCount: fullRows.length,
      totalStrikesInCatalog: strikes.length,
      optionChain: displayedRows,
      analytics,
    };
    this.setCached(key, payload);
    return payload;
  }

  async login() {
    this.stop();
    this.cache.clear();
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
    this.prevDayOiCache.clear();
    try {
      const dir = getKiteAuthDir();
      if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore cleanup errors
    }
    return { ok: true, connected: false, message: 'Signed out. Click Connect My Kite Account to sign in.' };
  }

  stop() {
    const oldProc = this.proc;
    this.proc = null;
    this.ready = false;
    this.initPromise = null;
    this.lastAuthUrl = null;
    for (const [, entry] of this.pending) {
      clearTimeout(entry.timer);
      entry.reject(new Error('Kite MCP connection cancelled'));
    }
    this.pending.clear();
    try {
      if (oldProc && process.platform === 'win32' && oldProc.pid) {
        // Synchronous tree kill guarantees the old callback port is released BEFORE a new mcp-remote spawns
        execFileSync('taskkill', ['/pid', String(oldProc.pid), '/T', '/F'], {
          stdio: 'ignore',
          windowsHide: true,
          timeout: 4000,
        });
      } else {
        oldProc?.kill();
      }
    } catch {
      /* ignore already-exited process */
    }
  }
}

export const kiteMcpClient = new KiteMcpClient();
process.once('exit', () => kiteMcpClient.stop());
