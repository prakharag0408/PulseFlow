/**
 * Universal Schema-Aware Broker MCP Adapter.
 * Translates PulseFlow's option-chain / quote / candle requests to match ANY broker MCP's
 * real tool `inputSchema` (FYERS, Upstox, DhanHQ, Groww, Quantplay, Flattrade, etc.)
 * and normalizes all 6 real Indian broker response JSON shapes through PulseFlow's
 * shared Black-Scholes IV, Theta Carry, Trend Meter, and OI-signal engine.
 */

import { computeMaxPain, estimateDaysToExpiry } from './quant.js';
import { analyzeMarketFlow, enrichChainWithGreeksAndTheta, recordRollingBandPoint } from './oiAnalytics.js';
import { normalizeDhanOptionChain, normalizeNseOptionChain } from './optionChainNormalizer.js';
import { findBrokerMcp } from './brokerMcpRegistry.js';

const DEFAULT_LOTS = {
  NIFTY: 65,
  SENSEX: 20,
  BANKNIFTY: 30,
  FINNIFTY: 60,
  MIDCPNIFTY: 120,
};

const FYERS_INDEX_MAP = {
  NIFTY: 'NSE:NIFTY50-INDEX',
  SENSEX: 'BSE:SENSEX-INDEX',
  BANKNIFTY: 'NSE:NIFTYBANK-INDEX',
  FINNIFTY: 'NSE:FINNIFTY-INDEX',
  MIDCPNIFTY: 'NSE:MIDCPNIFTY-INDEX',
};

const UPSTOX_INDEX_MAP = {
  NIFTY: 'NSE_INDEX|Nifty 50',
  SENSEX: 'BSE_INDEX|SENSEX',
  BANKNIFTY: 'NSE_INDEX|Nifty Bank',
  FINNIFTY: 'NSE_INDEX|Nifty Fin Service',
  MIDCPNIFTY: 'NSE_INDEX|NIFTY MID SELECT',
};

const DHAN_INDEX_SCRIP = {
  NIFTY: 13,
  BANKNIFTY: 25,
  FINNIFTY: 27,
  MIDCPNIFTY: 442,
  SENSEX: 51,
};

function formatBrokerSymbol(brokerId, symbol, exchange, props = {}) {
  const sym = String(symbol || 'NIFTY').toUpperCase().trim();
  const id = String(brokerId || '').toLowerCase();

  if (id === 'fyers' || 'strikecount' in props) {
    return FYERS_INDEX_MAP[sym] || `${exchange === 'BSE' ? 'BSE' : 'NSE'}:${sym}-EQ`;
  }
  if (id === 'upstox' || 'instrument_key' in props) {
    return UPSTOX_INDEX_MAP[sym] || `NSE_EQ|${sym}`;
  }
  if (id === 'dhan-mcp' || 'UnderlyingScrip' in props || 'security_id' in props) {
    return DHAN_INDEX_SCRIP[sym] ?? sym;
  }
  return sym;
}

/**
 * Inspects a discovered MCP tool's JSON `inputSchema.properties` and builds matching arguments
 * for an option-chain call across FYERS, Upstox, DhanHQ, Groww, Quantplay, and custom MCPs.
 */
export function buildOptionChainArgs(tool, { brokerId = '', symbol = 'NIFTY', exchange = 'NFO', expiry = '', strikeCount = 15 } = {}) {
  const props = tool?.inputSchema?.properties || {};
  const propKeys = Object.keys(props);
  const args = {};
  const sym = String(symbol || 'NIFTY').toUpperCase().trim();
  const formatted = formatBrokerSymbol(brokerId, sym, exchange, props);

  if (tool?.name === 'market') {
    return {
      mode: 'option_chain',
      underlying: sym,
      exchange: sym === 'SENSEX' ? 'BFO' : exchange === 'MCX' ? 'MCX' : 'NFO',
      ...(expiry ? { expiry } : {}),
    };
  }

  // If tool advertises no explicit schema, send standard neutral defaults
  if (!propKeys.length) {
    return { symbol: formatted, underlying: sym, exchange: sym === 'SENSEX' ? 'BFO' : 'NFO', ...(expiry ? { expiry } : {}) };
  }

  const symKey = ['instrument_key', 'UnderlyingScrip', 'security_id', 'underlying', 'symbol', 'ticker', 'name', 'index'].find(
    (k) => k in props
  );
  if (symKey) args[symKey] = formatted;

  const exchKey = ['UnderlyingSeg', 'exchange', 'segment', 'exch'].find((k) => k in props);
  if (exchKey) {
    const isQuantplay = findBrokerMcp(brokerId)?.authGroup === 'quantplay';
    if (exchKey === 'UnderlyingSeg') {
      args[exchKey] = exchange === 'MCX' ? 'MCX_COMM' : sym in DHAN_INDEX_SCRIP ? 'IDX_I' : 'NSE_FNO';
    } else if (brokerId === 'groww' || isQuantplay) {
      args[exchKey] = sym === 'SENSEX' ? 'BSE' : exchange === 'MCX' ? 'MCX' : 'NSE';
    } else {
      args[exchKey] = sym === 'SENSEX' ? 'BFO' : exchange === 'MCX' ? 'MCX' : 'NFO';
    }
  }

  const expKey = ['expiry', 'expiry_date', 'expiryDate', 'Expiry', 'timestamp'].find((k) => k in props);
  if (expKey && expiry) {
    if (expKey === 'timestamp') {
      const ts = /^\d{9,}$/.test(String(expiry).trim()) ? Number(expiry) : 0;
      if (ts > 0) args[expKey] = ts;
    } else {
      args[expKey] = expiry;
    }
  }

  const countKey = ['strikecount', 'strike_count', 'strikeCount', 'limit', 'strikes'].find((k) => k in props);
  if (countKey) args[countKey] = strikeCount;

  return args;
}

/**
 * Builds matching arguments for historical candle calls using `inputSchema.properties`.
 */
export function buildHistoricalArgs(tool, { brokerId = '', symbol = 'NIFTY', exchange = 'NSE', tf = '5m' } = {}) {
  const props = tool?.inputSchema?.properties || {};
  const sym = String(symbol || 'NIFTY').toUpperCase().trim();
  const formatted = formatBrokerSymbol(brokerId, sym, exchange, props);
  const now = new Date();
  const days = tf === '1m' ? 1 : tf === '3m' ? 2 : tf === '5m' ? 3 : tf === '15m' ? 5 : 14;
  const from = new Date(now.getTime() - days * 86400_000);
  const toIstIso = (d) => d.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });

  if (tool?.name === 'market') {
    return {
      mode: 'historical',
      symbol: sym,
      interval: tf === '1m' ? 'minute' : tf === '1h' ? '60minute' : `${parseInt(tf, 10) || 5}minute`,
      from_date: toIstIso(from),
      to_date: toIstIso(now),
    };
  }

  const args = {};
  const symKey = ['instrument_key', 'symbol', 'underlying', 'ticker', 'security_id', 'instrument_token'].find((k) => k in props);
  if (symKey) args[symKey] = formatted;
  const ivKey = ['interval', 'resolution', 'timeframe', 'period'].find((k) => k in props);
  if (ivKey) {
    args[ivKey] = brokerId === 'fyers' ? (tf === '1h' ? '60' : String(parseInt(tf, 10) || 5)) : tf === '1h' ? '60minute' : tf === '1m' ? '1minute' : `${parseInt(tf, 10) || 5}minute`;
  }
  const fromKey = ['from_date', 'fromDate', 'start_time', 'start_date', 'range_from', 'from'].find((k) => k in props);
  if (fromKey) args[fromKey] = toIstIso(from);
  const toKey = ['to_date', 'toDate', 'end_time', 'end_date', 'range_to', 'to'].find((k) => k in props);
  if (toKey) args[toKey] = toIstIso(now);
  return args;
}

function num(v, fallback = 0) {
  if (v === null || v === undefined || (typeof v === 'string' && v.trim() === '')) return fallback;
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function firstPositive(...vals) {
  for (const v of vals) {
    const n = num(v, 0);
    if (n > 0) return n;
  }
  return 0;
}

function firstNonEmptyStr(...vals) {
  for (const v of vals) {
    const s = String(v ?? '').trim();
    if (s) return s;
  }
  return '';
}

function buildChainRow(strike, c, p) {
  return {
    strike,
    isATM: false,
    isMaxPain: false,
    callOI: c.oi,
    callChgOI: c.chgOI,
    callVol: c.vol,
    callIV: c.iv,
    callLTP: c.ltp,
    callOpen: c.open,
    callPriceChg: c.priceChg,
    callDelta: c.delta,
    callGamma: c.gamma,
    callTheta: c.theta,
    callVega: c.vega,
    putLTP: p.ltp,
    putOpen: p.open,
    putPriceChg: p.priceChg,
    putIV: p.iv,
    putVol: p.vol,
    putChgOI: p.chgOI,
    putOI: p.oi,
    putDelta: p.delta,
    putGamma: p.gamma,
    putTheta: p.theta,
    putVega: p.vega,
    strikePCR: Number((p.oi / Math.max(1, c.oi)).toFixed(2)),
  };
}

function toUnixSec(raw) {
  if (raw === null || raw === undefined || raw === '') return 0;
  const asNum = Number(raw);
  if (Number.isFinite(asNum)) return asNum > 1e12 ? Math.floor(asNum / 1000) : Math.floor(asNum);
  const parsed = Date.parse(String(raw));
  return Number.isFinite(parsed) ? Math.floor(parsed / 1000) : 0;
}

/**
 * Picks the nearest non-expired expiry string from any broker's expiry-list / contracts response.
 */
export function extractNearestExpiry(rawPayload) {
  const candidates =
    rawPayload?.data?.expiry_dates ||
    rawPayload?.data?.expiries ||
    rawPayload?.expiry_dates ||
    rawPayload?.expiries ||
    rawPayload?.data ||
    (Array.isArray(rawPayload) ? rawPayload : []);
  if (!Array.isArray(candidates) || !candidates.length) return '';

  const todayIso = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  const normalized = candidates
    .map((item) => {
      if (typeof item === 'string') return item.trim();
      if (item && typeof item === 'object') return String(item.expiry ?? item.expiry_date ?? item.expiryDate ?? item.date ?? '').trim();
      return '';
    })
    .filter(Boolean);
  if (!normalized.length) return '';

  const isoDates = normalized
    .filter((d) => /^\d{4}-\d{2}-\d{2}/.test(d))
    .map((d) => d.slice(0, 10))
    .sort();
  if (isoDates.length) {
    return isoDates.find((d) => d >= todayIso) || isoDates[0];
  }
  return normalized[0];
}

/**
 * Normalizes candles from FYERS, Upstox, Dhan, Groww, Kite, or generic MCP arrays.
 */
export function normalizeAnyBrokerCandles(rawPayload) {
  const src =
    rawPayload?.candles ||
    rawPayload?.data?.candles ||
    (Array.isArray(rawPayload?.data) ? rawPayload.data : null) ||
    (Array.isArray(rawPayload) ? rawPayload : []);
  if (!Array.isArray(src)) return [];
  const byTime = new Map();
  for (const row of src) {
    if (Array.isArray(row) && row.length >= 5) {
      const t = toUnixSec(row[0]);
      const close = num(row[4]);
      if (!t || !(close > 0)) continue;
      byTime.set(t, {
        time: t,
        open: num(row[1], close),
        high: num(row[2], close),
        low: num(row[3], close),
        close,
        volume: num(row[5]),
      });
    } else if (row && typeof row === 'object') {
      const t = toUnixSec(row.time ?? row.timestamp ?? row.date ?? row.datetime);
      const close = num(row.close ?? row.c);
      if (!t || !(close > 0)) continue;
      byTime.set(t, {
        time: t,
        open: num(row.open ?? row.o, close),
        high: num(row.high ?? row.h, close),
        low: num(row.low ?? row.l, close),
        close,
        volume: num(row.volume ?? row.v),
      });
    }
  }
  return [...byTime.values()].sort((a, b) => a.time - b.time).slice(-140);
}

function mapOptionLeg(leg) {
  if (!leg || typeof leg !== 'object') {
    return { ltp: 0, open: 0, oi: 0, chgOI: 0, vol: 0, iv: 0, priceChg: 0, delta: undefined, gamma: undefined, theta: undefined, vega: undefined };
  }
  const md = leg.market_data || leg;
  const gr = leg.option_greeks || leg.greeks || {};
  const ltp = num(md.ltp ?? md.last_price ?? md.lastPrice ?? md.price);
  const oi = num(md.oi ?? md.open_interest ?? md.openInterest);
  const prevOi = md.prev_oi ?? md.previous_oi ?? md.previousOpenInterest;
  const explicitChg = md.oi_change ?? md.changeinOpenInterest ?? md.oich ?? md.oiChange;
  const hasExplicitChg = explicitChg !== null && explicitChg !== undefined && String(explicitChg).trim() !== '';
  const chgOI = hasExplicitChg ? num(explicitChg) : prevOi !== null && prevOi !== undefined && String(prevOi).trim() !== '' ? oi - num(prevOi) : 0;
  const prevClose = num(md.close_price ?? md.prev_close ?? md.previous_close_price ?? md.open, ltp);
  const explicitPxChg = md.price_change ?? md.change;
  const hasExplicitPxChg = explicitPxChg !== null && explicitPxChg !== undefined && String(explicitPxChg).trim() !== '';
  const priceChg = hasExplicitPxChg ? num(explicitPxChg) : ltp - prevClose;
  const optNum = (v, digits) => {
    if (v === null || v === undefined || String(v).trim() === '') return undefined;
    const n = Number(v);
    return Number.isFinite(n) ? Number(n.toFixed(digits)) : undefined;
  };
  return {
    ltp: Number(ltp.toFixed(2)),
    open: Number(prevClose.toFixed(2)),
    oi,
    chgOI,
    vol: num(md.volume ?? md.vol ?? md.totalTradedVolume),
    iv: num(md.iv ?? md.implied_volatility ?? md.impliedVolatility ?? gr.iv),
    priceChg,
    delta: optNum(gr.delta, 2),
    gamma: optNum(gr.gamma, 5),
    theta: optNum(gr.theta, 2),
    vega: optNum(gr.vega, 2),
  };
}

function finalizeRows(rawRows, { brokerId, symbol, spot, prevClose, lotSize, expiry, strikeCount, spotCandles }) {
  if (!rawRows.length) return null;
  // Dedupe duplicate strikes so strikeStep can never collapse to 1
  const byStrike = new Map();
  for (const r of rawRows) {
    if (!r || !(r.strike > 0)) continue;
    byStrike.set(r.strike, r);
  }
  const sorted = [...byStrike.values()].sort((a, b) => a.strike - b.strike);
  if (!sorted.length) return null;
  const resolvedSpot =
    spot > 0
      ? spot
      : sorted[Math.floor(sorted.length / 2)].strike;

  let atmIdx = 0;
  let minDiff = Infinity;
  sorted.forEach((r, i) => {
    const d = Math.abs(r.strike - resolvedSpot);
    if (d < minDiff) {
      minDiff = d;
      atmIdx = i;
    }
  });
  const atmStrike = sorted[atmIdx].strike;
  const positiveDiffs = [];
  for (let i = 1; i < sorted.length; i++) {
    const diff = Math.abs(sorted[i].strike - sorted[i - 1].strike);
    if (diff > 0) positiveDiffs.push(diff);
  }
  const strikeStep = positiveDiffs.length ? Math.min(...positiveDiffs) : 50;

  const dte = estimateDaysToExpiry(expiry);
  const totalCallOI = sorted.reduce((s, r) => s + r.callOI, 0);
  const totalPutOI = sorted.reduce((s, r) => s + r.putOI, 0);
  const fullNormalized = enrichChainWithGreeksAndTheta(sorted, resolvedSpot, dte);
  const maxPain = computeMaxPain(fullNormalized);
  fullNormalized.forEach((r) => {
    r.isATM = r.strike === atmStrike;
    r.isMaxPain = r.strike === maxPain;
  });

  const half = Math.floor(strikeCount / 2);
  const start = Math.max(0, atmIdx - half);
  const displayed = fullNormalized.slice(start, start + strikeCount);
  if (displayed.length && !displayed.some((r) => r.isMaxTheta)) {
    let best = displayed[0];
    for (const r of displayed) {
      if ((r.thetaPoolLakhs || 0) > (best.thetaPoolLakhs || 0)) best = r;
    }
    if ((best.thetaPoolLakhs || 0) > 0) best.isMaxTheta = true;
  }

  const bandRows = fullNormalized.filter((r) => Math.abs(r.strike - resolvedSpot) <= strikeStep * 8.5);
  const rollingPoints = recordRollingBandPoint(
    `${brokerId}:${symbol}`,
    bandRows.reduce((s, r) => s + r.callOI, 0),
    bandRows.reduce((s, r) => s + r.putOI, 0),
    resolvedSpot
  );
  const pcr = Number((totalPutOI / Math.max(1, totalCallOI)).toFixed(2));
  const resolvedLot = Number(lotSize) > 0 ? Number(lotSize) : DEFAULT_LOTS[symbol] || 1;
  const analytics = analyzeMarketFlow({
    symbol,
    spot: resolvedSpot,
    prevClose: prevClose > 0 ? prevClose : resolvedSpot,
    lotSize: resolvedLot,
    strikeStep,
    pcr,
    totalCallOI,
    totalPutOI,
    fullRows: fullNormalized,
    rollingPoints,
    spotCandles: spotCandles || [],
  });

  return {
    spot: resolvedSpot,
    prevClose: prevClose > 0 ? prevClose : resolvedSpot,
    strikeStep,
    lotSize: resolvedLot,
    expiry: expiry || '',
    vix: 0,
    pcr,
    totalCallOI,
    totalPutOI,
    maxPain,
    fullStrikeCount: fullNormalized.length,
    optionChain: displayed,
    analytics,
  };
}

/**
 * Universal normalizer accepting ALL 6 real Indian broker option chain response shapes:
 *   1. Already-normalized PulseFlow payload
 *   2. DhanHQ (`data.oc` / `oc` map)
 *   3. NSE (`records.data` / `filtered.data`)
 *   4. Upstox (`data[]` with `strike_price` + `call_options` / `put_options`)
 *   5. FYERS (`data.optionsChain[]` flat CE/PE entries)
 *   6. Generic strike rows (Groww, Kite, Quantplay, custom MCPs)
 */
export function normalizeAnyBrokerOptionChain(rawPayload, opts = {}) {
  const brokerId = String(opts.brokerId || 'broker');
  const symbol = String(opts.symbol || 'NIFTY').toUpperCase();
  const strikeCount = Number(opts.strikeCount || 15);
  const spotCandles = Array.isArray(opts.spotCandles) ? opts.spotCandles : [];
  const baseLot = Number(opts.lotSize) > 0 ? Number(opts.lotSize) : DEFAULT_LOTS[symbol] || 1;

  if (!rawPayload || typeof rawPayload !== 'object') return null;

  // 1. Already PulseFlow-normalized (validate every row used by OptionChainTable.toFixed)
  const preNorm = rawPayload.normalized || rawPayload;
  const reqCols = ['strike', 'callLTP', 'putLTP', 'callDelta', 'putDelta', 'callTheta', 'putTheta', 'strikePCR'];
  if (
    Array.isArray(preNorm?.optionChain) &&
    preNorm.optionChain.length &&
    preNorm.optionChain.every(
      (row) => row && reqCols.every((k) => row[k] !== null && row[k] !== undefined && Number.isFinite(Number(row[k])))
    )
  ) {
    return preNorm;
  }

  // 2. DhanHQ shape (`data.oc` map keyed by strike price)
  if (rawPayload?.data?.oc || rawPayload?.oc) {
    const ocMap = rawPayload?.data?.oc || rawPayload?.oc || {};
    const keys = Object.keys(ocMap).map(Number).filter((k) => Number.isFinite(k) && k > 0).sort((a, b) => a - b);
    const dhanSpot = firstPositive(rawPayload?.data?.last_price, rawPayload?.last_price, opts.spot, keys.length ? keys[Math.floor(keys.length / 2)] : 0);
    return normalizeDhanOptionChain(rawPayload, firstNonEmptyStr(opts.expiry, rawPayload?.data?.expiry), strikeCount, {
      symbol,
      spot: dhanSpot,
      lotSize: baseLot,
      prevClose: opts.prevClose,
      spotCandles,
    });
  }

  // 3. NSE shape (`records.data` / `filtered.data`)
  if (rawPayload?.records?.data || rawPayload?.filtered?.data) {
    const nseRows = rawPayload?.filtered?.data || rawPayload?.records?.data || [];
    const strikes = Array.isArray(nseRows) ? nseRows.map((x) => num(x?.strikePrice)).filter((k) => k > 0).sort((a, b) => a - b) : [];
    const nseSpot = firstPositive(rawPayload?.records?.underlyingValue, opts.spot, strikes.length ? strikes[Math.floor(strikes.length / 2)] : 0);
    return normalizeNseOptionChain(rawPayload, strikeCount, {
      symbol,
      spot: nseSpot,
      lotSize: baseLot,
      prevClose: opts.prevClose,
      spotCandles,
    });
  }

  const root = rawPayload.data || rawPayload;
  const spot = firstPositive(
    root.underlying_spot_price,
    root.underlying_ltp,
    root.underlyingValue,
    root.last_price,
    root.spot_price,
    root.spot,
    opts.spot
  );
  const prevClose = firstPositive(root.prev_close, opts.prevClose, spot);
  const expiry = firstNonEmptyStr(root.expiry, root.expiry_date, root.expiryDates?.[0], opts.expiry);

  // 4. FYERS flat array (`optionsChain[]` or array rows tagged `option_type: 'CE'|'PE'`)
  const maybeFlatArr =
    (Array.isArray(root.optionsChain) && root.optionsChain) ||
    (Array.isArray(rawPayload.optionsChain) && rawPayload.optionsChain) ||
    (Array.isArray(rawPayload.data) && rawPayload.data.some((x) => /^(CE|PE|CALL|PUT)$/i.test(String(x?.option_type || x?.type || ''))) ? rawPayload.data : null) ||
    (Array.isArray(rawPayload) && rawPayload.some((x) => /^(CE|PE|CALL|PUT)$/i.test(String(x?.option_type || x?.type || ''))) ? rawPayload : null);
  const fyersList = maybeFlatArr;
  if (fyersList && fyersList.length) {
    let fyersSpot = spot;
    const byStrike = new Map();
    for (const item of fyersList) {
      if (!item || typeof item !== 'object') continue;
      const type = String(item.option_type || item.type || '').toUpperCase();
      const strike = num(item.strike_price ?? item.strike);
      if (strike <= 0) {
        if (!fyersSpot && num(item.ltp) > 0) fyersSpot = num(item.ltp);
        continue;
      }
      if (!/^(CE|PE|CALL|PUT)$/.test(type)) continue;
      if (!byStrike.has(strike)) byStrike.set(strike, { strike, ce: null, pe: null });
      if (type === 'CE' || type === 'CALL') byStrike.get(strike).ce = item;
      else byStrike.get(strike).pe = item;
    }
    const rawRows = [...byStrike.values()].map(({ strike, ce, pe }) => buildChainRow(strike, mapOptionLeg(ce), mapOptionLeg(pe)));
    return finalizeRows(rawRows, { brokerId, symbol, spot: fyersSpot, prevClose, lotSize: baseLot, expiry, strikeCount, spotCandles });
  }

  // 5. Upstox / Groww / Kite / Quantplay row array (`strikes[]`, `chain[]`, `options[]`, or `data[]`)
  const rowsArr =
    (Array.isArray(root.strikes) && root.strikes) ||
    (Array.isArray(root.option_chain) && root.option_chain) ||
    (Array.isArray(root.chain) && root.chain) ||
    (Array.isArray(root.options) && root.options) ||
    (Array.isArray(rawPayload.data) && rawPayload.data) ||
    (Array.isArray(rawPayload) && rawPayload) ||
    null;

  if (rowsArr && rowsArr.length) {
    const firstSpot = firstPositive(
      ...rowsArr.slice(0, 5).map((r) => r?.underlying_spot_price),
      spot
    );
    const firstExp = firstNonEmptyStr(
      ...rowsArr.slice(0, 5).map((r) => r?.expiry),
      expiry
    );
    const rawRows = rowsArr
      .map((r) => {
        if (!r || typeof r !== 'object') return null;
        const strike = num(r.strike ?? r.strike_price ?? r.strikePrice);
        if (!(strike > 0)) return null;
        const ceObj = r.call_options || r.call_option || r.call || r.ce || r.CE;
        const peObj = r.put_options || r.put_option || r.put || r.pe || r.PE;
        const c = ceObj
          ? mapOptionLeg(ceObj)
          : mapOptionLeg({
              ltp: r.call_ltp ?? r.callLTP ?? r.ce_ltp,
              oi: r.call_oi ?? r.callOI ?? r.ce_oi,
              prev_oi: r.call_prev_oi ?? r.callPrevOI ?? r.ce_prev_oi,
              oi_change: r.call_chg_oi ?? r.callChgOI ?? r.ce_oi_change,
              volume: r.call_volume ?? r.callVol ?? r.ce_volume,
              iv: r.call_iv ?? r.callIV ?? r.ce_iv,
            });
        const p = peObj
          ? mapOptionLeg(peObj)
          : mapOptionLeg({
              ltp: r.put_ltp ?? r.putLTP ?? r.pe_ltp,
              oi: r.put_oi ?? r.putOI ?? r.pe_oi,
              prev_oi: r.put_prev_oi ?? r.putPrevOI ?? r.pe_prev_oi,
              oi_change: r.put_chg_oi ?? r.putChgOI ?? r.pe_oi_change,
              volume: r.put_volume ?? r.putVol ?? r.pe_volume,
              iv: r.put_iv ?? r.putIV ?? r.pe_iv,
            });
        return buildChainRow(strike, c, p);
      })
      .filter(Boolean);

    return finalizeRows(rawRows, { brokerId, symbol, spot: firstSpot, prevClose, lotSize: baseLot, expiry: firstExp, strikeCount, spotCandles });
  }

  return null;
}
