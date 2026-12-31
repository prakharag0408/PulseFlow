/**
 * Core Option Chain Analytics, Black-Scholes Greeks, Max Pain,
 * Writer Theories & Live Market Snapshot Generator.
 */

import {
  CandlePoint,
  MarketSnapshot,
  MomentumRegime,
  OptionStrikeRow,
  OrderBaseline,
  StockMover,
  SymbolInfo,
  WriterCard,
} from '../types/market';

// Standard normal CDF approximation (Abramowitz & Stegun)
function normCDF(x: number): number {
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

function normPDF(x: number): number {
  return Math.exp(-0.5 * x * x) / Math.sqrt(2 * Math.PI);
}

export function calcGreeks(
  spot: number,
  strike: number,
  daysToExpiry: number,
  iv: number,
  rate = 0.068
) {
  const T = Math.max(daysToExpiry / 365, 1 / 3650);
  const sigma = Math.max(iv, 0.05);
  const sqrtT = Math.sqrt(T);
  const d1 = (Math.log(spot / strike) + (rate + 0.5 * sigma * sigma) * T) / (sigma * sqrtT);
  const d2 = d1 - sigma * sqrtT;

  const callPrice = spot * normCDF(d1) - strike * Math.exp(-rate * T) * normCDF(d2);
  const putPrice = strike * Math.exp(-rate * T) * normCDF(-d2) - spot * normCDF(-d1);

  const gamma = normPDF(d1) / (spot * sigma * sqrtT);
  const vega = (spot * normPDF(d1) * sqrtT) / 100;
  const callDelta = normCDF(d1);
  const putDelta = callDelta - 1;
  const callTheta =
    (-(spot * normPDF(d1) * sigma) / (2 * sqrtT) - rate * strike * Math.exp(-rate * T) * normCDF(d2)) /
    365;
  const putTheta =
    (-(spot * normPDF(d1) * sigma) / (2 * sqrtT) + rate * strike * Math.exp(-rate * T) * normCDF(-d2)) /
    365;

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

export function computeMaxPain(chain: OptionStrikeRow[]): number {
  if (!chain.length) return 0;
  let bestStrike = chain[0].strike;
  let minLoss = Infinity;

  for (const candidate of chain) {
    let totalLoss = 0;
    for (const row of chain) {
      if (candidate.strike > row.strike) {
        totalLoss += (candidate.strike - row.strike) * row.callOI;
      }
      if (candidate.strike < row.strike) {
        totalLoss += (row.strike - candidate.strike) * row.putOI;
      }
    }
    if (totalLoss < minLoss) {
      minLoss = totalLoss;
      bestStrike = candidate.strike;
    }
  }
  return bestStrike;
}

export const MARKET_THEORIES: Record<string, { theoryTitle: string; theorySummary: string }> = {
  trapped_call: {
    theoryTitle: 'Trapped Call Writer Theory (Short Squeeze)',
    theorySummary:
      'Aggressive CE writers entered thinking price would stay capped. As spot trades above their breakeven, mark-to-market losses escalate and forced short-covering fuels sharp upside momentum.',
  },
  fresh_call_writing: {
    theoryTitle: 'Fresh Call Writing (Dynamic Resistance)',
    theorySummary:
      'Heavy CE OI buildup with falling premium signals institutional sellers defending the strike as a ceiling. Solid line shows order placed; dotted line shows active execution/absorption.',
  },
  call_unwinding: {
    theoryTitle: 'Call Unwinding (Weakening Ceiling)',
    theorySummary:
      'CE writers are booking profits or cutting losses as OI drops steadily. When resistance melts away without new writing, price tends to drift toward the next higher strike.',
  },
  trapped_put: {
    theoryTitle: 'Trapped Put Writer Theory (Breakdown Cascade)',
    theorySummary:
      'PE writers sold support aggressively, but spot slipped below their entry level. Once losses breach risk limits, stop-loss unwinding accelerates selling pressure downward.',
  },
  fresh_put_writing: {
    theoryTitle: 'Fresh Put Writing (Dynamic Floor / Accumulation)',
    theorySummary:
      'Institutions writing PEs collect theta while building a firm support shelf. Sustained PE writing outpacing CE writing flips net flow positive and raises the Max Pain floor.',
  },
  put_unwinding: {
    theoryTitle: 'Put Unwinding (Eroding Support)',
    theorySummary:
      'Long-term support writers are scaling out. Combined with fresh CE writing, this indicates a bearish regime shift toward lower OI magnets.',
  },
  max_pain_magnet: {
    theoryTitle: 'Max Pain Pinning & Gamma Gravity',
    theorySummary:
      'Near expiry, option writers collectively minimize payout by pinning price near Max Pain. Delta-hedging around high-OI strikes compresses intraday volatility into range-bound mean reversion.',
  },
};

export function classifyRegime(biasScore: number): { regime: MomentumRegime; subtitle: string } {
  if (biasScore >= 0.55) {
    return { regime: 'STRONG BULLISH', subtitle: 'aggressive put writing & call short-covering surge' };
  }
  if (biasScore >= 0.2) {
    return { regime: 'MILD BULLISH', subtitle: 'net flow toward puts, below surge speed' };
  }
  if (biasScore <= -0.55) {
    return { regime: 'STRONG BEARISH', subtitle: 'heavy call writing dominating with put unwinding' };
  }
  if (biasScore <= -0.2) {
    return { regime: 'MILD BEARISH', subtitle: 'net flow toward calls, resistance building' };
  }
  return { regime: 'BALANCED', subtitle: 'no side is winning the OI race right now' };
}

function seededRand(seed: number) {
  let s = seed % 2147483647;
  if (s <= 0) s += 2147483646;
  return () => {
    s = (s * 16807) % 2147483647;
    return (s - 1) / 2147483646;
  };
}

function buildMovers(): { bullish: StockMover[]; bearish: StockMover[] } {
  const bullish: StockMover[] = [
    { symbol: 'LODHA', changePct: -0.02, buildup: 'LB', durationMin: 3, score: 61, direction: 'BULLISH' },
    { symbol: 'PATANJALI', changePct: -2.9, buildup: 'SA', durationMin: 2, score: 35, direction: 'BULLISH' },
    { symbol: 'APOLLOHOSP', changePct: 1.5, buildup: 'LU', durationMin: 6, score: 27, direction: 'BULLISH' },
    { symbol: 'DLF', changePct: 0.66, buildup: 'LB', durationMin: 4, score: 56, direction: 'BULLISH' },
    { symbol: 'BIOCON', changePct: 0.82, buildup: 'LB', durationMin: 5, score: 52, direction: 'BULLISH' },
  ];
  const bearish: StockMover[] = [
    { symbol: 'AUBANK', changePct: 0.04, buildup: 'SB', durationMin: 1, score: 77, direction: 'BEARISH' },
    { symbol: 'PRESTIGE', changePct: -1.41, buildup: 'ABS', durationMin: 4, score: 75, direction: 'BEARISH' },
    { symbol: 'IDFCFIRSTB', changePct: -1.19, buildup: 'ABS', durationMin: 2, score: 28, direction: 'BEARISH' },
  ];
  return { bullish, bearish };
}

function formatHHMM(unixSec: number): string {
  const d = new Date(unixSec * 1000);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

function formatMoneyness(strike: number, spot: number, side: 'CE' | 'PE', step: number): string {
  const diffSteps = Math.round((spot - strike) / step);
  if (diffSteps === 0) return 'ATM';
  if (side === 'CE') {
    return diffSteps > 0 ? `ITM ${Math.min(diffSteps, 6)}` : `OTM ${Math.min(Math.abs(diffSteps), 6)}`;
  }
  return diffSteps < 0 ? `ITM ${Math.min(Math.abs(diffSteps), 6)}` : `OTM ${Math.min(diffSteps, 6)}`;
}

export function generateSnapshot(symbol: SymbolInfo, sourceLabel = 'NSE India MCP'): MarketSnapshot {
  const hash = symbol.symbol.split('').reduce((acc, ch) => acc + ch.charCodeAt(0) * 17, 101);
  const rand = seededRand(hash);
  const step = symbol.strikeStep;
  const spot = symbol.basePrice;
  const atm = Math.round(spot / step) * step;

  // Build 48 intraday 5m candles shaped like the screenshot (opening dip -> FLIP BEAR -> FADE bottom -> bounce)
  const candles: CandlePoint[] = [];
  const startSec = Math.floor(Date.now() / 1000) - 48 * 300;
  let price = spot + step * 1.6;
  let ceFlow = 2.4;
  let peFlow = 5.2;

  for (let i = 0; i < 48; i++) {
    const t = startSec + i * 300;
    const isDropPhase = i >= 12 && i <= 29;
    const isBottomPhase = i >= 30 && i <= 34;
    const isRecovery = i >= 35;

    let drift = 0;
    if (isDropPhase) drift = -step * (0.14 + rand() * 0.08);
    else if (isBottomPhase) drift = (rand() - 0.5) * step * 0.16;
    else if (isRecovery) drift = step * (0.04 + (rand() - 0.42) * 0.12);
    else drift = (rand() - 0.46) * step * 0.18;

    const open = Number(price.toFixed(2));
    const close = Number((open + drift).toFixed(2));
    const wickUp = Math.abs(rand() * step * 0.16);
    const wickDown = Math.abs(rand() * step * 0.16);
    const high = Number((Math.max(open, close) + wickUp).toFixed(2));
    const low = Number((Math.min(open, close) - wickDown).toFixed(2));
    price = close;

    // Cumulative OI flow modeled after screenshot
    ceFlow += isDropPhase ? 0.8 + rand() * 0.5 : 0.15 + rand() * 0.3;
    peFlow += isDropPhase ? -0.05 + rand() * 0.25 : 0.25 + rand() * 0.35;
    const netFlow = peFlow - ceFlow;

    const deltaLots15m = Number(((isRecovery ? 1 : -1) * (15 + rand() * 60) + (rand() - 0.45) * 35).toFixed(1));
    const deltaMultiple = Number((deltaLots15m / 85).toFixed(1));

    const candle: CandlePoint = {
      time: t,
      label: formatHHMM(t),
      open,
      high,
      low,
      close,
      volume: Math.round(12000 + rand() * 48000),
      ceOiFlow: Number(ceFlow.toFixed(2)),
      peOiFlow: Number(peFlow.toFixed(2)),
      netOiFlow: Number(netFlow.toFixed(2)),
      deltaLots15m,
      deltaMultiple,
    };

    // Place clean, meaningful signal tags & dots matching screenshot + user request (for Replay Sim mode only)
    if (i === 18) {
      candle.signalTag = 'FLIP BEAR';
      candle.exitDot = true;
      candle.signalDetail = {
        tag: 'FLIP BEAR',
        direction: 'BEARISH',
        title: 'FLIP BEAR · Call Writing Breakdown (Replay Sim)',
        confidence: 82,
        triggerPrice: close,
        timeLabel: candle.label,
        reasons: [
          'Call writers added +38.4k lots in 15m (2.1x normal speed)',
          'Price broke below prior support bar & session VWAP',
          `Overhead Call resistance anchored at ${atm + step}`,
        ],
        metrics: { peDelta15mLots: -6.2, ceDelta15mLots: 38.4, peSpeed: 0.4, ceSpeed: 2.1, shortCovering: true, keyStrike: atm + step, pcr: 0.78 },
      };
    } else if (i === 23) {
      candle.signalTag = 'S-A';
      candle.exitDot = true;
      candle.signalDetail = {
        tag: 'S-A',
        direction: 'BEARISH',
        title: 'S-A · Supply Absorption Near CE Wall (Replay Sim)',
        confidence: 74,
        triggerPrice: close,
        timeLabel: candle.label,
        reasons: [
          'Upper wick rejected into heavy Call writer supply (+24.1k lots)',
          'Net 15m OI delta remained negative despite bounce attempt',
        ],
        metrics: { peDelta15mLots: 4.1, ceDelta15mLots: 24.1, peSpeed: 0.3, ceSpeed: 1.5, shortCovering: false, keyStrike: atm + step, pcr: 0.81 },
      };
    } else if (i === 32) {
      candle.signalTag = 'FADE';
      candle.buyDot = true;
      candle.signalDetail = {
        tag: 'FADE',
        direction: 'BULLISH',
        title: 'FADE · Downside Sweep Defended by Put Writers (Replay Sim)',
        confidence: 71,
        triggerPrice: close,
        timeLabel: candle.label,
        reasons: [
          'Downside sweep rejected with bullish demand wick at PE support',
          'Put writers began absorbing supply (+19.8k PE lots)',
        ],
        metrics: { peDelta15mLots: 19.8, ceDelta15mLots: 5.2, peSpeed: 1.2, ceSpeed: 0.4, shortCovering: false, keyStrike: atm - step, pcr: 0.96 },
      };
    } else if (i === 40) {
      candle.buyDot = true;
      candle.signalTag = 'BUY';
      candle.signalDetail = {
        tag: 'BUY',
        direction: 'BULLISH',
        title: 'BUY · Put Writing + Call Short-Covering Breakout (Replay Sim)',
        confidence: 86,
        triggerPrice: close,
        timeLabel: candle.label,
        reasons: [
          'Put writers surged +44.5k lots (2.6x speed) while ITM Call writers covered (-18.2k lots)',
          'Bullish breakout candle reclaimed VWAP & prior swing high',
        ],
        metrics: { peDelta15mLots: 44.5, ceDelta15mLots: -18.2, peSpeed: 2.6, ceSpeed: 1.4, shortCovering: true, keyStrike: atm, pcr: 1.18 },
      };
    } else if (i === 45 && close < open) {
      candle.exitDot = true;
    }

    candles.push(candle);
  }

  // Re-anchor last candle close to exact symbol basePrice so header & chart align seamlessly
  const offset = spot - candles[candles.length - 1].close;
  for (const c of candles) {
    c.open = Number((c.open + offset).toFixed(2));
    c.high = Number((c.high + offset).toFixed(2));
    c.low = Number((c.low + offset).toFixed(2));
    c.close = Number((c.close + offset).toFixed(2));
  }

  // Option Chain centered around ATM (15 strikes: -7..+7)
  const optionChain: OptionStrikeRow[] = [];
  let totalCallOI = 0;
  let totalPutOI = 0;

  for (let k = -7; k <= 7; k++) {
    const strike = atm + k * step;
    const dist = Math.abs(k);
    const ivSkew = (k < 0 ? Math.abs(k) * 0.008 : k * 0.005);
    const iv = Number((symbol.volatility + ivSkew + (rand() - 0.5) * 0.015).toFixed(4));
    const greeks = calcGreeks(spot, strike, 4.5, iv);

    const baseOI = (900000 + rand() * 1400000) * (1.5 - dist * 0.12);
    const callOI = Math.round(baseOI * (k >= 0 ? 1.28 : 0.78));
    const putOI = Math.round(baseOI * (k <= 0 ? 1.24 : 0.74));
    const callChgOI = Math.round((rand() - 0.32) * callOI * 0.28);
    const putChgOI = Math.round((rand() - 0.35) * putOI * 0.26);

    totalCallOI += callOI;
    totalPutOI += putOI;

    const callSignal =
      callChgOI > 120000 ? 'WRITING' : callChgOI < -60000 ? 'SHORT COVER' : callChgOI > 20000 ? 'LONG BUILD' : 'NEUTRAL';
    const putSignal =
      putChgOI > 120000 ? 'WRITING' : putChgOI < -60000 ? 'UNWIND' : putChgOI > 20000 ? 'LONG BUILD' : 'NEUTRAL';

    optionChain.push({
      strike,
      isATM: strike === atm,
      isMaxPain: false,
      callOI,
      callChgOI,
      callVol: Math.round(callOI * (0.35 + rand() * 0.85)),
      callIV: Number((iv * 100).toFixed(1)),
      callLTP: greeks.callPrice,
      callDelta: greeks.callDelta,
      callGamma: greeks.gamma,
      callTheta: greeks.callTheta,
      callVega: greeks.vega,
      callSignal,
      putLTP: greeks.putPrice,
      putIV: Number(((iv + 0.006) * 100).toFixed(1)),
      putVol: Math.round(putOI * (0.35 + rand() * 0.8)),
      putChgOI,
      putOI,
      putDelta: greeks.putDelta,
      putGamma: greeks.gamma,
      putTheta: greeks.putTheta,
      putVega: greeks.vega,
      putSignal,
      strikePCR: Number((putOI / Math.max(1, callOI)).toFixed(2)),
      totalThetaPts: Number((Math.abs(greeks.callTheta) + Math.abs(greeks.putTheta)).toFixed(2)),
      thetaPoolLakhs: Number(((Math.abs(greeks.callTheta) * callOI + Math.abs(greeks.putTheta) * putOI) / 100000).toFixed(2)),
      isMaxTheta: strike === atm,
    });
  }

  const maxPainStrike = computeMaxPain(optionChain);
  for (const row of optionChain) {
    row.isMaxPain = row.strike === maxPainStrike;
  }

  // Exact Order Baselines: Solid = GIVEN, Dotted = EXECUTING; Green = BUY (PE writer), Red = SELL (CE writer)
  const baselines: OrderBaseline[] = [
    {
      id: 'bl-ce-3',
      price: atm + step * 3,
      side: 'SELL',
      label: 'CE writer',
      strike: atm + step * 3,
      state: 'GIVEN',
      lots: 215,
      timestamp: '09:34',
      note: 'Heavy call wall placed (solid line)',
    },
    {
      id: 'bl-pe-2',
      price: atm + step * 2,
      side: 'BUY',
      label: 'PE writer',
      strike: atm + step * 2,
      state: 'GIVEN',
      lots: 84,
      timestamp: '09:42',
    },
    {
      id: 'bl-ce-2',
      price: atm + step * 2,
      side: 'SELL',
      label: 'CE writer',
      strike: atm + step * 2,
      state: 'EXECUTING',
      lots: 132,
      timestamp: '09:38',
      note: 'Order execution active (dotted line)',
    },
    {
      id: 'bl-ce-1',
      price: atm + step,
      side: 'SELL',
      label: 'CE writer',
      strike: atm + step,
      state: 'GIVEN',
      lots: 196,
      timestamp: '09:49',
    },
    {
      id: 'bl-pe-1',
      price: atm + step,
      side: 'BUY',
      label: 'PE writer',
      strike: atm + step,
      state: 'EXECUTING',
      lots: 108,
      timestamp: '09:51',
    },
    {
      id: 'bl-ce-0',
      price: atm,
      side: 'SELL',
      label: 'CE writer',
      strike: atm,
      state: 'EXECUTING',
      lots: 259,
      timestamp: '09:54',
      note: 'ATM battle zone — actively executing',
    },
    {
      id: 'bl-pe-0',
      price: atm - step,
      side: 'BUY',
      label: 'PE writer',
      strike: atm - step,
      state: 'GIVEN',
      lots: 244,
      timestamp: '09:55',
      note: 'Primary institutional support order',
    },
  ];

  // Call Writers cards modeled directly after the screenshot
  const callWriters: WriterCard[] = [
    {
      id: 'cw-1',
      strike: atm - step * 2,
      side: 'CE',
      moneyness: formatMoneyness(atm - step * 2, spot, 'CE', step),
      status: 'TRAPPED',
      initialLots: 25.9,
      remainingLots: 24.3,
      entryPrice: 122.9,
      currentPrice: 139.6,
      pnlCrore: -2.64,
      enteredAt: '09:54',
      spotAtEntry: Number((spot - step * 0.9).toFixed(0)),
      minutesAgo: 24,
      theoryKey: 'trapped_call',
      ...MARKET_THEORIES.trapped_call,
    },
    {
      id: 'cw-2',
      strike: atm - step * 5,
      side: 'CE',
      moneyness: formatMoneyness(atm - step * 5, spot, 'CE', step),
      status: 'AUR LIKH RAHA',
      initialLots: 4.0,
      remainingLots: 3.7,
      entryPrice: 260.3,
      currentPrice: 273.3,
      pnlCrore: -0.33,
      enteredAt: '09:55',
      spotAtEntry: Number((spot - step * 0.9).toFixed(0)),
      minutesAgo: 23,
      theoryKey: 'fresh_call_writing',
      ...MARKET_THEORIES.fresh_call_writing,
    },
    {
      id: 'cw-3',
      strike: atm - step * 3,
      side: 'CE',
      moneyness: formatMoneyness(atm - step * 3, spot, 'CE', step),
      status: 'KAM KAR RAHA',
      unwindPct: 18,
      initialLots: 22.5,
      remainingLots: 18.4,
      entryPrice: 171.0,
      currentPrice: 180.6,
      pnlCrore: -1.33,
      enteredAt: '09:49',
      spotAtEntry: Number((spot + step * 0.3).toFixed(0)),
      minutesAgo: 29,
      theoryKey: 'call_unwinding',
      ...MARKET_THEORIES.call_unwinding,
    },
    {
      id: 'cw-4',
      strike: atm,
      side: 'CE',
      moneyness: 'ATM',
      status: 'AUR LIKH RAHA',
      initialLots: 215.0,
      remainingLots: 204.2,
      entryPrice: 74.2,
      currentPrice: 66.1,
      pnlCrore: 10.9,
      enteredAt: '09:34',
      spotAtEntry: Number((spot + step * 1.1).toFixed(0)),
      minutesAgo: 44,
      theoryKey: 'fresh_call_writing',
      ...MARKET_THEORIES.fresh_call_writing,
    },
    {
      id: 'cw-5',
      strike: atm + step,
      side: 'CE',
      moneyness: `${formatMoneyness(atm + step, spot, 'CE', step)} · active`,
      status: 'AUR LIKH RAHA',
      initialLots: 358.0,
      remainingLots: 349.1,
      entryPrice: 71.3,
      currentPrice: 50.3,
      pnlCrore: 49.02,
      enteredAt: '09:30',
      spotAtEntry: Number((spot + step * 1.5).toFixed(0)),
      minutesAgo: 48,
      theoryKey: 'max_pain_magnet',
      ...MARKET_THEORIES.max_pain_magnet,
    },
  ];

  // Put Writers cards with full parity & theories
  const putWriters: WriterCard[] = [
    {
      id: 'pw-1',
      strike: atm - step,
      side: 'PE',
      moneyness: formatMoneyness(atm - step, spot, 'PE', step),
      status: 'AUR LIKH RAHA',
      initialLots: 184.5,
      remainingLots: 179.0,
      entryPrice: 92.4,
      currentPrice: 78.6,
      pnlCrore: 18.42,
      enteredAt: '09:41',
      spotAtEntry: Number((spot - step * 0.4).toFixed(0)),
      minutesAgo: 37,
      theoryKey: 'fresh_put_writing',
      ...MARKET_THEORIES.fresh_put_writing,
    },
    {
      id: 'pw-2',
      strike: atm,
      side: 'PE',
      moneyness: 'ATM',
      status: 'AUR LIKH RAHA',
      initialLots: 142.2,
      remainingLots: 138.4,
      entryPrice: 118.5,
      currentPrice: 112.1,
      pnlCrore: 6.28,
      enteredAt: '09:50',
      spotAtEntry: Number(spot.toFixed(0)),
      minutesAgo: 28,
      theoryKey: 'fresh_put_writing',
      ...MARKET_THEORIES.fresh_put_writing,
    },
    {
      id: 'pw-3',
      strike: atm + step * 2,
      side: 'PE',
      moneyness: formatMoneyness(atm + step * 2, spot, 'PE', step),
      status: 'TRAPPED',
      initialLots: 48.0,
      remainingLots: 41.2,
      entryPrice: 144.8,
      currentPrice: 168.5,
      pnlCrore: -7.15,
      enteredAt: '09:32',
      spotAtEntry: Number((spot + step * 1.3).toFixed(0)),
      minutesAgo: 46,
      theoryKey: 'trapped_put',
      ...MARKET_THEORIES.trapped_put,
    },
    {
      id: 'pw-4',
      strike: atm + step,
      side: 'PE',
      moneyness: formatMoneyness(atm + step, spot, 'PE', step),
      status: 'KAM KAR RAHA',
      unwindPct: 24,
      initialLots: 62.4,
      remainingLots: 47.4,
      entryPrice: 129.0,
      currentPrice: 134.8,
      pnlCrore: -2.04,
      enteredAt: '09:36',
      spotAtEntry: Number((spot + step * 0.8).toFixed(0)),
      minutesAgo: 42,
      theoryKey: 'put_unwinding',
      ...MARKET_THEORIES.put_unwinding,
    },
  ];

  const movers = buildMovers();
  const prevClose = Number((spot - (rand() - 0.45) * step * 1.4).toFixed(2));
  const change = Number((spot - prevClose).toFixed(2));
  const changePct = Number(((change / prevClose) * 100).toFixed(2));
  const pcr = Number((totalPutOI / Math.max(1, totalCallOI)).toFixed(2));
  const biasScore = 0.06; // Start near BALANCED like shot 2, shifts live on ticks
  const { regime, subtitle } = classifyRegime(biasScore);

  return {
    symbol,
    spot,
    prevClose,
    change,
    changePct,
    regime,
    regimeSubtitle: subtitle,
    speedMultiple: 0.7,
    normalBandPct: 1.59,
    normalLotsApprox: 87.6,
    biasScore,
    trendMeter: {
      mainTrend: { label: 'NEUTRAL', score: 0.08, score5mAgo: -0.04, deltaLabel: '▲ RISE' },
      shortTrend: { label: 'BULLISH', score: 0.24, score5mAgo: 0.12, deltaLabel: '▲ RISE' },
      callAction: 'CALL WRITING',
      callSpeed: 0.9,
      callDeltaLots15m: 14.2,
      putAction: 'PUT WRITING',
      putSpeed: 1.3,
      putDeltaLots15m: 22.8,
      netSpeedScore: 0.22,
    },
    maxPain: {
      current: maxPainStrike,
      previous: maxPainStrike + step,
      upcoming: maxPainStrike,
      chancePct: 85,
      upPct: 12,
      samePct: 85,
      downPct: 3,
    },
    pcr,
    totalCallOI,
    totalPutOI,
    candles,
    baselines,
    callWriters,
    putWriters,
    callSummary: { entered: 8, trapped: 3, exited: 0 },
    putSummary: { entered: 6, trapped: 1, exited: 0 },
    optionChain,
    bullishMovers: movers.bullish,
    bearishMovers: movers.bearish,
    liquidCount: 194,
    totalFO: 218,
    vix: 13.42,
    refreshSeconds: 2,
    marketOpen: true,
    historySessions: 9,
    lastUpdated: new Date().toLocaleTimeString('en-IN', { hour12: false }),
    sourceLabel,
    isLiveFeed: sourceLabel !== 'Simulated Live Feed',
  };
}

/**
 * Advances the snapshot by one realistic live tick.
 * Occasionally toggles an order baseline between GIVEN (solid) and EXECUTING (dotted)
 * so the user immediately sees the live behavior requested.
 */
export function tickSnapshot(prev: MarketSnapshot): MarketSnapshot {
  const step = prev.symbol.strikeStep;
  const volStep = step * 0.075;
  const delta = (Math.random() - 0.49) * volStep;
  const newSpot = Number((prev.spot + delta).toFixed(2));
  const change = Number((newSpot - prev.prevClose).toFixed(2));
  const changePct = Number(((change / prev.prevClose) * 100).toFixed(2));

  const candles = [...prev.candles];
  const last = { ...candles[candles.length - 1] };
  last.close = newSpot;
  last.high = Math.max(last.high, newSpot);
  last.low = Math.min(last.low, newSpot);
  last.volume += Math.round(150 + Math.random() * 600);
  last.ceOiFlow = Number((last.ceOiFlow + (Math.random() - 0.47) * 0.14).toFixed(2));
  last.peOiFlow = Number((last.peOiFlow + (Math.random() - 0.45) * 0.18).toFixed(2));
  last.netOiFlow = Number((last.peOiFlow - last.ceOiFlow).toFixed(2));
  last.deltaLots15m = Number((last.deltaLots15m + (Math.random() - 0.47) * 9.5).toFixed(1));
  last.deltaMultiple = Number((last.deltaLots15m / 85).toFixed(1));
  candles[candles.length - 1] = last;

  // Update bias score slowly toward current OI flow
  const rawBias = prev.biasScore + (delta > 0 ? 0.035 : -0.035) + (Math.random() - 0.5) * 0.04;
  const biasScore = Math.max(-0.92, Math.min(0.92, Number(rawBias.toFixed(2))));
  const { regime, subtitle } = classifyRegime(biasScore);
  const speedMultiple = Number((0.4 + Math.abs(biasScore) * 1.8 + Math.random() * 0.25).toFixed(1));
  const toLbl = (s: number) =>
    s >= 0.48 ? ('STRONG BULLISH' as const) : s >= 0.18 ? ('BULLISH' as const) : s <= -0.48 ? ('STRONG BEARISH' as const) : s <= -0.18 ? ('BEARISH' as const) : ('NEUTRAL' as const);
  const prevMain = prev.trendMeter?.mainTrend.score ?? 0;
  const prevShort = prev.trendMeter?.shortTrend.score ?? 0;
  const nextShort = Math.max(-0.95, Math.min(0.95, Number((biasScore * 1.15).toFixed(2))));
  const trendMeter = {
    mainTrend: {
      label: toLbl(biasScore),
      score: biasScore,
      score5mAgo: prevMain,
      deltaLabel: biasScore >= prevMain ? ('▲ RISE' as const) : ('▼ WEAK' as const),
    },
    shortTrend: {
      label: toLbl(nextShort),
      score: nextShort,
      score5mAgo: prevShort,
      deltaLabel: nextShort >= prevShort ? ('▲ RISE' as const) : ('▼ RISE' as const),
    },
    callAction: biasScore > 0.35 ? ('CALL COVERING' as const) : ('CALL WRITING' as const),
    callSpeed: Number(Math.max(0.2, speedMultiple * (biasScore < 0 ? 1.25 : 0.75)).toFixed(1)),
    callDeltaLots15m: Number((biasScore > 0.35 ? -18.4 : 16.2).toFixed(1)),
    putAction: biasScore < -0.35 ? ('PUT COVERING' as const) : ('PUT WRITING' as const),
    putSpeed: Number(Math.max(0.2, speedMultiple * (biasScore >= 0 ? 1.25 : 0.75)).toFixed(1)),
    putDeltaLots15m: Number((biasScore < -0.35 ? -15.1 : 24.6).toFixed(1)),
    netSpeedScore: biasScore,
  };

  // Occasionally flip one baseline between GIVEN (solid) and EXECUTING (dotted)
  const baselines = prev.baselines.map((b, idx) => {
    if (Math.random() < 0.08 && idx === Math.floor(Math.random() * prev.baselines.length)) {
      return {
        ...b,
        state: b.state === 'GIVEN' ? ('EXECUTING' as const) : ('GIVEN' as const),
      };
    }
    return b;
  });

  // Update writer P&L smoothly with spot move
  const updateWriter = (w: WriterCard): WriterCard => {
    const premiumDelta = (w.side === 'CE' ? delta : -delta) * 0.35;
    const currentPrice = Math.max(1.2, Number((w.currentPrice + premiumDelta).toFixed(1)));
    const pnlShift = ((w.entryPrice - currentPrice) * w.remainingLots * 0.0028);
    const pnlCrore = Number((w.pnlCrore * 0.88 + pnlShift * 0.65).toFixed(2));
    return { ...w, currentPrice, pnlCrore };
  };

  return {
    ...prev,
    spot: newSpot,
    change,
    changePct,
    regime,
    regimeSubtitle: subtitle,
    speedMultiple,
    biasScore,
    trendMeter,
    candles,
    baselines,
    callWriters: prev.callWriters.map(updateWriter),
    putWriters: prev.putWriters.map(updateWriter),
    lastUpdated: new Date().toLocaleTimeString('en-IN', { hour12: false }),
  };
}
