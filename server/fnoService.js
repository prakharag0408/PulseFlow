/**
 * Live NSE F&O Stock Catalog & Ban-List service using official NSE archive CSVs:
 *   - All F&O symbols + real lot sizes: fo_mktlots.csv
 *   - Daily F&O ban list:              fo_secban.csv
 */

const BAN_URL = 'https://nsearchives.nseindia.com/content/fo/fo_secban.csv';
const LOTS_URL = 'https://nsearchives.nseindia.com/content/fo/fo_mktlots.csv';
const CACHE_TTL_MS = 10 * 60 * 1000;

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

let cache = { ts: 0, payload: null };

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
    ok: items.length > 0 || ban.symbols.length >= 0,
    tradeDate: ban.tradeDate,
    banned: ban.symbols,
    totalCount: items.length,
    items,
    fetchedAt: new Date().toISOString(),
  };

  if (items.length > 0) cache = { ts: Date.now(), payload };
  return payload;
}
