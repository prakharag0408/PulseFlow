/**
 * DhanHQ v2 Data API Client with:
 *   - Safe JWT expiry decoding (no secret logging)
 *   - Clear HTTP 401 diagnostics
 *   - Official POST /v2/RenewToken (+24h extension before expiry)
 *   - Optional auto-renew timer (every 12h while token is valid)
 *   - Optional local persistence (only when user explicitly enables it)
 */

import fs from 'fs';
import os from 'os';
import path from 'path';

const DHAN_BASE = 'https://api.dhan.co/v2';
const DHAN_SCRIP_MASTER_URL = 'https://images.dhan.co/api-data/api-scrip-master.csv';
const SCRIP_CACHE_TTL_MS = 12 * 60 * 60 * 1000;

export function parseDhanEquityScripCsv(csvText) {
  const eqMap = new Map();
  for (const line of String(csvText || '').split(/\r?\n/)) {
    if (!line.startsWith('NSE,E,')) continue;
    const c = line.split(',');
    if (c[3] === 'EQUITY' && c[14] === 'EQ' && c[5] && /^\d+$/.test(c[2])) {
      eqMap.set(c[5].trim().toUpperCase(), Number(c[2]));
    }
  }
  return eqMap;
}

// Never store credentials inside the app source tree / build package
function getCredsFilePath() {
  const appData = process.env.APPDATA || process.env.HOME || os.tmpdir();
  const dir = path.join(appData, 'PulseFlow');
  try {
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  } catch {
    return path.join(os.tmpdir(), 'pulseflow-dhan-local.json');
  }
  return path.join(dir, 'dhan-creds.json');
}
const CREDS_FILE = getCredsFilePath();

export const DHAN_SECURITY_MAP = {
  NIFTY: { scrip: 13, seg: 'IDX_I' },
  BANKNIFTY: { scrip: 25, seg: 'IDX_I' },
  FINNIFTY: { scrip: 27, seg: 'IDX_I' },
  MIDCPNIFTY: { scrip: 442, seg: 'IDX_I' },
  SENSEX: { scrip: 51, seg: 'IDX_I' },
};

// Optional MCX_COMM support via DhanHQ v2 (requires live scrip resolution from Dhan scrip master or env override)
const MCX_DHAN_SCRIP_ENV = {
  CRUDEOIL: 'DHAN_MCX_CRUDEOIL_ID',
  CRUDEOILM: 'DHAN_MCX_CRUDEOILM_ID',
  GOLD: 'DHAN_MCX_GOLD_ID',
  GOLDM: 'DHAN_MCX_GOLDM_ID',
  SILVER: 'DHAN_MCX_SILVER_ID',
  SILVERM: 'DHAN_MCX_SILVERM_ID',
  NATURALGAS: 'DHAN_MCX_NATURALGAS_ID',
  NATGASMINI: 'DHAN_MCX_NATGASMINI_ID',
  COPPER: 'DHAN_MCX_COPPER_ID',
  ZINC: 'DHAN_MCX_ZINC_ID',
};

export function pickActiveDhanExpiry(expiries, seg = 'IDX_I', now = new Date()) {
  if (!Array.isArray(expiries) || !expiries.length) return '';
  const istParts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(now);
  const p = Object.fromEntries(istParts.map((x) => [x.type, x.value]));
  const todayIso = `${p.year}-${p.month}-${p.day}`;
  const hh = Number(p.hour === '24' ? '0' : p.hour);
  const mm = Number(p.minute || '0');
  const closeMins = seg === 'MCX_COMM' ? 23 * 60 + 30 : 15 * 60 + 30;
  const isClosed = hh * 60 + mm >= closeMins;

  const sorted = expiries
    .map((e) => String(e || '').trim().slice(0, 10))
    .filter((e) => /^\d{4}-\d{2}-\d{2}$/.test(e))
    .sort();

  const active = sorted.find((d) => d > todayIso || (d === todayIso && !isClosed));
  return active || sorted[sorted.length - 1] || '';
}

function inspectJwtExpiry(token) {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3) return { validFormat: false, expired: false, reason: 'Not a standard 3-part JWT token' };
  try {
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    const expSec = Number(payload?.exp || 0);
    const tokenClientId = payload?.dhanClientId || payload?.sub || null;
    if (!expSec) {
      return { validFormat: true, expired: false, expiresAt: null, hoursRemaining: null, tokenClientId };
    }
    const msRemaining = expSec * 1000 - Date.now();
    const hoursRemaining = Number((msRemaining / (1000 * 60 * 60)).toFixed(1));
    return {
      validFormat: true,
      expired: msRemaining <= 0,
      expiresAt: new Date(expSec * 1000).toISOString(),
      hoursRemaining,
      tokenClientId: tokenClientId ? String(tokenClientId) : null,
    };
  } catch {
    return { validFormat: false, expired: false, reason: 'Could not decode JWT payload' };
  }
}

export class DhanClient {
  constructor() {
    this.clientId = process.env.DHAN_CLIENT_ID || '';
    this.accessToken = process.env.DHAN_ACCESS_TOKEN || '';
    this.autoRenew = false;
    this.autoRenewTimer = null;
    this.lastTest = null;
    this.persistLocal = false;
    this.equityScripMap = new Map();
    this.equityScripLoadedAt = 0;
    this.equityScripPromise = null;
    this.loadLocal();
  }

  loadLocal() {
    try {
      if (fs.existsSync(CREDS_FILE)) {
        const raw = JSON.parse(fs.readFileSync(CREDS_FILE, 'utf8'));
        if (raw?.clientId) this.clientId = String(raw.clientId).trim();
        if (raw?.accessToken) this.accessToken = String(raw.accessToken).trim();
        this.autoRenew = Boolean(raw?.autoRenew);
        this.persistLocal = true;
        if (this.autoRenew) this.scheduleAutoRenew();
      }
    } catch {
      // Ignore corrupt local file
    }
  }

  saveLocalIfEnabled() {
    try {
      if (this.persistLocal && this.clientId && this.accessToken) {
        fs.writeFileSync(
          CREDS_FILE,
          JSON.stringify({
            clientId: this.clientId,
            accessToken: this.accessToken,
            autoRenew: this.autoRenew,
          }),
          'utf8'
        );
      } else if (!this.persistLocal && fs.existsSync(CREDS_FILE)) {
        fs.unlinkSync(CREDS_FILE);
      }
    } catch {
      // Ignore fs errors
    }
  }

  configure({ clientId, accessToken, autoRenew, persistLocal }) {
    if (typeof clientId === 'string') {
      this.clientId = clientId.trim().replace(/^["']|["']$/g, '');
    }
    if (typeof accessToken === 'string') {
      this.accessToken = accessToken.trim().replace(/^Bearer\s+/i, '').replace(/^["']|["']$/g, '');
    }
    if (typeof autoRenew === 'boolean') {
      this.autoRenew = autoRenew;
    }
    if (typeof persistLocal === 'boolean') {
      this.persistLocal = persistLocal;
    }
    this.saveLocalIfEnabled();
    this.scheduleAutoRenew();
    return this.getStatus();
  }

  scheduleAutoRenew() {
    if (this.autoRenewTimer) {
      clearInterval(this.autoRenewTimer);
      this.autoRenewTimer = null;
    }
    if (this.autoRenew && this.isConfigured()) {
      // Renew every 10 hours so the 24-hour Dhan token never expires while running
      this.autoRenewTimer = setInterval(() => {
        void this.renewToken();
      }, 10 * 60 * 60 * 1000);
      if (typeof this.autoRenewTimer.unref === 'function') {
        this.autoRenewTimer.unref();
      }
    }
  }

  stop() {
    if (this.autoRenewTimer) {
      clearInterval(this.autoRenewTimer);
      this.autoRenewTimer = null;
    }
  }

  isConfigured() {
    return Boolean(this.clientId && this.accessToken);
  }

  getHeaders() {
    return {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'client-id': this.clientId,
      'access-token': this.accessToken,
    };
  }

  diagnose401(body) {
    const info = inspectJwtExpiry(this.accessToken);
    if (info?.validFormat === false) {
      return `HTTP 401: Invalid JWT token format (${info.reason}). Copy the full Access Token from web.dhan.co → My Profile → DhanHQ Trading APIs.`;
    }
    if (info?.expired) {
      return `HTTP 401: Access Token EXPIRED ${Math.abs(info.hoursRemaining)}h ago (${info.expiresAt}). Generate a fresh token on web.dhan.co, then enable Auto-Renew (+24h).`;
    }
    if (info?.tokenClientId && this.clientId && info.tokenClientId !== this.clientId) {
      return `HTTP 401: Client ID mismatch! You entered ${this.clientId}, but this token belongs to ${info.tokenClientId}.`;
    }
    const apiMsg = body?.errorMessage || body?.remarks || body?.message;
    return `HTTP 401 Unauthorized${apiMsg ? ` (${apiMsg})` : ''}. Check that (1) Data API is subscribed/active on Dhan, (2) token is fresh, and (3) Client ID matches.`;
  }

  async renewToken() {
    if (!this.isConfigured()) {
      return { ok: false, message: 'Missing Client ID or Access Token.' };
    }
    const info = inspectJwtExpiry(this.accessToken);
    if (info?.expired) {
      return {
        ok: false,
        message: 'Cannot renew an already-expired token. Generate one fresh token at web.dhan.co first; then Auto-Renew will keep extending it every 10h.',
      };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10_000);
    try {
      const res = await fetch(`${DHAN_BASE}/RenewToken`, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'access-token': this.accessToken,
          dhanClientId: this.clientId,
        },
        signal: controller.signal,
      });
      const body = await res.json().catch(() => ({}));
      if (res.ok && body?.accessToken) {
        this.accessToken = String(body.accessToken).trim();
        this.saveLocalIfEnabled();
        return {
          ok: true,
          message: `Token renewed for another 24 hours! New expiry: ${body.expiryTime || 'updated'}.`,
          status: this.getStatus(),
        };
      }
      return {
        ok: false,
        message:
          res.status === 401
            ? this.diagnose401(body)
            : body?.errorMessage || `RenewToken HTTP ${res.status}`,
      };
    } catch (err) {
      return { ok: false, message: err instanceof Error ? err.message : 'RenewToken network error' };
    } finally {
      clearTimeout(timer);
    }
  }

  async testConnection() {
    if (!this.isConfigured()) {
      const result = {
        ok: false,
        message: 'Missing Dhan Client ID or Access Token.',
        checkedAt: new Date().toISOString(),
      };
      this.lastTest = result;
      return result;
    }

    const tokenInfo = inspectJwtExpiry(this.accessToken);
    if (tokenInfo?.expired) {
      const result = {
        ok: false,
        status: 401,
        message: this.diagnose401({}),
        checkedAt: new Date().toISOString(),
      };
      this.lastTest = result;
      return result;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 7000);
    try {
      const res = await fetch(`${DHAN_BASE}/optionchain/expirylist`, {
        method: 'POST',
        headers: this.getHeaders(),
        body: JSON.stringify({
          UnderlyingScrip: DHAN_SECURITY_MAP.NIFTY.scrip,
          UnderlyingSeg: DHAN_SECURITY_MAP.NIFTY.seg,
        }),
        signal: controller.signal,
      });

      const body = await res.json().catch(() => ({}));
      const ok = res.ok && (body?.status === 'success' || Array.isArray(body?.data));
      const result = {
        ok,
        status: res.status,
        message: ok
          ? `Connected to DhanHQ v2 (${(body?.data || []).length} NIFTY expiries live)`
          : res.status === 401
            ? this.diagnose401(body)
            : body?.errorMessage || body?.remarks || `HTTP ${res.status} from DhanHQ`,
        expiries: ok ? body?.data || [] : [],
        checkedAt: new Date().toISOString(),
      };
      this.lastTest = result;
      return result;
    } catch (err) {
      const result = {
        ok: false,
        message: err instanceof Error ? err.message : 'Network error reaching DhanHQ v2',
        checkedAt: new Date().toISOString(),
      };
      this.lastTest = result;
      return result;
    } finally {
      clearTimeout(timer);
    }
  }

  async ensureEquityScripMap() {
    if (this.equityScripMap.size > 0 && Date.now() - this.equityScripLoadedAt < SCRIP_CACHE_TTL_MS) {
      return this.equityScripMap;
    }
    if (this.equityScripPromise) return this.equityScripPromise;
    this.equityScripPromise = (async () => {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 12_000);
      try {
        const res = await fetch(DHAN_SCRIP_MASTER_URL, { signal: ctrl.signal });
        if (!res.ok) throw new Error(`Dhan scrip master HTTP ${res.status}`);
        const text = await res.text();
        const parsed = parseDhanEquityScripCsv(text);
        if (parsed.size > 0) {
          this.equityScripMap = parsed;
          this.equityScripLoadedAt = Date.now();
        }
        return this.equityScripMap;
      } catch {
        return this.equityScripMap;
      } finally {
        clearTimeout(timer);
        this.equityScripPromise = null;
      }
    })();
    return this.equityScripPromise;
  }

  async resolveSecurity(symbol) {
    const upperSym = String(symbol || 'NIFTY').toUpperCase().trim();
    if (DHAN_SECURITY_MAP[upperSym]) {
      const idx = DHAN_SECURITY_MAP[upperSym];
      return { scrip: idx.scrip, chartSeg: idx.seg, ocSeg: idx.seg, instrument: 'INDEX' };
    }
    const envKey = MCX_DHAN_SCRIP_ENV[upperSym];
    if (envKey) {
      const mcxScrip = Number(process.env[envKey]) > 0 ? Number(process.env[envKey]) : 0;
      if (mcxScrip > 0) return { scrip: mcxScrip, chartSeg: 'MCX_COMM', ocSeg: 'MCX_COMM', instrument: 'FUTCOM' };
      return null;
    }
    const eqMap = await this.ensureEquityScripMap();
    const eqId = eqMap.get(upperSym);
    if (eqId) {
      return { scrip: eqId, chartSeg: 'NSE_EQ', ocSeg: 'NSE_FNO', instrument: 'EQUITY' };
    }
    return null;
  }

  async getBatchEquityQuotes(symbols) {
    if (!this.isConfigured()) throw new Error('Dhan Data API is not configured.');
    const eqMap = await this.ensureEquityScripMap();
    const idToSym = new Map();
    const ids = [];
    for (const rawSym of symbols || []) {
      const clean = String(rawSym || '').replace(/^NSE:/i, '').toUpperCase().trim();
      const id = eqMap.get(clean);
      if (id && !idToSym.has(id)) {
        idToSym.set(id, clean);
        ids.push(id);
      }
    }
    if (!ids.length) return {};

    const quotesOut = {};
    // DhanHQ v2 /v2/marketfeed/quote accepts up to 1000 instruments per batch
    for (let i = 0; i < ids.length; i += 500) {
      const chunk = ids.slice(i, i + 500);
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 12_000);
      try {
        const res = await fetch(`${DHAN_BASE}/marketfeed/quote`, {
          method: 'POST',
          headers: this.getHeaders(),
          body: JSON.stringify({ NSE_EQ: chunk }),
          signal: ctrl.signal,
        });
        if (res.status === 401) {
          const b = await res.json().catch(() => ({}));
          throw new Error(this.diagnose401(b));
        }
        if (!res.ok) throw new Error(`DhanHQ marketfeed HTTP ${res.status}`);
        const json = await res.json();
        const segData = json?.data?.NSE_EQ || {};
        for (const [idStr, q] of Object.entries(segData)) {
          const sym = idToSym.get(Number(idStr));
          if (!sym || !q) continue;
          quotesOut[`NSE:${sym}`] = {
            last_price: Number(q.last_price || 0),
            volume: Number(q.volume || 0),
            ohlc: {
              open: Number(q.ohlc?.open || 0),
              high: Number(q.ohlc?.high || 0),
              low: Number(q.ohlc?.low || 0),
              close: Number(q.ohlc?.close || 0),
            },
          };
        }
      } finally {
        clearTimeout(timer);
      }
    }
    return quotesOut;
  }

  async getOptionChain(symbol = 'NIFTY', expiry) {
    if (!this.isConfigured()) {
      throw new Error('Dhan Data API is not configured.');
    }

    const upperSym = symbol.toUpperCase();
    const envKey = MCX_DHAN_SCRIP_ENV[upperSym];
    const resolved = await this.resolveSecurity(upperSym);
    if (!resolved) {
      throw new Error(
        envKey
          ? `MCX commodity ${upperSym} on DhanHQ v2 needs its active front-month security ID (${envKey}), or switch Data Feed to Zerodha Kite MCP for automatic MCX lookup.`
          : `No Dhan security ID found for ${upperSym}.`
      );
    }
    const mapping = { scrip: resolved.scrip, seg: resolved.ocSeg };

    let targetExpiry = expiry;
    if (!targetExpiry) {
      const expCtrl = new AbortController();
      const expTimer = setTimeout(() => expCtrl.abort(), 10_000);
      try {
        const expRes = await fetch(`${DHAN_BASE}/optionchain/expirylist`, {
          method: 'POST',
          headers: this.getHeaders(),
          body: JSON.stringify({
            UnderlyingScrip: mapping.scrip,
            UnderlyingSeg: mapping.seg,
          }),
          signal: expCtrl.signal,
        });
        if (expRes.status === 401) {
          const b = await expRes.json().catch(() => ({}));
          throw new Error(this.diagnose401(b));
        }
        const expJson = await expRes.json();
        targetExpiry = pickActiveDhanExpiry(expJson?.data, mapping.seg);
      } finally {
        clearTimeout(expTimer);
      }
    }

    if (!targetExpiry) {
      throw new Error(`Could not resolve active expiry from DhanHQ for ${symbol}.`);
    }

    const ocCtrl = new AbortController();
    const ocTimer = setTimeout(() => ocCtrl.abort(), 10_000);
    let res;
    try {
      res = await fetch(`${DHAN_BASE}/optionchain`, {
        method: 'POST',
        headers: this.getHeaders(),
        body: JSON.stringify({
          UnderlyingScrip: mapping.scrip,
          UnderlyingSeg: mapping.seg,
          Expiry: targetExpiry,
        }),
        signal: ocCtrl.signal,
      });
    } finally {
      clearTimeout(ocTimer);
    }

    if (res.status === 401) {
      const b = await res.json().catch(() => ({}));
      throw new Error(this.diagnose401(b));
    }

    if (!res.ok) {
      throw new Error(`DhanHQ option chain HTTP ${res.status}`);
    }

    const json = await res.json();
    return {
      symbol: symbol.toUpperCase(),
      expiry: targetExpiry,
      raw: json,
    };
  }

  /**
   * Fetches real exchange intraday OHLCV candles directly from DhanHQ v2 (`POST /v2/charts/intraday`)
   * so Dhan mode never depends on glitchy Yahoo Finance ^BSESN candles.
   */
  async getIntradayChart(symbol = 'NIFTY', tf = '5m') {
    if (!this.isConfigured()) {
      throw new Error('Dhan Data API is not configured.');
    }
    const upperSym = String(symbol || 'NIFTY').toUpperCase().trim();
    const resolved = await this.resolveSecurity(upperSym);
    if (!resolved) {
      throw new Error(`No Dhan intraday securityId found for ${upperSym}.`);
    }
    const mapping = { scrip: resolved.scrip, seg: resolved.chartSeg, instrument: resolved.instrument };

    const intervalMap = {
      '1m': { interval: '1', days: 4, group: 1 },
      '3m': { interval: '1', days: 4, group: 3 },
      '5m': { interval: '5', days: 5, group: 1 },
      '15m': { interval: '15', days: 7, group: 1 },
      '1h': { interval: '60', days: 14, group: 1 },
    };
    const cfg = intervalMap[tf] || intervalMap['5m'];
    const now = new Date();
    const from = new Date(now.getTime() - cfg.days * 86400_000);
    const toIstYmd = (d) => d.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10_000);
    let res;
    try {
      res = await fetch(`${DHAN_BASE}/charts/intraday`, {
        method: 'POST',
        headers: this.getHeaders(),
        body: JSON.stringify({
          securityId: String(mapping.scrip),
          exchangeSegment: mapping.seg,
          instrument: mapping.instrument,
          interval: cfg.interval,
          oi: false,
          fromDate: `${toIstYmd(from)} 09:00:00`,
          toDate: `${toIstYmd(now)} 15:35:00`,
        }),
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }

    if (res.status === 401) {
      const b = await res.json().catch(() => ({}));
      throw new Error(this.diagnose401(b));
    }
    if (!res.ok) {
      throw new Error(`DhanHQ intraday chart HTTP ${res.status}`);
    }

    const json = await res.json();
    const d = json?.data || json || {};
    const times = d.timestamp || d.start_Time || [];
    const opens = d.open || [];
    const highs = d.high || [];
    const lows = d.low || [];
    const closes = d.close || [];
    const volumes = d.volume || [];

    const raw = [];
    for (let i = 0; i < times.length; i++) {
      const t = Number(times[i]);
      const o = Number(opens[i]);
      const h = Number(highs[i]);
      const l = Number(lows[i]);
      const c = Number(closes[i]);
      if (!Number.isFinite(t) || !(c > 0)) continue;
      raw.push({
        time: t > 1e12 ? Math.floor(t / 1000) : Math.floor(t),
        open: Number((Number.isFinite(o) && o > 0 ? o : c).toFixed(2)),
        high: Number((Number.isFinite(h) && h > 0 ? h : c).toFixed(2)),
        low: Number((Number.isFinite(l) && l > 0 ? l : c).toFixed(2)),
        close: Number(c.toFixed(2)),
        volume: Math.max(0, Number(volumes[i] || 0)),
      });
    }

    raw.sort((a, b) => a.time - b.time);

    // Aggregate 1m -> 3m when requested
    let candles = raw;
    if (cfg.group > 1 && raw.length) {
      const grouped = [];
      for (let i = 0; i < raw.length; i += cfg.group) {
        const chunk = raw.slice(i, i + cfg.group);
        if (!chunk.length) continue;
        grouped.push({
          time: chunk[0].time,
          open: chunk[0].open,
          high: Math.max(...chunk.map((x) => x.high)),
          low: Math.min(...chunk.map((x) => x.low)),
          close: chunk[chunk.length - 1].close,
          volume: chunk.reduce((s, x) => s + x.volume, 0),
        });
      }
      candles = grouped;
    }

    if (!candles.length) {
      throw new Error(`DhanHQ returned no intraday candles for ${upperSym}.`);
    }

    const latestIstDate = new Date(candles[candles.length - 1].time * 1000).toLocaleDateString('en-CA', {
      timeZone: 'Asia/Kolkata',
    });
    const prevDayBars = candles.filter(
      (c) => new Date(c.time * 1000).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }) < latestIstDate
    );
    const sliced = candles.slice(-140);
    const spot = sliced[sliced.length - 1].close;
    const prevClose = prevDayBars.length ? prevDayBars[prevDayBars.length - 1].close : sliced[0].open;

    return {
      ok: true,
      source: 'dhan-data-api',
      symbol: upperSym,
      ticker: upperSym,
      tf,
      spot,
      prevClose,
      currency: 'INR',
      exchangeName: upperSym === 'SENSEX' ? 'BSE' : 'NSE',
      candles: sliced,
      fetchedAt: new Date().toISOString(),
    };
  }

  getStatus() {
    return {
      source: 'dhan-data-api',
      configured: this.isConfigured(),
      clientIdMasked: this.clientId
        ? `${this.clientId.slice(0, 3)}***${this.clientId.slice(-2)}`
        : null,
      autoRenew: this.autoRenew,
      persistLocal: this.persistLocal,
      tokenInfo: this.accessToken ? inspectJwtExpiry(this.accessToken) : null,
      lastTest: this.lastTest,
    };
  }
}

export const dhanClient = new DhanClient();
