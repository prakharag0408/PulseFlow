export type DataSourceMode = 'kite' | 'nse-mcp' | 'dhan' | 'sim';

export type MarketMode = 'OPTIONS' | 'FUTURES';

export type Timeframe = '1m' | '3m' | '5m' | '15m' | '1h';

export type MomentumRegime =
  | 'CALL WRITERS TRAPPED'
  | 'PUT WRITERS TRAPPED'
  | 'STRONG BULLISH'
  | 'MILD BULLISH'
  | 'BALANCED'
  | 'MILD BEARISH'
  | 'STRONG BEARISH';

export type BuildupCode = 'LB' | 'SB' | 'SC' | 'LU' | 'SA' | 'ABS';

export type WriterSide = 'CE' | 'PE';

export type WriterStatus =
  | 'TRAPPED · STILL WRITING'
  | 'TRAPPED'
  | 'STILL WRITING'
  | 'EXITING'
  | 'EXITED'
  | 'AUR LIKH RAHA'
  | 'KAM KAR RAHA'
  | 'NIKAL GAYA';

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

export type SignalTag =
  | 'FLIP BEAR'
  | 'FLIP BULL'
  | 'SQZ UP'
  | 'SQZ DN'
  | 'PE WALL'
  | 'CE WALL'
  | 'VWAP +'
  | 'VWAP -'
  | 'D-A'
  | 'S-A'
  | 'EXHAUST'
  | 'FADE'
  | 'BUY'
  | 'SELL'
  | 'EXIT';

export interface CandleSignalDetail {
  tag: SignalTag;
  direction: 'BULLISH' | 'BEARISH';
  title: string;
  confidence: number;
  triggerPrice: number;
  timeLabel: string;
  reasons: string[];
  metrics: {
    peDelta15mLots: number;
    ceDelta15mLots: number;
    peSpeed: number;
    ceSpeed: number;
    shortCovering: boolean;
    keyStrike: number;
    pcr: number;
  };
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
  signalTag?: SignalTag;
  buyDot?: boolean;
  exitDot?: boolean;
  signalDetail?: CandleSignalDetail;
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
  moneyness: string; // e.g. "ITM 2", "ATM", "OTM 1", "ITM 2 → now OTM"
  status: WriterStatus;
  unwindPct?: number;
  exitedAt?: string;
  addedToday?: boolean;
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
  // Strike Theta Carry fields
  callExtrinsic?: number;
  putExtrinsic?: number;
  totalExtrinsic?: number;
  totalThetaPts?: number;
  thetaPoolLakhs?: number;
  isMaxTheta?: boolean;
}

export interface StockMover {
  symbol: string;
  changePct: number;
  buildup?: BuildupCode;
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

export interface TrendGaugeSide {
  label: 'STRONG BULLISH' | 'BULLISH' | 'NEUTRAL' | 'BEARISH' | 'STRONG BEARISH';
  score: number; // -1 .. +1
  score5mAgo: number; // -1 .. +1
  deltaLabel: '▲ RISE' | '▲ WEAK' | '▼ RISE' | '▼ WEAK' | 'NEUTRAL';
}

export interface TrendMeterData {
  mainTrend: TrendGaugeSide;
  shortTrend: TrendGaugeSide;
  callAction: 'CALL WRITING' | 'CALL COVERING';
  callSpeed: number;
  callDeltaLots15m: number;
  putAction: 'PUT WRITING' | 'PUT COVERING';
  putSpeed: number;
  putDeltaLots15m: number;
  leftLabel?: string;
  rightLabel?: string;
  leftTooltip?: string;
  rightTooltip?: string;
  netSpeedScore: number; // -1 (bearish) .. +1 (bullish)
}

export interface FuturesDepthLevel {
  price: number;
  quantity: number;
  orders: number;
}

export interface FuturesFlowBar {
  time: number;
  label: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  buyVol: number;
  sellVol: number;
  delta: number;
  cvd: number;
  vwap: number;
  volMultiple: number;
}

export interface FuturesContractOption {
  id: string;
  code: string;
  label: string;
  shortLabel: string;
  expiryIso: string;
  tier?: 'NEAR' | 'NEXT' | 'FAR';
  oi: number;
  volume: number;
  lastPrice: number;
}

export interface FuturesOrderFlowData {
  contractId: string;
  contractLabel: string;
  expiryIso: string;
  availableContracts?: FuturesContractOption[];
  futLtp: number;
  spotLtp: number;
  basis: number;
  basisPct: number;
  vwap: number;
  vwapDiff: number;
  vwapDiffPct: number;
  volume: number;
  totalBuyQty: number;
  totalSellQty: number;
  bookImbalancePct: number;
  spread: number;
  cvd: number;
  cvd15m: number;
  buyVolSession: number;
  sellVolSession: number;
  buyPctSession: number;
  avgBarVol: number;
  oi: number;
  oiChg: number;
  buildupLabel: string;
  depthBuy: FuturesDepthLevel[];
  depthSell: FuturesDepthLevel[];
  recentBars: FuturesFlowBar[];
}

export interface MarketSnapshot {
  symbol: SymbolInfo;
  marketMode?: MarketMode;
  futuresFlow?: FuturesOrderFlowData;
  spot: number;
  prevClose: number;
  change: number;
  changePct: number;
  regime: MomentumRegime;
  regimeSubtitle: string;
  speedMultiple: number;
  normalBandPct: number;
  normalLotsApprox: number;
  biasScore: number; // -1 (bearish) to +1 (bullish)
  trendMeter?: TrendMeterData;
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
  feedError?: string;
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
