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
import { analyzeFuturesOrderFlow } from './futuresService.js';
import { isMcxSymbol, MCX_SPECS } from './mcxService.js';
import { anchorLiveOiBar, splitHistoricalOiBars } from './oiAnalytics.js';

const DHAN_BASE = 'https://api.dhan.co/v2';
const DHAN_SCRIP_MASTER_URL = 'https://images.dhan.co/api-data/api-scrip-master.csv';
const SCRIP_CACHE_TTL_MS = 12 * 60 * 60 * 1000;
const EXPIRY_CACHE_TTL_MS = 10 * 60 * 1000;
const OC_MIN_INTERVAL_MS = 3500; // DhanHQ v2 rate limit: 1 req / 3s on /v2/optionchain

const MONTHS_UPPER = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];

function getIstNowParts(now = new Date()) {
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
  const hh = Number(p.hour === '24' ? '0' : p.hour);
  const mm = Number(p.minute || '0');
  return {
    todayIso: `${p.year}-${p.month}-${p.day}`,
    minutes: hh * 60 + mm,
  };
}

/**
 * Parses Dhan's official public scrip master CSV in one pass into:
 *   - equityMap:  NSE EQ symbol -> numeric securityId (for NSE stock charts, stock options & F&O movers)
 *   - futuresMap: underlying symbol -> sorted array of futures contracts (NSE_FNO, BSE_FNO, MCX_COMM)
 *   - optionsMap: `${underlying}:${expiryIso}:${strike}:${CE|PE}` -> { scrip, seg, instrument }
 */
export function parseDhanScripMasterCsv(csvText) {
  const equityMap = new Map();
  const futuresMap = new Map();
  const optionsMap = new Map();

  for (const line of String(csvText || '').split(/\r?\n/)) {
    if (!line) continue;
    const isNseEq = line.startsWith('NSE,E,');
    const isDeriv = line.startsWith('NSE,D,') || line.startsWith('BSE,D,') || line.startsWith('MCX,M,');
    if (!isNseEq && !isDeriv) continue;

    const c = line.split(',');
    const secId = /^\d+$/.test(c[2] || '') ? Number(c[2]) : 0;
    if (!secId) continue;

    if (isNseEq) {
      if (c[3] === 'EQUITY' && c[14] === 'EQ' && c[5]) {
        equityMap.set(c[5].trim().toUpperCase(), secId);
      }
      continue;
    }

    const inst = c[3];
    const exch = c[0];
    const dhanSeg = exch === 'MCX' ? 'MCX_COMM' : exch === 'BSE' ? 'BSE_FNO' : 'NSE_FNO';
    const tradingSym = String(c[5] || '').trim().toUpperCase();
    const expiryIso = String(c[8] || '').trim().slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(expiryIso)) continue;

    if (inst === 'OPTIDX' || inst === 'OPTSTK' || inst === 'OPTFUT') {
      if (exch === 'BSE' && inst !== 'OPTIDX') continue;
      const optType = String(c[10] || '').trim().toUpperCase();
      const strikeNum = Number(c[9]);
      if ((optType !== 'CE' && optType !== 'PE') || !Number.isFinite(strikeNum) || strikeNum <= 0) continue;
      const strippedOpt = tradingSym.replace(/-[^-]+-[^-]+-(CE|PE)$/i, '').trim();
      const optUnderlying = (strippedOpt && strippedOpt !== tradingSym ? strippedOpt : String(c[15] || '').trim().toUpperCase()).trim();
      if (!optUnderlying) continue;
      const strikeKey = Number.isInteger(strikeNum) ? String(strikeNum) : String(Number(strikeNum.toFixed(2)));
      optionsMap.set(`${optUnderlying}:${expiryIso}:${strikeKey}:${optType}`, {
        scrip: secId,
        seg: dhanSeg,
        instrument: inst,
      });
      continue;
    }

    if (inst !== 'FUTIDX' && inst !== 'FUTSTK' && inst !== 'FUTCOM') continue;
    // Only keep BSE FUTIDX (SENSEX/BANKEX); skip BSE FUTSTK so NSE_FNO stock futures never mix with BSE_FNO!
    if (exch === 'BSE' && inst !== 'FUTIDX') continue;

    // Strip "-Jan2027-FUT" / "-19Jan2027-FUT" suffix so hyphenated stocks like "BAJAJ-AUTO" and "NAM-INDIA" stay intact!
    const stripped = tradingSym.replace(/-[^-]+-FUT$/i, '').trim();
    const underlying = (stripped && stripped !== tradingSym ? stripped : String(c[15] || '').trim().toUpperCase()).trim();
    if (!underlying) continue;

    const exchPrefix = exch === 'MCX' ? 'MCX' : exch === 'BSE' ? 'BFO' : 'NFO';
    const [yy, mm] = expiryIso.split('-');
    const mon = MONTHS_UPPER[Math.max(0, Math.min(11, Number(mm) - 1))];
    const code = `${yy.slice(-2)}${mon}`;
    const contractId = `${exchPrefix}:${underlying}${code}FUT`;
    const csvLot = Math.max(1, Math.round(Number(c[6] || 1)));
    const lotSize = exch === 'MCX' && csvLot <= 1 && MCX_SPECS[underlying]?.lotSize ? MCX_SPECS[underlying].lotSize : csvLot;

    if (!futuresMap.has(underlying)) futuresMap.set(underlying, []);
    futuresMap.get(underlying).push({
      id: contractId,
      scrip: secId,
      seg: dhanSeg,
      instrument: inst,
      code,
      label: `${mon} ${yy}`,
      shortLabel: `${mon} FUT`,
      expiryIso,
      lotSize,
    });
  }

  for (const [, list] of futuresMap) {
    list.sort((a, b) => a.expiryIso.localeCompare(b.expiryIso));
  }

  return { equityMap, futuresMap, optionsMap };
}

export function parseDhanEquityScripCsv(csvText) {
  return parseDhanScripMasterCsv(csvText).equityMap;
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
    this.futuresScripMap = new Map();
    this.optionsScripMap = new Map();
    this.scripLoadedAt = 0;
    this.scripPromise = null;
    this.expiryCache = new Map();
    this.optionChainCache = new Map();
    this.bandOiCache = new Map();
    this.bandOiPromises = new Map();
    this.spotVixCache = new Map();
    this.vixCache = { ts: 0, value: 0 };
    // Global serialized rate-limit gates matching DhanHQ v2 quotas (1 req/3s optionchain, 1 req/1s marketfeed, 5 req/s intraday)
    this.ocRateQueue = Promise.resolve();
    this.lastOcCallAt = 0;
    this.quoteRateQueue = Promise.resolve();
    this.lastQuoteCallAt = 0;
    this.intradayRateQueue = Promise.resolve();
    this.lastIntradayCallAt = 0;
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

  async throttleCall(kind, minGapMs, fn) {
    const queueKey =
      kind === 'oc' ? 'ocRateQueue' : kind === 'intraday' ? 'intradayRateQueue' : 'quoteRateQueue';
    const tsKey =
      kind === 'oc' ? 'lastOcCallAt' : kind === 'intraday' ? 'lastIntradayCallAt' : 'lastQuoteCallAt';
    const run = this[queueKey].then(async () => {
      const waitMs = minGapMs - (Date.now() - this[tsKey]);
      if (waitMs > 0) await new Promise((r) => setTimeout(r, waitMs));
      this[tsKey] = Date.now();
      return fn();
    });
    this[queueKey] = run.catch(() => {});
    return run;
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
      // DhanHQ v2 officially uses GET /v2/RenewToken with access-token + dhanClientId headers
      const res = await fetch(`${DHAN_BASE}/RenewToken`, {
        method: 'GET',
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
        message: this.diagnoseError(res.status, body, 'DhanHQ RenewToken'),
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
          : this.diagnoseError(res.status, body, 'DhanHQ'),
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

  diagnoseError(status, body, fallbackLabel = 'DhanHQ API') {
    if (status === 401) return this.diagnose401(body);
    const code = String(body?.errorCode || body?.data?.errorCode || '').trim();
    const rawMsg = body?.errorMessage || body?.data?.errorMessage || body?.message || body?.remarks || '';
    const apiMsg = typeof rawMsg === 'string' ? rawMsg : rawMsg && typeof rawMsg === 'object' ? JSON.stringify(rawMsg) : '';
    if (status === 429 || code === '805' || code === 'RL001' || /rate.?limit|too many/i.test(apiMsg)) {
      return `${fallbackLabel} rate limit (HTTP 429${code ? ` / ${code}` : ''}) — cooling down automatically.`;
    }
    if (code === '806' || /data api|subscribe/i.test(apiMsg)) {
      return `DhanHQ Data API subscription required (${apiMsg || 'code 806'}). Activate Data API on web.dhan.co.`;
    }
    if (code === '807' || code === '808' || code === '809') {
      return this.diagnose401(body);
    }
    return `${fallbackLabel} HTTP ${status}${apiMsg ? ` (${apiMsg})` : ''}`;
  }

  async ensureScripMaster() {
    if (this.equityScripMap.size > 0 && Date.now() - this.scripLoadedAt < SCRIP_CACHE_TTL_MS) {
      return {
        equityMap: this.equityScripMap,
        futuresMap: this.futuresScripMap,
        optionsMap: this.optionsScripMap,
      };
    }
    if (this.scripPromise) return this.scripPromise;
    this.scripPromise = (async () => {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 14_000);
      try {
        const res = await fetch(DHAN_SCRIP_MASTER_URL, { signal: ctrl.signal });
        if (!res.ok) throw new Error(`Dhan scrip master HTTP ${res.status}`);
        const text = await res.text();
        const parsed = parseDhanScripMasterCsv(text);
        if (parsed.equityMap.size > 0) {
          this.equityScripMap = parsed.equityMap;
          this.futuresScripMap = parsed.futuresMap;
          this.optionsScripMap = parsed.optionsMap;
          this.scripLoadedAt = Date.now();
        }
        return {
          equityMap: this.equityScripMap,
          futuresMap: this.futuresScripMap,
          optionsMap: this.optionsScripMap,
        };
      } catch {
        return {
          equityMap: this.equityScripMap,
          futuresMap: this.futuresScripMap,
          optionsMap: this.optionsScripMap,
        };
      } finally {
        clearTimeout(timer);
        this.scripPromise = null;
      }
    })();
    return this.scripPromise;
  }

  /**
   * Fetches official underlying spot quote (for true exchange prevClose) AND live India VIX (IDX_I #21)
   * in a single `/v2/marketfeed/quote` call, cached 15s per symbol.
   */
  async getSpotAndVix(symbol = 'NIFTY') {
    const upperSym = String(symbol || 'NIFTY').toUpperCase().trim();
    if (!this.isConfigured()) return { spot: 0, prevClose: 0, vix: 0 };
    const cached = this.spotVixCache.get(upperSym);
    if (cached && Date.now() - cached.ts < 15_000) {
      return cached.data;
    }
    try {
      const resolved = await this.resolveSecurity(upperSym);
      const body = { IDX_I: [21] };
      if (resolved) {
        if (!body[resolved.chartSeg]) body[resolved.chartSeg] = [];
        if (!body[resolved.chartSeg].includes(resolved.scrip)) body[resolved.chartSeg].push(resolved.scrip);
      }
      const json = await this.throttleCall('quote', 1100, async () => {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 7000);
        try {
          const res = await fetch(`${DHAN_BASE}/marketfeed/quote`, {
            method: 'POST',
            headers: this.getHeaders(),
            body: JSON.stringify(body),
            signal: ctrl.signal,
          });
          if (!res.ok) return null;
          return await res.json();
        } finally {
          clearTimeout(timer);
        }
      });
      const vixQ = json?.data?.IDX_I?.['21'];
      const vixVal = Number(vixQ?.last_price || 0);
      if (vixVal > 0) this.vixCache = { ts: Date.now(), value: Number(vixVal.toFixed(2)) };

      const spotQ = resolved ? json?.data?.[resolved.chartSeg]?.[String(resolved.scrip)] : null;
      const spot = Number(spotQ?.last_price || 0);
      const netChg = Number(spotQ?.net_change);
      const rawClose = Number(spotQ?.ohlc?.close || 0);
      let prevClose = rawClose;
      if (Number.isFinite(netChg) && netChg !== 0 && spot > 0) {
        prevClose = Number((spot - netChg).toFixed(2));
      } else if (spot > 0 && Math.abs(spot - rawClose) < 1e-6) {
        // After 15:30 IST Dhan resets net_change=0 and ohlc.close=last_price — let caller use previous trading day's chart close
        prevClose = 0;
      }

      const data = { spot, prevClose: prevClose > 0 ? prevClose : 0, vix: this.vixCache.value || 0 };
      this.spotVixCache.set(upperSym, { ts: Date.now(), data });
      return data;
    } catch {
      return cached?.data || { spot: 0, prevClose: 0, vix: this.vixCache.value || 0 };
    }
  }

  async getIndiaVix() {
    const res = await this.getSpotAndVix('NIFTY');
    return res.vix;
  }

  /**
   * Fetches real 5-day 5-minute historical OI bars for the ATM±4 strikes via DhanHQ v2
   * (`POST /v2/charts/intraday` with `oi: true`) — strictly paced under Dhan's 5 req/s quota,
   * deduplicated in-flight, cached 5 minutes only when non-empty — and returns the EXACT same
   * `intradayByStrike` Map format as Kite MCP so `oiAnalytics.js` produces identical signals!
   */
  async fetchBandIntradayOi(symbol, expiryIso, dhanRaw) {
    const out = new Map();
    if (!this.isConfigured() || !expiryIso || !dhanRaw) return out;
    const data = dhanRaw?.data || dhanRaw;
    const spot = Number(data?.last_price || 0);
    const oc = data?.oc || {};
    const strikes = Object.keys(oc)
      .map((k) => ({ strike: Number(k), node: oc[k] }))
      .filter((x) => Number.isFinite(x.strike))
      .sort((a, b) => a.strike - b.strike);
    if (!strikes.length || !(spot > 0)) return out;

    let atmIdx = 0;
    let minDiff = Infinity;
    strikes.forEach((s, i) => {
      const diff = Math.abs(s.strike - spot);
      if (diff < minDiff) {
        minDiff = diff;
        atmIdx = i;
      }
    });
    const bandSlice = strikes.slice(Math.max(0, atmIdx - 4), atmIdx + 5);
    const atmStrike = strikes[atmIdx].strike;
    const upperSym = String(symbol || 'NIFTY').toUpperCase().trim();
    const cacheKey = `${upperSym}:${expiryIso}:${atmStrike}`;

    const cached = this.bandOiCache.get(cacheKey);
    let baseMap = cached && Date.now() - cached.ts < 5 * 60 * 1000 ? cached.map : null;

    if (!baseMap) {
      if (!this.bandOiPromises.has(cacheKey)) {
        const loadPromise = (async () => {
          const { optionsMap } = await this.ensureScripMaster();
          const built = new Map();
          const tasks = [];
          for (const s of bandSlice) {
            const strikeKey = Number.isInteger(s.strike) ? String(s.strike) : String(Number(s.strike.toFixed(2)));
            const ceMeta = optionsMap.get(`${upperSym}:${expiryIso}:${strikeKey}:CE`);
            const peMeta = optionsMap.get(`${upperSym}:${expiryIso}:${strikeKey}:PE`);
            if (ceMeta) tasks.push({ strike: s.strike, side: 'CE', meta: ceMeta });
            if (peMeta) tasks.push({ strike: s.strike, side: 'PE', meta: peMeta });
          }

          let hasAnyBars = false;
          // Sequentially paced via global 230ms intraday throttle (~4.3 req/s, zero RL001 429s)
          for (const t of tasks) {
            let split = { prevDayOI: null, todayBars: [], allBars: [], sessionDate: '' };
            try {
              const hist = await this.fetchIntradayCandlesBySpec(t.meta, `${upperSym}-${t.strike}-${t.side}`, '5m', true);
              const rows = (hist?.fullCandles || []).map((b) => ({
                date: new Date(b.time * 1000).toISOString(),
                open: b.open,
                high: b.high,
                low: b.low,
                close: b.close,
                volume: b.volume,
                oi: b.oi,
              }));
              split = splitHistoricalOiBars(rows);
              if (split.allBars.length > 0) hasAnyBars = true;
            } catch {
              // skip unavailable strike without poisoning cache
            }
            if (!built.has(t.strike)) {
              built.set(t.strike, {
                cePrevOI: null,
                pePrevOI: null,
                ceBars: [],
                peBars: [],
                ceAllBars: [],
                peAllBars: [],
                sessionDate: split.sessionDate || '',
              });
            }
            const rec = built.get(t.strike);
            if (t.side === 'CE') {
              rec.cePrevOI = split.prevDayOI;
              rec.ceBars = split.todayBars;
              rec.ceAllBars = split.allBars;
              if (!rec.sessionDate && split.sessionDate) rec.sessionDate = split.sessionDate;
            } else {
              rec.pePrevOI = split.prevDayOI;
              rec.peBars = split.todayBars;
              rec.peAllBars = split.allBars;
              if (!rec.sessionDate && split.sessionDate) rec.sessionDate = split.sessionDate;
            }
          }

          // Only cache when real historical bars actually loaded — never cache empty 429 failures!
          if (hasAnyBars) {
            this.bandOiCache.set(cacheKey, { ts: Date.now(), map: built });
            if (this.bandOiCache.size > 24) {
              const oldest = this.bandOiCache.keys().next().value;
              if (oldest !== undefined) this.bandOiCache.delete(oldest);
            }
            return built;
          }
          return new Map();
        })().finally(() => {
          this.bandOiPromises.delete(cacheKey);
        });
        this.bandOiPromises.set(cacheKey, loadPromise);
      }
      baseMap = await this.bandOiPromises.get(cacheKey);
    }

    if (!baseMap || baseMap.size === 0) return out;

    const closeHm = isMcxSymbol(upperSym) ? '23:30' : '15:30';
    // Clone, attach depth quotes & anchor fresh live 5m OI bar identically to Kite MCP
    for (const s of bandSlice) {
      const rec = baseMap.get(s.strike);
      if (!rec || (!rec.ceAllBars?.length && !rec.peAllBars?.length)) continue;
      const ceNode = s.node?.ce || {};
      const peNode = s.node?.pe || {};
      const ceLive = Number(ceNode.oi || 0);
      const peLive = Number(peNode.oi || 0);
      const cloned = {
        ...rec,
        ceBars: rec.ceBars.map((b) => ({ ...b })),
        peBars: rec.peBars.map((b) => ({ ...b })),
        ceAllBars: rec.ceAllBars.map((b) => ({ ...b })),
        peAllBars: rec.peAllBars.map((b) => ({ ...b })),
        ceLiveOI: ceLive,
        peLiveOI: peLive,
        ceQuote: {
          buy_quantity: Number(ceNode.top_bid_quantity || 0),
          sell_quantity: Number(ceNode.top_ask_quantity || 0),
        },
        peQuote: {
          buy_quantity: Number(peNode.top_bid_quantity || 0),
          sell_quantity: Number(peNode.top_ask_quantity || 0),
        },
      };
      anchorLiveOiBar(cloned, 'CE', ceLive, Number(ceNode.last_price || 0), Number(ceNode.previous_close_price || 0), closeHm);
      anchorLiveOiBar(cloned, 'PE', peLive, Number(peNode.last_price || 0), Number(peNode.previous_close_price || 0), closeHm);
      out.set(s.strike, cloned);
    }
    return out;
  }

  /**
   * Returns all active (non-expired, post-close rolled over) Futures contracts for any NSE/BSE/MCX symbol.
   */
  async getActiveFuturesContracts(symbol, now = new Date()) {
    const upperSym = String(symbol || 'NIFTY').toUpperCase().trim();
    const { futuresMap } = await this.ensureScripMaster();
    const all = futuresMap.get(upperSym) || [];
    const { todayIso, minutes } = getIstNowParts(now);
    const active = all.filter((c) => {
      const closeMins = c.seg === 'MCX_COMM' ? 23 * 60 + 30 : 15 * 60 + 30;
      return c.expiryIso > todayIso || (c.expiryIso === todayIso && minutes < closeMins);
    });
    return active.length ? active : all.slice(-1);
  }

  async resolveSecurity(symbol) {
    const upperSym = String(symbol || 'NIFTY').toUpperCase().trim();
    if (DHAN_SECURITY_MAP[upperSym]) {
      const idx = DHAN_SECURITY_MAP[upperSym];
      return { scrip: idx.scrip, chartSeg: idx.seg, ocSeg: idx.seg, instrument: 'INDEX' };
    }
    if (isMcxSymbol(upperSym)) {
      const envKey = MCX_DHAN_SCRIP_ENV[upperSym];
      const envScrip = envKey && Number(process.env[envKey]) > 0 ? Number(process.env[envKey]) : 0;
      if (envScrip > 0) {
        return { scrip: envScrip, chartSeg: 'MCX_COMM', ocSeg: 'MCX_COMM', instrument: 'FUTCOM' };
      }
      const mcxContracts = await this.getActiveFuturesContracts(upperSym);
      if (mcxContracts.length) {
        return {
          scrip: mcxContracts[0].scrip,
          chartSeg: 'MCX_COMM',
          ocSeg: 'MCX_COMM',
          instrument: 'FUTCOM',
          contract: mcxContracts[0],
        };
      }
      return null;
    }
    const { equityMap } = await this.ensureScripMaster();
    const eqId = equityMap.get(upperSym);
    if (eqId) {
      // DhanHQ v2 /v2/optionchain requires UnderlyingSeg = 'NSE_EQ' (the underlying's segment) for stock options!
      return { scrip: eqId, chartSeg: 'NSE_EQ', ocSeg: 'NSE_EQ', instrument: 'EQUITY' };
    }
    return null;
  }

  async getBatchEquityQuotes(symbols, officialPrevCloseMap = null) {
    if (!this.isConfigured()) throw new Error('Dhan Data API is not configured.');
    const { equityMap } = await this.ensureScripMaster();
    const idToSym = new Map();
    const ids = [];
    for (const rawSym of symbols || []) {
      const clean = String(rawSym || '').replace(/^NSE:/i, '').toUpperCase().trim();
      const id = equityMap.get(clean);
      if (id && !idToSym.has(id)) {
        idToSym.set(id, clean);
        ids.push(id);
      }
    }
    if (!ids.length) return {};

    const quotesOut = {};
    // DhanHQ v2 /v2/marketfeed/quote accepts up to 1000 instruments per batch, max 1 req/sec globally
    for (let i = 0; i < ids.length; i += 500) {
      const chunk = ids.slice(i, i + 500);
      const json = await this.throttleCall('quote', 1100, async () => {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 12_000);
        try {
          const res = await fetch(`${DHAN_BASE}/marketfeed/quote`, {
            method: 'POST',
            headers: this.getHeaders(),
            body: JSON.stringify({ NSE_EQ: chunk }),
            signal: ctrl.signal,
          });
          if (!res.ok) {
            const b = await res.json().catch(() => ({}));
            throw new Error(this.diagnoseError(res.status, b, 'DhanHQ marketfeed'));
          }
          return await res.json();
        } finally {
          clearTimeout(timer);
        }
      });
      const segData = json?.data?.NSE_EQ || {};
      for (const [idStr, q] of Object.entries(segData)) {
        const sym = idToSym.get(Number(idStr));
        if (!sym || !q) continue;
        const lastPrice = Number(q.last_price || 0);
        const netChg = Number(q.net_change);
        const rawClose = Number(q.ohlc?.close || 0);
        // Priority:
        //  1. Live market hours: exact prevClose = lastPrice - net_change (when net_change != 0)
        //  2. Distinct ohlc.close (when ohlc.close != lastPrice)
        //  3. After 15:30 IST Dhan resets net_change=0 & ohlc.close=last_price -> use official NSE bhavcopy PREV_CLOSE
        //     (NEVER use ohlc.open as prevClose — open-to-close differs wildly from prev-close-to-close on gap days!)
        let prevClose = rawClose;
        if (Number.isFinite(netChg) && netChg !== 0 && lastPrice > 0) {
          prevClose = Number((lastPrice - netChg).toFixed(2));
        } else if (lastPrice > 0 && Math.abs(lastPrice - rawClose) < 1e-6) {
          const officialPrev = officialPrevCloseMap?.get?.(sym);
          if (Number.isFinite(officialPrev) && officialPrev > 0) {
            prevClose = officialPrev;
          }
        }
        quotesOut[`NSE:${sym}`] = {
          last_price: lastPrice,
          volume: Number(q.volume || 0),
          ohlc: {
            open: Number(q.ohlc?.open || 0),
            high: Number(q.ohlc?.high || 0),
            low: Number(q.ohlc?.low || 0),
            close: prevClose,
          },
        };
      }
    }
    return quotesOut;
  }

  async getOptionChain(symbol = 'NIFTY', expiry) {
    if (!this.isConfigured()) {
      throw new Error('Dhan Data API is not configured.');
    }

    const upperSym = symbol.toUpperCase().trim();
    if (isMcxSymbol(upperSym) && MCX_SPECS[upperSym] && !MCX_SPECS[upperSym].hasOptions) {
      return { symbol: upperSym, expiry: '', futuresOnly: true, raw: null };
    }

    const resolved = await this.resolveSecurity(upperSym);
    if (!resolved) {
      throw new Error(`No active Dhan security ID found for ${upperSym}.`);
    }
    const mapping = { scrip: resolved.scrip, seg: resolved.ocSeg };

    let targetExpiry = expiry;
    if (!targetExpiry) {
      const expKey = `${upperSym}:${mapping.scrip}:${mapping.seg}`;
      const { todayIso, minutes } = getIstNowParts();
      const closeMins = mapping.seg === 'MCX_COMM' ? 23 * 60 + 30 : 15 * 60 + 30;
      const expCached = this.expiryCache.get(expKey);
      if (
        expCached &&
        Date.now() - expCached.ts < EXPIRY_CACHE_TTL_MS &&
        expCached.istDate === todayIso &&
        expCached.wasClosed === (minutes >= closeMins)
      ) {
        targetExpiry = expCached.expiry;
      } else {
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
          if (!expRes.ok) {
            const b = await expRes.json().catch(() => ({}));
            throw new Error(this.diagnoseError(expRes.status, b, 'DhanHQ expiry list'));
          }
          const expJson = await expRes.json();
          targetExpiry = pickActiveDhanExpiry(expJson?.data, mapping.seg);
          if (targetExpiry) {
            this.expiryCache.set(expKey, {
              ts: Date.now(),
              istDate: todayIso,
              wasClosed: minutes >= closeMins,
              expiry: targetExpiry,
            });
          }
        } finally {
          clearTimeout(expTimer);
        }
      }
    }

    if (!targetExpiry) {
      throw new Error(`Could not resolve active expiry from DhanHQ for ${upperSym}.`);
    }

    // Respect DhanHQ's account-wide 1 req / 3s optionchain rate limit via global serialized gate
    const ocKey = `${upperSym}:${targetExpiry}`;
    const ocCached = this.optionChainCache.get(ocKey);
    if (ocCached && Date.now() - ocCached.ts < OC_MIN_INTERVAL_MS) {
      return ocCached.result;
    }

    const res = await this.throttleCall('oc', OC_MIN_INTERVAL_MS, async () => {
      const ocCtrl = new AbortController();
      const ocTimer = setTimeout(() => ocCtrl.abort(), 10_000);
      try {
        return await fetch(`${DHAN_BASE}/optionchain`, {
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
    });

    if (!res.ok) {
      const b = await res.json().catch(() => ({}));
      // On 429 rate-limit, return last good cached snapshot if < 30s old so UI stays smooth
      if (res.status === 429 && ocCached && Date.now() - ocCached.ts < 30_000) {
        return ocCached.result;
      }
      throw new Error(this.diagnoseError(res.status, b, 'DhanHQ option chain'));
    }

    const json = await res.json();
    const result = {
      symbol: upperSym,
      expiry: targetExpiry,
      raw: json,
    };
    this.optionChainCache.set(ocKey, { ts: Date.now(), result });
    if (this.optionChainCache.size > 40) {
      const oldest = this.optionChainCache.keys().next().value;
      if (oldest !== undefined) this.optionChainCache.delete(oldest);
    }
    return result;
  }

  /**
   * Fetches real exchange intraday OHLCV(+OI) candles directly from DhanHQ v2 (`POST /v2/charts/intraday`).
   */
  async fetchIntradayCandlesBySpec(mapping, symbol, tf = '5m', includeOi = false) {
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
    const closeTime = mapping.seg === 'MCX_COMM' ? '23:35:00' : '15:35:00';

    const doIntradayFetch = async () =>
      this.throttleCall('intraday', 230, async () => {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 10_000);
        try {
          return await fetch(`${DHAN_BASE}/charts/intraday`, {
            method: 'POST',
            headers: this.getHeaders(),
            body: JSON.stringify({
              securityId: String(mapping.scrip),
              exchangeSegment: mapping.seg,
              instrument: mapping.instrument,
              interval: cfg.interval,
              oi: Boolean(includeOi),
              fromDate: `${toIstYmd(from)} 09:00:00`,
              toDate: `${toIstYmd(now)} ${closeTime}`,
            }),
            signal: controller.signal,
          });
        } finally {
          clearTimeout(timer);
        }
      });

    let res = await doIntradayFetch();
    if (res.status === 429) {
      await new Promise((r) => setTimeout(r, 900));
      res = await doIntradayFetch();
    }

    if (!res.ok) {
      const b = await res.json().catch(() => ({}));
      throw new Error(this.diagnoseError(res.status, b, 'DhanHQ intraday chart'));
    }

    const json = await res.json();
    const d = json?.data || json || {};
    const times = d.timestamp || d.start_Time || [];
    const opens = d.open || [];
    const highs = d.high || [];
    const lows = d.low || [];
    const closes = d.close || [];
    const volumes = d.volume || [];
    const ois = d.open_interest || d.oi || [];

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
        oi: Math.max(0, Number(ois[i] || 0)),
      });
    }

    raw.sort((a, b) => a.time - b.time);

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
          oi: chunk[chunk.length - 1].oi,
        });
      }
      candles = grouped;
    }

    if (!candles.length) {
      throw new Error(`DhanHQ returned no intraday candles for ${symbol}.`);
    }

    const latestIstDate = new Date(candles[candles.length - 1].time * 1000).toLocaleDateString('en-CA', {
      timeZone: 'Asia/Kolkata',
    });
    const prevDayBars = candles.filter(
      (c) => new Date(c.time * 1000).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }) < latestIstDate
    );
    const spot = candles[candles.length - 1].close;
    const prevClose = prevDayBars.length ? prevDayBars[prevDayBars.length - 1].close : candles[0].open;

    return {
      ok: true,
      source: 'dhan-data-api',
      symbol,
      ticker: symbol,
      tf,
      spot,
      prevClose,
      currency: 'INR',
      exchangeName: mapping.seg === 'MCX_COMM' ? 'MCX' : symbol === 'SENSEX' ? 'BSE' : 'NSE',
      candles: candles.slice(-140),
      fullCandles: candles,
      fetchedAt: new Date().toISOString(),
    };
  }

  async getIntradayChart(symbol = 'NIFTY', tf = '5m') {
    if (!this.isConfigured()) {
      throw new Error('Dhan Data API is not configured.');
    }
    const upperSym = String(symbol || 'NIFTY').toUpperCase().trim();
    const resolved = await this.resolveSecurity(upperSym);
    if (!resolved) {
      throw new Error(`No active Dhan intraday securityId found for ${upperSym}.`);
    }
    const res = await this.fetchIntradayCandlesBySpec(
      { scrip: resolved.scrip, seg: resolved.chartSeg, instrument: resolved.instrument },
      upperSym,
      tf,
      false
    );
    delete res.fullCandles;
    return res;
  }

  /**
   * Full live Futures & Order Flow (5-level DOM, VWAP, Basis, CVD, Expiry Selector) via DhanHQ v2!
   */
  async getFuturesOrderFlow(symbol = 'NIFTY', tf = '5m', lotSizeOverride = 0, requestedContractId = '') {
    if (!this.isConfigured()) {
      throw new Error('Dhan Data API is not configured.');
    }
    const upperSym = String(symbol || 'NIFTY').toUpperCase().trim();
    const contracts = await this.getActiveFuturesContracts(upperSym);
    if (!contracts.length) {
      throw new Error(`No active DhanHQ Futures contracts found for ${upperSym}.`);
    }

    // Batch-fetch live quotes (with 5-level depth + OI + VWAP) for all active monthly futures + underlying spot
    const futSeg = contracts[0].seg;
    const spotResolved = isMcxSymbol(upperSym) ? null : await this.resolveSecurity(upperSym);
    const quoteBody = { [futSeg]: contracts.map((c) => c.scrip) };
    if (spotResolved && spotResolved.chartSeg !== futSeg) {
      quoteBody[spotResolved.chartSeg] = [spotResolved.scrip];
    }

    const qJson = await this.throttleCall('quote', 1100, async () => {
      const qCtrl = new AbortController();
      const qTimer = setTimeout(() => qCtrl.abort(), 10_000);
      try {
        const qRes = await fetch(`${DHAN_BASE}/marketfeed/quote`, {
          method: 'POST',
          headers: this.getHeaders(),
          body: JSON.stringify(quoteBody),
          signal: qCtrl.signal,
        });
        if (!qRes.ok) {
          const b = await qRes.json().catch(() => ({}));
          throw new Error(this.diagnoseError(qRes.status, b, 'DhanHQ futures quote'));
        }
        return await qRes.json();
      } finally {
        clearTimeout(qTimer);
      }
    });

    const futQuotes = qJson?.data?.[futSeg] || {};
    const spotQuote = spotResolved ? qJson?.data?.[spotResolved.chartSeg]?.[String(spotResolved.scrip)] : null;
    const spotPrice = Number(spotQuote?.last_price || 0);

    const availableContracts = contracts.map((c, idx) => {
      const q = futQuotes[String(c.scrip)] || {};
      return {
        id: c.id,
        code: c.code,
        label: c.label,
        shortLabel: c.shortLabel,
        expiryIso: c.expiryIso,
        tier: idx === 0 ? 'NEAR' : idx === 1 ? 'NEXT' : 'FAR',
        oi: Math.round(Number(q.oi || 0)),
        volume: Math.round(Number(q.volume || 0)),
        lastPrice: Number(Number(q.last_price || 0).toFixed(2)),
        _meta: c,
        _quote: q,
      };
    });

    const reqId = String(requestedContractId || '').trim().toUpperCase();
    const chosenEntry =
      (reqId && availableContracts.find((c) => c.id.toUpperCase() === reqId)) ||
      availableContracts.reduce(
        (best, cur) => (!best || cur.oi * 2 + cur.volume > best.oi * 2 + best.volume ? cur : best),
        null
      ) ||
      availableContracts[0];

    const chosenMeta = chosenEntry._meta;
    const chosenQuote = chosenEntry._quote || {};
    const histRes = await this.fetchIntradayCandlesBySpec(
      { scrip: chosenMeta.scrip, seg: chosenMeta.seg, instrument: chosenMeta.instrument },
      upperSym,
      tf,
      true
    ).catch(() => ({ fullCandles: [] }));

    const futLtp = Number(chosenQuote?.last_price || 0);
    const futNetChg = Number(chosenQuote?.net_change);
    const futRawClose = Number(chosenQuote?.ohlc?.close || 0);
    let futPrevClose = futRawClose;
    if (Number.isFinite(futNetChg) && futNetChg !== 0 && futLtp > 0) {
      futPrevClose = Number((futLtp - futNetChg).toFixed(2));
    } else if (futLtp > 0 && Math.abs(futLtp - futRawClose) < 1e-6 && histRes?.prevClose > 0) {
      futPrevClose = histRes.prevClose;
    }

    return analyzeFuturesOrderFlow({
      symbol: upperSym,
      contractId: chosenMeta.id,
      contractLabel: chosenMeta.shortLabel,
      expiryIso: chosenMeta.expiryIso,
      availableContracts: availableContracts.map(({ _meta, _quote, ...pub }) => pub),
      lotSize: Number(lotSizeOverride) > 0 ? Number(lotSizeOverride) : chosenMeta.lotSize,
      quote: chosenQuote,
      prevCloseOverride: futPrevClose,
      spotPrice,
      candles: histRes.fullCandles || [],
    });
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
