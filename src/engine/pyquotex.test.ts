import assert from 'node:assert/strict';
import test from 'node:test';
import {
  PYQUOTEX_TIMEFRAMES,
  aggregateCandlesToTimeframe,
  buildMultiTimeframeFromValidated,
  computeInstantMtfFromCandles,
  getDefaultPyQuotexMarketLists,
  getTargetCandlesForPeriod,
  mergePreferFresherMtfStatus,
  normalizePyQuotexCandles,
  selectBestMtfCandles,
  toEngineCandlesFromPyQuotex,
  toPyQuotexSymbolInfo,
  validatePyQuotexDataset,
  validatePyQuotexSymbolAndCategory,
} from './pyquotex.ts';
import { evaluateOtcBlueprintSnapshot } from './otcBlueprintEngine.ts';
import { analyzeMarketStructure } from './pyquotexStructure.ts';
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

test('multi-timeframe targets cover 1m, 5m, 15m, 30m, 1h, and 4h with sensible caps', () => {
  assert.equal(getTargetCandlesForPeriod(60), 180);
  assert.equal(getTargetCandlesForPeriod(300), 120);
  assert.equal(getTargetCandlesForPeriod(900), 120);
  assert.equal(getTargetCandlesForPeriod(1800), 100);
  assert.equal(getTargetCandlesForPeriod(3600), 100);
  assert.equal(getTargetCandlesForPeriod(14400), 80);
});

test('aggregateCandlesToTimeframe produces exact OHLC buckets with zero fabricated bars', () => {
  assert.deepEqual(aggregateCandlesToTimeframe([], 300), []);

  const bucketStart = Math.floor(ALIGNED_BASE / 300) * 300;
  const input = [
    { time: bucketStart, open: 1.1000, high: 1.1010, low: 1.0990, close: 1.1005, complete: true },
    { time: bucketStart + 60, open: 1.1005, high: 1.1025, low: 1.1001, close: 1.1020, complete: true },
    { time: bucketStart + 120, open: 1.1020, high: 1.1022, low: 1.0985, close: 1.0995, complete: true },
    // Skip ahead 2 hours (must NOT fabricate intermediate empty buckets)
    { time: bucketStart + 7200, open: 1.1050, high: 1.1060, low: 1.1040, close: 1.1055, complete: true },
  ];
  const aggregated = aggregateCandlesToTimeframe(input, 300, bucketStart + 7260);
  assert.equal(aggregated.length, 2);
  assert.deepEqual(aggregated[0], {
    time: bucketStart,
    open: 1.1000,
    high: 1.1025,
    low: 1.0985,
    close: 1.0995,
    complete: true,
  });
  assert.deepEqual(aggregated[1], {
    time: bucketStart + 7200,
    open: 1.1050,
    high: 1.1060,
    low: 1.1040,
    close: 1.1055,
    complete: false,
  });
});

test('selectBestMtfCandles prefers live upstream once warmed and falls back transparently to resampled 1m', () => {
  const mk = (n: number) =>
    Array.from({ length: n }, (_, i) => ({
      time: ALIGNED_BASE + i * 300,
      open: 1.1,
      high: 1.101,
      low: 1.099,
      close: 1.1005,
      complete: true,
    }));

  const resampledChoice = selectBestMtfCandles({
    upstreamCandles: [],
    upstreamUpdatedAtMs: null,
    resampledCandles: mk(20),
    resampledUpdatedAtMs: 1234,
  });
  assert.equal(resampledChoice.source, 'RESAMPLED_1M');
  assert.equal(resampledChoice.candles.length, 20);
  assert.equal(resampledChoice.updatedAtMs, 1234);

  const liveChoice = selectBestMtfCandles({
    upstreamCandles: mk(12),
    upstreamUpdatedAtMs: 9999,
    resampledCandles: mk(60),
    resampledUpdatedAtMs: 1234,
  });
  assert.equal(liveChoice.source, 'PYQUOTEX_LIVE');
  assert.equal(liveChoice.candles.length, 12);
  assert.equal(liveChoice.updatedAtMs, 9999);

  const warmingChoice = selectBestMtfCandles({
    upstreamCandles: [],
    upstreamUpdatedAtMs: null,
    resampledCandles: [],
    resampledUpdatedAtMs: null,
  });
  assert.equal(warmingChoice.source, 'WARMING');
  assert.equal(warmingChoice.candles.length, 0);
});

test('blueprint MTF_CONTEXT reaches CONFIRMED and reflects all five higher timeframes', () => {
  const start = ALIGNED_BASE - 40 * 60;
  const raw = makeRawCandles(40, 60, start);
  const norm = normalizePyQuotexCandles(raw, 60, { nowSec: ALIGNED_BASE });
  const candles = norm.map((c) => ({
    time: c.time,
    open: c.open,
    high: c.high,
    low: c.low,
    close: c.close,
    complete: c.complete,
  }));
  const structure = analyzeMarketStructure(norm, { swingSpan: 2 });

  const bp = evaluateOtcBlueprintSnapshot({
    candles,
    periodSec: 60,
    cutoffSec: ALIGNED_BASE,
    payoutPct: 85,
    proposedDirection: 'CALL',
    structure,
    trends: {
      '1m': 'BULLISH',
      '5m': 'BULLISH',
      '15m': 'BULLISH',
      '30m': 'BULLISH',
      '1h': 'BULLISH',
      '4h': 'BULLISH',
    },
    rsiValue: 62,
  });

  assert.equal(bp.htfContextStatus, 'CONFIRMED');
  const mtfGroup = bp.evidenceGroups.find((g) => g.group === 'MTF_CONTEXT');
  assert.ok(mtfGroup);
  assert.equal(mtfGroup.available, true);
  assert.equal(mtfGroup.score, 1);
  assert.equal(mtfGroup.note, '5m:UP 15m:UP 30m:UP 1h:UP 4h:UP');
});

test('all 6 timeframes (1m, 5m, 15m, 30m, 1h, 4h) contribute to strategy scoring, evaluator trends, and Auto-AI candidate ranking', async () => {
  const { evaluateOtcSignalContract } = await import('./otcSignalEvaluator.ts');
  const { rankOtcCandidates, createOtcSignalRecord } = await import('./otcAnalysisScheduler.ts');

  const mkUptrend = (count: number, period: number, slope = 0.00025) =>
    Array.from({ length: count }, (_, i) => {
      const base = 1.1 + i * slope;
      return {
        time: ALIGNED_BASE - (count - i) * period,
        open: Number(base.toFixed(5)),
        high: Number((base + slope * 0.8).toFixed(5)),
        low: Number((base - slope * 0.3).toFixed(5)),
        close: Number((base + slope * 0.6).toFixed(5)),
        complete: true,
      };
    });

  const m1 = mkUptrend(60, 60, 0.00018);
  const m5 = mkUptrend(40, 300, 0.0004);
  const m15 = mkUptrend(40, 900, 0.0006);
  const m30 = mkUptrend(30, 1800, 0.0008);
  const h1 = mkUptrend(30, 3600, 0.0010);
  const h4 = mkUptrend(30, 14400, 0.0015);

  const card = analyzeOtcMarket({
    symbolInfo: toPyQuotexSymbolInfo('EURUSD_otc', 'OTC', m1, 86),
    candlesByTf: buildMultiTimeframeFromValidated(m1, { m5, m15, m30, h1, h4 }),
    delayedMinutes: 0,
    minConfidenceScore: 64,
    minPayoutPct: 75,
    nowMs: ALIGNED_BASE * 1000,
    streamConnected: true,
  });
  assert.equal(card.trends.m1, 'BULLISH');
  assert.equal(card.trends.m5, 'BULLISH');
  assert.equal(card.trends.m15, 'BULLISH');
  assert.equal(card.trends.m30, 'BULLISH');
  assert.equal(card.trends.h1, 'BULLISH');
  assert.equal(card.trends.h4, 'BULLISH');

  const evalRes = evaluateOtcSignalContract({
    asset: 'EURUSD_otc',
    marketType: 'OTC',
    marketActive: true,
    candles: m1,
    higherTimeframeCandles: { m5, m15, m30, h1, h4 },
    periodSec: 60,
    serverNowMs: ALIGNED_BASE * 1000,
    payoutPct: 86,
  });
  assert.equal(evalRes.trend_m1, 'BULLISH');
  assert.equal(evalRes.trend_m5, 'BULLISH');
  assert.equal(evalRes.trend_m15, 'BULLISH');
  assert.equal(evalRes.trend_m30, 'BULLISH');
  assert.equal(evalRes.trend_h1, 'BULLISH');
  assert.equal(evalRes.trend_h4, 'BULLISH');

  const common = {
    marketType: 'OTC' as const,
    direction: 'CALL' as const,
    rawConfidence: 76,
    payout: 86,
    validForSignal: true,
    structureTrend: 'BULLISH' as const,
    trendLabel: 'BULLISH',
    structureBreak: null,
    confirmations: ['EMA alignment'],
    contradictions: [],
    rejectionReason: null,
    price: 1.12,
    candleCount: 300,
    lastCandleTimeSec: ALIGNED_BASE,
  };

  const ranked = rankOtcCandidates([
    {
      ...common,
      symbol: 'OPPOSED_otc',
      marketName: 'OPPOSED (OTC)',
      mtfStatus: [
        { key: 'm1', period: 60, label: '1m', candleCount: 300, targetCandles: 300, source: 'PYQUOTEX_LIVE', trend: 'BULLISH', sufficientForTrend: true, updatedAtMs: 1 },
        { key: 'm5', period: 300, label: '5m', candleCount: 120, targetCandles: 120, source: 'PYQUOTEX_LIVE', trend: 'BEARISH', sufficientForTrend: true, updatedAtMs: 1 },
        { key: 'm15', period: 900, label: '15m', candleCount: 120, targetCandles: 120, source: 'PYQUOTEX_LIVE', trend: 'BEARISH', sufficientForTrend: true, updatedAtMs: 1 },
        { key: 'm30', period: 1800, label: '30m', candleCount: 100, targetCandles: 100, source: 'PYQUOTEX_LIVE', trend: 'BEARISH', sufficientForTrend: true, updatedAtMs: 1 },
        { key: 'h1', period: 3600, label: '1h', candleCount: 100, targetCandles: 100, source: 'PYQUOTEX_LIVE', trend: 'BEARISH', sufficientForTrend: true, updatedAtMs: 1 },
        { key: 'h4', period: 14400, label: '4h', candleCount: 80, targetCandles: 80, source: 'PYQUOTEX_LIVE', trend: 'RANGING', sufficientForTrend: true, updatedAtMs: 1 },
      ],
    },
    {
      ...common,
      symbol: 'ALIGNED_otc',
      marketName: 'ALIGNED (OTC)',
      mtfStatus: [
        { key: 'm1', period: 60, label: '1m', candleCount: 300, targetCandles: 300, source: 'PYQUOTEX_LIVE', trend: 'BULLISH', sufficientForTrend: true, updatedAtMs: 1 },
        { key: 'm5', period: 300, label: '5m', candleCount: 120, targetCandles: 120, source: 'PYQUOTEX_LIVE', trend: 'BULLISH', sufficientForTrend: true, updatedAtMs: 1 },
        { key: 'm15', period: 900, label: '15m', candleCount: 120, targetCandles: 120, source: 'PYQUOTEX_LIVE', trend: 'BULLISH', sufficientForTrend: true, updatedAtMs: 1 },
        { key: 'm30', period: 1800, label: '30m', candleCount: 100, targetCandles: 100, source: 'PYQUOTEX_LIVE', trend: 'BULLISH', sufficientForTrend: true, updatedAtMs: 1 },
        { key: 'h1', period: 3600, label: '1h', candleCount: 100, targetCandles: 100, source: 'PYQUOTEX_LIVE', trend: 'BULLISH', sufficientForTrend: true, updatedAtMs: 1 },
        { key: 'h4', period: 14400, label: '4h', candleCount: 80, targetCandles: 80, source: 'PYQUOTEX_LIVE', trend: 'BULLISH', sufficientForTrend: true, updatedAtMs: 1 },
      ],
    },
  ]);

  assert.equal(ranked[0].symbol, 'ALIGNED_otc');
  assert.ok(ranked[0].accuracyScore > ranked[1].accuracyScore);
  const sig = createOtcSignalRecord(ranked[0], 'AUTO_AI', ALIGNED_BASE + 60, false, ALIGNED_BASE * 1000);
  assert.ok(sig.confirmations.some((c) => c.startsWith('MTF 6/6')));
  assert.equal(sig.marketQuality, 'CLEAN');
  assert.equal(sig.momentumLabel, 'BULLISH');
  assert.equal(sig.mtfTrends?.['1m'], 'BULLISH');
  assert.equal(sig.mtfTrends?.['4h'], 'BULLISH');
  assert.ok(sig.analysisSummaryBn && sig.analysisSummaryBn.includes('6টি টাইমফ্রেমে'));
});

test('computeInstantMtfFromCandles populates all 6 MTF timeframes immediately from 1m chart candles', () => {
  const raw = makeRawCandles(180, 60, ALIGNED_BASE - 179 * 60);
  const nowSec = ALIGNED_BASE + 30;
  const norm = normalizePyQuotexCandles(raw, 60, { nowSec });
  const instant = computeInstantMtfFromCandles(norm, 60, nowSec * 1000, nowSec);

  assert.equal(instant.length, 6);
  const m1 = instant.find((tf) => tf.key === 'm1');
  const m5 = instant.find((tf) => tf.key === 'm5');
  const m15 = instant.find((tf) => tf.key === 'm15');
  assert.equal(m1?.source, 'PYQUOTEX_LIVE');
  assert.equal(m1?.candleCount, 180);
  assert.equal(m1?.sufficientForTrend, true);
  assert.equal(m5?.source, 'RESAMPLED_1M');
  assert.ok((m5?.candleCount ?? 0) >= 35);
  assert.equal(m5?.sufficientForTrend, true);
  assert.equal(m15?.source, 'RESAMPLED_1M');
  assert.ok((m15?.candleCount ?? 0) >= 12);
});

test('mergePreferFresherMtfStatus prefers PYQUOTEX_LIVE over RESAMPLED_1M and preserves fuller depth', () => {
  const raw = makeRawCandles(180, 60, ALIGNED_BASE - 179 * 60);
  const nowSec = ALIGNED_BASE + 30;
  const norm = normalizePyQuotexCandles(raw, 60, { nowSec });
  const resampled = computeInstantMtfFromCandles(norm, 60, nowSec * 1000, nowSec);
  const withLive5m = resampled.map((tf) =>
    tf.key === 'm5'
      ? { ...tf, candleCount: 120, source: 'PYQUOTEX_LIVE' as const, updatedAtMs: nowSec * 1000 + 1000 }
      : tf
  );

  const merged = mergePreferFresherMtfStatus(resampled, withLive5m);
  assert.ok(merged && merged.length === 6);
  const m5 = merged.find((tf) => tf.key === 'm5');
  assert.equal(m5?.source, 'PYQUOTEX_LIVE');
  assert.equal(m5?.candleCount, 120);
});


