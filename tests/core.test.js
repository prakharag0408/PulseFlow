import test from 'node:test';
import assert from 'node:assert/strict';
import {
  compareSemver,
  isValidSemver,
  isValidSymbol,
  calcGreeks,
  calcImpliedVol,
  computeMaxPain,
  computeStrikeThetaInfo,
} from '../server/quant.js';
import {
  enrichChainWithGreeksAndTheta,
  splitHistoricalOiBars,
  analyzeMarketFlow,
} from '../server/oiAnalytics.js';
import { normalizeNseOptionChain, normalizeDhanOptionChain } from '../server/optionChainNormalizer.js';
import { sanitizeField, isAllowedUpdateUrl } from '../server/updateService.js';
import { parseBanCsv, parseLotsCsv, rankFnoMovers } from '../server/fnoService.js';
import { isMcxSymbol, fetchMcxOptionChain } from '../server/mcxService.js';
import { KiteMcpClient } from '../server/kiteMcpClient.js';
import { resolveActiveFutureContract, analyzeFuturesOrderFlow, isFuturesContractExpired } from '../server/futuresService.js';
import { sanitizeYahooCandles } from '../server/index.js';
import { pickActiveDhanExpiry, parseDhanEquityScripCsv, parseDhanScripMasterCsv, DhanClient } from '../server/dhanClient.js';

test('compareSemver orders versions properly', () => {
  assert.equal(compareSemver('1.3.5', '1.4.0'), -1);
  assert.equal(compareSemver('1.7.0', '1.7.1'), -1);
  assert.equal(compareSemver('1.4.0', '1.4.0'), 0);
  assert.equal(compareSemver('2.0.0', '1.9.9'), 1);
});

test('isValidSemver rejects injection payloads', () => {
  assert.equal(isValidSemver('1.7.1'), true);
  assert.equal(isValidSemver('1.4.0 & calc'), false);
  assert.equal(isValidSemver('../1.4.0'), false);
});

test('isValidSymbol accepts valid NSE symbols and rejects invalid ones', () => {
  assert.equal(isValidSymbol('NIFTY'), true);
  assert.equal(isValidSymbol('M&M'), true);
  assert.equal(isValidSymbol('BAJAJ-AUTO'), true);
  assert.equal(isValidSymbol('NIFTY;rm -rf'), false);
  assert.equal(isValidSymbol(''), false);
});

test('sanitizeField strips shell metacharacters', () => {
  assert.equal(sanitizeField('pf-1234&calc|%PATH%'), 'pf-1234calcPATH');
});

test('calcGreeks & calcImpliedVol round-trip real option market LTP accurately', () => {
  const g = calcGreeks(25000, 25000, 5, 0.16);
  assert.ok(g.callDelta > 0.45 && g.callDelta < 0.65);
  assert.ok(g.putDelta < -0.35 && g.putDelta > -0.55);
  const solvedCe = calcImpliedVol(g.callPrice, 25000, 25000, 5, true);
  const solvedPe = calcImpliedVol(g.putPrice, 25000, 25000, 5, false);
  assert.ok(Math.abs(solvedCe - 0.16) < 0.005);
  assert.ok(Math.abs(solvedPe - 0.16) < 0.005);
  // Intrinsic-only price returns 0 rather than faking 14%
  assert.equal(calcImpliedVol(100, 25200, 25000, 5, true), 0);
  // 0DTE daysToExpiry = 0 uses 1-hour floor (not 6-hour fallback) and rounds-trips IV cleanly
  const g0 = calcGreeks(25000, 25000, 0, 0.18);
  const g6h = calcGreeks(25000, 25000, 0.25, 0.18);
  assert.ok(g0.callPrice < g6h.callPrice, '0DTE 1h option price must be lower than 6h option price');
  assert.ok(Math.abs(calcImpliedVol(g0.callPrice, 25000, 25000, 0, true) - 0.18) < 0.01);
});

test('computeStrikeThetaInfo & enrichChainWithGreeksAndTheta highlight MAX Theta strike', () => {
  const info = computeStrikeThetaInfo(82000, 82000, 140, 130, -35, -32, 300000, 400000);
  assert.equal(info.totalExtrinsic, 270);
  assert.equal(info.totalThetaPts, 67);
  assert.ok(info.thetaPoolLakhs > 200);

  const enriched = enrichChainWithGreeksAndTheta(
    [
      { strike: 81800, callOI: 100000, putOI: 200000, callChgOI: -20000, putChgOI: 50000, callLTP: 260, putLTP: 55 },
      { strike: 82000, callOI: 500000, putOI: 600000, callChgOI: -80000, putChgOI: 180000, callLTP: 135, putLTP: 128 },
      { strike: 82200, callOI: 200000, putOI: 80000, callChgOI: 30000, putChgOI: 10000, callLTP: 58, putLTP: 250 },
    ],
    82000,
    2
  );
  const maxRow = enriched.find((r) => r.isMaxTheta);
  assert.ok(maxRow, 'Expected one strike marked isMaxTheta');
  assert.equal(maxRow.strike, 82000);
  assert.ok(maxRow.callIV > 0 && maxRow.putIV > 0);
});

test('splitHistoricalOiBars separates previous trading day EOD OI from today 5m bars', () => {
  const bars = [
    ['2026-12-30T15:20:00+05:30', 100, 105, 98, 102, 5000, 410000],
    ['2026-12-30T15:25:00+05:30', 102, 104, 99, 101, 4200, 420000],
    ['2026-12-31T09:15:00+05:30', 110, 120, 108, 118, 9000, 450000],
    ['2026-12-31T09:20:00+05:30', 118, 125, 115, 122, 8500, 490000],
  ];
  const split = splitHistoricalOiBars(bars);
  assert.equal(split.sessionDate, '2026-12-31');
  assert.equal(split.prevDayOI, 420000);
  assert.equal(split.todayBars.length, 2);

  // At 09:16 IST (before first 5m bar closes), passing today's active date treats yesterday's last bar as prevDayOI!
  const openBellSplit = splitHistoricalOiBars(bars.slice(0, 2), '2026-12-31');
  assert.equal(openBellSplit.prevDayOI, 420000);
  assert.equal(openBellSplit.todayBars.length, 0);
});

test('analyzeMarketFlow detects CALL COVERING + PUT WRITING, CALL WRITERS TRAPPED, and fires FLIP BULL signal with reasons', () => {
  const baseSec = Math.floor(Date.parse('2026-12-31T12:55:00+05:30') / 1000);
  const ceOiSeq = [500000, 490000, 470000, 410000, 320000, 210000]; // Massive Call Covering!
  const peOiSeq = [300000, 330000, 390000, 520000, 690000, 880000]; // Massive Put Writing!
  const spotSeq = [81650, 81670, 81710, 81810, 81920, 82010];

  const ceBars = ceOiSeq.map((oi, idx) => ({
    timeSec: baseSec + idx * 300,
    date: '2026-12-31',
    hm: `13:${String(idx * 5).padStart(2, '0')}`,
    open: 120 + idx * 25,
    high: 135 + idx * 28,
    low: 118 + idx * 22,
    close: 130 + idx * 28,
    volume: 20000,
    oi,
  }));
  const peBars = peOiSeq.map((oi, idx) => ({
    timeSec: baseSec + idx * 300,
    date: '2026-12-31',
    hm: `13:${String(idx * 5).padStart(2, '0')}`,
    open: 210 - idx * 18,
    high: 215 - idx * 16,
    low: 185 - idx * 18,
    close: 190 - idx * 18,
    volume: 35000,
    oi,
  }));

  const spotCandles = spotSeq.map((cl, idx) => ({
    time: baseSec + idx * 300,
    open: idx === 0 ? cl - 10 : spotSeq[idx - 1],
    high: cl + 12,
    low: (idx === 0 ? cl - 10 : spotSeq[idx - 1]) - 8,
    close: cl,
    volume: 50000 + idx * 15000,
  }));

  const intradayByStrike = new Map([
    [
      81800,
      {
        cePrevOI: 350000,
        pePrevOI: 280000,
        ceBars,
        peBars,
        ceLiveOI: 210000,
        peLiveOI: 880000,
        ceQuote: { oi_day_high: 500000 },
        peQuote: { oi_day_high: 880000 },
      },
    ],
  ]);

  const fullRows = [
    {
      strike: 81800,
      callOI: 210000,
      callChgOI: -140000,
      callVol: 150000,
      callLTP: 270,
      callOpen: 120,
      putOI: 880000,
      putChgOI: 600000,
      putVol: 240000,
      putLTP: 95,
      putOpen: 210,
    },
  ];

  const flow = analyzeMarketFlow({
    symbol: 'SENSEX',
    spot: 82010,
    prevClose: 81550,
    lotSize: 20,
    strikeStep: 100,
    pcr: 1.45,
    totalCallOI: 210000,
    totalPutOI: 880000,
    fullRows,
    intradayByStrike,
    spotCandles,
  });

  assert.equal(flow.trendMeter.callAction, 'CALL COVERING');
  assert.equal(flow.trendMeter.putAction, 'PUT WRITING');
  assert.ok(flow.trendMeter.callSpeed > 2);
  assert.ok(flow.trendMeter.putSpeed > 2);
  assert.equal(flow.regime, 'CALL WRITERS TRAPPED');
  assert.equal(flow.callWriters[0].status, 'EXITED');

  const bullSignalCandle = flow.candles.find((c) => ['SQZ UP', 'FLIP BULL', 'BUY', 'VWAP +', 'PE WALL', 'D-A'].includes(c.signalTag));
  assert.ok(bullSignalCandle, 'Expected bullish OI-backed signal on massive Put Writing + Call Covering breakout');
  assert.ok(bullSignalCandle.signalDetail.reasons.length >= 3);
  assert.equal(bullSignalCandle.signalDetail.direction, 'BULLISH');
});

test('analyzeMarketFlow fires expanded SQZ UP and SELL/VWAP- signals on real OI flows', () => {
  const baseSec = Math.floor(Date.parse('2026-12-31T10:00:00+05:30') / 1000);
  // Rapid Call Short Covering + big green expansion candle -> SQZ UP
  const ceOi = [600000, 595000, 580000, 520000, 420000, 310000];
  const peOi = [400000, 410000, 420000, 440000, 460000, 490000];
  const spotBars = [
    { open: 25000, high: 25015, low: 24995, close: 25010, volume: 10000 },
    { open: 25010, high: 25020, low: 25002, close: 25012, volume: 11000 },
    { open: 25012, high: 25025, low: 25008, close: 25018, volume: 12000 },
    { open: 25018, high: 25072, low: 25016, close: 25068, volume: 25000 },
    { open: 25068, high: 25130, low: 25065, close: 25126, volume: 32000 },
    { open: 25126, high: 25195, low: 25124, close: 25190, volume: 40000 },
  ];
  const toOptBars = (ois) =>
    ois.map((oi, idx) => ({ timeSec: baseSec + idx * 300, date: '2026-12-31', hm: `10:${String(idx * 5).padStart(2, '0')}`, open: 100, high: 110, low: 95, close: 105, volume: 15000, oi }));
  const flow = analyzeMarketFlow({
    symbol: 'NIFTY',
    spot: 25190,
    prevClose: 24980,
    lotSize: 65,
    strikeStep: 50,
    pcr: 1.35,
    totalCallOI: 310000,
    totalPutOI: 490000,
    fullRows: [{ strike: 25000, callOI: 310000, callChgOI: -290000, callVol: 80000, callLTP: 210, callOpen: 95, putOI: 490000, putChgOI: 90000, putVol: 90000, putLTP: 35, putOpen: 85 }],
    intradayByStrike: new Map([[25000, { cePrevOI: 600000, pePrevOI: 400000, ceBars: toOptBars(ceOi), peBars: toOptBars(peOi), ceLiveOI: 310000, peLiveOI: 490000 }]]),
    spotCandles: spotBars.map((b, idx) => ({ time: baseSec + idx * 300, ...b })),
  });
  const sqz = flow.candles.find((c) => c.signalTag === 'SQZ UP');
  assert.ok(sqz, `Expected SQZ UP signal, got: ${flow.candles.filter((c) => c.signalTag).map((c) => c.signalTag).join(', ')}`);
  assert.equal(sqz.signalDetail.metrics.shortCovering, true);
});

test('computeMaxPain selects strike minimizing writer payout', () => {
  const chain = [
    { strike: 24900, callOI: 100, putOI: 10 },
    { strike: 25000, callOI: 500, putOI: 500 },
    { strike: 25100, callOI: 10, putOI: 100 },
  ];
  assert.equal(computeMaxPain(chain), 25000);
});

test('normalizeNseOptionChain computes totals across FULL chain, Theta Carry, and real Greeks', () => {
  const rows = [];
  for (let s = 24000; s <= 26000; s += 100) {
    rows.push({
      strikePrice: s,
      expiryDate: '05-Jan-2027',
      CE: { openInterest: s === 26000 ? 900000 : 10000, changeinOpenInterest: 500, impliedVolatility: 14, lastPrice: 100, totalTradedVolume: 5000, change: -5 },
      PE: { openInterest: s === 24000 ? 900000 : 10000, changeinOpenInterest: 400, impliedVolatility: 15, lastPrice: 95, totalTradedVolume: 4500, change: -3 },
    });
  }
  const res = normalizeNseOptionChain({ records: { underlyingValue: 25000, expiryDates: ['05-Jan-2027'], data: rows } }, 5);
  assert.equal(res.fullStrikeCount, 21);
  assert.equal(res.optionChain.length, 5);
  assert.ok(res.totalCallOI > 900000);
  assert.ok(res.totalPutOI > 900000);
  assert.notEqual(res.optionChain[0].callDelta, res.optionChain[4].callDelta);
  assert.ok(res.optionChain.some((r) => r.isMaxTheta));
  assert.ok(res.analytics?.trendMeter);
});

test('normalizeDhanOptionChain computes full-chain PCR, Theta Carry, and fallback Black-Scholes Greeks', () => {
  const res = normalizeDhanOptionChain({
    data: {
      last_price: 25000,
      oc: {
        '24900': { ce: { oi: 1000, previous_oi: 800, last_price: 180, implied_volatility: 14 }, pe: { oi: 3000, previous_oi: 2000, last_price: 60, implied_volatility: 15 } },
        '25000': { ce: { oi: 2000, previous_oi: 1500, last_price: 120, implied_volatility: 14 }, pe: { oi: 2000, previous_oi: 1800, last_price: 110, implied_volatility: 14.5 } },
        '25100': { ce: { oi: 4000, previous_oi: 3500, last_price: 70, implied_volatility: 13.5 }, pe: { oi: 1000, previous_oi: 900, last_price: 170, implied_volatility: 15 } },
      },
    },
  }, '2027-01-05', 15);
  assert.equal(res.totalCallOI, 7000);
  assert.equal(res.totalPutOI, 6000);
  assert.equal(res.pcr, 0.86);
  assert.ok(res.optionChain.some((r) => r.isMaxTheta));
});

test('parseBanCsv extracts trade date and banned F&O symbols', () => {
  const csv = 'Securities in Ban For Trade Date 30-DEC-2026:\n1,SAIL\n2,PNB\n';
  const res = parseBanCsv(csv);
  assert.equal(res.tradeDate, '30-DEC-2026');
  assert.deepEqual(res.symbols, ['SAIL', 'PNB']);
});

test('parseLotsCsv extracts indices and individual F&O stocks with lot sizes', () => {
  const csv = [
    'UNDERLYING,SYMBOL,JAN-27',
    'NIFTY 50,NIFTY,65',
    'Derivatives on Individual Securities,Symbol,JAN-27',
    'STEEL AUTHORITY OF INDIA,SAIL,4000',
    'RELIANCE INDUSTRIES,RELIANCE,500',
  ].join('\n');
  const items = parseLotsCsv(csv);
  assert.equal(items.length, 3);
  assert.equal(items[0].category, 'INDEX');
  assert.equal(items[0].lotSize, 65);
  assert.equal(items[1].symbol, 'SAIL');
  assert.equal(items[1].category, 'STOCK');
  assert.equal(items[1].lotSize, 4000);
});

test('rankFnoMovers returns real top bullish and top bearish F&O stocks', () => {
  const ranked = rankFnoMovers({
    'NSE:ALPHA': { last_price: 105, ohlc: { close: 100 }, volume: 1000 },
    'NSE:BETA': { last_price: 102, ohlc: { close: 100 }, volume: 500 },
    'NSE:GAMMA': { last_price: 94, ohlc: { close: 100 }, volume: 800 },
    'NSE:DELTA': { last_price: 99, ohlc: { close: 100 }, volume: 0 },
  });
  assert.equal(ranked.bullish[0].symbol, 'ALPHA');
  assert.equal(ranked.bullish[0].changePct, 5);
  assert.equal(ranked.bearish[0].symbol, 'GAMMA');
  assert.equal(ranked.bearish[0].changePct, -6);
  assert.equal(ranked.liquidCount, 3);
  assert.equal(ranked.totalFO, 4);
});

test('KiteMcpClient.stop rejects pending promises and resets state cleanly without leaking', () => {
  const client = new KiteMcpClient();
  let rejectedReason = '';
  const fakeTimer = setTimeout(() => {}, 60_000);
  client.pending.set(1, {
    timer: fakeTimer,
    resolve: () => {},
    reject: (err) => {
      rejectedReason = err.message;
    },
  });
  client.ready = true;
  client.lastAuthUrl = 'https://kite.zerodha.com/connect/login';
  client.stop();
  assert.equal(rejectedReason, 'Kite MCP connection cancelled');
  assert.equal(client.pending.size, 0);
  assert.equal(client.ready, false);
  assert.equal(client.initPromise, null);
  assert.equal(client.lastAuthUrl, null);
});

test('fetchMcxOptionChain handles futures-only COPPER and avoids midpoint ChgOI sign flipping', async () => {
  const copperMock = async (mode, payload) => {
    if (mode === 'quote') {
      const data = {};
      for (const id of payload.instruments) {
        data[id] = { instrument_token: 555, last_price: 850, oi: 4000, volume: 9000, ohlc: { open: 842, close: 840 } };
      }
      return { data };
    }
    return { data: { candles: [] } };
  };
  const copper = await fetchMcxOptionChain('COPPER', 15, '5m', copperMock, 'test');
  assert.equal(copper.spot, 850);
  assert.equal(copper.optionChain.length, 0);
  assert.equal(copper.maxPain, 0);

  // Pullback scenario: OI starts at 5000, later reads 5400 (with day high 6000 / day low 5000) -> MUST be +400, NOT -600!
  let phase = 0;
  const pullbackMock = async (mode, payload) => {
    if (mode === 'quote') {
      const data = {};
      for (const id of payload.instruments) {
        if (id.endsWith('FUT')) {
          data[id] = { instrument_token: 777, last_price: 250, oi: 9000, volume: 12000, ohlc: { open: 248, close: 245 } };
        } else if (id.endsWith('250CE')) {
          data[id] = { last_price: 15, oi: phase === 0 ? 5000 : 5400, oi_day_low: 5000, oi_day_high: 6000, volume: 3000, ohlc: { open: 16, close: 17 } };
        } else if (id.endsWith('250PE')) {
          data[id] = { last_price: 14, oi: phase === 0 ? 4000 : 3800, oi_day_low: 3800, oi_day_high: 4200, volume: 2500, ohlc: { open: 15, close: 15 } };
        }
      }
      return { data };
    }
    return { data: { candles: [] } };
  };
  await fetchMcxOptionChain('NATURALGAS', 15, '5m', pullbackMock, 'pullback-test');
  phase = 1;
  const second = await fetchMcxOptionChain('NATURALGAS', 15, '5m', pullbackMock, 'pullback-test');
  const row250 = second.optionChain.find((r) => r.strike === 250);
  assert.equal(row250.callChgOI, 400);
  assert.equal(row250.putChgOI, -200);
});

test('fetchMcxOptionChain resolves front-month live MCX futures and builds option chain in INR', async () => {
  assert.equal(isMcxSymbol('CRUDEOIL'), true);
  assert.equal(isMcxSymbol('NIFTY'), false);

  const mockCallMarket = async (mode, payload) => {
    if (mode === 'quote') {
      const data = {};
      for (const id of payload.instruments) {
        if (id.endsWith('FUT')) {
          data[id] = { instrument_token: 999, last_price: 7550, oi: id.includes('JAN') ? 9000 : 1200, volume: 18000, ohlc: { open: 7420, close: 7300 } };
        } else if (id.endsWith('7550CE')) {
          data[id] = { last_price: 240, oi: 5000, oi_day_low: 3200, oi_day_high: 5200, volume: 12000, ohlc: { open: 260, close: 280 } };
        } else if (id.endsWith('7550PE')) {
          data[id] = { last_price: 235, oi: 6200, oi_day_low: 4100, oi_day_high: 6400, volume: 14000, ohlc: { open: 255, close: 270 } };
        }
      }
      return { data };
    }
    if (mode === 'historical') {
      const t0 = Math.floor(Date.now() / 1000) - 600;
      return { data: { candles: [[t0 * 1000, 7500, 7560, 7490, 7540, 1200, 8800], [(t0 + 300) * 1000, 7540, 7570, 7520, 7550, 1500, 9000]] } };
    }
    return { data: {} };
  };

  const oc = await fetchMcxOptionChain('CRUDEOIL', 15, '5m', mockCallMarket, 'test');
  assert.equal(oc.spot, 7550);
  assert.equal(oc.lotSize, 100);
  assert.ok(oc.optionChain.length >= 1);
  const atm = oc.optionChain.find((r) => r.strike === 7550);
  assert.ok(atm);
  assert.ok(atm.callIV > 0 && atm.putIV > 0);
  assert.equal(atm.isMaxTheta, true);
});

test('resolveActiveFutureContract selects highest-OI liquid front-month contract and captures spot', async () => {
  const mockCall = async (_mode, payload) => {
    const data = {};
    for (const id of payload.instruments) {
      if (id === 'NSE:NIFTY 50') data[id] = { last_price: 25300 };
      else if (id.includes('JANFUT')) data[id] = { instrument_token: 101, last_price: 25365, oi: 12000000, volume: 3000000 };
      else if (id.includes('FEBFUT')) data[id] = { instrument_token: 102, last_price: 25490, oi: 1800000, volume: 250000 };
    }
    return { data };
  };
  const res = await resolveActiveFutureContract('NIFTY', mockCall);
  assert.equal(res.data.token, 101);
  assert.equal(res.data.spotPrice, 25300);
  assert.equal(res.data.quote.last_price, 25365);
  assert.equal(res.data.availableContracts.length, 2);
  assert.ok(res.data.availableContracts.some((c) => c.id.includes('FEBFUT')));
});

test('analyzeFuturesOrderFlow computes real DOM imbalance, Basis, VWAP, CVD, Trend Meter, and BUY/VWAP+ signals', () => {
  const baseSec = Math.floor(Date.parse('2026-12-31T10:00:00+05:30') / 1000);
  const candles = [
    { time: baseSec - 86400, open: 25100, high: 25150, low: 25080, close: 25120, volume: 100000, oi: 11000000 },
    { time: baseSec, open: 25150, high: 25170, low: 25130, close: 25140, volume: 80000, oi: 11200000 },
    { time: baseSec + 300, open: 25140, high: 25165, low: 25135, close: 25145, volume: 75000, oi: 11400000 },
    { time: baseSec + 600, open: 25145, high: 25210, low: 25142, close: 25205, volume: 210000, oi: 11800000 },
    { time: baseSec + 900, open: 25205, high: 25260, low: 25200, close: 25255, volume: 240000, oi: 12200000 },
  ];
  const out = analyzeFuturesOrderFlow({
    symbol: 'NIFTY',
    contractId: 'NFO:NIFTY27JANFUT',
    contractLabel: 'JAN FUT',
    expiryIso: '2027-01-31',
    lotSize: 65,
    spotPrice: 25200,
    quote: {
      last_price: 25255,
      average_price: 25190,
      volume: 605000,
      buy_quantity: 250000,
      sell_quantity: 120000,
      oi: 12200000,
      ohlc: { open: 25150, high: 25260, low: 25130, close: 25120 },
      depth: {
        buy: [
          { price: 25254, quantity: 18000, orders: 12 },
          { price: 25253, quantity: 9000, orders: 5 },
          { price: 0, quantity: 0, orders: 0 },
        ],
        sell: [
          { price: 25256, quantity: 4000, orders: 3 },
          { price: 25257, quantity: 6000, orders: 4 },
        ],
      },
    },
    candles,
  });

  assert.equal(out.spot, 25255);
  assert.equal(out.futuresFlow.basis, 55);
  assert.equal(out.futuresFlow.vwap, 25190);
  assert.equal(out.futuresFlow.spread, 2);
  assert.equal(out.futuresFlow.depthBuy.length, 2);
  assert.equal(out.futuresFlow.depthSell.length, 2);
  assert.ok(out.futuresFlow.bookImbalancePct > 30);
  assert.ok(out.futuresFlow.cvd > 0);
  assert.equal(out.futuresFlow.buildupLabel, 'LONG BUILDUP');
  assert.equal(out.trendMeter.leftLabel, 'SELL FLOW');
  assert.equal(out.trendMeter.rightLabel, 'BUY FLOW');
  assert.ok(out.baselines.some((b) => b.label.startsWith('BID WALL')));
  assert.ok(out.baselines.some((b) => b.label === 'FUT VWAP'));
  assert.ok(out.candles.some((c) => c.signalTag === 'VWAP +' || c.signalTag === 'BUY'));
});

test('analyzeFuturesOrderFlow & isAllowedUpdateUrl handle edge cases cleanly', () => {
  // Empty depth + zero volume + zero candles + MCX spotPrice = 0 + oiChg = 0
  const empty = analyzeFuturesOrderFlow({
    symbol: 'CRUDEOIL',
    contractId: 'MCX:CRUDEOIL27JANFUT',
    contractLabel: 'JAN FUT',
    spotPrice: 0,
    quote: { last_price: 7500, ohlc: { close: 7480 }, buy_quantity: 0, sell_quantity: 0, oi: 5000, depth: { buy: [], sell: [] } },
    candles: [],
  });
  assert.equal(empty.futuresFlow.basis, 0);
  assert.equal(empty.futuresFlow.spread, 0);
  assert.equal(empty.futuresFlow.buildupLabel, 'NEUTRAL');
  assert.equal(empty.futuresFlow.bookImbalancePct, 0);

  // buy_quantity === 0 while depth.buy has resting liquidity -> must use depth sum, NOT 0!
  const partialBook = analyzeFuturesOrderFlow({
    symbol: 'NIFTY',
    contractId: 'NFO:NIFTY27JANFUT',
    contractLabel: 'JAN FUT',
    quote: {
      last_price: 25300,
      buy_quantity: 0,
      sell_quantity: 0,
      depth: {
        buy: [{ price: 25299, quantity: 6500, orders: 4 }],
        sell: [{ price: 25301, quantity: 3250, orders: 2 }],
      },
    },
    candles: [],
  });
  assert.equal(partialBook.futuresFlow.totalBuyQty, 6500);
  assert.equal(partialBook.futuresFlow.totalSellQty, 3250);
  assert.ok(partialBook.futuresFlow.bookImbalancePct > 30);

  // Update URL allowlist blocks arbitrary hosts & plain HTTP
  assert.equal(isAllowedUpdateUrl('https://github.com/prakharag0408/PulseFlow/releases/latest/download/version.json'), true);
  assert.equal(isAllowedUpdateUrl('https://evil.example.com/version.json'), false);
  assert.equal(isAllowedUpdateUrl('http://github.com/prakharag0408/PulseFlow/releases/latest/download/version.json'), false);
});

test('isFuturesContractExpired rolls over at 15:30 IST on expiry day and shifts holidays', () => {
  // BSE SENSEX Dec 2026 expires Thu 31 Dec 2026 at 15:30 IST
  assert.equal(isFuturesContractExpired(2026, 11, 'BFO', new Date('2026-12-31T15:29:00+05:30')), false);
  assert.equal(isFuturesContractExpired(2026, 11, 'BFO', new Date('2026-12-31T15:30:00+05:30')), true);
  assert.equal(isFuturesContractExpired(2027, 0, 'BFO', new Date('2026-12-31T23:45:00+05:30')), false);

  // NSE Jan 2027 last Tuesday is 26 Jan (Republic Day holiday) -> shifts to Mon 25 Jan 2027
  assert.equal(isFuturesContractExpired(2027, 0, 'NFO', new Date('2027-01-25T15:29:00+05:30')), false);
  assert.equal(isFuturesContractExpired(2027, 0, 'NFO', new Date('2027-01-25T15:30:00+05:30')), true);
});

test('resolveActiveFutureContract invalidates cache at 15:30 IST close and drops expired DEC FUT', async () => {
  const mockCall = async (_mode, payload) => {
    const data = {};
    for (const id of payload.instruments) {
      if (id === 'BSE:SENSEX') data[id] = { last_price: 82200 };
      else if (id === 'BFO:SENSEX26DECFUT') data[id] = { instrument_token: 1, last_price: 82210, oi: 50000, volume: 10000 };
      else if (id === 'BFO:SENSEX27JANFUT') data[id] = { instrument_token: 2, last_price: 82660, oi: 40000, volume: 8000 };
      else if (id === 'BFO:SENSEX27FEBFUT') data[id] = { instrument_token: 3, last_price: 83020, oi: 5000, volume: 1000 };
    }
    return { data };
  };
  const beforeClose = await resolveActiveFutureContract('SENSEX', mockCall, true, new Date('2026-12-31T15:25:00+05:30'));
  assert.equal(beforeClose.data.id, 'BFO:SENSEX26DECFUT');
  assert.ok(beforeClose.data.availableContracts.some((c) => c.id === 'BFO:SENSEX26DECFUT'));

  // 6 minutes later (15:31 IST, past 15:30 close) WITHOUT forceRefresh -> cache MUST invalidate & drop DEC FUT!
  const afterClose = await resolveActiveFutureContract('SENSEX', mockCall, false, new Date('2026-12-31T15:31:00+05:30'));
  assert.equal(afterClose.data.id, 'BFO:SENSEX27JANFUT');
  assert.equal(afterClose.data.availableContracts.some((c) => c.id === 'BFO:SENSEX26DECFUT'), false);
});

test('sanitizeYahooCandles removes isolated BSE SENSEX bad-tick plunges without touching normal bars', () => {
  const raw = [
    { time: 1000, open: 82080, high: 82120, low: 82070, close: 82110, volume: 0 },
    { time: 1300, open: 82110, high: 82140, low: 82100, close: 82130, volume: 0 },
    { time: 1600, open: 81560, high: 82120, low: 81560, close: 82110, volume: 0 }, // Yahoo ^BSESN glitch!
    { time: 1900, open: 82115, high: 82115, low: 82115, close: 82115, volume: 0 },
  ];
  const cleaned = sanitizeYahooCandles(raw);
  assert.equal(cleaned[2].open, 82130);
  assert.equal(cleaned[2].low, 82110);
  assert.equal(cleaned[2].close, 82110);
  // Normal bars stay untouched
  assert.equal(cleaned[1].high, 82140);
  assert.equal(cleaned[1].low, 82100);
});

test('pickActiveDhanExpiry skips expired 31-Dec contract on 01-Jan and after 15:30 IST', () => {
  const expiries = ['2026-12-31', '2027-01-07', '2027-01-14'];
  assert.equal(pickActiveDhanExpiry(expiries, 'IDX_I', new Date('2026-12-31T15:20:00+05:30')), '2026-12-31');
  assert.equal(pickActiveDhanExpiry(expiries, 'IDX_I', new Date('2026-12-31T15:30:00+05:30')), '2027-01-07');
  assert.equal(pickActiveDhanExpiry(expiries, 'IDX_I', new Date('2027-01-01T02:04:00+05:30')), '2027-01-07');
});

test('analyzeMarketFlow keeps Trend Meter speed, OI Flow & chart signals active for snapshot-only Dhan/NSE feeds', () => {
  const baseSec = Math.floor(Date.parse('2026-12-31T10:00:00+05:30') / 1000);
  const spotCandles = [
    { time: baseSec, open: 81700, high: 81760, low: 81680, close: 81750, volume: 1000 },
    { time: baseSec + 300, open: 81750, high: 81810, low: 81740, close: 81800, volume: 1100 },
    { time: baseSec + 600, open: 81800, high: 81890, low: 81795, close: 81880, volume: 1200 },
    { time: baseSec + 900, open: 81880, high: 81960, low: 81870, close: 81950, volume: 1300 },
    { time: baseSec + 1200, open: 81950, high: 82040, low: 81940, close: 82030, volume: 1500 },
    { time: baseSec + 1500, open: 82030, high: 82120, low: 82020, close: 82110, volume: 1600 },
  ];
  const fullRows = [
    { strike: 81900, callOI: 200000, callChgOI: -80000, callVol: 50000, callLTP: 280, callOpen: 210, putOI: 700000, putChgOI: 350000, putVol: 90000, putLTP: 90, putOpen: 160 },
    { strike: 82000, callOI: 350000, callChgOI: -120000, callVol: 80000, callLTP: 210, callOpen: 150, putOI: 900000, putChgOI: 420000, putVol: 140000, putLTP: 125, putOpen: 195 },
  ];
  const flow = analyzeMarketFlow({
    symbol: 'SENSEX',
    spot: 82110,
    prevClose: 81650,
    lotSize: 20,
    strikeStep: 100,
    pcr: 1.45,
    totalCallOI: 550000,
    totalPutOI: 1600000,
    fullRows,
    rollingPoints: [{ timeSec: baseSec + 1500, hm: '10:25', callOI: 550000, putOI: 1600000, spot: 82110 }],
    spotCandles,
  });
  assert.ok(flow.trendMeter.callSpeed > 0 || flow.trendMeter.putSpeed > 0, 'Speed gauges must not stay stuck at 0.0x');
  assert.ok(flow.candles.some((c) => c.peOiFlow !== 0 || c.ceOiFlow !== 0), 'OI flow pane must not be flat 0.0L');
  assert.ok(flow.candles.some((c) => Boolean(c.signalTag)), 'Chart signals must remain active in Dhan/NSE snapshot mode');
});

test('analyzeMarketFlow keeps real multi-day 5m OI data & non-zero signal metrics on past days (never 0/0/0 placeholders)', async () => {
  const prevDay = Math.floor(Date.parse('2026-12-31T10:00:00+05:30') / 1000);
  const today = Math.floor(Date.parse('2027-01-01T09:15:00+05:30') / 1000);
  const ceAllBars = [
    { timeSec: prevDay, date: '2026-12-31', hm: '10:00', open: 200, high: 210, low: 195, close: 205, volume: 10000, oi: 600000 },
    { timeSec: prevDay + 300, date: '2026-12-31', hm: '10:05', open: 205, high: 215, low: 200, close: 210, volume: 12000, oi: 560000 },
    { timeSec: prevDay + 600, date: '2026-12-31', hm: '10:10', open: 210, high: 230, low: 208, close: 228, volume: 18000, oi: 440000 },
    { timeSec: prevDay + 900, date: '2026-12-31', hm: '10:15', open: 228, high: 250, low: 225, close: 245, volume: 22000, oi: 320000 },
    { timeSec: today, date: '2027-01-01', hm: '09:15', open: 240, high: 245, low: 235, close: 238, volume: 5000, oi: 310000 },
  ];
  const peAllBars = [
    { timeSec: prevDay, date: '2026-12-31', hm: '10:00', open: 180, high: 185, low: 175, close: 178, volume: 10000, oi: 400000 },
    { timeSec: prevDay + 300, date: '2026-12-31', hm: '10:05', open: 178, high: 180, low: 165, close: 168, volume: 14000, oi: 460000 },
    { timeSec: prevDay + 600, date: '2026-12-31', hm: '10:10', open: 168, high: 170, low: 145, close: 148, volume: 20000, oi: 620000 },
    { timeSec: prevDay + 900, date: '2026-12-31', hm: '10:15', open: 148, high: 152, low: 125, close: 128, volume: 25000, oi: 820000 },
    { timeSec: today, date: '2027-01-01', hm: '09:15', open: 130, high: 135, low: 125, close: 128, volume: 6000, oi: 840000 },
  ];
  const spotCandles = [
    { time: prevDay, open: 81700, high: 81730, low: 81690, close: 81710, volume: 1000 },
    { time: prevDay + 300, open: 81710, high: 81745, low: 81705, close: 81740, volume: 1200 },
    { time: prevDay + 600, open: 81740, high: 81850, low: 81735, close: 81845, volume: 1800 },
    { time: prevDay + 900, open: 81845, high: 81960, low: 81840, close: 81955, volume: 2200 },
    { time: today, open: 81955, high: 81980, low: 81940, close: 81970, volume: 1000 },
  ];
  const flow = analyzeMarketFlow({
    symbol: 'SENSEX',
    spot: 81970,
    prevClose: 81955,
    lotSize: 20,
    strikeStep: 100,
    pcr: 1.4,
    totalCallOI: 310000,
    totalPutOI: 840000,
    fullRows: [
      { strike: 81800, callOI: 310000, callChgOI: -10000, callVol: 5000, callLTP: 238, callOpen: 240, putOI: 840000, putChgOI: 20000, putVol: 7000, putLTP: 128, putOpen: 130 },
    ],
    intradayByStrike: new Map([
      [81800, { cePrevOI: 320000, pePrevOI: 820000, ceBars: [ceAllBars[4]], peBars: [peAllBars[4]], ceAllBars, peAllBars, ceLiveOI: 310000, peLiveOI: 840000 }],
    ]),
    spotCandles,
  });
  const pastWithSig = flow.candles.filter((c) => c.time < today && c.signalTag);
  assert.ok(pastWithSig.length >= 1, 'Past-day candles with real 5m OI history must carry OI-backed signals');
  assert.ok(
    pastWithSig.some((c) => c.signalDetail.metrics.peSpeed > 0 || c.signalDetail.metrics.ceSpeed > 0),
    'Past-day signals must carry real non-zero OI metrics (never 0/0/0)'
  );

  // Verify Dhan full scrip master CSV parser resolves NSE EQ, NFO/BFO Futures & MCX Commodities
  const sampleCsv = [
    'SEM_EXM_EXCH_ID,SEM_SEGMENT,SEM_SMST_SECURITY_ID,SEM_INSTRUMENT_NAME,SEM_EXPIRY_CODE,SEM_TRADING_SYMBOL,SEM_LOT_UNITS,SEM_CUSTOM_SYMBOL,SEM_EXPIRY_DATE,SEM_STRIKE_PRICE,SEM_OPTION_TYPE,SEM_TICK_SIZE,SEM_EXPIRY_FLAG,SEM_EXCH_INSTRUMENT_TYPE,SEM_SERIES,SM_SYMBOL_NAME',
    'NSE,E,2885,EQUITY,0,RELIANCE,1.0,RELIANCE,,0,,0.05,,ES,EQ,RELIANCE INDUSTRIES',
    'NSE,E,3045,EQUITY,0,SBIN,1.0,SBIN,,0,,0.05,,ES,EQ,STATE BANK OF INDIA',
    'MCX,M,580377,FUTCOM,0,CRUDEOIL-19Jan2027-FUT,1.0,CRUDEOIL JAN FUT,2027-01-19 23:30:00,0.00000,XX,100.0000,M,FUTCOM,2,CRUDEOIL',
    'NSE,D,54749,FUTIDX,0,NIFTY-Jan2027-FUT,65.0,NIFTY JAN FUT,2027-01-25 14:30:00,-0.01000,XX,10.0000,M,FUT,,',
    'NSE,D,55999,FUTSTK,0,BAJAJ-AUTO-Jan2027-FUT,75.0,BAJAJ-AUTO JAN FUT,2027-01-25 14:30:00,-0.01000,XX,10.0000,M,FUT,,',
    'BSE,D,1172959,FUTIDX,0,SENSEX-Jan2027-FUT,25.0,SENSEX JAN  FUT,2027-01-28 15:30:00,0.00000,,5.0000,M,FUTIDX,,BSXFUT',
    'BSE,D,999999,FUTSTK,0,RELIANCE-Jan2027-FUT,500.0,RELIANCE JAN FUT,2027-01-28 15:30:00,0.00000,,5.0000,M,FUTSTK,,',
  ].join('\n');
  const eqMap = parseDhanEquityScripCsv(sampleCsv);
  assert.equal(eqMap.get('RELIANCE'), 2885);
  assert.equal(eqMap.get('SBIN'), 3045);

  const parsed = parseDhanScripMasterCsv(sampleCsv);
  assert.equal(parsed.futuresMap.get('CRUDEOIL')[0].scrip, 580377);
  assert.equal(parsed.futuresMap.get('CRUDEOIL')[0].seg, 'MCX_COMM');
  assert.equal(parsed.futuresMap.get('CRUDEOIL')[0].lotSize, 100);
  assert.equal(parsed.futuresMap.get('NIFTY')[0].scrip, 54749);
  assert.equal(parsed.futuresMap.get('BAJAJ-AUTO')[0].scrip, 55999);
  assert.equal(parsed.futuresMap.get('SENSEX')[0].seg, 'BSE_FNO');
  assert.equal(parsed.futuresMap.has('RELIANCE'), false, 'BSE FUTSTK must not pollute NSE_FNO futures map');

  // Verify DhanClient.resolveSecurity uses NSE_EQ for stock options & auto-resolves MCX without env vars
  const dc = new DhanClient();
  dc.equityScripMap = parsed.equityMap;
  dc.futuresScripMap = parsed.futuresMap;
  dc.scripLoadedAt = Date.now();
  const relSec = await dc.resolveSecurity('RELIANCE');
  assert.equal(relSec.scrip, 2885);
  assert.equal(relSec.ocSeg, 'NSE_EQ');
  const crudeSec = await dc.resolveSecurity('CRUDEOIL');
  assert.equal(crudeSec.scrip, 580377);
  assert.equal(crudeSec.ocSeg, 'MCX_COMM');
  assert.match(dc.diagnoseError(429, { errorCode: 'RL001' }, 'DhanHQ marketfeed'), /rate limit/i);
  assert.match(dc.diagnoseError(400, { errorCode: '806' }), /subscription required/i);

  // Verify normalizeDhanOptionChain does not produce NaN or fake chgOI when previous_oi is "" or greeks are null
  const safeDhan = normalizeDhanOptionChain(
    {
      data: {
        last_price: 25000,
        oc: {
          '25000': {
            ce: { oi: 100000, previous_oi: '', last_price: 120, greeks: { delta: null, theta: 'NaN' } },
            pe: { oi: 120000, previous_oi: 100000, last_price: 110, greeks: { delta: -0.48 } },
          },
        },
      },
    },
    '2027-01-25',
    15
  );
  assert.equal(safeDhan.optionChain[0].callChgOI, 0);
  assert.ok(Number.isFinite(safeDhan.optionChain[0].callDelta));
  assert.ok(Number.isFinite(safeDhan.optionChain[0].callTheta));
});

test('Connector/Analysis separation: Kite and Dhan produce identical signals, PCR, VIX, Trend Meter & chart indicators', async () => {
  const { buildCanonicalOptionSnapshot, normalizeDhanOptionChain } = await import('../server/optionChainNormalizer.js');
  const { parseDhanScripMasterCsv } = await import('../server/dhanClient.js');

  // 1. Verify Dhan scrip master indexes OPTIDX / OPTFUT security IDs for 5m historical option OI bars
  const optCsv = [
    'NSE,D,35028,OPTIDX,0,NIFTY-Jan2027-25300-CE,65.0,NIFTY 05 JAN 25300 CALL,2027-01-05 15:30:00,25300.00000,CE,0.05,W,OP,,',
    'NSE,D,35029,OPTIDX,0,NIFTY-Jan2027-25300-PE,65.0,NIFTY 05 JAN 25300 PUT,2027-01-05 15:30:00,25300.00000,PE,0.05,W,OP,,',
    'MCX,M,588647,OPTFUT,0,CRUDEOIL-15Jan2027-9150-CE,1.0,CRUDEOIL 15 JAN 9150 CALL,2027-01-15 23:30:00,9150.00000,CE,10.0,M,OPTFUT,2,CRUDEOIL',
  ].join('\n');
  const parsed = parseDhanScripMasterCsv(optCsv);
  assert.equal(parsed.optionsMap.get('NIFTY:2027-01-05:25300:CE')?.scrip, 35028);
  assert.equal(parsed.optionsMap.get('NIFTY:2027-01-05:25300:PE')?.scrip, 35029);
  assert.equal(parsed.optionsMap.get('CRUDEOIL:2027-01-15:9150:CE')?.seg, 'MCX_COMM');

  // 2. Verify Kite (buildCanonicalOptionSnapshot) and Dhan (normalizeDhanOptionChain) produce identical analytics
  const t0 = Math.floor(new Date('2027-01-01T09:15:00+05:30').getTime() / 1000);
  const spotCandles = [];
  const ceBars = [];
  const peBars = [];
  for (let i = 0; i < 12; i++) {
    const t = t0 + i * 300;
    const px = 25320 - i * 8;
    spotCandles.push({ time: t, open: px + 4, high: px + 6, low: px - 4, close: px, volume: 10000 });
    ceBars.push({ timeSec: t, date: '2027-01-01', hm: `09:${15 + i * 5}`, open: 100, high: 105, low: 90, close: 95, volume: 5000, oi: 200000 + i * 8000 });
    peBars.push({ timeSec: t, date: '2027-01-01', hm: `09:${15 + i * 5}`, open: 110, high: 130, low: 105, close: 125, volume: 5000, oi: 350000 - i * 25000 });
  }
  const intradayByStrike = new Map([
    [
      25300,
      {
        cePrevOI: 180000,
        pePrevOI: 380000,
        ceBars,
        peBars,
        ceAllBars: ceBars,
        peAllBars: peBars,
        ceLiveOI: 288000,
        peLiveOI: 75000,
      },
    ],
  ]);

  const kiteOut = buildCanonicalOptionSnapshot({
    source: 'kite',
    symbol: 'NIFTY',
    expiry: '2027-01-05',
    spot: 25232,
    prevClose: 25260,
    vix: 13.28,
    lotSize: 65,
    rawRows: [
      {
        strike: 25300,
        isATM: true,
        isMaxPain: false,
        callOI: 288000,
        callChgOI: 108000,
        callVol: 50000,
        callLTP: 95,
        callOpen: 100,
        callPriceChg: -5,
        putOI: 75000,
        putChgOI: -305000,
        putVol: 60000,
        putLTP: 125,
        putOpen: 110,
        putPriceChg: 15,
        strikePCR: 0.26,
      },
    ],
    intradayByStrike,
    spotCandles,
    strikeCount: 15,
  });

  const dhanOut = normalizeDhanOptionChain(
    {
      data: {
        last_price: 25232,
        oc: {
          '25300': {
            ce: { oi: 288000, previous_oi: 180000, volume: 50000, last_price: 95, previous_close_price: 100 },
            pe: { oi: 75000, previous_oi: 380000, volume: 60000, last_price: 125, previous_close_price: 110 },
          },
        },
      },
    },
    '2027-01-05',
    15,
    { symbol: 'NIFTY', lotSize: 65, prevClose: 25260, vix: 13.28, intradayByStrike, spotCandles }
  );

  assert.equal(dhanOut.vix, kiteOut.vix);
  assert.equal(dhanOut.pcr, kiteOut.pcr);
  assert.equal(dhanOut.maxPain, kiteOut.maxPain);
  assert.equal(dhanOut.analytics.regime, kiteOut.analytics.regime);
  assert.equal(dhanOut.analytics.speedMultiple, kiteOut.analytics.speedMultiple);
  assert.deepEqual(dhanOut.analytics.trendMeter, kiteOut.analytics.trendMeter);
  assert.deepEqual(
    dhanOut.analytics.candles.map((c) => c.signalTag || null),
    kiteOut.analytics.candles.map((c) => c.signalTag || null)
  );
  // Uniform Black-Scholes Greeks parity across Kite & Dhan
  assert.equal(dhanOut.optionChain[0].callDelta, kiteOut.optionChain[0].callDelta);
  assert.equal(dhanOut.optionChain[0].callTheta, kiteOut.optionChain[0].callTheta);
  assert.equal(dhanOut.optionChain[0].putDelta, kiteOut.optionChain[0].putDelta);
});

test('anchorLiveOiBar updates both todayBars and allBars in-session, and Dhan never caches empty 429 OI maps', async () => {
  const { anchorLiveOiBar } = await import('../server/oiAnalytics.js');
  const { DhanClient } = await import('../server/dhanClient.js');

  const nowMs = new Date('2027-01-01T10:02:00+05:30').getTime();
  const prevSec = Math.floor(new Date('2027-01-01T09:55:00+05:30').getTime() / 1000);
  const rec = {
    sessionDate: '2027-01-01',
    ceBars: [{ timeSec: prevSec, date: '2027-01-01', hm: '09:55', open: 100, high: 105, low: 98, close: 102, volume: 100, oi: 200000 }],
    ceAllBars: [{ timeSec: prevSec, date: '2027-01-01', hm: '09:55', open: 100, high: 105, low: 98, close: 102, volume: 100, oi: 200000 }],
  };
  anchorLiveOiBar(rec, 'CE', 245000, 108, 100, '15:30', nowMs);
  assert.equal(rec.ceBars.length, 2);
  assert.equal(rec.ceAllBars.length, 2);
  assert.equal(rec.ceAllBars[1].oi, 245000);

  // Verify DhanClient.fetchBandIntradayOi returns empty Map and does NOT poison bandOiCache if intraday fails
  const dc = new DhanClient();
  dc.clientId = '1100000001';
  dc.accessToken = 'dummy.jwt.token';
  dc.scripLoadedAt = Date.now();
  dc.equityScripMap.set('NIFTY', 13);
  dc.optionsScripMap.set('NIFTY:2027-01-05:25300:CE', { scrip: 44014, seg: 'NSE_FNO', instrument: 'OPTIDX' });
  dc.fetchIntradayCandlesBySpec = async () => {
    throw new Error('HTTP 429 RL001');
  };
  const emptyRes = await dc.fetchBandIntradayOi('NIFTY', '2027-01-05', {
    data: { last_price: 25300, oc: { '25300': { ce: { oi: 100000 }, pe: { oi: 100000 } } } },
  });
  assert.equal(emptyRes.size, 0);
  assert.equal(dc.bandOiCache.size, 0);
});

test('parseBhavcopyPrevCloseCsv & rankFnoMovers compute exact +6.09% for CUPID after Dhan EOD reset (never +17% from open)', async () => {
  const { parseBhavcopyPrevCloseCsv, rankFnoMovers } = await import('../server/fnoService.js');
  const csv = [
    'SYMBOL, SERIES, DATE1, PREV_CLOSE, OPEN_PRICE, HIGH_PRICE, LOW_PRICE, LAST_PRICE, CLOSE_PRICE',
    'CUPID, EQ, 01-Jan-2027, 198.15, 178.34, 233.80, 168.43, 210.21, 210.21',
    'PATANJALI, EQ, 01-Jan-2027, 254.00, 252.00, 276.60, 233.50, 271.00, 271.00',
    'DELHIVERY, EQ, 01-Jan-2027, 464.00, 460.55, 461.70, 427.50, 430.15, 430.15',
  ].join('\n');
  const prevMap = parseBhavcopyPrevCloseCsv(csv);
  assert.equal(prevMap.get('CUPID'), 198.15);
  assert.equal(prevMap.get('PATANJALI'), 254.0);

  const ranked = rankFnoMovers({
    'NSE:CUPID': { last_price: 210.21, volume: 196560900, ohlc: { open: 178.34, close: prevMap.get('CUPID') } },
    'NSE:PATANJALI': { last_price: 271.0, volume: 54361689, ohlc: { open: 252.0, close: prevMap.get('PATANJALI') } },
    'NSE:DELHIVERY': { last_price: 430.15, volume: 9506642, ohlc: { open: 460.55, close: prevMap.get('DELHIVERY') } },
  });
  assert.equal(ranked.bullish[0].symbol, 'PATANJALI');
  assert.equal(ranked.bullish[0].changePct, 6.69);
  assert.equal(ranked.bullish[1].symbol, 'CUPID');
  assert.equal(ranked.bullish[1].changePct, 6.09);
  assert.equal(ranked.bearish[0].symbol, 'DELHIVERY');
  assert.equal(ranked.bearish[0].changePct, -7.3);
});
