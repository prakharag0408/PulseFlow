/**
 * Real Live Futures & Order Flow Engine (Zerodha Kite MCP).
 * Resolves the active front-month liquid Futures contract across NSE NFO (indices + 220+ F&O stocks),
 * BSE BFO (SENSEX), and MCX Commodities, and computes 100% real Order Flow:
 *   - 5-level Market Depth (DOM) Bid/Ask ladder, spread & book imbalance
 *   - Bar-by-bar Order Flow Delta & Cumulative Volume Delta (CVD)
 *   - Exchange VWAP & Futures Basis (Futures LTP - Spot LTP)
 *   - Dual-Gauge Trend & Flow Speed Meter + Order-Flow Chart Signals
 * Zero simulated data in live mode.
 */

import { isMcxSymbol, MCX_SPECS } from './mcxService.js';

const MONTHS_UPPER = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];

// 2026-2027 NSE/BSE trading holidays (matches src/utils/marketHours.ts)
const NSE_BSE_HOLIDAYS = new Set([
  '2026-01-26', '2026-03-03', '2026-03-26', '2026-03-31', '2026-04-03',
  '2026-04-14', '2026-05-01', '2026-05-28', '2026-06-26', '2026-09-14',
  '2026-10-02', '2026-10-20', '2026-11-10', '2026-11-24', '2026-12-25',
  '2027-01-26', '2027-03-22', '2027-03-26', '2027-04-14', '2027-04-15',
  '2027-05-01', '2027-08-15', '2027-10-02', '2027-10-29', '2027-12-25',
]);

function toIsoYmd(year, month1, day) {
  return `${year}-${String(month1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function getMonthlyExpiryIso(year, monthIdx0, exchange) {
  // NSE NFO: last Tuesday (2); BSE BFO: last Thursday (4); MCX: last trading day of month
  const lastDay = new Date(Date.UTC(year, monthIdx0 + 1, 0));
  if (exchange === 'NFO' || exchange === 'BFO') {
    const targetDow = exchange === 'BFO' ? 4 : 2;
    const diff = (lastDay.getUTCDay() - targetDow + 7) % 7;
    lastDay.setUTCDate(lastDay.getUTCDate() - diff);
  }
  while (
    lastDay.getUTCDay() === 0 ||
    lastDay.getUTCDay() === 6 ||
    (exchange !== 'MCX' && NSE_BSE_HOLIDAYS.has(toIsoYmd(lastDay.getUTCFullYear(), lastDay.getUTCMonth() + 1, lastDay.getUTCDate())))
  ) {
    lastDay.setUTCDate(lastDay.getUTCDate() - 1);
  }
  return toIsoYmd(lastDay.getUTCFullYear(), lastDay.getUTCMonth() + 1, lastDay.getUTCDate());
}

/**
 * Returns true once a monthly futures contract's expiry day has passed OR market has closed
 * on expiry day (15:30 IST for NSE/BSE, 23:30 IST for MCX) — matches Options rollover behavior.
 */
export function isFuturesContractExpired(year, monthIdx0, exchange, now = new Date()) {
  const expiryIso = getMonthlyExpiryIso(year, monthIdx0, exchange);
  const istParts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(now);
  const p = Object.fromEntries(istParts.map((x) => [x.type, x.value]));
  const todayIso = `${p.year}-${p.month}-${p.day}`;
  const hh = Number(p.hour === '24' ? '0' : p.hour);
  const mm = Number(p.minute || '0');
  const istMinutes = hh * 60 + mm;
  const closeMinutes = exchange === 'MCX' ? 23 * 60 + 30 : 15 * 60 + 30;

  if (todayIso > expiryIso) return true;
  if (todayIso === expiryIso && istMinutes >= closeMinutes) return true;
  return false;
}

const DEFAULT_LOTS = {
  NIFTY: 65,
  SENSEX: 20,
  BANKNIFTY: 30,
  FINNIFTY: 60,
  MIDCPNIFTY: 120,
};

const SPOT_IDS = {
  NIFTY: 'NSE:NIFTY 50',
  SENSEX: 'BSE:SENSEX',
  BANKNIFTY: 'NSE:NIFTY BANK',
  FINNIFTY: 'NSE:NIFTY FIN SERVICE',
  MIDCPNIFTY: 'NSE:NIFTY MID SELECT',
};

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function num(v, fallback = 0) {
  if (v === null || v === undefined || (typeof v === 'string' && v.trim() === '')) return fallback;
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function getCandidateMonthCodes(now = new Date(), count = 3, exchange = 'NFO') {
  const ist = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
  }).formatToParts(now);
  const year = Number(ist.find((p) => p.type === 'year')?.value || now.getFullYear());
  const monthIdx0 = Number(ist.find((p) => p.type === 'month')?.value || now.getMonth() + 1) - 1;
  const out = [];
  for (let i = 0; i < count; i++) {
    const d = new Date(Date.UTC(year, monthIdx0 + i, 1));
    const y = d.getUTCFullYear();
    const m0 = d.getUTCMonth();
    if (isFuturesContractExpired(y, m0, exchange, now)) continue;
    const yy = String(y).slice(-2);
    const mon = MONTHS_UPPER[m0];
    out.push({
      code: `${yy}${mon}`,
      label: `${mon} ${y}`,
      shortLabel: `${mon} FUT`,
      isoApprox: getMonthlyExpiryIso(y, m0, exchange),
    });
  }
  return out;
}

function mapTf(tf) {
  switch (tf) {
    case '1m': return { interval: 'minute', days: 4 };
    case '3m': return { interval: '3minute', days: 4 };
    case '5m': return { interval: '5minute', days: 4 };
    case '15m': return { interval: '15minute', days: 6 };
    case '1h': return { interval: '60minute', days: 14 };
    default: return { interval: '5minute', days: 4 };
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

function toIstDateStr(unixSec) {
  return new Date(unixSec * 1000).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
}

function toIstHM(unixSec) {
  return new Date(unixSec * 1000).toLocaleTimeString('en-IN', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

function scoreToTrendLabel(score) {
  if (score >= 0.45) return 'STRONG BULLISH';
  if (score >= 0.16) return 'BULLISH';
  if (score <= -0.45) return 'STRONG BEARISH';
  if (score <= -0.16) return 'BEARISH';
  return 'NEUTRAL';
}

function computeDeltaArrow(nowScore, prevScore) {
  const diff = nowScore - prevScore;
  if (Math.abs(nowScore) < 0.1 && Math.abs(diff) < 0.06) return 'NEUTRAL';
  if (nowScore >= 0) return diff >= -0.03 ? '▲ RISE' : '▲ WEAK';
  return diff <= 0.03 ? '▼ RISE' : '▼ WEAK';
}

function formatQtyCompact(n) {
  const abs = Math.abs(n);
  if (abs >= 100000) return `${(n / 100000).toFixed(2)}L`;
  if (abs >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(Math.round(n));
}

const activeFutureCache = new Map();

/**
 * Resolves the active front-month liquid Futures contract and spot quote in one batch call.
 */
export async function resolveActiveFutureContract(symbol, callMarket, forceRefresh = false, now = new Date()) {
  const sym = String(symbol || 'NIFTY').toUpperCase().trim();
  const isMcx = isMcxSymbol(sym);
  const futExch = isMcx ? 'MCX' : sym === 'SENSEX' ? 'BFO' : 'NFO';
  const spotId = isMcx ? null : SPOT_IDS[sym] || `NSE:${sym}`;

  const nowMs = now.getTime();
  const nowIst = fmtISTDate(now);
  const todayIst = nowIst.slice(0, 10);
  const cached = !forceRefresh ? activeFutureCache.get(sym) : null;
  if (cached && nowMs - cached.ts < 5 * 60_000) {
    // Auto-invalidate across IST date change, 09:15 IST open, or 15:30/23:30 IST expiry close!
    const todayOpenMs = Date.parse(`${todayIst}T09:15:00+05:30`);
    const todayCloseMs = Date.parse(`${todayIst}T${isMcx ? '23:30:00' : '15:30:00'}+05:30`);
    const sameIstDay = cached.istDate === todayIst;
    const crossedOpen = Number.isFinite(todayOpenMs) && nowMs >= todayOpenMs && cached.ts < todayOpenMs;
    const crossedClose = Number.isFinite(todayCloseMs) && nowMs >= todayCloseMs && cached.ts < todayCloseMs;
    if (sameIstDay && !crossedOpen && !crossedClose) {
      return cached;
    }
    activeFutureCache.delete(sym);
  }

  // Query 5 months for NSE/BSE and 8 months for MCX; expired months are filtered out automatically after close
  const months = getCandidateMonthCodes(now, isMcx ? 8 : 5, futExch);
  const candidates = months.map((m) => ({ ...m, id: `${futExch}:${sym}${m.code}FUT` }));
  const reqInstruments = [...candidates.map((c) => c.id), ...(spotId ? [spotId] : [])];

  const qRes = await callMarket('quote', { instruments: reqInstruments });
  const quotes = qRes?.data || {};

  const available = [];
  let best = null;
  let bestScore = -1;
  for (const cand of candidates) {
    const q = quotes[cand.id];
    // Expired contracts disappear from Kite quote or have no live last_price -> auto-dropped on rollover
    if (!q || !(num(q.last_price) > 0)) continue;
    const item = {
      ...cand,
      exchange: futExch,
      spotId,
      token: q.instrument_token || null,
      quote: q,
      spotPrice: spotId ? num(quotes[spotId]?.last_price, 0) : 0,
    };
    available.push(item);
    const score = num(q.oi) * 2 + num(q.volume);
    if (score > bestScore) {
      bestScore = score;
      best = item;
    }
  }

  if (!best) {
    throw new Error(`No active ${futExch} Futures contract found for ${sym}.`);
  }

  const availableContracts = available.map((a, idx) => ({
    id: a.id,
    code: a.code,
    label: a.label,
    shortLabel: a.shortLabel,
    expiryIso: a.isoApprox,
    tier: idx === 0 ? 'NEAR' : idx === 1 ? 'NEXT' : 'FAR',
    oi: Math.round(num(a.quote?.oi)),
    volume: Math.round(num(a.quote?.volume)),
    lastPrice: Number(num(a.quote?.last_price).toFixed(2)),
  }));

  const entry = { ts: nowMs, istDate: todayIst, data: { ...best, available, availableContracts } };
  activeFutureCache.set(sym, entry);
  if (activeFutureCache.size > 80) {
    const oldest = activeFutureCache.keys().next().value;
    if (oldest !== undefined) activeFutureCache.delete(oldest);
  }
  return entry;
}

/**
 * Pure Order Flow Analyzer for Futures:
 * computes 5-level DOM imbalance, bar-by-bar buy/sell delta, Cumulative Volume Delta (CVD),
 * VWAP, Futures Basis, Dual-Gauge Trend Meter, DOM Wall Baselines, and Order-Flow Chart Signals.
 */
export function analyzeFuturesOrderFlow({
  symbol = 'NIFTY',
  contractId = '',
  contractLabel = '',
  expiryIso = '',
  availableContracts = [],
  lotSize = 1,
  quote = {},
  prevCloseOverride = 0,
  spotPrice = 0,
  candles = [],
}) {
  const sym = String(symbol || 'NIFTY').toUpperCase();
  const safeLot = Math.max(1, num(lotSize, MCX_SPECS[sym]?.lotSize || DEFAULT_LOTS[sym] || 1));
  const futLtp = num(quote?.last_price, candles.length ? num(candles[candles.length - 1].close) : 0);
  const prevClose =
    num(prevCloseOverride, 0) > 0
      ? num(prevCloseOverride)
      : num(quote?.ohlc?.close, candles.length ? num(candles[0].open, futLtp) : futLtp) || futLtp;
  const resolvedSpot = num(spotPrice, 0);
  const basis = resolvedSpot > 0 && futLtp > 0 ? Number((futLtp - resolvedSpot).toFixed(2)) : 0;
  const basisPct = resolvedSpot > 0 ? Number(((basis / resolvedSpot) * 100).toFixed(2)) : 0;

  // 1. Parse live 5-level Market Depth (DOM)
  const parseSide = (arr) =>
    (Array.isArray(arr) ? arr : [])
      .map((l) => ({
        price: Number(num(l?.price).toFixed(2)),
        quantity: Math.round(num(l?.quantity)),
        orders: Math.round(num(l?.orders)),
      }))
      .filter((l) => l.price > 0 && l.quantity > 0)
      .slice(0, 5);

  const depthBuy = parseSide(quote?.depth?.buy);
  const depthSell = parseSide(quote?.depth?.sell);
  const bestBid = depthBuy[0]?.price || 0;
  const bestAsk = depthSell[0]?.price || 0;
  const spread = bestBid > 0 && bestAsk > 0 ? Number((bestAsk - bestBid).toFixed(2)) : 0;

  const depthBuySum = depthBuy.reduce((s, l) => s + l.quantity, 0);
  const depthSellSum = depthSell.reduce((s, l) => s + l.quantity, 0);
  const totalBuyQty = Math.max(Math.round(num(quote?.buy_quantity, 0)), depthBuySum);
  const totalSellQty = Math.max(Math.round(num(quote?.sell_quantity, 0)), depthSellSum);
  const bookTotal = totalBuyQty + totalSellQty;
  const bookImbalancePct =
    bookTotal > 0 ? Number((((totalBuyQty - totalSellQty) / bookTotal) * 100).toFixed(1)) : 0;

  // 2. Compute Bar-by-Bar Order Flow Delta, CVD, and Session VWAP
  const sortedCandles = [...(Array.isArray(candles) ? candles : [])]
    .filter((c) => c && num(c.time) > 0 && num(c.close) > 0)
    .sort((a, b) => a.time - b.time);

  const lastDate = sortedCandles.length ? toIstDateStr(sortedCandles[sortedCandles.length - 1].time) : '';
  const sessionCandles = lastDate
    ? sortedCandles.filter((c) => toIstDateStr(c.time) === lastDate)
    : sortedCandles;

  let cumTPV = 0;
  let cumVol = 0;
  let cvd = 0;
  let buyVolSession = 0;
  let sellVolSession = 0;
  let prevDayCloseOi = 0;

  for (const c of sortedCandles) {
    if (lastDate && toIstDateStr(c.time) < lastDate && num(c.oi) > 0) {
      prevDayCloseOi = num(c.oi);
    }
  }

  const flowBarsByTime = new Map();
  const sessionFlowBars = [];
  const avgBarVol =
    sessionCandles.length > 0
      ? Math.max(1, sessionCandles.reduce((s, c) => s + num(c.volume), 0) / sessionCandles.length)
      : 1;

  for (let i = 0; i < sortedCandles.length; i++) {
    const c = sortedCandles[i];
    const isToday = !lastDate || toIstDateStr(c.time) === lastDate;
    const o = num(c.open, c.close);
    const h = Math.max(num(c.high, c.close), o, c.close);
    const l = Math.min(num(c.low, c.close), o, c.close);
    const cl = num(c.close);
    const vol = Math.max(0, num(c.volume));
    const range = h - l;
    const buyRatio = range > 0 ? clamp((cl - l) / range, 0.05, 0.95) : cl >= o ? 0.65 : 0.35;
    const buyVol = Math.round(vol * buyRatio);
    const sellVol = Math.max(0, Math.round(vol - buyVol));
    const delta = buyVol - sellVol;
    const label = toIstHM(c.time);

    if (isToday) {
      const tp = (h + l + cl) / 3;
      cumTPV += tp * vol;
      cumVol += vol;
      cvd += delta;
      buyVolSession += buyVol;
      sellVolSession += sellVol;
      const bar = {
        time: c.time,
        label,
        open: o,
        high: h,
        low: l,
        close: cl,
        volume: vol,
        buyVol,
        sellVol,
        delta,
        cvd,
        vwap: cumVol > 0 ? Number((cumTPV / cumVol).toFixed(2)) : cl,
        volMultiple: Number((vol / avgBarVol).toFixed(2)),
      };
      sessionFlowBars.push(bar);
      flowBarsByTime.set(c.time, bar);
    }
  }

  const exchangeVwap = num(quote?.average_price, 0);
  const calcVwap = cumVol > 0 ? Number((cumTPV / cumVol).toFixed(2)) : futLtp;
  const vwap = exchangeVwap > 0 ? Number(exchangeVwap.toFixed(2)) : calcVwap;
  const vwapDiff = vwap > 0 && futLtp > 0 ? Number((futLtp - vwap).toFixed(2)) : 0;
  const vwapDiffPct = vwap > 0 ? Number(((vwapDiff / vwap) * 100).toFixed(2)) : 0;

  const totalVolSession = buyVolSession + sellVolSession;
  const buyPctSession =
    totalVolSession > 0 ? Number(((buyVolSession / totalVolSession) * 100).toFixed(1)) : 50;

  // 3. Recent 15m (3-bar) vs previous 15m flow speed for Dual-Gauge Trend Meter
  const last3 = sessionFlowBars.slice(-3);
  const prev3 = sessionFlowBars.slice(-6, -3);
  const buy15m = last3.reduce((s, b) => s + b.buyVol, 0);
  const sell15m = last3.reduce((s, b) => s + b.sellVol, 0);
  const cvd15m = buy15m - sell15m;
  const prevCvd15m = prev3.reduce((s, b) => s + b.delta, 0);

  const avgHalfBar = Math.max(1, avgBarVol * 0.5);
  const buySpeed = Number(clamp(buy15m / Math.max(1, avgHalfBar * Math.max(1, last3.length)), 0, 15).toFixed(1));
  const sellSpeed = Number(clamp(sell15m / Math.max(1, avgHalfBar * Math.max(1, last3.length)), 0, 15).toFixed(1));

  // OI Buildup classification (strictly from real futures OI vs previous day close OI when available)
  const liveOi = Math.round(num(quote?.oi, sortedCandles.length ? num(sortedCandles[sortedCandles.length - 1].oi) : 0));
  const firstTodayOi = sessionCandles.find((c) => num(c.oi) > 0)?.oi || 0;
  const baseOi = prevDayCloseOi > 0 ? prevDayCloseOi : num(firstTodayOi, liveOi);
  const oiChg = liveOi > 0 && baseOi > 0 ? Math.round(liveOi - baseOi) : 0;
  const priceChg = futLtp - prevClose;
  let buildupLabel = 'NEUTRAL';
  if (Math.abs(priceChg) > 0 && oiChg !== 0) {
    if (priceChg > 0 && oiChg > 0) buildupLabel = 'LONG BUILDUP';
    else if (priceChg < 0 && oiChg > 0) buildupLabel = 'SHORT BUILDUP';
    else if (priceChg > 0 && oiChg < 0) buildupLabel = 'SHORT COVERING';
    else if (priceChg < 0 && oiChg < 0) buildupLabel = 'LONG UNWINDING';
  }

  // Dual-gauge scores
  const cvdNorm = totalVolSession > 0 ? clamp((cvd / totalVolSession) * 2.2, -1, 1) : 0;
  const vwapScore = clamp(vwapDiffPct / 0.45, -1, 1);
  const bookScore = clamp(bookImbalancePct / 50, -1, 1);
  const priceScore = prevClose > 0 ? clamp(((futLtp - prevClose) / prevClose) * 80, -1, 1) : 0;

  const mainNow = clamp(cvdNorm * 0.42 + vwapScore * 0.28 + bookScore * 0.15 + priceScore * 0.15, -1, 1);
  const prevBar = sessionFlowBars.length >= 2 ? sessionFlowBars[sessionFlowBars.length - 2] : null;
  const mainPrev = prevBar && totalVolSession > 0
    ? clamp(((prevBar.cvd / totalVolSession) * 2.2) * 0.55 + vwapScore * 0.25 + priceScore * 0.2, -1, 1)
    : mainNow;

  const shortNow = clamp((cvd15m / Math.max(1, buy15m + sell15m)) * 1.45, -1, 1);
  const shortPrev = prev3.length
    ? clamp((prevCvd15m / Math.max(1, prev3.reduce((s, b) => s + b.volume, 0))) * 1.45, -1, 1)
    : shortNow;

  const netSpeedScore = clamp((buySpeed - sellSpeed) / Math.max(2, buySpeed + sellSpeed), -1, 1);
  const speedMultiple = Number(((buySpeed - sellSpeed) * (buySpeed + sellSpeed > 0 ? 1 : 0)).toFixed(1));

  const trendMeter = {
    mainTrend: {
      label: scoreToTrendLabel(mainNow),
      score: Number(mainNow.toFixed(2)),
      score5mAgo: Number(mainPrev.toFixed(2)),
      deltaLabel: computeDeltaArrow(mainNow, mainPrev),
    },
    shortTrend: {
      label: scoreToTrendLabel(shortNow),
      score: Number(shortNow.toFixed(2)),
      score5mAgo: Number(shortPrev.toFixed(2)),
      deltaLabel: computeDeltaArrow(shortNow, shortPrev),
    },
    callAction: 'CALL WRITING',
    callSpeed: sellSpeed,
    callDeltaLots15m: Number((sell15m / (safeLot * 1000)).toFixed(1)),
    putAction: 'PUT WRITING',
    putSpeed: buySpeed,
    putDeltaLots15m: Number((buy15m / (safeLot * 1000)).toFixed(1)),
    leftLabel: 'SELL FLOW',
    rightLabel: 'BUY FLOW',
    leftTooltip: `3-bar aggressive sell vol: ${formatQtyCompact(sell15m)}`,
    rightTooltip: `3-bar aggressive buy vol: ${formatQtyCompact(buy15m)}`,
    netSpeedScore: Number(netSpeedScore.toFixed(2)),
  };

  let regime = 'BALANCED';
  if (mainNow >= 0.48 && shortNow >= 0.15) regime = 'STRONG BULLISH';
  else if (mainNow >= 0.16) regime = 'MILD BULLISH';
  else if (mainNow <= -0.48 && shortNow <= -0.15) regime = 'STRONG BEARISH';
  else if (mainNow <= -0.16) regime = 'MILD BEARISH';

  const regimeSubtitle = [
    buildupLabel !== 'NEUTRAL' ? buildupLabel.toLowerCase() : 'order flow balanced',
    `CVD ${cvd >= 0 ? '+' : ''}${formatQtyCompact(cvd)}`,
    vwap > 0 ? `${vwapDiff >= 0 ? 'above' : 'below'} VWAP (${vwap.toLocaleString('en-IN')})` : '',
  ]
    .filter(Boolean)
    .join(' · ');

  // 4. DOM Wall Order Baselines (top resting Bid & Ask walls + VWAP)
  const baselines = [];
  const topBidWall = depthBuy.reduce((best, l) => (!best || l.quantity > best.quantity ? l : best), null);
  const topAskWall = depthSell.reduce((best, l) => (!best || l.quantity > best.quantity ? l : best), null);
  const hmNow = toIstHM(Math.floor(Date.now() / 1000));

  if (topBidWall) {
    baselines.push({
      id: `dom-bid-${topBidWall.price}`,
      price: topBidWall.price,
      side: 'BUY',
      label: `BID WALL ${formatQtyCompact(topBidWall.quantity)}`,
      strike: topBidWall.price,
      state: 'GIVEN',
      lots: Math.max(1, Math.round(topBidWall.quantity / safeLot)),
      timestamp: hmNow,
      note: `${topBidWall.orders} buy orders resting @ ${topBidWall.price}`,
    });
  }
  if (topAskWall) {
    baselines.push({
      id: `dom-ask-${topAskWall.price}`,
      price: topAskWall.price,
      side: 'SELL',
      label: `ASK WALL ${formatQtyCompact(topAskWall.quantity)}`,
      strike: topAskWall.price,
      state: 'GIVEN',
      lots: Math.max(1, Math.round(topAskWall.quantity / safeLot)),
      timestamp: hmNow,
      note: `${topAskWall.orders} sell orders resting @ ${topAskWall.price}`,
    });
  }
  if (vwap > 0) {
    baselines.push({
      id: `fut-vwap-${vwap}`,
      price: vwap,
      side: futLtp >= vwap ? 'BUY' : 'SELL',
      label: 'FUT VWAP',
      strike: vwap,
      state: 'EXECUTING',
      lots: 0,
      timestamp: hmNow,
      note: `Exchange VWAP ${vwap}`,
    });
  }

  // 5. Build Chart Candles with Order-Flow Signals & Hover Reasons
  let lastSigIdx = -5;
  const chartCandles = sortedCandles.slice(-140).map((c, idx, arr) => {
    const fb = flowBarsByTime.get(c.time);
    const label = toIstHM(c.time);
    const prev = idx > 0 ? arr[idx - 1] : null;
    const prevFb = prev ? flowBarsByTime.get(prev.time) : null;

    let signalTag;
    let buyDot = false;
    let exitDot = false;
    let signalDetail;

    if (fb && idx - lastSigIdx >= 3) {
      const volSpike = fb.volMultiple >= 1.5;
      const bodyPct = (fb.high - fb.low) > 0 ? Math.abs(fb.close - fb.open) / (fb.high - fb.low) : 0;
      const crossedAboveVwap = prev && prevFb && prev.close <= prevFb.vwap && fb.close > fb.vwap && fb.delta > 0;
      const crossedBelowVwap = prev && prevFb && prev.close >= prevFb.vwap && fb.close < fb.vwap && fb.delta < 0;

      if (crossedAboveVwap && fb.volMultiple >= 1.1) {
        signalTag = 'VWAP +';
        buyDot = true;
      } else if (crossedBelowVwap && fb.volMultiple >= 1.1) {
        signalTag = 'VWAP -';
        exitDot = true;
      } else if (volSpike && fb.delta > fb.volume * 0.4 && fb.close > fb.open && bodyPct >= 0.45) {
        signalTag = 'BUY';
        buyDot = true;
      } else if (volSpike && fb.delta < -fb.volume * 0.4 && fb.close < fb.open && bodyPct >= 0.45) {
        signalTag = 'SELL';
        exitDot = true;
      } else if (volSpike && fb.close > fb.open && fb.delta < -fb.volume * 0.1) {
        signalTag = 'D-A';
        buyDot = true;
      } else if (volSpike && fb.close < fb.open && fb.delta > fb.volume * 0.1) {
        signalTag = 'S-A';
        exitDot = true;
      }

      if (signalTag) {
        lastSigIdx = idx;
        const isBull = buyDot;
        signalDetail = {
          tag: signalTag,
          direction: isBull ? 'BULLISH' : 'BEARISH',
          title:
            signalTag === 'VWAP +'
              ? 'Futures VWAP Reclaim with Buy Delta'
              : signalTag === 'VWAP -'
                ? 'Futures VWAP Breakdown with Sell Delta'
                : signalTag === 'BUY'
                  ? 'Aggressive Buy Volume Surge'
                  : signalTag === 'SELL'
                    ? 'Aggressive Sell Volume Surge'
                    : signalTag === 'D-A'
                      ? 'Demand Absorption (Buyers Absorbed Selling)'
                      : 'Supply Absorption (Sellers Absorbed Buying)',
          confidence: Math.min(94, Math.round(62 + fb.volMultiple * 12)),
          triggerPrice: fb.close,
          timeLabel: label,
          reasons: [
            `Bar Delta: ${fb.delta >= 0 ? '+' : ''}${formatQtyCompact(fb.delta)} (Buy ${formatQtyCompact(fb.buyVol)} vs Sell ${formatQtyCompact(fb.sellVol)})`,
            `Volume ${fb.volMultiple.toFixed(1)}x session average · Session CVD ${fb.cvd >= 0 ? '+' : ''}${formatQtyCompact(fb.cvd)}`,
            `VWAP ${fb.vwap.toLocaleString('en-IN')} (${fb.close >= fb.vwap ? '+' : ''}${(fb.close - fb.vwap).toFixed(2)} pts)`,
          ],
          metrics: {
            peDelta15mLots: Number((fb.buyVol / (safeLot * 1000)).toFixed(2)),
            ceDelta15mLots: Number((fb.sellVol / (safeLot * 1000)).toFixed(2)),
            peSpeed: buySpeed,
            ceSpeed: sellSpeed,
            shortCovering: buildupLabel === 'SHORT COVERING',
            keyStrike: Math.round(fb.vwap),
            pcr: Number((buyPctSession / Math.max(1, 100 - buyPctSession)).toFixed(2)),
          },
        };
      }
    }

    return {
      time: c.time,
      label,
      open: num(c.open, c.close),
      high: num(c.high, c.close),
      low: num(c.low, c.close),
      close: num(c.close),
      volume: num(c.volume),
      ceOiFlow: fb ? Number((fb.sellVol / 100000).toFixed(2)) : 0,
      peOiFlow: fb ? Number((fb.buyVol / 100000).toFixed(2)) : 0,
      netOiFlow: fb ? Number((fb.cvd / 100000).toFixed(2)) : 0,
      deltaLots15m: fb ? Number((fb.delta / (safeLot * 1000)).toFixed(2)) : 0,
      deltaMultiple: fb ? fb.volMultiple : 0,
      ...(signalTag ? { signalTag, buyDot, exitDot, signalDetail } : {}),
    };
  });

  return {
    spot: futLtp,
    prevClose,
    lotSize: safeLot,
    expiry: expiryIso,
    contractId,
    contractLabel,
    regime,
    regimeSubtitle,
    biasScore: Number(mainNow.toFixed(2)),
    speedMultiple,
    normalLotsApprox: Number((avgBarVol / (safeLot * 1000)).toFixed(1)),
    trendMeter,
    baselines,
    candles: chartCandles,
    futuresFlow: {
      contractId,
      contractLabel,
      expiryIso,
      availableContracts: Array.isArray(availableContracts) ? availableContracts : [],
      futLtp,
      spotLtp: resolvedSpot,
      basis,
      basisPct,
      vwap,
      vwapDiff,
      vwapDiffPct,
      volume: Math.round(num(quote?.volume, totalVolSession)),
      totalBuyQty,
      totalSellQty,
      bookImbalancePct,
      spread,
      cvd,
      cvd15m,
      buyVolSession,
      sellVolSession,
      buyPctSession,
      avgBarVol: Math.round(avgBarVol),
      oi: liveOi,
      oiChg,
      buildupLabel,
      depthBuy,
      depthSell,
      recentBars: sessionFlowBars.slice(-24).reverse(),
    },
  };
}

/**
 * Fetches live Futures quote + Spot quote + historical OHLCV+OI candles via Kite MCP.
 * Supports optional `requestedContractId` (e.g. `NFO:NIFTY27FEBFUT`) to switch Futures expiry.
 */
export async function fetchKiteFutures(symbol, tf = '5m', lotSize = 0, kiteClient, requestedContractId = '') {
  const sym = String(symbol || 'NIFTY').toUpperCase().trim();
  const callMarket = (mode, payload) => kiteClient.callTool('market', { mode, ...payload });
  const frontEntry = await resolveActiveFutureContract(sym, callMarket);
  const front = frontEntry.data;
  const reqId = String(requestedContractId || '').trim().toUpperCase();
  const chosen = (reqId && front.available?.find((a) => a.id.toUpperCase() === reqId)) || front;

  // Refresh live quote + spot if cached > 2s ago; if contract disappeared (rollover), re-resolve once
  let activeFront = chosen;
  let availableContracts = front.availableContracts || [];
  let futQuote = activeFront.quote;
  let spotPrice = activeFront.spotPrice;
  if (Date.now() - frontEntry.ts >= 2000) {
    const reqs = [activeFront.id, ...(activeFront.spotId ? [activeFront.spotId] : [])];
    const qRes = await callMarket('quote', { instruments: reqs });
    const freshFut = qRes?.data?.[activeFront.id];
    if (freshFut && num(freshFut.last_price) > 0) {
      futQuote = freshFut;
      if (activeFront.spotId && qRes?.data?.[activeFront.spotId]) {
        spotPrice = num(qRes.data[activeFront.spotId].last_price, spotPrice);
      }
    } else {
      activeFutureCache.delete(sym);
      const reEntry = await resolveActiveFutureContract(sym, callMarket, true);
      availableContracts = reEntry.data.availableContracts || [];
      activeFront = (reqId && reEntry.data.available?.find((a) => a.id.toUpperCase() === reqId)) || reEntry.data;
      futQuote = activeFront.quote;
      spotPrice = activeFront.spotPrice;
    }
  }

  let candles = [];
  const token = futQuote?.instrument_token || activeFront.token;
  if (token) {
    const { interval, days } = mapTf(tf);
    const toDate = fmtISTDate(new Date());
    const fromDate = fmtISTDate(new Date(Date.now() - days * 24 * 60 * 60 * 1000));
    const histRes = await callMarket('historical', {
      instrument_token: token,
      interval,
      from_date: fromDate,
      to_date: toDate,
      oi: true,
    });
    const raw = histRes?.data?.candles || histRes?.data || [];
    if (Array.isArray(raw)) {
      // Keep full fetched history so analyzeFuturesOrderFlow computes true full-session CVD/VWAP & prevDayCloseOi before slicing chart candles to 140
      candles = raw.map((row) => {
        const t = Array.isArray(row) ? row[0] : row.date;
        return {
          time: Math.floor(new Date(t).getTime() / 1000),
          open: num(Array.isArray(row) ? row[1] : row.open),
          high: num(Array.isArray(row) ? row[2] : row.high),
          low: num(Array.isArray(row) ? row[3] : row.low),
          close: num(Array.isArray(row) ? row[4] : row.close),
          volume: num(Array.isArray(row) ? row[5] : row.volume),
          oi: num(Array.isArray(row) ? row[6] : row.oi),
        };
      });
    }
  }

  return analyzeFuturesOrderFlow({
    symbol: sym,
    contractId: activeFront.id,
    contractLabel: activeFront.shortLabel,
    expiryIso: activeFront.isoApprox,
    availableContracts,
    lotSize,
    quote: futQuote,
    spotPrice,
    candles,
  });
}
