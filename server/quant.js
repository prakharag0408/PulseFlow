/**
 * Shared pure trading math & validation helpers (zero dependencies).
 * Includes Black-Scholes pricing, Greeks, Newton-Raphson/Bisection Implied Volatility solver,
 * Strike Theta Carry calculator, and full-chain Max Pain.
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
  const dteNum = Number(daysToExpiry);
  const T = Math.max((Number.isFinite(dteNum) ? dteNum : 0.25) / 365, 1 / (365 * 24)); // min 1 hour on 0DTE expiry day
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
  // Daily theta decay (points lost per calendar day, capped to option theoretical value on 0DTE)
  const rawCallTheta =
    (-(s * normPDF(d1) * sigma) / (2 * sqrtT) - rate * k * Math.exp(-rate * T) * normCDF(d2)) / 365;
  const rawPutTheta =
    (-(s * normPDF(d1) * sigma) / (2 * sqrtT) + rate * k * Math.exp(-rate * T) * normCDF(-d2)) / 365;

  const safeCall = Math.max(0.05, callPrice);
  const safePut = Math.max(0.05, putPrice);

  return {
    callPrice: Number(safeCall.toFixed(2)),
    putPrice: Number(safePut.toFixed(2)),
    callDelta: Number(callDelta.toFixed(2)),
    putDelta: Number(putDelta.toFixed(2)),
    gamma: Number(gamma.toFixed(5)),
    callTheta: Number(Math.max(-safeCall, rawCallTheta).toFixed(2)),
    putTheta: Number(Math.max(-safePut, rawPutTheta).toFixed(2)),
    vega: Number(vega.toFixed(2)),
  };
}

/**
 * Solves Black-Scholes Implied Volatility (decimal, e.g. 0.145 = 14.5%)
 * directly from a real live option market LTP using bisection + Newton refinement.
 * Returns 0 when marketPrice <= intrinsic value or invalid.
 */
export function calcImpliedVol(marketPrice, spot, strike, daysToExpiry, isCall = true, rate = 0.068) {
  const mkt = Number(marketPrice);
  const s = Number(spot);
  const k = Number(strike);
  if (!(mkt > 0.05) || !(s > 0) || !(k > 0)) return 0;

  const dteNum = Number(daysToExpiry);
  const T = Math.max((Number.isFinite(dteNum) ? dteNum : 0.25) / 365, 1 / (365 * 24));
  const discK = k * Math.exp(-rate * T);
  const intrinsic = isCall ? Math.max(0, s - discK) : Math.max(0, discK - s);
  if (mkt <= intrinsic + 0.02) return 0;

  let low = 0.01;
  let high = 3.0;
  for (let iter = 0; iter < 28; iter++) {
    const mid = 0.5 * (low + high);
    const g = calcGreeks(s, k, T * 365, mid, rate);
    const theo = isCall ? g.callPrice : g.putPrice;
    if (Math.abs(theo - mkt) < 0.02) return Number(mid.toFixed(4));
    if (theo > mkt) high = mid;
    else low = mid;
  }
  return Number((0.5 * (low + high)).toFixed(4));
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

/**
 * Computes exact fractional days remaining until 15:30 IST on expiryStr.
 * Handles 0DTE expiry afternoon accurately (min 1 hour = 0.0417 days) so IV & Theta stay real.
 */
export function estimateDaysToExpiry(expiryStr, nowMs = Date.now()) {
  if (!expiryStr) return 3;
  const trimmed = String(expiryStr).trim();
  // Match YYYY-MM-DD or DD-MMM-YYYY and anchor to 15:30:00+05:30 (IST market close)
  let isoDate = '';
  const mIso = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (mIso) {
    isoDate = `${mIso[1]}-${mIso[2]}-${mIso[3]}`;
  } else {
    const mNse = trimmed.match(/^(\d{1,2})-([A-Za-z]{3})-(\d{4})$/);
    if (mNse) {
      const months = ['jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec'];
      const mi = months.indexOf(mNse[2].toLowerCase());
      if (mi >= 0) {
        isoDate = `${mNse[3]}-${String(mi + 1).padStart(2, '0')}-${String(mNse[1]).padStart(2, '0')}`;
      }
    }
  }
  const expiryCloseMs = isoDate
    ? Date.parse(`${isoDate}T15:30:00+05:30`)
    : Date.parse(trimmed);
  if (Number.isNaN(expiryCloseMs)) return 3;
  const diffDays = (expiryCloseMs - nowMs) / (1000 * 60 * 60 * 24);
  return Math.max(1 / 24, Number(diffDays.toFixed(4)));
}

/**
 * Computes per-strike extrinsic time value & writer theta carry (₹ Lakhs/day)
 * so traders immediately see which strike carries the highest Theta decay.
 */
export function computeStrikeThetaInfo(spot, strike, callLTP, putLTP, callTheta, putTheta, callOI, putOI) {
  const ceIntrinsic = Math.max(0, spot - strike);
  const peIntrinsic = Math.max(0, strike - spot);
  const callExtrinsic = Number(Math.max(0, (Number(callLTP) || 0) - ceIntrinsic).toFixed(2));
  const putExtrinsic = Number(Math.max(0, (Number(putLTP) || 0) - peIntrinsic).toFixed(2));
  const totalThetaPts = Number((Math.abs(Number(callTheta) || 0) + Math.abs(Number(putTheta) || 0)).toFixed(2));
  // Total daily theta pool in ₹ Lakhs across open contracts at this strike
  const thetaPoolLakhs = Number(
    ((Math.abs(Number(callTheta) || 0) * (Number(callOI) || 0) +
      Math.abs(Number(putTheta) || 0) * (Number(putOI) || 0)) /
      100000).toFixed(2)
  );
  return {
    callExtrinsic,
    putExtrinsic,
    totalExtrinsic: Number((callExtrinsic + putExtrinsic).toFixed(2)),
    totalThetaPts,
    thetaPoolLakhs,
  };
}
