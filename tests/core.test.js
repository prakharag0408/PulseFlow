import test from 'node:test';
import assert from 'node:assert/strict';
import { compareSemver, isValidSemver, isValidSymbol, calcGreeks, computeMaxPain } from '../server/quant.js';
import { normalizeNseOptionChain, normalizeDhanOptionChain } from '../server/optionChainNormalizer.js';
import { sanitizeField } from '../server/updateService.js';
import { parseBanCsv, parseLotsCsv, rankFnoMovers } from '../server/fnoService.js';

test('compareSemver orders versions properly', () => {
  assert.equal(compareSemver('1.3.5', '1.4.0'), -1);
  assert.equal(compareSemver('1.4.0', '1.4.0'), 0);
  assert.equal(compareSemver('2.0.0', '1.9.9'), 1);
});

test('isValidSemver rejects injection payloads', () => {
  assert.equal(isValidSemver('1.4.0'), true);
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

test('calcGreeks returns sensible ATM Black-Scholes deltas', () => {
  const g = calcGreeks(25000, 25000, 5, 0.14);
  assert.ok(g.callDelta > 0.45 && g.callDelta < 0.65);
  assert.ok(g.putDelta < -0.35 && g.putDelta > -0.55);
  assert.ok(g.gamma > 0);
  assert.ok(g.vega > 0);
});

test('computeMaxPain selects strike minimizing writer payout', () => {
  const chain = [
    { strike: 24900, callOI: 100, putOI: 10 },
    { strike: 25000, callOI: 500, putOI: 500 },
    { strike: 25100, callOI: 10, putOI: 100 },
  ];
  assert.equal(computeMaxPain(chain), 25000);
});

test('normalizeNseOptionChain computes totals across FULL chain and real Greeks', () => {
  const rows = [];
  for (let s = 24000; s <= 26000; s += 100) {
    rows.push({
      strikePrice: s,
      expiryDate: '05-Jan-2027',
      CE: { openInterest: s === 26000 ? 900000 : 1000, changeinOpenInterest: 500, impliedVolatility: 14, lastPrice: 100, totalTradedVolume: 5000, change: -5 },
      PE: { openInterest: s === 24000 ? 900000 : 1000, changeinOpenInterest: 400, impliedVolatility: 15, lastPrice: 95, totalTradedVolume: 4500, change: -3 },
    });
  }
  const res = normalizeNseOptionChain({ records: { underlyingValue: 25000, expiryDates: ['05-Jan-2027'], data: rows } }, 5);
  assert.equal(res.fullStrikeCount, 21);
  assert.equal(res.optionChain.length, 5);
  assert.ok(res.totalCallOI > 900000);
  assert.ok(res.totalPutOI > 900000);
  // Real Black-Scholes Greeks vary across strikes (unlike hardcoded 0.65/0.5/0.35!)
  assert.notEqual(res.optionChain[0].callDelta, res.optionChain[4].callDelta);
});

test('normalizeDhanOptionChain computes full-chain PCR and fallback Black-Scholes Greeks', () => {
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
  assert.notEqual(res.optionChain[1].callGamma, 0.0008);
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
