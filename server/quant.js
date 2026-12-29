/**
 * Shared pure trading math & validation helpers (zero dependencies).
 * Reused across backend normalizers, server routes, and unit tests.
 */

export function isValidSymbol(symbol) {
  return typeof symbol === 'string' && /^[A-Z0-9&-]{1,20}$/.test(symbol.trim().toUpperCase());
}

export function compareSemver(a, b) {
  const pa = String(a).split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b).split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] || 0) > (pb[i] || 0)) return 1;
    if ((pa[i] || 0) < (pb[i] || 0)) return -1;
  }
  return 0;
}

export function isValidSemver(version) {
  return typeof version === 'string' && /^\d+\.\d+\.\d+$/.test(version.trim());
}

function normCDF(x) {
  const sign = x >= 0 ? 1 : -1;
  const absX = Math.abs(x) / Math.sqrt(2);
  const t = 1 / (1 + 0.3275911 * absX);
  const y =
    1 -
    ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t +
      0.254829592) *
      t *
      Math.exp(-absX * absX);
  return 0.5 * (1 + sign * y);
}

function normPDF(x) {
  return Math.exp(-0.5 * x * x) / Math.sqrt(2 * Math.PI);
}

export function calcGreeks(spot, strike, daysToExpiry, ivDecimal, rate = 0.068) {
  const s = Number(spot);
  const k = Number(strike);
  const sigma = Math.max(Number(ivDecimal) || 0, 0.01);
  const T = Math.max((Number(daysToExpiry) || 0.25) / 365, 1 / 3650);
  if (!(s > 0) || !(k > 0)) {
    return {
      callPrice: 0,
      putPrice: 0,
      callDelta: 0,
      putDelta: 0,
      gamma: 0,
      callTheta: 0,
      putTheta: 0,
      vega: 0,
    };
  }
  const sqrtT = Math.sqrt(T);
  const d1 = (Math.log(s / k) + (rate + 0.5 * sigma * sigma) * T) / (sigma * sqrtT);
  const d2 = d1 - sigma * sqrtT;

  const callPrice = s * normCDF(d1) - k * Math.exp(-rate * T) * normCDF(d2);
  const putPrice = k * Math.exp(-rate * T) * normCDF(-d2) - s * normCDF(-d1);
  const callDelta = normCDF(d1);
  const putDelta = callDelta - 1;
  const gamma = normPDF(d1) / (s * sigma * sqrtT);
  const vega = (s * normPDF(d1) * sqrtT) / 100;
  const callTheta =
    (-(s * normPDF(d1) * sigma) / (2 * sqrtT) - rate * k * Math.exp(-rate * T) * normCDF(d2)) / 365;
  const putTheta =
    (-(s * normPDF(d1) * sigma) / (2 * sqrtT) + rate * k * Math.exp(-rate * T) * normCDF(-d2)) / 365;

  return {
    callPrice: Math.max(0.05, Number(callPrice.toFixed(2))),
    putPrice: Math.max(0.05, Number(putPrice.toFixed(2))),
    callDelta: Number(callDelta.toFixed(2)),
    putDelta: Number(putDelta.toFixed(2)),
    gamma: Number(gamma.toFixed(5)),
    callTheta: Number(callTheta.toFixed(2)),
    putTheta: Number(putTheta.toFixed(2)),
    vega: Number(vega.toFixed(2)),
  };
}

export function computeMaxPain(chain) {
  if (!Array.isArray(chain) || !chain.length) return 0;
  let best = chain[0].strike;
  let minLoss = Infinity;
  for (const cand of chain) {
    let loss = 0;
    for (const r of chain) {
      if (cand.strike > r.strike) loss += (cand.strike - r.strike) * (r.callOI || 0);
      if (cand.strike < r.strike) loss += (r.strike - cand.strike) * (r.putOI || 0);
    }
    if (loss < minLoss) {
      minLoss = loss;
      best = cand.strike;
    }
  }
  return best;
}

export function estimateDaysToExpiry(expiryStr) {
  if (!expiryStr) return 3;
  const d = new Date(expiryStr);
  if (Number.isNaN(d.getTime())) return 3;
  const diffDays = (d.getTime() - Date.now()) / (1000 * 60 * 60 * 24);
  return Math.max(0.15, diffDays);
}
