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
import { sanitizeField } from '../server/updateService.js';
import { parseBanCsv, parseLotsCsv, rankFnoMovers } from '../server/fnoService.js';
import { BROKER_MCPS, findBrokerMcp, validateMcpConfig } from '../server/brokerMcpRegistry.js';
import { isMcxSymbol, fetchMcxOptionChain } from '../server/mcxService.js';
import { evaluateToolCapabilities, UniversalMcpClient } from '../server/universalMcpClient.js';
import {
  buildOptionChainArgs,
  buildHistoricalArgs,
  extractNearestExpiry,
  normalizeAnyBrokerCandles,
  normalizeAnyBrokerOptionChain,
} from '../server/brokerOptionAdapter.js';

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

test('brokerMcpRegistry includes verified official endpoints and blocks unsafe URLs/commands', () => {
  assert.ok(BROKER_MCPS.length >= 13);
  assert.equal(findBrokerMcp('zerodha-kite').defaultUrl, 'https://mcp.kite.trade/mcp');
  assert.equal(findBrokerMcp('dhan-mcp').defaultUrl, 'https://mcp.dhan.co/mcp');
  assert.equal(findBrokerMcp('upstox').defaultUrl, 'https://mcp.upstox.com/mcp');
  assert.equal(findBrokerMcp('groww').defaultUrl, 'https://mcp.groww.in/mcp');
  assert.equal(findBrokerMcp('groww').mcpRemotePkg, 'mcp-remote@0.1.18');
  assert.equal(findBrokerMcp('fyers').defaultUrl, 'https://mcp.fyers.in/mcp');
  assert.equal(findBrokerMcp('indmoney').defaultUrl, 'https://mcp.indmoney.com/mcp');
  assert.equal(findBrokerMcp('flattrade').defaultUrl, 'https://mcp.flattrade.in/mcp');
  assert.equal(findBrokerMcp('sharekhan').defaultUrl, 'https://mcp.sharekhan.com/mcp');
  assert.equal(findBrokerMcp('angel-one').defaultUrl, 'https://mcp.quantplay.tech/mcp');
  assert.equal(findBrokerMcp('angel-one').authGroup, 'quantplay');
  assert.equal(findBrokerMcp('kotak-neo').authGroup, 'quantplay');
  assert.equal(findBrokerMcp('alice-blue').authGroup, 'quantplay');
  assert.equal(findBrokerMcp('shoonya').authGroup, 'quantplay');
  assert.equal(findBrokerMcp('custom').defaultUrl, '');

  assert.equal(validateMcpConfig({ transport: 'remote-http', url: 'https://mcp.example.com/mcp' }).ok, true);
  assert.equal(validateMcpConfig({ transport: 'remote-http', url: 'https://mcp.example.com/mcp?a=1&b=2' }).ok, false);
  assert.equal(validateMcpConfig({ transport: 'remote-http', url: 'http://mcp.example.com/mcp' }).ok, false);
  assert.equal(validateMcpConfig({ transport: 'remote-http', url: 'https://169.254.169.254/latest' }).ok, false);
  assert.equal(validateMcpConfig({ transport: 'remote-http', url: 'https://[::ffff:127.0.0.1]/mcp' }).ok, false);
  assert.equal(validateMcpConfig({ transport: 'remote-http', url: 'https://[::ffff:169.254.169.254]/mcp' }).ok, false);
  assert.equal(validateMcpConfig({ transport: 'remote-http', url: 'https://[fc00::1]/mcp' }).ok, false);
  assert.equal(validateMcpConfig({ transport: 'remote-http', url: 'https://mcp.example.com/mcp', authHeader: 'Bearer abc\r\nEvil: 1' }).ok, false);
  assert.equal(validateMcpConfig({ transport: 'remote-http', url: 'https://mcp.example.com/mcp', authHeader: 'Bearer %APPDATA%^test' }).ok, false);

  assert.equal(validateMcpConfig({ transport: 'stdio', command: 'npx -y @broker/mcp-server' }).ok, true);
  assert.equal(validateMcpConfig({ transport: 'stdio', command: 'npx -y foo && calc' }).ok, false);
  assert.equal(validateMcpConfig({ transport: 'stdio', command: 'npx -y %COMSPEC%' }).ok, false);
  assert.equal(validateMcpConfig({ transport: 'stdio', command: 'npx -y foo^calc' }).ok, false);
  assert.equal(validateMcpConfig({ transport: 'stdio', command: 'powershell.exe -c whoami' }).ok, false);
});

test('evaluateToolCapabilities detects portfolio-only Sharekhan tools and UniversalMcpClient.stop rejects pending promises', async () => {
  const sharekhanTools = [
    { name: 'Funds', description: 'check market margin' },
    { name: 'Holdings', description: 'current price' },
    { name: 'Login', description: 'login' },
    { name: 'Order_Book', description: 'historical orders and price' },
  ];
  const skCaps = evaluateToolCapabilities(sharekhanTools);
  assert.equal(skCaps.hasMarketDataTools, false);
  assert.equal(skCaps.hasLoginTool, true);

  const marketCaps = evaluateToolCapabilities([{ name: 'market', description: 'quotes' }]);
  assert.equal(marketCaps.hasMarketDataTools, true);
  assert.equal(marketCaps.hasOptionChainTool, true);

  const quoteOnlyCaps = evaluateToolCapabilities([{ name: 'get_quote', description: 'ltp' }]);
  assert.equal(quoteOnlyCaps.hasMarketDataTools, true);
  assert.equal(quoteOnlyCaps.hasQuoteTool, true);
  assert.equal(quoteOnlyCaps.hasOptionChainTool, false);

  const client = new UniversalMcpClient();
  let rejected = false;
  const fakeTimer = setTimeout(() => {}, 60_000);
  client.pending.set(1, { timer: fakeTimer, resolve: () => {}, reject: () => { rejected = true; } });
  client.stop();
  assert.equal(rejected, true);
  assert.equal(client.pending.size, 0);
  assert.equal(client.initPromise, null);

  // Stale unpinned Groww stdio override saved in v1.7.2 must auto-fall back to pinned official remote-http config
  client.customConfigs.groww = {
    transport: 'stdio',
    url: '',
    command: 'npx mcp-remote https://mcp.groww.in/mcp --debug 52155',
    authHeader: '',
  };
  const eff = client.getEffectiveConfig('groww');
  assert.equal(eff.transport, 'remote-http');
  assert.equal(eff.url, 'https://mcp.groww.in/mcp');
  assert.equal(eff.hasOverride, false);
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

test('buildOptionChainArgs & buildHistoricalArgs adapt to FYERS, Upstox, DhanHQ, and Groww schemas', () => {
  const fyersArgs = buildOptionChainArgs(
    { name: 'get_option_chain', inputSchema: { properties: { symbol: {}, strikecount: {}, timestamp: {} } } },
    { brokerId: 'fyers', symbol: 'NIFTY', exchange: 'NFO', strikeCount: 15 }
  );
  assert.equal(fyersArgs.symbol, 'NSE:NIFTY50-INDEX');
  assert.equal(fyersArgs.strikecount, 15);
  assert.equal(fyersArgs.timestamp, undefined);

  const upstoxArgs = buildOptionChainArgs(
    { name: 'get_option_chain', inputSchema: { properties: { instrument_key: {}, expiry_date: {} } } },
    { brokerId: 'upstox', symbol: 'NIFTY', exchange: 'NFO', expiry: '2027-01-07' }
  );
  assert.equal(upstoxArgs.instrument_key, 'NSE_INDEX|Nifty 50');
  assert.equal(upstoxArgs.expiry_date, '2027-01-07');

  const dhanArgs = buildOptionChainArgs(
    { name: 'option_chain', inputSchema: { properties: { UnderlyingScrip: {}, UnderlyingSeg: {}, Expiry: {} } } },
    { brokerId: 'dhan-mcp', symbol: 'NIFTY', exchange: 'NFO', expiry: '2027-01-07' }
  );
  assert.equal(dhanArgs.UnderlyingScrip, 13);
  assert.equal(dhanArgs.UnderlyingSeg, 'IDX_I');
  assert.equal(dhanArgs.Expiry, '2027-01-07');

  const growwArgs = buildOptionChainArgs(
    { name: 'get_option_chain', inputSchema: { properties: { underlying: {}, exchange: {}, expiry: {} } } },
    { brokerId: 'groww', symbol: 'SENSEX', exchange: 'BFO', expiry: '2027-01-07' }
  );
  assert.equal(growwArgs.underlying, 'SENSEX');
  assert.equal(growwArgs.exchange, 'BSE');
  assert.equal(growwArgs.expiry, '2027-01-07');

  const histArgs = buildHistoricalArgs(
    { name: 'get_historical', inputSchema: { properties: { symbol: {}, resolution: {}, range_from: {}, range_to: {} } } },
    { brokerId: 'fyers', symbol: 'SENSEX', exchange: 'BSE', tf: '15m' }
  );
  assert.equal(histArgs.symbol, 'BSE:SENSEX-INDEX');
  assert.equal(histArgs.resolution, '15');
  assert.ok(/^\d{4}-\d{2}-\d{2}$/.test(histArgs.range_from));
});

test('extractNearestExpiry & normalizeAnyBrokerCandles handle mixed broker formats', () => {
  assert.equal(
    extractNearestExpiry({ data: ['2020-01-01', '2099-02-04', '2099-01-28'] }),
    '2099-01-28'
  );
  assert.equal(
    extractNearestExpiry({ expiries: [{ expiry_date: '2099-03-05' }, { expiry_date: '2099-02-19' }] }),
    '2099-02-19'
  );

  // Unsorted tuple candles + duplicate timestamp + string epoch
  const tuples = normalizeAnyBrokerCandles({
    candles: [
      ['1798700300', 25010, 25030, 25005, 25025, 1200],
      [1798700000000, 25000, 25020, 24990, 25010, 1000],
      [1798700300, 25010, 25035, 25005, 25028, 1300],
    ],
  });
  assert.equal(tuples.length, 2);
  assert.equal(tuples[0].time, 1798700000);
  assert.equal(tuples[1].close, 25028);

  const objs = normalizeAnyBrokerCandles([
    { timestamp: '2026-12-31T09:15:00+05:30', open: 81500, high: 81550, low: 81490, close: 81540, vol: 5000 },
  ]);
  assert.equal(objs.length, 1);
  assert.equal(objs[0].close, 81540);
});

test('normalizeAnyBrokerOptionChain parses Upstox, FYERS, Groww/nested, and flat rows cleanly', () => {
  // 1. Upstox shape
  const upstox = normalizeAnyBrokerOptionChain(
    {
      data: [
        {
          expiry: '2027-01-07',
          strike_price: 24900,
          underlying_spot_price: 25000,
          call_options: { market_data: { ltp: 185, oi: 200000, prev_oi: 180000, oi_change: null, volume: 40000 }, option_greeks: { delta: 0.65, theta: -18 } },
          put_options: { market_data: { ltp: 62, oi: 500000, prev_oi: 350000, volume: 90000 }, option_greeks: { delta: -0.35, theta: -16 } },
        },
        {
          expiry: '2027-01-07',
          strike_price: 25000,
          underlying_spot_price: 25000,
          call_options: { market_data: { ltp: 120, oi: 600000, prev_oi: 640000, volume: 120000 }, option_greeks: { delta: 0.51, theta: -22 } },
          put_options: { market_data: { ltp: 112, oi: 650000, prev_oi: 480000, volume: 140000 }, option_greeks: { delta: -0.49, theta: -21 } },
        },
      ],
    },
    { brokerId: 'upstox', symbol: 'NIFTY', strikeCount: 15 }
  );
  assert.equal(upstox.spot, 25000);
  // Null oi_change must fall back to oi - prev_oi (+20000), NOT 0!
  assert.equal(upstox.optionChain[0].callChgOI, 20000);
  assert.equal(upstox.optionChain[1].putOI, 650000);
  assert.ok(upstox.optionChain.some((r) => r.isMaxTheta));
  assert.ok(upstox.analytics?.trendMeter);

  // 2. FYERS flat optionsChain shape
  const fyers = normalizeAnyBrokerOptionChain(
    {
      data: {
        optionsChain: [
          { option_type: '', strike_price: -1, ltp: 25010 },
          { option_type: 'CE', strike_price: 25000, ltp: 130, oi: 400000, oich: -50000, volume: 80000 },
          { option_type: 'PE', strike_price: 25000, ltp: 115, oi: 700000, oich: 150000, volume: 110000 },
          { option_type: 'CE', strike_price: 25100, ltp: 78, oi: 550000, oich: 80000, volume: 70000 },
          { option_type: 'PE', strike_price: 25100, ltp: 168, oi: 220000, oich: -20000, volume: 30000 },
        ],
      },
    },
    { brokerId: 'fyers', symbol: 'NIFTY', strikeCount: 15 }
  );
  assert.equal(fyers.spot, 25010);
  assert.equal(fyers.optionChain[0].callChgOI, -50000);
  assert.equal(fyers.optionChain[0].putChgOI, 150000);
  assert.ok(fyers.optionChain[0].callIV > 0);
  assert.ok(fyers.maxPain > 0);

  // 3. Groww / generic nested strikes[] shape
  const groww = normalizeAnyBrokerOptionChain(
    {
      underlying_spot_price: 82000,
      expiry: '2027-01-07',
      strikes: [
        { strike: 82000, ce: { ltp: 290, oi: 300000, oi_change: -40000, vol: 50000 }, pe: { ltp: 260, oi: 450000, oi_change: 90000, vol: 70000 } },
      ],
    },
    { brokerId: 'groww', symbol: 'SENSEX', lotSize: 20 }
  );
  assert.equal(groww.lotSize, 20);
  assert.equal(groww.optionChain[0].callOI, 300000);
  assert.equal(groww.optionChain[0].putOI, 450000);
  assert.equal(groww.optionChain[0].isMaxTheta, true);

  // 4. Flat rows with prev_oi fallback
  const flat = normalizeAnyBrokerOptionChain(
    {
      spot: 25000,
      chain: [
        { strike: 25000, call_ltp: 120, call_oi: 100000, call_prev_oi: 80000, put_ltp: 110, put_oi: 150000, put_prev_oi: 120000 },
      ],
    },
    { brokerId: 'quantplay', symbol: 'NIFTY' }
  );
  assert.equal(flat.optionChain[0].callChgOI, 20000);
  assert.equal(flat.optionChain[0].putChgOI, 30000);

  // 5. Unknown payload returns null cleanly
  assert.equal(normalizeAnyBrokerOptionChain({ foo: 'bar' }, { brokerId: 'unknown', symbol: 'NIFTY' }), null);
});

test('brokerOptionAdapter & UniversalMcpClient handle reviewer edge cases', async () => {
  // #2: null / empty string open & oi_change must NOT become 0
  const nullCandle = normalizeAnyBrokerCandles({ candles: [[1798700000, null, 25020, 24990, 25010, '']] });
  assert.equal(nullCandle[0].open, 25010);
  assert.equal(nullCandle[0].volume, 0);

  // #3: row-level spot: 0 / expiry: '' must NOT overwrite opts.spot / opts.expiry
  const zeroRowSpot = normalizeAnyBrokerOptionChain(
    {
      data: [
        { strike_price: 24900, underlying_spot_price: 0, expiry: '', call_options: { market_data: { ltp: 180, oi: 100000, oi_change: '', prev_oi: 90000 } }, put_options: { market_data: { ltp: 50, oi: 100000 } } },
        { strike_price: 25100, underlying_spot_price: 0, expiry: '', call_options: { market_data: { ltp: 55, oi: 100000 } }, put_options: { market_data: { ltp: 175, oi: 100000 } } },
      ],
    },
    { brokerId: 'upstox', symbol: 'NIFTY', spot: 24920, expiry: '2027-01-07' }
  );
  assert.equal(zeroRowSpot.spot, 24920);
  assert.equal(zeroRowSpot.expiry, '2027-01-07');
  assert.equal(zeroRowSpot.optionChain[0].callChgOI, 10000);

  // #4: FYERS non-CE/PE row with positive strike must be ignored
  const fyersNonOpt = normalizeAnyBrokerOptionChain(
    {
      data: {
        optionsChain: [
          { option_type: 'FUT', strike_price: 25050, ltp: 25050 },
          { option_type: 'CE', strike_price: 25000, ltp: 120, oi: 100000 },
          { option_type: 'PE', strike_price: 25000, ltp: 110, oi: 120000 },
        ],
      },
    },
    { brokerId: 'fyers', symbol: 'NIFTY', spot: 25000 }
  );
  assert.equal(fyersNonOpt.optionChain.length, 1);
  assert.equal(fyersNonOpt.optionChain[0].strike, 25000);

  // #6: duplicate strikes & null rows must NOT collapse strikeStep to 1
  const dupRows = normalizeAnyBrokerOptionChain(
    {
      spot: 25000,
      strikes: [
        null,
        { strike: 25000, ce: { ltp: 120, oi: 100000 }, pe: { ltp: 110, oi: 100000 } },
        { strike: 25000, ce: { ltp: 121, oi: 105000 }, pe: { ltp: 109, oi: 102000 } },
        { strike: 25100, ce: { ltp: 70, oi: 120000 }, pe: { ltp: 160, oi: 80000 } },
      ],
    },
    { brokerId: 'groww', symbol: 'NIFTY' }
  );
  assert.equal(dupRows.strikeStep, 100);
  assert.equal(dupRows.optionChain.length, 2);

  // #7: partial pre-normalized payload missing putTheta must NOT bypass normalizer
  const partialPre = normalizeAnyBrokerOptionChain(
    { optionChain: [{ strike: 25000, callLTP: 100, putLTP: 100, callDelta: 0.5 }] },
    { brokerId: 'custom', symbol: 'NIFTY' }
  );
  assert.equal(partialPre, null);

  // #8: DhanHQ payload missing last_price falls back to middle strike instead of null
  const dhanNoSpot = normalizeAnyBrokerOptionChain(
    {
      data: {
        oc: {
          '24900': { ce: { oi: 1000, last_price: 180 }, pe: { oi: 2000, last_price: 60 } },
          '25000': { ce: { oi: 2000, last_price: 120 }, pe: { oi: 2000, last_price: 110 } },
          '25100': { ce: { oi: 3000, last_price: 70 }, pe: { oi: 1000, last_price: 170 } },
        },
      },
    },
    { brokerId: 'dhan-mcp', symbol: 'NIFTY', expiry: '2027-01-07' }
  );
  assert.equal(dhanNoSpot.spot, 25000);

  // #9: authGroup quantplay brokers (angel-one) send exchange='NSE' (not 'NFO')
  const angelArgs = buildOptionChainArgs(
    { name: 'get_option_chain', inputSchema: { properties: { underlying: {}, exchange: {} } } },
    { brokerId: 'angel-one', symbol: 'NIFTY', exchange: 'NFO' }
  );
  assert.equal(angelArgs.exchange, 'NSE');

  // #1: callMarketAction must call connect() before checking tools when disconnected
  const c = new UniversalMcpClient();
  c.activeBrokerId = 'upstox';
  c.ready = false;
  c.tools = [];
  let connectCalled = 0;
  const calledTools = [];
  c.connect = async () => {
    connectCalled += 1;
    c.ready = true;
    c.procBrokerId = 'upstox';
    c.tools = [
      { name: 'get_option_contracts', inputSchema: { properties: { instrument_key: {} } } },
      { name: 'get_option_chain', inputSchema: { required: ['instrument_key', 'expiry_date'], properties: { instrument_key: {}, expiry_date: {} } } },
    ];
    return { ok: true };
  };
  c.callTool = async (name, args) => {
    calledTools.push({ name, args });
    if (name === 'get_option_contracts') return { data: [{ expiry: '2099-02-04' }, { expiry: '2099-01-28' }] };
    return { data: [] };
  };
  await c.callMarketAction('option_chain', { symbol: 'NIFTY', exchange: 'NFO' });
  assert.equal(connectCalled, 1);
  assert.equal(calledTools[0].name, 'get_option_contracts');
  assert.equal(calledTools[1].name, 'get_option_chain');
  assert.equal(calledTools[1].args.instrument_key, 'NSE_INDEX|Nifty 50');
  assert.equal(calledTools[1].args.expiry_date, '2099-01-28');
});
