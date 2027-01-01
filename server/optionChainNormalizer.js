/**
 * Single Source-Agnostic Option Chain Analysis Pipeline + Pure Broker Adapters.
 *
 * Architecture:
 *   1. Connectors (Kite MCP, DhanHQ v2, NSE MCP) ONLY fetch raw exchange data.
 *   2. Every connector passes its raw strikes + 5m OI bars + spot candles + VIX into
 *      `buildCanonicalOptionSnapshot()`, so the Trend Meter, Momentum Banner, Call/Put Writers,
 *      Baselines, PCR, Max Pain, Greeks, Theta Carry & Chart Indicators behave IDENTICALLY
 *      regardless of which broker connector is active.
 */

import { computeMaxPain, estimateDaysToExpiry } from './quant.js';
import {
  analyzeMarketFlow,
  enrichChainWithGreeksAndTheta,
  recordRollingBandPoint,
} from './oiAnalytics.js';

const DEFAULT_LOTS = {
  NIFTY: 65,
  SENSEX: 20,
  BANKNIFTY: 30,
  FINNIFTY: 60,
  MIDCPNIFTY: 120,
};

function resolveLotSize(symbol, givenLot) {
  const n = Number(givenLot);
  if (n > 0) return n;
  return DEFAULT_LOTS[String(symbol || '').toUpperCase()] || 1;
}

function sliceAroundAtm(fullRows, spot, strikeCount) {
  if (!fullRows.length) return [];
  let atmIdx = 0;
  let minDiff = Infinity;
  fullRows.forEach((r, i) => {
    const diff = Math.abs(r.strike - spot);
    if (diff < minDiff) {
      minDiff = diff;
      atmIdx = i;
    }
  });
  const half = Math.floor(strikeCount / 2);
  const start = Math.max(0, atmIdx - half);
  const sliced = fullRows.slice(start, start + strikeCount);

  if (sliced.length && !sliced.some((r) => r.isMaxTheta)) {
    let best = sliced[0];
    for (const r of sliced) {
      if ((r.thetaPoolLakhs || 0) > (best.thetaPoolLakhs || 0)) best = r;
    }
    if ((best.thetaPoolLakhs || 0) > 0) best.isMaxTheta = true;
  }
  return sliced;
}

function inferStrikeStep(sortedRows, atmStrike) {
  if (sortedRows.length < 2) return 50;
  const idx = sortedRows.findIndex((r) => r.strike === atmStrike);
  const i = idx >= 0 && idx + 1 < sortedRows.length ? idx : 0;
  return Math.max(1, Math.abs(sortedRows[i + 1].strike - sortedRows[i].strike) || 50);
}

/**
 * Canonical, source-agnostic analysis pipeline shared by Kite MCP, DhanHQ v2, and NSE MCP.
 * Computes Greeks, Theta Carry, Max Pain, ATM±12 PCR, Trend Meter, Writers, Baselines & Chart Signals
 * using the exact same formulas for every connector.
 */
export function buildCanonicalOptionSnapshot({
  source = 'generic',
  symbol = 'NIFTY',
  expiry = '',
  spot = 0,
  prevClose = 0,
  vix = 0,
  lotSize = 0,
  strikeStep: givenStrikeStep = 0,
  rawRows = [],
  intradayByStrike = null,
  spotCandles = [],
  strikeCount = 15,
  extra = {},
}) {
  if (!Array.isArray(rawRows) || !rawRows.length || !(spot > 0)) return null;

  const upperSym = String(symbol || 'NIFTY').toUpperCase();
  const sortedRaw = [...rawRows].sort((a, b) => a.strike - b.strike);

  let atmIdx = 0;
  let minDiff = Infinity;
  sortedRaw.forEach((r, i) => {
    const diff = Math.abs(r.strike - spot);
    if (diff < minDiff) {
      minDiff = diff;
      atmIdx = i;
    }
  });
  const atmStrike = sortedRaw[atmIdx].strike;
  const strikeStep = Number(givenStrikeStep) > 0 ? Number(givenStrikeStep) : inferStrikeStep(sortedRaw, atmStrike);
  const dte = estimateDaysToExpiry(expiry);
  const safeVix = Number.isFinite(Number(vix)) && Number(vix) > 0 ? Number(vix) : 0;
  const safeLot = resolveLotSize(upperSym, lotSize);
  const safePrevClose = Number(prevClose) > 0 ? Number(prevClose) : spot;

  const fullNormalized = enrichChainWithGreeksAndTheta(sortedRaw, spot, dte, safeVix);
  const maxPain = computeMaxPain(fullNormalized);
  fullNormalized.forEach((r) => {
    r.isATM = r.strike === atmStrike;
    r.isMaxPain = r.strike === maxPain;
  });

  // Compute PCR & total OI consistently over the same ATM±12 liquid strike window across all brokers
  // so deep-OTM junk strikes on one broker never skew PCR vs another broker.
  const pcrStart = Math.max(0, atmIdx - 12);
  const pcrEnd = Math.min(fullNormalized.length, atmIdx + 13);
  const pcrSlice = fullNormalized.slice(pcrStart, pcrEnd);
  let totalCallOI = 0;
  let totalPutOI = 0;
  for (const r of pcrSlice) {
    totalCallOI += Number(r.callOI || 0);
    totalPutOI += Number(r.putOI || 0);
  }
  const pcr = Number((totalPutOI / Math.max(1, totalCallOI)).toFixed(2));

  const bandRows = fullNormalized.filter((r) => Math.abs(r.strike - spot) <= strikeStep * 8.5);
  const bandCe = bandRows.reduce((s, r) => s + r.callOI, 0);
  const bandPe = bandRows.reduce((s, r) => s + r.putOI, 0);
  const rollingPoints = recordRollingBandPoint(`${source}:${upperSym}`, bandCe, bandPe, spot);

  const analytics = analyzeMarketFlow({
    symbol: upperSym,
    spot,
    prevClose: safePrevClose,
    lotSize: safeLot,
    strikeStep,
    pcr,
    totalCallOI,
    totalPutOI,
    fullRows: fullNormalized,
    intradayByStrike,
    rollingPoints,
    spotCandles: spotCandles || [],
  });

  return {
    spot,
    prevClose: safePrevClose,
    strikeStep,
    lotSize: safeLot,
    expiry,
    vix: safeVix,
    pcr,
    totalCallOI,
    totalPutOI,
    maxPain,
    fullStrikeCount: fullNormalized.length,
    optionChain: sliceAroundAtm(fullNormalized, spot, strikeCount),
    analytics,
    ...extra,
  };
}

export function normalizeNseOptionChain(nseJson, strikeCount = 15, opts = {}) {
  const spot = Number(nseJson?.records?.underlyingValue || opts.spot || 0);
  const expiry = nseJson?.records?.expiryDates?.[0] || '';
  const allRows = Array.isArray(nseJson?.filtered?.data)
    ? nseJson.filtered.data
    : Array.isArray(nseJson?.records?.data)
      ? nseJson.records.data.filter((d) => !expiry || d.expiryDate === expiry)
      : [];

  if (!allRows.length || !spot) return null;

  const rawRows = allRows.map((r) => {
    const strike = Number(r.strikePrice);
    const ce = r.CE || {};
    const pe = r.PE || {};
    const callOI = Number(ce.openInterest || 0);
    const putOI = Number(pe.openInterest || 0);
    const callChgOI = Number(ce.changeinOpenInterest || 0);
    const putChgOI = Number(pe.changeinOpenInterest || 0);

    const callLTP = Number(Number(ce.lastPrice || 0).toFixed(2));
    const putLTP = Number(Number(pe.lastPrice || 0).toFixed(2));
    const cePriceChg = Number(ce.change || 0);
    const pePriceChg = Number(pe.change || 0);

    return {
      strike,
      isATM: false,
      isMaxPain: false,
      callOI,
      callChgOI,
      callVol: Number(ce.totalTradedVolume || 0),
      callIV: Number(ce.impliedVolatility || 0),
      callLTP,
      callOpen: Number((callLTP - cePriceChg).toFixed(2)),
      callPriceChg: cePriceChg,
      putLTP,
      putOpen: Number((putLTP - pePriceChg).toFixed(2)),
      putPriceChg: pePriceChg,
      putIV: Number(pe.impliedVolatility || 0),
      putVol: Number(pe.totalTradedVolume || 0),
      putChgOI,
      putOI,
      strikePCR: Number((putOI / Math.max(1, callOI)).toFixed(2)),
    };
  });

  return buildCanonicalOptionSnapshot({
    source: 'nse',
    symbol: opts.symbol || 'NIFTY',
    expiry,
    spot,
    prevClose: opts.prevClose,
    vix: opts.vix || 0,
    lotSize: opts.lotSize,
    rawRows,
    intradayByStrike: opts.intradayByStrike || null,
    spotCandles: opts.spotCandles || [],
    strikeCount,
    extra: {
      allExpiries: Array.isArray(nseJson?.records?.expiryDates) ? nseJson.records.expiryDates : [],
    },
  });
}

export function normalizeDhanOptionChain(dhanJson, expiry = '', strikeCount = 15, opts = {}) {
  const data = dhanJson?.data || dhanJson;
  const spot = Number(data?.last_price || opts.spot || 0);
  const oc = data?.oc || {};
  const strikes = Object.keys(oc)
    .map((k) => ({ key: k, strike: Number(k), node: oc[k] }))
    .filter((x) => Number.isFinite(x.strike))
    .sort((a, b) => a.strike - b.strike);

  if (!strikes.length || !spot) return null;

  const safeNum = (v, fallback = 0) => {
    if (v === null || v === undefined || (typeof v === 'string' && v.trim() === '')) return fallback;
    const n = Number(v);
    return Number.isFinite(n) ? n : fallback;
  };
  const optGreek = (v, digits) => {
    if (v === null || v === undefined || (typeof v === 'string' && v.trim() === '')) return undefined;
    const n = Number(v);
    return Number.isFinite(n) ? Number(n.toFixed(digits)) : undefined;
  };

  const rawRows = strikes.map(({ strike, node }) => {
    const ce = node?.ce || {};
    const pe = node?.pe || {};
    const callOI = safeNum(ce.oi, 0);
    const putOI = safeNum(pe.oi, 0);
    const hist = opts.intradayByStrike?.get?.(strike);
    const callPrevOI = hist?.cePrevOI != null ? hist.cePrevOI : safeNum(ce.previous_oi, callOI);
    const putPrevOI = hist?.pePrevOI != null ? hist.pePrevOI : safeNum(pe.previous_oi, putOI);
    const callChgOI = callOI - callPrevOI;
    const putChgOI = putOI - putPrevOI;

    const callLTP = Number(safeNum(ce.last_price, 0).toFixed(2));
    const putLTP = Number(safeNum(pe.last_price, 0).toFixed(2));
    const callPrevPx = safeNum(ce.previous_close_price, callLTP) || callLTP;
    const putPrevPx = safeNum(pe.previous_close_price, putLTP) || putLTP;
    const ceG = ce.greeks || {};
    const peG = pe.greeks || {};

    return {
      strike,
      isATM: false,
      isMaxPain: false,
      callOI,
      callChgOI,
      callVol: safeNum(ce.volume, 0),
      callIV: safeNum(ce.implied_volatility, 0),
      callLTP,
      callOpen: callPrevPx,
      callPriceChg: callLTP - callPrevPx,
      callDelta: optGreek(ceG.delta, 2),
      callGamma: optGreek(ceG.gamma, 5),
      callTheta: optGreek(ceG.theta, 2),
      callVega: optGreek(ceG.vega, 2),
      putLTP,
      putOpen: putPrevPx,
      putPriceChg: putLTP - putPrevPx,
      putIV: safeNum(pe.implied_volatility, 0),
      putVol: safeNum(pe.volume, 0),
      putChgOI,
      putOI,
      putDelta: optGreek(peG.delta, 2),
      putGamma: optGreek(peG.gamma, 5),
      putTheta: optGreek(peG.theta, 2),
      putVega: optGreek(peG.vega, 2),
      strikePCR: Number((putOI / Math.max(1, callOI)).toFixed(2)),
    };
  });

  return buildCanonicalOptionSnapshot({
    source: 'dhan',
    symbol: opts.symbol || 'NIFTY',
    expiry,
    spot,
    prevClose: opts.prevClose,
    vix: opts.vix || 0,
    lotSize: opts.lotSize,
    rawRows,
    intradayByStrike: opts.intradayByStrike || null,
    spotCandles: opts.spotCandles || [],
    strikeCount,
  });
}
