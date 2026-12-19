import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyBiquoteTickToCandles,
  BIQUOTE_PRIORITY_FOREX_SYMBOLS,
  filterSupportedForexSymbols,
  isTickStale,
  normalizeAndValidateBiquoteSymbol,
  normalizeBiquoteOhlcBars,
  normalizeBiquoteTick,
  parseBiquoteUtcMs,
  toBiquoteQxSymbolInfo,
} from './biquote.ts';
import { isMarketLocked } from './qxCatalog.ts';
import { analyzeOtcMarket } from './strategies.ts';
import { aggregateCandlesFrom1m } from './indicators.ts';
import type { Candle } from './types.ts';

test('filterSupportedForexSymbols identifies canonical Forex pairs and prioritizes key 6 symbols', () => {
  const rawSymbols = [
    { name: 'BTCUSD', type: 'Crypto', isActive: true, hasData: true },
    { name: 'EURUSD_HKN', type: 'Forex', isActive: true, hasData: true },
    { name: 'USDCHF', type: 'Forex', isActive: true, hasData: true },
    { name: 'GBPUSD', type: 'Forex', isActive: true, hasData: true },
    { name: 'EURUSD', type: 'Forex', isActive: true, hasData: true },
    { name: 'USDJPY', type: 'Forex', isActive: true, hasData: true },
    { name: 'EURJPY', type: 'Forex', isActive: true, hasData: true },
    { name: 'EURGBP', type: 'Forex', isActive: true, hasData: true },
    { name: 'AUDUSD', type: 'Forex', isActive: true, hasData: true },
    { name: 'NO_DATA', type: 'Forex', isActive: true, hasData: false },
    { name: 'INACTIVE', type: 'Forex', isActive: false, hasData: true },
  ];
  const rawActive = [
    { name: 'GBPUSD', type: 'Forex' },
    { name: 'EURUSD', type: 'Forex' },
    { name: 'USDJPY', type: 'Forex' },
    { name: 'EURJPY', type: 'Forex' },
    { name: 'EURGBP', type: 'Forex' },
    { name: 'AUDUSD', type: 'Forex' },
    { name: 'USDCHF', type: 'Forex' },
  ];

  const supported = filterSupportedForexSymbols(rawSymbols, rawActive);
  assert.deepEqual(
    supported.slice(0, 6).map((s) => s.name),
    [...BIQUOTE_PRIORITY_FOREX_SYMBOLS]
  );
  assert.ok(supported.some((s) => s.name === 'USDCHF'));
  assert.equal(supported.some((s) => s.name === 'BTCUSD'), false);
  assert.equal(supported.some((s) => s.name === 'EURUSD_HKN'), false);
});

test('normalizeAndValidateBiquoteSymbol rejects unsupported or malformed symbols', () => {
  const supported = new Set(['EURUSD', 'USDJPY']);
  assert.equal(normalizeAndValidateBiquoteSymbol('eurusd', supported), 'EURUSD');
  assert.equal(normalizeAndValidateBiquoteSymbol('USDJPY', supported), 'USDJPY');
  assert.equal(normalizeAndValidateBiquoteSymbol('INVALIDXYZ', supported), null);
  assert.equal(normalizeAndValidateBiquoteSymbol('EURUSD_otc', supported), null);
  assert.equal(normalizeAndValidateBiquoteSymbol('GBPUSD', supported), null);
});

test('parseBiquoteUtcMs enforces UTC ISO 8601 and rejects non-UTC MT formats or bogus future times', () => {
  const now = Date.UTC(2026, 11, 18, 14, 50, 0);
  assert.equal(
    parseBiquoteUtcMs('2026-12-18T14:49:30Z', now),
    Date.UTC(2026, 11, 18, 14, 49, 30)
  );
  // Reject MetaTrader dotted format which lacks timezone info
  assert.equal(parseBiquoteUtcMs('2026.12.18 14:49:30', now), null);
  // Reject far-future clock skew (> 5m ahead)
  assert.equal(parseBiquoteUtcMs('2026-12-18T15:30:00Z', now), null);
});

test('normalizeBiquoteTick & isTickStale cleanly separate live ticks from stale or closed markets', () => {
  const now = Date.UTC(2026, 11, 18, 14, 50, 0);
  const supported = new Set(['EURUSD', 'USDJPY']);

  const liveTick = normalizeBiquoteTick(
    {
      symbol: 'EURUSD',
      bid: 1.06775,
      ask: 1.0678,
      mid: 1.067775,
      timestamp: '2026-12-18T14:49:55Z',
      marketState: 'open',
      stale: false,
      quoteAgeSeconds: 5,
    },
    now,
    supported
  );
  assert.ok(liveTick);
  assert.equal(liveTick.isStale, false);
  assert.equal(liveTick.mid, 1.067775);

  // Stale flag or closed state must mark tick stale immediately
  const closedTick = normalizeBiquoteTick(
    {
      symbol: 'EURUSD',
      bid: 1.06775,
      ask: 1.0678,
      mid: 1.067775,
      timestamp: '2026-12-18T14:49:55Z',
      marketState: 'closed',
      stale: true,
      quoteAgeSeconds: 400,
    },
    now,
    supported
  );
  assert.ok(closedTick);
  assert.equal(closedTick.isStale, true);

  // Missing ticks for > 180s transitions live tick to stale automatically
  assert.equal(isTickStale(liveTick, now + 200_000), true);
});

test('normalizeBiquoteOhlcBars & applyBiquoteTickToCandles sort ascending UTC and merge live ticks without forging stale bars', () => {
  const now = Date.UTC(2026, 11, 18, 14, 45, 20);
  const rawBars = [
    {
      openTime: '2026-12-18T14:45:00Z',
      open: 1.068,
      high: 1.0681,
      low: 1.0678,
      close: 1.0679,
      isOpen: true,
    },
    {
      openTime: '2026-12-18T14:44:00Z',
      open: 1.0682,
      high: 1.0683,
      low: 1.0679,
      close: 1.068,
      isOpen: false,
    },
  ];

  const normalized = normalizeBiquoteOhlcBars(rawBars, now);
  assert.equal(normalized.length, 2);
  assert.ok(normalized[0].time < normalized[1].time);
  assert.equal(normalized[0].complete, true);
  assert.equal(normalized[1].complete, false);

  // Live tick in same minute (14:45:25Z) updates forming bar
  const tickSameMin = normalizeBiquoteTick(
    {
      symbol: 'EURUSD',
      bid: 1.0684,
      ask: 1.0685,
      mid: 1.06845,
      timestamp: '2026-12-18T14:45:25Z',
      marketState: 'open',
      stale: false,
      quoteAgeSeconds: 1,
    },
    now + 5_000
  )!;
  const updatedSame = applyBiquoteTickToCandles(normalized, tickSameMin, now + 5_000);
  assert.equal(updatedSame.length, 2);
  assert.equal(updatedSame[1].high, 1.06845);
  assert.equal(updatedSame[1].close, 1.06845);
  assert.equal(updatedSame[1].complete, false);

  // Live tick in next minute (14:46:02Z) closes previous forming bar & starts 14:46 bar
  const nextMinNow = Date.UTC(2026, 11, 18, 14, 46, 2);
  const tickNextMin = normalizeBiquoteTick(
    {
      symbol: 'EURUSD',
      bid: 1.0686,
      ask: 1.0687,
      mid: 1.06865,
      timestamp: '2026-12-18T14:46:02Z',
      marketState: 'open',
      stale: false,
      quoteAgeSeconds: 0,
    },
    nextMinNow
  )!;
  const rolled = applyBiquoteTickToCandles(updatedSame, tickNextMin, nextMinNow);
  assert.equal(rolled.length, 3);
  assert.equal(rolled[1].complete, true);
  assert.equal(rolled[2].complete, false);
  assert.equal(rolled[2].open, 1.06865);

  // Stale tick must NOT mutate or advance candles
  const staleTick = normalizeBiquoteTick(
    {
      symbol: 'EURUSD',
      bid: 1.09,
      ask: 1.091,
      mid: 1.0905,
      timestamp: '2026-12-18T14:47:00Z',
      marketState: 'closed',
      stale: true,
      quoteAgeSeconds: 600,
    },
    nextMinNow + 60_000
  )!;
  const unchanged = applyBiquoteTickToCandles(rolled, staleTick, nextMinNow + 60_000);
  assert.equal(unchanged.length, 3);
  assert.equal(unchanged[2].close, 1.06865);
});

test('toBiquoteQxSymbolInfo marks offline when SignalR disconnects and exempts live Biquote from OTCFeed quota cap', () => {
  const now = Date.UTC(2026, 11, 18, 14, 50, 0);
  const rawSym = { name: 'USDJPY', type: 'Forex', isActive: true, hasData: true };
  const liveTick = normalizeBiquoteTick(
    {
      symbol: 'USDJPY',
      bid: 161.71,
      ask: 161.72,
      mid: 161.715,
      timestamp: '2026-12-18T14:49:58Z',
      marketState: 'open',
      stale: false,
      quoteAgeSeconds: 2,
    },
    now
  )!;

  const liveInfo = toBiquoteQxSymbolInfo(rawSym, liveTick, [], 'CONNECTED', now);
  assert.equal(liveInfo.live, true);
  assert.equal(liveInfo.stale, false);
  // Not locked even when OTCFeed freePlanLimitReached is true
  assert.equal(isMarketLocked(liveInfo, true, new Set(['BRLUSD_otc']), 65), false);

  const offlineInfo = toBiquoteQxSymbolInfo(rawSym, liveTick, [], 'OFFLINE', now);
  assert.equal(offlineInfo.live, false);
  assert.equal(offlineInfo.stale, true);
  assert.equal(offlineInfo.marketState, 'offline');
  assert.equal(isMarketLocked(offlineInfo, false, new Set(), 65), true);
});

test('Existing analyzeOtcMarket engine processes normalized Biquote OHLC without modifying strategy rules', () => {
  const baseSec = Math.floor(Date.UTC(2026, 11, 18, 10, 0, 0) / 1000);
  const candles1m: Candle[] = [];
  let p = 1.065;
  for (let i = 0; i < 300; i++) {
    const open = p;
    const close = Number((open + (i % 4 === 2 ? -0.0001 : 0.0002)).toFixed(5));
    candles1m.push({
      time: baseSec + i * 60,
      open,
      high: Number((Math.max(open, close) + 0.0001).toFixed(5)),
      low: Number((Math.min(open, close) - 0.0001).toFixed(5)),
      close,
      complete: i < 299,
    });
    p = close;
  }

  const nowMs = (baseSec + 299 * 60 + 20) * 1000;
  const liveInfo = toBiquoteQxSymbolInfo(
    { name: 'EURUSD', type: 'Forex', isActive: true, hasData: true },
    normalizeBiquoteTick(
      {
        symbol: 'EURUSD',
        bid: p - 0.00003,
        ask: p + 0.00003,
        mid: p,
        timestamp: new Date(nowMs - 1000).toISOString(),
        marketState: 'open',
        stale: false,
        quoteAgeSeconds: 1,
      },
      nowMs
    ),
    candles1m,
    'CONNECTED',
    nowMs
  );

  const card = analyzeOtcMarket({
    symbolInfo: liveInfo,
    candlesByTf: {
      m1: candles1m,
      m5: aggregateCandlesFrom1m(candles1m, 5),
      m15: aggregateCandlesFrom1m(candles1m, 15),
      m30: aggregateCandlesFrom1m(candles1m, 30),
      h1: aggregateCandlesFrom1m(candles1m, 60),
      h4: aggregateCandlesFrom1m(candles1m, 240),
    },
    delayedMinutes: 0,
    minConfidenceScore: 78,
    minPayoutPct: 65,
    nowMs,
    streamConnected: true,
  });

  assert.equal(card.symbol, 'EURUSD');
  assert.equal(card.name, 'EUR/USD');
  assert.equal(card.live, true);
  assert.equal(card.dataQuality, 'LIVE');
  assert.equal(card.strategies.length, 20);
  assert.ok(card.indicators.rsi9 > 0 && card.indicators.rsi9 < 100);
});
