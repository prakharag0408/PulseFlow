/**
 * Real Live MCX Commodities Service (INR — zero USD conversion, zero fake prices).
 * Works on ANY MCP client implementing `callTool('market', ...)` (Zerodha Kite MCP,
 * or any connected broker MCP exposing compatible market tools).
 *
 * Resolves the active front-month liquid MCX Future in one batch quote call
 * and builds a real live MCX Option Chain directly from MCX strike quotes.
 */

import { computeMaxPain, estimateDaysToExpiry } from './quant.js';
import {
  analyzeMarketFlow,
  enrichChainWithGreeksAndTheta,
  recordRollingBandPoint,
} from './oiAnalytics.js';

export const MCX_SPECS = {
  CRUDEOIL: { name: 'CRUDE OIL', step: 50, lotSize: 100, hasOptions: true, tv: 'MCX:CRUDEOIL1!' },
  CRUDEOILM: { name: 'CRUDE OIL MINI', step: 50, lotSize: 10, hasOptions: true, tv: 'MCX:CRUDEOILM1!' },
  GOLD: { name: 'GOLD', step: 500, lotSize: 100, hasOptions: true, tv: 'MCX:GOLD1!' },
  GOLDM: { name: 'GOLD MINI', step: 500, lotSize: 10, hasOptions: true, tv: 'MCX:GOLDM1!' },
  SILVER: { name: 'SILVER', step: 1000, lotSize: 30, hasOptions: true, tv: 'MCX:SILVER1!' },
  SILVERM: { name: 'SILVER MINI', step: 1000, lotSize: 5, hasOptions: true, tv: 'MCX:SILVERM1!' },
  NATURALGAS: { name: 'NATURAL GAS', step: 5, lotSize: 1250, hasOptions: true, tv: 'MCX:NATURALGAS1!' },
  NATGASMINI: { name: 'NATURAL GAS MINI', step: 5, lotSize: 250, hasOptions: true, tv: 'MCX:NATGASMINI1!' },
  COPPER: { name: 'COPPER', step: 10, lotSize: 2500, hasOptions: false, tv: 'MCX:COPPER1!' },
  ZINC: { name: 'ZINC', step: 2.5, lotSize: 5000, hasOptions: false, tv: 'MCX:ZINC1!' },
};

const MONTHS_UPPER = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];

export function isMcxSymbol(symbol) {
  return Boolean(MCX_SPECS[String(symbol || '').toUpperCase().trim()]);
}

function getCandidateMonthCodes(now = new Date(), count = 4) {
  const ist = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
  }).formatToParts(now);
  const year = Number(ist.find((p) => p.type === 'year')?.value || now.getFullYear());
  const monthIdx0 = Number(ist.find((p) => p.type === 'month')?.value || now.getMonth() + 1) - 1;
  const out = [];
  for (let i = 0; i < count; i++) {
    const d = new Date(year, monthIdx0 + i, 1);
    const yy = String(d.getFullYear()).slice(-2);
    const mon = MONTHS_UPPER[d.getMonth()];
    // Use end-of-month date so DTE is never erroneously negative late in the month
    const lastDay = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
    out.push({
      code: `${yy}${mon}`,
      label: `${mon} ${d.getFullYear()}`,
      isoApprox: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`,
    });
  }
  return out;
}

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

const frontContractCache = new Map();
// Real session-open OI baseline per MCX strike (avoids broken high/low midpoint sign flipping!)
const mcxSessionBaseOi = new Map();

function getMcxBaselineChgOI(key, liveOI, istDate) {
  if (!(liveOI > 0)) return 0;
  const prev = mcxSessionBaseOi.get(key);
  if (!prev || prev.date !== istDate) {
    mcxSessionBaseOi.set(key, { date: istDate, baseOI: liveOI });
    if (mcxSessionBaseOi.size > 1200) {
      const oldest = mcxSessionBaseOi.keys().next().value;
      if (oldest !== undefined) mcxSessionBaseOi.delete(oldest);
    }
    return 0;
  }
  return liveOI - prev.baseOI;
}

export async function resolveMcxFrontContract(symbol, callMarket) {
  const sym = String(symbol || '').toUpperCase().trim();
  const cached = frontContractCache.get(sym);
  if (cached && Date.now() - cached.ts < 5 * 60 * 1000) return cached;

  const months = getCandidateMonthCodes(new Date(), 4);
  const candidates = months.map((m) => ({ ...m, id: `MCX:${sym}${m.code}FUT` }));

  const qRes = await callMarket('quote', { instruments: candidates.map((c) => c.id) });
  const quotes = qRes?.data || {};

  // Pick the active front-month contract with the highest real OI (breaking ties by volume, then earliest expiry)
  let best = null;
  let bestScore = -1;
  for (const cand of candidates) {
    const q = quotes[cand.id];
    if (!q || !(Number(q.last_price) > 0)) continue;
    const oi = Number(q.oi || 0);
    const vol = Number(q.volume || 0);
    const score = oi * 2 + vol;
    if (score > bestScore) {
      bestScore = score;
      best = {
        ...cand,
        quote: q,
        token: q.instrument_token || null,
        spot: Number(q.last_price),
        prevClose: Number(q.ohlc?.close || q.last_price),
      };
    }
  }
  if (!best) {
    throw new Error(`No live MCX futures contract found for ${sym}.`);
  }

  const entry = { ts: Date.now(), data: best };
  frontContractCache.set(sym, entry);
  return entry;
}

export async function fetchMcxChart(symbol, tf, callMarket) {
  const sym = String(symbol || '').toUpperCase().trim();
  const frontEntry = await resolveMcxFrontContract(sym, callMarket);
  const front = frontEntry.data;

  // Reuse freshly fetched front-month quote (< 5s old); otherwise refresh live LTP
  let q = front.quote;
  if (Date.now() - frontEntry.ts >= 5000) {
    const liveQRes = await callMarket('quote', { instruments: [front.id] });
    q = liveQRes?.data?.[front.id] || front.quote;
  }
  const spot = Number(q?.last_price || front.spot);
  const prevClose = Number(q?.ohlc?.close || front.prevClose || spot);

  let candles = [];
  if (front.token || q?.instrument_token) {
    const { interval, days } = mapTf(tf);
    const toDate = fmtISTDate(new Date());
    const fromDate = fmtISTDate(new Date(Date.now() - days * 24 * 60 * 60 * 1000));
    const histRes = await callMarket('historical', {
      instrument_token: q?.instrument_token || front.token,
      interval,
      from_date: fromDate,
      to_date: toDate,
      oi: true,
    });
    const raw = histRes?.data?.candles || histRes?.data || [];
    if (Array.isArray(raw)) {
      candles = raw.slice(-140).map((row) => {
        const t = Array.isArray(row) ? row[0] : row.date;
        return {
          time: Math.floor(new Date(t).getTime() / 1000),
          open: Number(Array.isArray(row) ? row[1] : row.open),
          high: Number(Array.isArray(row) ? row[2] : row.high),
          low: Number(Array.isArray(row) ? row[3] : row.low),
          close: Number(Array.isArray(row) ? row[4] : row.close),
          volume: Number((Array.isArray(row) ? row[5] : row.volume) || 0),
          oi: Number((Array.isArray(row) ? row[6] : row.oi) || 0),
        };
      });
    }
  }

  return {
    ok: true,
    source: 'mcx-live',
    symbol: sym,
    ticker: front.id,
    contractLabel: front.label,
    tf,
    spot,
    prevClose,
    expiryIso: front.isoApprox,
    timestamp: q?.timestamp || new Date().toISOString(),
    currency: 'INR',
    exchangeName: 'MCX',
    candles,
    fetchedAt: new Date().toISOString(),
  };
}

/**
 * Builds a real live MCX Option Chain + Trend Meter + Writer Cards + OI-backed Chart Signals
 * in one batch quote call (zero synthetic numbers, zero USD conversion).
 */
export async function fetchMcxOptionChain(symbol, strikeCount = 15, tf = '5m', callMarket, sourceKey = 'kite') {
  const sym = String(symbol || '').toUpperCase().trim();
  const spec = MCX_SPECS[sym];
  if (!spec) throw new Error(`Unknown MCX commodity: ${sym}`);

  const chartData = await fetchMcxChart(sym, tf, callMarket);
  const spot = chartData.spot;
  const prevClose = chartData.prevClose;
  const step = spec.step;
  const atm = Math.round(spot / step) * step;

  // Build candidate option strikes around live MCX futures LTP across near 2 month codes
  const months = getCandidateMonthCodes(new Date(), 3);
  const frontMonthCode = chartData.ticker.match(/(\d{2}[A-Z]{3})FUT$/)?.[1] || months[0].code;
  const strikeHalf = Math.max(7, Math.floor(strikeCount / 2) + 2);
  const strikeValues = [];
  for (let i = -strikeHalf; i <= strikeHalf; i++) {
    const st = atm + i * step;
    if (st > 0) strikeValues.push(st);
  }

  let matchedMonth = frontMonthCode;
  let quotes = {};
  let optionRowsRaw = [];

  if (spec.hasOptions) {
    const tryMonths = [frontMonthCode, ...months.map((m) => m.code).filter((c) => c !== frontMonthCode)].slice(0, 2);
    for (const mCode of tryMonths) {
      const ids = [];
      for (const st of strikeValues) {
        ids.push(`MCX:${sym}${mCode}${st}CE`, `MCX:${sym}${mCode}${st}PE`);
      }
      const qRes = await callMarket('quote', { instruments: ids }).catch(() => ({ data: {} }));
      const qMap = qRes?.data || {};
      const valid = Object.keys(qMap).filter((k) => Number(qMap[k]?.last_price) > 0 || Number(qMap[k]?.oi) > 0);
      if (valid.length >= 2) {
        matchedMonth = mCode;
        quotes = qMap;
        break;
      }
    }

    const istToday = fmtISTDate(new Date()).slice(0, 10);
    optionRowsRaw = strikeValues
      .map((st) => {
        const ceQ = quotes[`MCX:${sym}${matchedMonth}${st}CE`] || {};
        const peQ = quotes[`MCX:${sym}${matchedMonth}${st}PE`] || {};
        const callOI = Number(ceQ.oi || 0);
        const putOI = Number(peQ.oi || 0);
        const callLTP = Number(Number(ceQ.last_price || 0).toFixed(2));
        const putLTP = Number(Number(peQ.last_price || 0).toFixed(2));
        if (callOI === 0 && putOI === 0 && callLTP === 0 && putLTP === 0) return null;

        const callOpen = Number(Number(ceQ.ohlc?.open || ceQ.ohlc?.close || callLTP).toFixed(2));
        const putOpen = Number(Number(peQ.ohlc?.open || peQ.ohlc?.close || putLTP).toFixed(2));
        const callChgOI = getMcxBaselineChgOI(`${sourceKey}:${sym}:${matchedMonth}:${st}:CE`, callOI, istToday);
        const putChgOI = getMcxBaselineChgOI(`${sourceKey}:${sym}:${matchedMonth}:${st}:PE`, putOI, istToday);

        return {
          strike: st,
          isATM: st === atm,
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
      })
      .filter(Boolean);
  }

  const expiryMeta = months.find((m) => m.code === matchedMonth) || months[0];
  const dte = estimateDaysToExpiry(expiryMeta.isoApprox);
  const fullRows = enrichChainWithGreeksAndTheta(optionRowsRaw, spot, dte);
  const maxPain = fullRows.length ? computeMaxPain(fullRows) : 0;
  fullRows.forEach((r) => { r.isMaxPain = r.strike === maxPain; });

  const totalCallOI = fullRows.reduce((s, r) => s + r.callOI, 0);
  const totalPutOI = fullRows.reduce((s, r) => s + r.putOI, 0);
  const pcr = totalCallOI > 0 ? Number((totalPutOI / totalCallOI).toFixed(2)) : 0;

  const dispAtm = fullRows.findIndex((r) => r.strike === atm);
  const half = Math.floor(strikeCount / 2);
  const start = Math.max(0, (dispAtm >= 0 ? dispAtm : Math.floor(fullRows.length / 2)) - half);
  const displayedRows = fullRows.slice(start, start + strikeCount);
  if (displayedRows.length && !displayedRows.some((r) => r.isMaxTheta)) {
    let best = displayedRows[0];
    for (const r of displayedRows) {
      if ((r.thetaPoolLakhs || 0) > (best.thetaPoolLakhs || 0)) best = r;
    }
    if ((best.thetaPoolLakhs || 0) > 0) best.isMaxTheta = true;
  }

  const rollingPoints = fullRows.length
    ? recordRollingBandPoint(`${sourceKey}:MCX:${sym}`, totalCallOI, totalPutOI, spot)
    : [];

  const analytics = analyzeMarketFlow({
    symbol: sym,
    spot,
    prevClose,
    lotSize: spec.lotSize,
    strikeStep: step,
    pcr,
    totalCallOI,
    totalPutOI,
    fullRows,
    rollingPoints,
    spotCandles: chartData.candles,
  });

  return {
    spot,
    prevClose,
    strikeStep: step,
    lotSize: spec.lotSize,
    expiry: expiryMeta.isoApprox,
    contractTicker: chartData.ticker,
    vix: 0,
    timestamp: chartData.timestamp,
    pcr,
    totalCallOI,
    totalPutOI,
    maxPain,
    fullStrikeCount: fullRows.length,
    optionChain: displayedRows,
    analytics,
  };
}
