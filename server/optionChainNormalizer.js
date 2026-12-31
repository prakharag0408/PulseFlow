/**
 * Unified Option Chain Normalizer (NSE India MCP & DhanHQ v2)
 * - Computes totalCallOI, totalPutOI, PCR, and Max Pain across ALL strikes in the active expiry.
 * - Solves real Black-Scholes Implied Volatility & Greeks + per-strike Theta Carry.
 * - Computes real Trend Meter, Writer Lifecycles, Baselines & Signals via oiAnalytics.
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

export function normalizeNseOptionChain(nseJson, strikeCount = 15, opts = {}) {
  const spot = Number(nseJson?.records?.underlyingValue || opts.spot || 0);
  const expiry = nseJson?.records?.expiryDates?.[0] || '';
  const allRows = Array.isArray(nseJson?.filtered?.data)
    ? nseJson.filtered.data
    : Array.isArray(nseJson?.records?.data)
      ? nseJson.records.data.filter((d) => !expiry || d.expiryDate === expiry)
      : [];

  if (!allRows.length || !spot) return null;

  const dte = estimateDaysToExpiry(expiry);
  const sorted = [...allRows].sort((a, b) => Number(a.strikePrice) - Number(b.strikePrice));

  let totalCallOI = 0;
  let totalPutOI = 0;
  let atmStrike = Number(sorted[0].strikePrice);
  let minDiff = Infinity;

  const rawRows = sorted.map((r) => {
    const strike = Number(r.strikePrice);
    const diff = Math.abs(strike - spot);
    if (diff < minDiff) {
      minDiff = diff;
      atmStrike = strike;
    }

    const ce = r.CE || {};
    const pe = r.PE || {};
    const callOI = Number(ce.openInterest || 0);
    const putOI = Number(pe.openInterest || 0);
    const callChgOI = Number(ce.changeinOpenInterest || 0);
    const putChgOI = Number(pe.changeinOpenInterest || 0);
    totalCallOI += callOI;
    totalPutOI += putOI;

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

  const fullNormalized = enrichChainWithGreeksAndTheta(rawRows, spot, dte);
  const maxPain = computeMaxPain(fullNormalized);
  fullNormalized.forEach((r) => {
    r.isATM = r.strike === atmStrike;
    r.isMaxPain = r.strike === maxPain;
  });

  const strikeStep = inferStrikeStep(fullNormalized, atmStrike);
  const bandRows = fullNormalized.filter((r) => Math.abs(r.strike - spot) <= strikeStep * 8.5);
  const bandCe = bandRows.reduce((s, r) => s + r.callOI, 0);
  const bandPe = bandRows.reduce((s, r) => s + r.putOI, 0);
  const symbol = String(opts.symbol || 'NIFTY').toUpperCase();
  const rollingPoints = recordRollingBandPoint(`nse:${symbol}`, bandCe, bandPe, spot);

  const pcr = Number((totalPutOI / Math.max(1, totalCallOI)).toFixed(2));
  const analytics = analyzeMarketFlow({
    symbol,
    spot,
    prevClose: Number(opts.prevClose || spot),
    lotSize: resolveLotSize(symbol, opts.lotSize),
    strikeStep,
    pcr,
    totalCallOI,
    totalPutOI,
    fullRows: fullNormalized,
    rollingPoints,
    spotCandles: opts.spotCandles || [],
  });

  return {
    spot,
    strikeStep,
    expiry,
    allExpiries: Array.isArray(nseJson?.records?.expiryDates) ? nseJson.records.expiryDates : [],
    pcr,
    totalCallOI,
    totalPutOI,
    maxPain,
    fullStrikeCount: fullNormalized.length,
    optionChain: sliceAroundAtm(fullNormalized, spot, strikeCount),
    analytics,
  };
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

  const dte = estimateDaysToExpiry(expiry);
  let totalCallOI = 0;
  let totalPutOI = 0;
  let atmStrike = strikes[0].strike;
  let minDiff = Infinity;

  const rawRows = strikes.map(({ strike, node }) => {
    const diff = Math.abs(strike - spot);
    if (diff < minDiff) {
      minDiff = diff;
      atmStrike = strike;
    }

    const ce = node?.ce || {};
    const pe = node?.pe || {};
    const callOI = Number(ce.oi || 0);
    const putOI = Number(pe.oi || 0);
    const callPrevOI = Number(ce.previous_oi ?? callOI);
    const putPrevOI = Number(pe.previous_oi ?? putOI);
    const callChgOI = callOI - callPrevOI;
    const putChgOI = putOI - putPrevOI;
    totalCallOI += callOI;
    totalPutOI += putOI;

    const callLTP = Number(Number(ce.last_price || 0).toFixed(2));
    const putLTP = Number(Number(pe.last_price || 0).toFixed(2));
    const callPrevPx = Number(ce.previous_close_price || callLTP);
    const putPrevPx = Number(pe.previous_close_price || putLTP);
    const ceG = ce.greeks || {};
    const peG = pe.greeks || {};

    return {
      strike,
      isATM: false,
      isMaxPain: false,
      callOI,
      callChgOI,
      callVol: Number(ce.volume || 0),
      callIV: Number(ce.implied_volatility || 0),
      callLTP,
      callOpen: callPrevPx,
      callPriceChg: callLTP - callPrevPx,
      callDelta: ceG.delta !== undefined ? Number(Number(ceG.delta).toFixed(2)) : undefined,
      callGamma: ceG.gamma !== undefined ? Number(Number(ceG.gamma).toFixed(5)) : undefined,
      callTheta: ceG.theta !== undefined ? Number(Number(ceG.theta).toFixed(2)) : undefined,
      callVega: ceG.vega !== undefined ? Number(Number(ceG.vega).toFixed(2)) : undefined,
      putLTP,
      putOpen: putPrevPx,
      putPriceChg: putLTP - putPrevPx,
      putIV: Number(pe.implied_volatility || 0),
      putVol: Number(pe.volume || 0),
      putChgOI,
      putOI,
      putDelta: peG.delta !== undefined ? Number(Number(peG.delta).toFixed(2)) : undefined,
      putGamma: peG.gamma !== undefined ? Number(Number(peG.gamma).toFixed(5)) : undefined,
      putTheta: peG.theta !== undefined ? Number(Number(peG.theta).toFixed(2)) : undefined,
      putVega: peG.vega !== undefined ? Number(Number(peG.vega).toFixed(2)) : undefined,
      strikePCR: Number((putOI / Math.max(1, callOI)).toFixed(2)),
    };
  });

  const fullNormalized = enrichChainWithGreeksAndTheta(rawRows, spot, dte);
  const maxPain = computeMaxPain(fullNormalized);
  fullNormalized.forEach((r) => {
    r.isATM = r.strike === atmStrike;
    r.isMaxPain = r.strike === maxPain;
  });

  const strikeStep = inferStrikeStep(fullNormalized, atmStrike);
  const bandRows = fullNormalized.filter((r) => Math.abs(r.strike - spot) <= strikeStep * 8.5);
  const bandCe = bandRows.reduce((s, r) => s + r.callOI, 0);
  const bandPe = bandRows.reduce((s, r) => s + r.putOI, 0);
  const symbol = String(opts.symbol || 'NIFTY').toUpperCase();
  const rollingPoints = recordRollingBandPoint(`dhan:${symbol}`, bandCe, bandPe, spot);

  const pcr = Number((totalPutOI / Math.max(1, totalCallOI)).toFixed(2));
  const analytics = analyzeMarketFlow({
    symbol,
    spot,
    prevClose: Number(opts.prevClose || spot),
    lotSize: resolveLotSize(symbol, opts.lotSize),
    strikeStep,
    pcr,
    totalCallOI,
    totalPutOI,
    fullRows: fullNormalized,
    rollingPoints,
    spotCandles: opts.spotCandles || [],
  });

  return {
    spot,
    strikeStep,
    expiry,
    pcr,
    totalCallOI,
    totalPutOI,
    maxPain,
    fullStrikeCount: fullNormalized.length,
    optionChain: sliceAroundAtm(fullNormalized, spot, strikeCount),
    analytics,
  };
}
