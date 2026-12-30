export type DataSourceMode = 'kite' | 'nse-mcp' | 'dhan' | 'sim';

export type Timeframe = '1m' | '3m' | '5m' | '15m' | '1h';

export type MomentumRegime =
  | 'STRONG BULLISH'
  | 'MILD BULLISH'
  | 'BALANCED'
  | 'MILD BEARISH'
  | 'STRONG BEARISH';

export type BuildupCode = 'LB' | 'SB' | 'SC' | 'LU' | 'SA' | 'ABS';

export type WriterSide = 'CE' | 'PE';

export type WriterStatus = 'TRAPPED' | 'AUR LIKH RAHA' | 'KAM KAR RAHA' | 'NIKAL GAYA';

export type OrderState = 'GIVEN' | 'EXECUTING';

export interface SymbolInfo {
  symbol: string;
  displayName: string;
  exchange: 'NSE' | 'BSE' | 'MCX';
  tvSymbol: string;
  category: 'INDEX' | 'COMMODITY' | 'STOCK';
  basePrice: number;
  strikeStep: number;
  lotSize: number;
  expiryLabel: string;
  volatility: number;
  dhanScripId?: number;
}

export interface CandlePoint {
  time: number; // unix seconds
  label: string; // e.g. "10:15"
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  // Cumulative OI flow in lakhs
  ceOiFlow: number;
  peOiFlow: number;
  netOiFlow: number;
  // 15m delta flow in thousands of lots
  deltaLots15m: number;
  deltaMultiple: number;
  // Signal annotations directly on candle
  signalTag?: 'FLIP BEAR' | 'FLIP BULL' | 'FADE' | 'S-A' | 'BUY' | 'EXIT';
  buyDot?: boolean;
  exitDot?: boolean;
}

export interface OrderBaseline {
  id: string;
  price: number;
  side: 'BUY' | 'SELL'; // BUY = green (PE writer / support), SELL = red (CE writer / resistance)
  label: string; // e.g. "CE writer" or "PE writer"
  strike: number;
  state: OrderState; // GIVEN = solid line, EXECUTING = dotted line
  lots: number;
  timestamp: string;
  note?: string;
}

export interface WriterCard {
  id: string;
  strike: number;
  side: WriterSide;
  moneyness: string; // e.g. "ITM 2", "ATM", "OTM 1", "ITM 2 -> ab OTM"
  status: WriterStatus;
  unwindPct?: number; // e.g. 16% gaya
  initialLots: number; // in thousands e.g. 25.9
  remainingLots: number; // in thousands e.g. 24.3
  entryPrice: number;
  currentPrice: number;
  pnlCrore: number; // positive = writer profit, negative = writer loss
  enteredAt: string; // e.g. "09:54"
  spotAtEntry: number;
  minutesAgo: number;
  breakeven?: number;
  distancePts?: number;
  theoryKey: string;
  theoryTitle: string;
  theorySummary: string;
}

export interface OptionStrikeRow {
  strike: number;
  isATM: boolean;
  isMaxPain: boolean;
  callOI: number; // in contracts/shares
  callChgOI: number;
  callVol: number;
  callIV: number;
  callLTP: number;
  callDelta: number;
  callGamma: number;
  callTheta: number;
  callVega: number;
  callSignal: 'WRITING' | 'SHORT COVER' | 'LONG BUILD' | 'UNWIND' | 'NEUTRAL';
  putLTP: number;
  putIV: number;
  putVol: number;
  putChgOI: number;
  putOI: number;
  putDelta: number;
  putGamma: number;
  putTheta: number;
  putVega: number;
  putSignal: 'WRITING' | 'SHORT COVER' | 'LONG BUILD' | 'UNWIND' | 'NEUTRAL';
  strikePCR: number;
}

export interface StockMover {
  symbol: string;
  changePct: number;
  buildup: BuildupCode;
  durationMin: number;
  score: number; // 0-100
  direction: 'BULLISH' | 'BEARISH';
}

export interface MaxPainInfo {
  current: number;
  previous: number;
  upcoming: number;
  chancePct: number;
  upPct: number;
  samePct: number;
  downPct: number;
}

export interface MarketSnapshot {
  symbol: SymbolInfo;
  spot: number;
  prevClose: number;
  change: number;
  changePct: number;
  regime: MomentumRegime;
  regimeSubtitle: string;
  speedMultiple: number; // e.g. 0.7 or 1.4
  normalBandPct: number; // e.g. 1.59
  normalLotsApprox: number; // e.g. 87.6k
  biasScore: number; // -1 (bearish) to +1 (bullish)
  maxPain: MaxPainInfo;
  pcr: number;
  totalCallOI: number;
  totalPutOI: number;
  candles: CandlePoint[];
  baselines: OrderBaseline[];
  callWriters: WriterCard[];
  putWriters: WriterCard[];
  callSummary: { entered: number; trapped: number; exited: number };
  putSummary: { entered: number; trapped: number; exited: number };
  optionChain: OptionStrikeRow[];
  bullishMovers: StockMover[];
  bearishMovers: StockMover[];
  liquidCount: number;
  totalFO: number;
  vix: number;
  refreshSeconds: number;
  marketOpen: boolean;
  historySessions: number;
  lastUpdated: string;
  sourceLabel: string;
  isLiveFeed: boolean;
}

export interface EventLogEntry {
  id: string;
  time: string;
  type: 'ORDER' | 'SIGNAL' | 'WRITER' | 'DATA' | 'REGIME';
  side?: 'BULL' | 'BEAR' | 'NEUTRAL';
  message: string;
}

export interface DhanConfigState {
  configured: boolean;
  clientIdMasked: string | null;
  autoRenew?: boolean;
  persistLocal?: boolean;
  tokenInfo?: {
    validFormat: boolean;
    expired: boolean;
    expiresAt?: string | null;
    hoursRemaining?: number | null;
    tokenClientId?: string | null;
    reason?: string;
  } | null;
  lastTest?: {
    ok: boolean;
    message: string;
    checkedAt: string;
  } | null;
}
