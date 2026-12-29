/**
 * NSE India Live Client with bounded caching, session cookie handling,
 * and single automatic retry after 401/403 cookie refresh.
 */

const BASE_URL = 'https://www.nseindia.com';
const MAX_CACHE_ENTRIES = 80;
const DEFAULT_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  Accept: 'application/json, text/plain, */*',
  'Accept-Language': 'en-US,en;q=0.9',
  Referer: 'https://www.nseindia.com/option-chain',
};

const INDEX_SYMBOLS = new Set([
  'NIFTY',
  'BANKNIFTY',
  'FINNIFTY',
  'MIDCPNIFTY',
  'NIFTYNXT50',
]);

export class NseClient {
  constructor() {
    this.cookie = '';
    this.cookieTs = 0;
    this.cache = new Map();
  }

  pruneCache() {
    const now = Date.now();
    for (const [k, v] of this.cache) {
      if (now - v.ts > 60_000) this.cache.delete(k);
    }
    while (this.cache.size > MAX_CACHE_ENTRIES) {
      const firstKey = this.cache.keys().next().value;
      if (firstKey === undefined) break;
      this.cache.delete(firstKey);
    }
  }

  async ensureSession(force = false) {
    const now = Date.now();
    if (!force && this.cookie && now - this.cookieTs < 4 * 60 * 1000) {
      return this.cookie;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 9000);
    try {
      const res = await fetch(`${BASE_URL}/option-chain`, {
        method: 'GET',
        headers: {
          'User-Agent': DEFAULT_HEADERS['User-Agent'],
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': DEFAULT_HEADERS['Accept-Language'],
        },
        signal: controller.signal,
      });

      const rawSetCookie =
        typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];

      const pairs = rawSetCookie
        .map((c) => c.split(';')[0]?.trim())
        .filter((c) => c && c.includes('='));

      if (pairs.length > 0) {
        this.cookie = pairs.join('; ');
        this.cookieTs = now;
      }
      return this.cookie;
    } finally {
      clearTimeout(timer);
    }
  }

  async fetchJson(path, cacheKey, ttlMs = 4000, retried = false) {
    const now = Date.now();
    const cached = this.cache.get(cacheKey);
    if (cached && now - cached.ts < ttlMs) {
      return { data: cached.data, cached: true };
    }

    await this.ensureSession();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10000);
    try {
      const res = await fetch(`${BASE_URL}${path}`, {
        headers: {
          ...DEFAULT_HEADERS,
          ...(this.cookie ? { Cookie: this.cookie } : {}),
        },
        signal: controller.signal,
      });

      if ((res.status === 401 || res.status === 403) && !retried) {
        await this.ensureSession(true);
        return this.fetchJson(path, cacheKey, ttlMs, true);
      }

      if (!res.ok) {
        throw new Error(`NSE returned HTTP ${res.status}`);
      }

      const data = await res.json();
      this.cache.set(cacheKey, { data, ts: now });
      this.pruneCache();
      return { data, cached: false };
    } finally {
      clearTimeout(timer);
    }
  }

  async getOptionChain(symbol = 'NIFTY') {
    const clean = symbol.toUpperCase().trim();
    const isIndex = INDEX_SYMBOLS.has(clean);
    const path = isIndex
      ? `/api/option-chain-indices?symbol=${encodeURIComponent(clean)}`
      : `/api/option-chain-equities?symbol=${encodeURIComponent(clean)}`;

    return this.fetchJson(path, `oc:${clean}`, 4000);
  }

  async getAllIndices() {
    return this.fetchJson('/api/allIndices', 'allIndices', 5000);
  }

  async getQuote(symbol = 'RELIANCE') {
    const clean = symbol.toUpperCase().trim();
    return this.fetchJson(
      `/api/quote-equity?symbol=${encodeURIComponent(clean)}`,
      `quote:${clean}`,
      5000
    );
  }

  getStatus() {
    return {
      source: 'nse-india-mcp',
      hasCookie: Boolean(this.cookie),
      cacheEntries: this.cache.size,
      lastSessionRefresh: this.cookieTs ? new Date(this.cookieTs).toISOString() : null,
    };
  }
}

export const nseClient = new NseClient();
