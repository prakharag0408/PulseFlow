/**
 * Unified Option Chain Normalizer
 * Converts raw payloads from BOTH:
 *   1. NSE India MCP (/api/option-chain-indices or equities)
 *   2. DhanHQ v2 (/v2/optionchain)
 * into clean OptionStrikeRow[], Max Pain, PCR, and live Writer Cards.
 */

function computeMaxPain(chain) {
  if (!chain.length) return 0;
  let best = chain[0].strike;
  let minLoss = Infinity;
  for (const cand of chain) {
    let loss = 0;
    for (const r of chain) {
      if (cand.strike > r.strike) loss += (cand.strike - r.strike) * r.callOI;
      if (cand.strike < r.strike) loss += (r.strike - cand.strike) * r.putOI;
    }
    if (loss < minLoss) {
      minLoss = loss;
      best = cand.strike;
    }
  }
  return best;
}

function classifySignal(chgOI, chgPrice) {
  if (chgOI > 0 && chgPrice < 0) return 'WRITING';
  if (chgOI > 0 && chgPrice >= 0) return 'LONG BUILD';
  if (chgOI < 0 && chgPrice >= 0) return 'SHORT COVER';
  if (chgOI < 0 && chgPrice < 0) return 'UNWIND';
  return 'NEUTRAL';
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

  // Sort by strike and pick nearest strikes around spot
  const sorted = [...allRows].sort((a, b) => Number(a.strikePrice) - Number(b.strikePrice));
  let atmIdx = 0;
  let minDiff = Infinity;
  sorted.forEach((r, i) => {
    const diff = Math.abs(Number(r.strikePrice) - spot);
    if (diff < minDiff) {
      minDiff = diff;
      atmIdx = i;
    }
  });

  const half = Math.floor(strikeCount / 2);
  const start = Math.max(0, atmIdx - half);
  const end = Math.min(sorted.length, start + strikeCount);
  const slice = sorted.slice(start, end);

  let totalCallOI = 0;
  let totalPutOI = 0;

  const chain = slice.map((r) => {
    const strike = Number(r.strikePrice);
    const ce = r.CE || {};
    const pe = r.PE || {};
    const callOI = Number(ce.openInterest || 0);
    const putOI = Number(pe.openInterest || 0);
    const callChgOI = Number(ce.changeinOpenInterest || 0);
    const putChgOI = Number(pe.changeinOpenInterest || 0);
    totalCallOI += callOI;
    totalPutOI += putOI;

    return {
      strike,
      isATM: strike === Number(sorted[atmIdx]?.strikePrice),
      isMaxPain: false,
      callOI,
      callChgOI,
      callVol: Number(ce.totalTradedVolume || 0),
      callIV: Number(Number(ce.impliedVolatility || 0).toFixed(1)),
      callLTP: Number(Number(ce.lastPrice || 0).toFixed(2)),
      callDelta: Number((strike < spot ? 0.65 : strike === spot ? 0.5 : 0.35).toFixed(2)),
      callGamma: 0.0008,
      callTheta: -8.5,
      callVega: 11.2,
      callSignal: classifySignal(callChgOI, Number(ce.change || 0)),
      putLTP: Number(Number(pe.lastPrice || 0).toFixed(2)),
      putIV: Number(Number(pe.impliedVolatility || 0).toFixed(1)),
      putVol: Number(pe.totalTradedVolume || 0),
      putChgOI,
      putOI,
      putDelta: Number((strike > spot ? -0.65 : strike === spot ? -0.5 : -0.35).toFixed(2)),
      putGamma: 0.0008,
      putTheta: -8.2,
      putVega: 11.2,
      putSignal: classifySignal(putChgOI, Number(pe.change || 0)),
      strikePCR: Number((putOI / Math.max(1, callOI)).toFixed(2)),
    };
  });

  const maxPain = computeMaxPain(chain);
  chain.forEach((r) => {
    r.isMaxPain = r.strike === maxPain;
  });

  return {
    spot,
    expiry,
    pcr: Number((totalPutOI / Math.max(1, totalCallOI)).toFixed(2)),
    totalCallOI,
    totalPutOI,
    maxPain,
    optionChain: chain,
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

  let atmIdx = 0;
  let minDiff = Infinity;
  strikes.forEach((r, i) => {
    const diff = Math.abs(r.strike - spot);
    if (diff < minDiff) {
      minDiff = diff;
      atmIdx = i;
    }
  });

  const half = Math.floor(strikeCount / 2);
  const start = Math.max(0, atmIdx - half);
  const slice = strikes.slice(start, start + strikeCount);

  let totalCallOI = 0;
  let totalPutOI = 0;

  const chain = slice.map(({ strike, node }) => {
    const ce = node?.ce || {};
    const pe = node?.pe || {};
    const callOI = Number(ce.oi || 0);
    const putOI = Number(pe.oi || 0);
    const callPrevOI = Number(ce.previous_oi || callOI);
    const putPrevOI = Number(pe.previous_oi || putOI);
    const callChgOI = callOI - callPrevOI;
    const putChgOI = putOI - putPrevOI;
    totalCallOI += callOI;
    totalPutOI += putOI;

    const ceGreeks = ce.greeks || {};
    const peGreeks = pe.greeks || {};

    return {
      strike,
      isATM: strike === strikes[atmIdx]?.strike,
      isMaxPain: false,
      callOI,
      callChgOI,
      callVol: Number(ce.volume || 0),
      callIV: Number(Number(ce.implied_volatility || 0).toFixed(1)),
      callLTP: Number(Number(ce.last_price || 0).toFixed(2)),
      callDelta: Number(Number(ceGreeks.delta ?? 0.5).toFixed(2)),
      callGamma: Number(Number(ceGreeks.gamma ?? 0.0008).toFixed(5)),
      callTheta: Number(Number(ceGreeks.theta ?? -8.2).toFixed(2)),
      callVega: Number(Number(ceGreeks.vega ?? 10.5).toFixed(2)),
      callSignal: classifySignal(callChgOI, Number(ce.last_price || 0) - Number(ce.previous_close_price || 0)),
      putLTP: Number(Number(pe.last_price || 0).toFixed(2)),
      putIV: Number(Number(pe.implied_volatility || 0).toFixed(1)),
      putVol: Number(pe.volume || 0),
      putChgOI,
      putOI,
      putDelta: Number(Number(peGreeks.delta ?? -0.5).toFixed(2)),
      putGamma: Number(Number(peGreeks.gamma ?? 0.0008).toFixed(5)),
      putTheta: Number(Number(peGreeks.theta ?? -8.0).toFixed(2)),
      putVega: Number(Number(peGreeks.vega ?? 10.5).toFixed(2)),
      putSignal: classifySignal(putChgOI, Number(pe.last_price || 0) - Number(pe.previous_close_price || 0)),
      strikePCR: Number((putOI / Math.max(1, callOI)).toFixed(2)),
    };
  });

  const maxPain = computeMaxPain(chain);
  chain.forEach((r) => {
    r.isMaxPain = r.strike === maxPain;
  });

  return {
    spot,
    expiry,
    pcr: Number((totalPutOI / Math.max(1, totalCallOI)).toFixed(2)),
    totalCallOI,
    totalPutOI,
    maxPain,
    optionChain: chain,
  };
}
