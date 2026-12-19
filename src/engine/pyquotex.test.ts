import assert from 'node:assert/strict';
import test from 'node:test';
import {
  PYQUOTEX_TIMEFRAMES,
  buildMultiTimeframeFromValidated,
  getDefaultPyQuotexMarketLists,
  normalizePyQuotexCandles,
  toEngineCandlesFromPyQuotex,
  toPyQuotexSymbolInfo,
  validatePyQuotexDataset,
  validatePyQuotexSymbolAndCategory,
} from './pyquotex.ts';
import { analyzeOtcMarket } from './strategies.ts';

const BASE_TIME = 1765000020; // Aligned cleanly to 60s? Let's align explicitly.
const ALIGNED_BASE = Math.floor(BASE_TIME / 60) * 60;

function makeRawCandles(count: number, period = 60, start = ALIGNED_BASE - count * 60) {
  const out = [];
  let price = 1.085;
  for (let i = 0; i < count; i += 1) {
    const t = start + i * period;
    const delta = i % 2 === 0 ? 0.0004 : -0.0002;
    const open = Number(price.toFixed(5));
    const close = Number((price + delta).toFixed(5));
    const high = Number((Math.max(open, close) + 0.0002).toFixed(5));
    const low = Number((Math.min(open, close) - 0.0002).toFixed(5));
    out.push({ time: t, open, high, low, close });
    price = close;
  }
  return out;
}

test('PyQuotex timeframes match exact Quotex period seconds', () => {
  assert.deepEqual(PYQUOTEX_TIMEFRAMES, {
    '1m': 60,
    '5m': 300,
    '15m': 900,
    '30m': 1800,
    '1h': 3600,
    '4h': 14400,
  });
});

test('Real and OTC market separation strictly rejects cross-category symbols', () => {
  assert.equal(validatePyQuotexSymbolAndCategory('EURUSD', 'REAL').ok, true);
  assert.equal(validatePyQuotexSymbolAndCategory('EURUSD_otc', 'OTC').ok, true);
  assert.equal(validatePyQuotexSymbolAndCategory('EURUSD_otc', 'REAL').ok, false);
  assert.equal(validatePyQuotexSymbolAndCategory('EURUSD', 'OTC').ok, false);
  assert.equal(validatePyQuotexSymbolAndCategory('../bad', 'REAL').ok, false);

  const lists = getDefaultPyQuotexMarketLists();
  assert.ok(lists.realMarkets.length > 0);
  assert.ok(lists.otcMarkets.length > 0);
  assert.ok(lists.realMarkets.every((m) => m.marketType === 'REAL' && !m.symbol.endsWith('_otc')));
  assert.ok(lists.otcMarkets.every((m) => m.marketType === 'OTC' && m.symbol.endsWith('_otc')));
});

test('normalizes Quotex [t, o, c, h, l] array format accurately with volume=null', () => {
  const raw = [[ALIGNED_BASE, 1.1, 1.105, 1.108, 1.099]];
  const normalized = normalizePyQuotexCandles(raw, 60, { nowSec: ALIGNED_BASE + 120 });
  assert.equal(normalized.length, 1);
  assert.equal(normalized[0].open, 1.1);
  assert.equal(normalized[0].close, 1.105);
  assert.equal(normalized[0].high, 1.108);
  assert.equal(normalized[0].low, 1.099);
  assert.equal(normalized[0].volume, null);
  assert.equal(normalized[0].complete, true);
});

test('detects duplicate timestamps, missing intervals, invalid OHLC, and stale data', () => {
  const base = makeRawCandles(5, 60, ALIGNED_BASE - 240);
  const nowSec = ALIGNED_BASE + 10;

  // Duplicate
  const dupNorm = normalizePyQuotexCandles([...base.slice(0, 3), base[2], ...base.slice(3)], 60, { nowSec });
  const dupReport = validatePyQuotexDataset({
    symbol: 'EURUSD',
    marketType: 'REAL',
    period: 60,
    candles: dupNorm,
    connectionActive: true,
    realtimeActive: true,
    lastRealtimeAtMs: nowSec * 1000,
    nowSec,
  });
  assert.equal(dupReport.valid, false);
  assert.equal(dupReport.checks.noDuplicates, false);

  // Gap (missing bar index 2)
  const gapNorm = normalizePyQuotexCandles([base[0], base[1], base[3], base[4]], 60, { nowSec });
  const gapReport = validatePyQuotexDataset({
    symbol: 'EURUSD',
    marketType: 'REAL',
    period: 60,
    candles: gapNorm,
    connectionActive: true,
    realtimeActive: true,
    lastRealtimeAtMs: nowSec * 1000,
    nowSec,
  });
  assert.equal(gapReport.valid, false);
  assert.equal(gapReport.qualityStatus, 'INCOMPLETE_GAPS');
  assert.equal(gapReport.checks.noMissingIntervals, false);

  // Invalid OHLC (high below close)
  const badOhlc = [...base];
  badOhlc[2] = { ...badOhlc[2], high: badOhlc[2].close - 0.001 };
  const badNorm = normalizePyQuotexCandles(badOhlc, 60, { nowSec });
  const badReport = validatePyQuotexDataset({
    symbol: 'EURUSD',
    marketType: 'REAL',
    period: 60,
    candles: badNorm,
    connectionActive: true,
    realtimeActive: true,
    lastRealtimeAtMs: nowSec * 1000,
    nowSec,
  });
  assert.equal(badReport.valid, false);
  assert.equal(badReport.checks.ohlcConsistent, false);

  // Stale
  const staleNorm = normalizePyQuotexCandles(base, 60, { nowSec: ALIGNED_BASE + 1200 });
  const staleReport = validatePyQuotexDataset({
    symbol: 'EURUSD',
    marketType: 'REAL',
    period: 60,
    candles: staleNorm,
    connectionActive: true,
    realtimeActive: false,
    nowSec: ALIGNED_BASE + 1200,
  });
  assert.equal(staleReport.valid, false);
  assert.equal(staleReport.qualityStatus, 'STALE');
});

test('refuses feeding invalid/disconnected PyQuotex data to AI engine, passes valid data unchanged', () => {
  const raw = makeRawCandles(40, 60, ALIGNED_BASE - 39 * 60);
  const nowSec = ALIGNED_BASE + 15;
  const norm = normalizePyQuotexCandles(raw, 60, { nowSec });

  const blocked = toEngineCandlesFromPyQuotex({
    symbol: 'EURUSD',
    marketType: 'REAL',
    period: 60,
    candles: norm,
    connectionActive: false,
    realtimeActive: false,
    nowSec,
  });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.candles.length, 0);
  assert.equal(blocked.validation.qualityStatus, 'DISCONNECTED');

  const allowed = toEngineCandlesFromPyQuotex({
    symbol: 'EURUSD',
    marketType: 'REAL',
    period: 60,
    candles: norm,
    connectionActive: true,
    realtimeActive: true,
    lastRealtimeAtMs: nowSec * 1000,
    nowSec,
  });
  assert.equal(allowed.ok, true);
  assert.equal(allowed.candles.length, 40);

  const card = analyzeOtcMarket({
    symbolInfo: toPyQuotexSymbolInfo('EURUSD', 'REAL', allowed.candles, 85),
    candlesByTf: buildMultiTimeframeFromValidated(allowed.candles),
    delayedMinutes: 0,
    minConfidenceScore: 75,
    minPayoutPct: 65,
    nowMs: nowSec * 1000,
    streamConnected: true,
  });
  assert.equal(card.symbol, 'EURUSD');
  assert.ok(card.strategies.length >= 19);
});
