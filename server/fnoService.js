/**
 * Live NSE F&O Stock Catalog, Ban-List & Top Movers service:
 *   - All F&O symbols + real lot sizes: fo_mktlots.csv (auto-refreshes every 5 min)
 *   - Daily F&O ban list:              fo_secban.csv   (auto-refreshes every 5 min)
 *   - Live Top Bullish / Bearish:      single batch Kite MCP quote call (<= 500 symbols)
 */

const BAN_URL = 'https://nsearchives.nseindia.com/content/fo/fo_secban.csv';
const LOTS_URL = 'https://nsearchives.nseindia.com/content/fo/fo_mktlots.csv';
const BHAV_URL_PREFIX = 'https://nsearchives.nseindia.com/products/content/sec_bhavdata_full_';
const CACHE_TTL_MS = 5 * 60 * 1000;
const MOVERS_TTL_MS = 45 * 1000;
const BHAV_TTL_MS = 6 * 60 * 60 * 1000;

export function parseBhavcopyPrevCloseCsv(csvText) {
  const map = new Map();
  for (const rawLine of String(csvText || '').split(/\r?\n/)) {
    if (!rawLine) continue;
    const cols = rawLine.split(',').map((c) => c.trim());
    if (cols.length < 4 || cols[1] !== 'EQ') continue;
    const sym = cols[0].toUpperCase();
    const prev = Number(cols[3]);
    if (sym && sym !== 'SYMBOL' && Number.isFinite(prev) && prev > 0) {
      map.set(sym, prev);
    }
  }
  return map;
}

export function parseBanCsv(csvText) {
  const lines = String(csvText || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  let tradeDate = '';
  const symbols = [];
  for (const line of lines) {
    const dateMatch = line.match(/For Trade Date\s+([^:]+)/i);
    if (dateMatch) {
      tradeDate = dateMatch[1].trim();
      continue;
    }
    const parts = line.split(',').map((p) => p.trim());
    const sym = parts.length >= 2 ? parts[1] : '';
    if (sym && /^[A-Z0-9&-]{1,20}$/.test(sym) && sym.toUpperCase() !== 'SYMBOL') {
      symbols.push(sym.toUpperCase());
    }
  }
  return { tradeDate, symbols: [...new Set(symbols)] };
}

export function parseLotsCsv(csvText) {
  const lines = String(csvText || '').split(/\r?\n/);
  const items = [];
  const seen = new Set();
  let inStocks = false;

  for (const rawLine of lines) {
    if (!rawLine.trim()) continue;
    const cols = rawLine.split(',').map((c) => c.trim());
    if (cols[0].toLowerCase().includes('individual securities')) {
      inStocks = true;
      continue;
    }
    const sym = (cols[1] || '').toUpperCase();
    if (!sym || sym === 'SYMBOL' || !/^[A-Z0-9&-]{1,20}$/.test(sym) || seen.has(sym)) {
      continue;
    }
    const lotRaw = cols.slice(2).find((c) => /^\d+$/.test(c));
    const lotSize = lotRaw ? Number(lotRaw) : 1;
    seen.add(sym);
    items.push({
      symbol: sym,
      displayName: cols[0] || sym,
      exchange: 'NSE',
      category: inStocks ? 'STOCK' : 'INDEX',
      lotSize,
    });
  }
  return items;
}

export function rankFnoMovers(quotesMap) {
  const rows = [];
  for (const [id, q] of Object.entries(quotesMap || {})) {
    const symbol = id.includes(':') ? id.split(':')[1] : id;
    const ltp = Number(q?.last_price || 0);
    const prev = Number(q?.ohlc?.close || 0);
    const vol = Number(q?.volume || 0);
    if (!(ltp > 0) || !(prev > 0)) continue;
    const changePct = Number((((ltp - prev) / prev) * 100).toFixed(2));
    rows.push({ symbol, changePct, vol });
  }

  // Only rank actively traded stocks (vol > 0) so illiquid/stale zero-volume prints never pollute movers
  const activeRows = rows.filter((r) => r.vol > 0);
  const rankPool = activeRows.length ? activeRows : rows;
  const maxAbs = Math.max(1, ...rankPool.map((r) => Math.abs(r.changePct)));
  const toMover = (r, direction) => ({
    symbol: r.symbol,
    changePct: r.changePct,
    durationMin: 0,
    score: Math.max(10, Math.min(100, Math.round((Math.abs(r.changePct) / maxAbs) * 100))),
    direction,
  });

  const sortedDesc = [...rankPool].sort((a, b) => b.changePct - a.changePct);
  const sortedAsc = [...rankPool].sort((a, b) => a.changePct - b.changePct);

  return {
    bullish: sortedDesc.filter((r) => r.changePct > 0).slice(0, 5).map((r) => toMover(r, 'BULLISH')),
    bearish: sortedAsc.filter((r) => r.changePct < 0).slice(0, 5).map((r) => toMover(r, 'BEARISH')),
    liquidCount: activeRows.length,
    totalFO: rows.length,
  };
}

let cache = { ts: 0, payload: null };
const moversCacheBySource = new Map();
let bhavCache = { ts: 0, istDate: '', map: new Map() };

function fmtIstDdMmYyyy(ms) {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Kolkata',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    })
      .formatToParts(new Date(ms))
      .map((x) => [x.type, x.value])
  );
  return { istDate: `${p.year}-${p.month}-${p.day}`, ddmmyyyy: `${p.day}${p.month}${p.year}` };
}

/**
 * Fetches official NSE EQ PREV_CLOSE map from nsearchives sec_bhavdata_full CSV (cached 6h per IST day).
 * Used ONLY when DhanHQ resets ohlc.close = last_price & net_change = 0 after 15:30 IST.
 */
export async function getNsePrevCloseMap() {
  const { istDate } = fmtIstDdMmYyyy(Date.now());
  if (bhavCache.map.size > 0 && bhavCache.istDate === istDate && Date.now() - bhavCache.ts < BHAV_TTL_MS) {
    return bhavCache.map;
  }
  for (let back = 0; back < 5; back++) {
    const { ddmmyyyy } = fmtIstDdMmYyyy(Date.now() - back * 86400_000);
    try {
      const text = await fetchText(`${BHAV_URL_PREFIX}${ddmmyyyy}.csv`);
      const parsed = parseBhavcopyPrevCloseCsv(text);
      if (parsed.size > 100) {
        bhavCache = { ts: Date.now(), istDate, map: parsed };
        return parsed;
      }
    } catch {
      // try previous trading day (weekend/holiday)
    }
  }
  return bhavCache.map;
}

async function fetchText(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' },
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.text();
  } finally {
    clearTimeout(timer);
  }
}

export async function getFnoCatalog() {
  if (cache.payload && Date.now() - cache.ts < CACHE_TTL_MS) {
    return cache.payload;
  }

  const [lotsRes, banRes] = await Promise.allSettled([fetchText(LOTS_URL), fetchText(BAN_URL)]);
  const items = lotsRes.status === 'fulfilled' ? parseLotsCsv(lotsRes.value) : cache.payload?.items || [];
  const ban =
    banRes.status === 'fulfilled'
      ? parseBanCsv(banRes.value)
      : { tradeDate: cache.payload?.tradeDate || '', symbols: cache.payload?.banned || [] };

  const payload = {
    ok: items.length > 0,
    tradeDate: ban.tradeDate,
    banned: ban.symbols,
    totalCount: items.length,
    items,
    fetchedAt: new Date().toISOString(),
  };

  if (items.length > 0) cache = { ts: Date.now(), payload };
  return payload;
}

export async function getFnoMovers(kiteClient, source = 'kite', dhanClient = null) {
  const src = ['kite', 'dhan', 'nse-mcp'].includes(source) ? source : 'kite';
  const cached = moversCacheBySource.get(src);
  if (cached && Date.now() - cached.ts < MOVERS_TTL_MS) {
    return cached.payload;
  }

  const emptyPayload = {
    ok: true,
    source: src,
    bullish: [],
    bearish: [],
    liquidCount: 0,
    totalFO: 0,
    fetchedAt: new Date().toISOString(),
  };

  if (src === 'nse-mcp') {
    return emptyPayload;
  }

  const catalog = await getFnoCatalog();
  const stocks = catalog.items.filter((x) => x.category === 'STOCK').map((x) => `NSE:${x.symbol}`).slice(0, 400);
  if (!stocks.length) throw new Error('F&O stock list unavailable.');

  let quotesMap = null;
  if (src === 'dhan') {
    if (!dhanClient?.isConfigured?.()) return emptyPayload;
    const prevCloseMap = await getNsePrevCloseMap().catch(() => new Map());
    quotesMap = await dhanClient.getBatchEquityQuotes(stocks, prevCloseMap);
  } else {
    // Never trigger an unrequested Kite OAuth browser popup when user is signed out
    if (!kiteClient?.ready) return cached?.payload || emptyPayload;
    const qRes = await kiteClient.callTool('market', { mode: 'quote', instruments: stocks }, 20000);
    quotesMap = qRes?.data || {};
  }

  const ranked = rankFnoMovers(quotesMap || {});
  const payload = { ok: true, source: src, ...ranked, totalFO: stocks.length, fetchedAt: new Date().toISOString() };
  moversCacheBySource.set(src, { ts: Date.now(), payload });
  return payload;
}
