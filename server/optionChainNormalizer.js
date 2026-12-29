/**
 * Unified Option Chain Normalizer
 * - Computes totalCallOI, totalPutOI, PCR, and Max Pain across ALL strikes in the active expiry
 *   (NOT just the 15 displayed rows).
 * - Computes real Black-Scholes Greeks when the provider omits them (no hardcoded constants).
 */

import { calcGreeks, computeMaxPain, estimateDaysToExpiry } from './quant.js';

function classifySignal(chgOI, chgPrice) {
  if (chgOI > 0 && chgPrice < 0) return 'WRITING';
  if (chgOI > 0 && chgPrice >= 0) return 'LONG BUILD';
  if (chgOI < 0 && chgPrice >= 0) return 'SHORT COVER';
  if (chgOI < 0 && chgPrice < 0) return 'UNWIND';
  return 'NEUTRAL';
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
  return fullRows.slice(start, start + strikeCount);
}

export function normalizeNseOptionChain(nseJson, strikeCount = 15) {
  const spot = Number(nseJson?.records?.underlyingValue || 0);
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

  const fullNormalized = sorted.map((r) => {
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

    const ceIV = Number(ce.impliedVolatility || 0);
    const peIV = Number(pe.impliedVolatility || 0);
    const ceG = calcGreeks(spot, strike, dte, (ceIV > 0 ? ceIV : 14) / 100);
    const peG = calcGreeks(spot, strike, dte, (peIV > 0 ? peIV : 14) / 100);

    return {
      strike,
      isATM: false,
      isMaxPain: false,
      callOI,
      callChgOI,
      callVol: Number(ce.totalTradedVolume || 0),
      callIV: Number(ceIV.toFixed(1)),
      callLTP: Number(Number(ce.lastPrice || 0).toFixed(2)),
      callDelta: ceG.callDelta,
      callGamma: ceG.gamma,
      callTheta: ceG.callTheta,
      callVega: ceG.vega,
      callSignal: classifySignal(callChgOI, Number(ce.change || 0)),
      putLTP: Number(Number(pe.lastPrice || 0).toFixed(2)),
      putIV: Number(peIV.toFixed(1)),
      putVol: Number(pe.totalTradedVolume || 0),
      putChgOI,
      putOI,
      putDelta: peG.putDelta,
      putGamma: peG.gamma,
      putTheta: peG.putTheta,
      putVega: peG.vega,
      putSignal: classifySignal(putChgOI, Number(pe.change || 0)),
      strikePCR: Number((putOI / Math.max(1, callOI)).toFixed(2)),
    };
  });

  // Compute Max Pain on ALL strikes in the expiry chain before slicing for display
  const maxPain = computeMaxPain(fullNormalized);
  fullNormalized.forEach((r) => {
    r.isATM = r.strike === atmStrike;
    r.isMaxPain = r.strike === maxPain;
  });

  return {
    spot,
    expiry,
    allExpiries: Array.isArray(nseJson?.records?.expiryDates) ? nseJson.records.expiryDates : [],
    pcr: Number((totalPutOI / Math.max(1, totalCallOI)).toFixed(2)),
    totalCallOI,
    totalPutOI,
    maxPain,
    fullStrikeCount: fullNormalized.length,
    optionChain: sliceAroundAtm(fullNormalized, spot, strikeCount),
  };
}

export function normalizeDhanOptionChain(dhanJson, expiry = '', strikeCount = 15) {
  const data = dhanJson?.data || dhanJson;
  const spot = Number(data?.last_price || 0);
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

  const fullNormalized = strikes.map(({ strike, node }) => {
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

    const ceIV = Number(ce.implied_volatility || 0);
    const peIV = Number(pe.implied_volatility || 0);
    const ceFallback = calcGreeks(spot, strike, dte, (ceIV > 0 ? ceIV : 14) / 100);
    const peFallback = calcGreeks(spot, strike, dte, (peIV > 0 ? peIV : 14) / 100);
    const ceG = ce.greeks || {};
    const peG = pe.greeks || {};

    return {
      strike,
      isATM: false,
      isMaxPain: false,
      callOI,
      callChgOI,
      callVol: Number(ce.volume || 0),
      callIV: Number(ceIV.toFixed(1)),
      callLTP: Number(Number(ce.last_price || 0).toFixed(2)),
      callDelta: Number(Number(ceG.delta ?? ceFallback.callDelta).toFixed(2)),
      callGamma: Number(Number(ceG.gamma ?? ceFallback.gamma).toFixed(5)),
      callTheta: Number(Number(ceG.theta ?? ceFallback.callTheta).toFixed(2)),
      callVega: Number(Number(ceG.vega ?? ceFallback.vega).toFixed(2)),
      callSignal: classifySignal(callChgOI, Number(ce.last_price || 0) - Number(ce.previous_close_price || 0)),
      putLTP: Number(Number(pe.last_price || 0).toFixed(2)),
      putIV: Number(peIV.toFixed(1)),
      putVol: Number(pe.volume || 0),
      putChgOI,
      putOI,
      putDelta: Number(Number(peG.delta ?? peFallback.putDelta).toFixed(2)),
      putGamma: Number(Number(peG.gamma ?? peFallback.gamma).toFixed(5)),
      putTheta: Number(Number(peG.theta ?? peFallback.putTheta).toFixed(2)),
      putVega: Number(Number(peG.vega ?? peFallback.vega).toFixed(2)),
      putSignal: classifySignal(putChgOI, Number(pe.last_price || 0) - Number(pe.previous_close_price || 0)),
      strikePCR: Number((putOI / Math.max(1, callOI)).toFixed(2)),
    };
  });

  const maxPain = computeMaxPain(fullNormalized);
  fullNormalized.forEach((r) => {
    r.isATM = r.strike === atmStrike;
    r.isMaxPain = r.strike === maxPain;
  });

  return {
    spot,
    expiry,
    pcr: Number((totalPutOI / Math.max(1, totalCallOI)).toFixed(2)),
    totalCallOI,
    totalPutOI,
    maxPain,
    fullStrikeCount: fullNormalized.length,
    optionChain: sliceAroundAtm(fullNormalized, spot, strikeCount),
  };
}
