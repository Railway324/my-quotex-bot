import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  analyzeOtcCandles,
  isOtcQuantSymbol,
  validateOtcCandleSeries,
  type SimpleBar,
} from './candleAnalyzer';
import { analyzeMultiTimeframe } from './multiTimeframe';
import { detectOtcMarketCondition } from './marketCondition';
import {
  analyzeBreakoutRetest,
  analyzeEmaTrendPullback,
  analyzeLiquiditySweep,
  analyzeRangeReversal,
  analyzeSrRejection,
} from './strategies';
import { validateOtcStrategies } from './validator';
import {
  createEmptyPairPerformance,
  recordPairStrategyOutcome,
  runOtcWalkForwardBacktest,
  MIN_BACKTEST_SETUPS,
} from './performanceAndBacktest';
import { evaluateOtcQuantPair } from './index';
import {
  computeWallClockTenMinWindow,
  evaluateWallClockScheduler,
  type MarketScanCandidate,
} from '../otcAnalysisScheduler';
import type { OtcMarketConditionReport, OtcStrategyResult } from './types';

const BASE_T = 1790000400; // Clean minute-aligned Unix timestamp (> 2020)

function makeSeries(
  count: number,
  fn: (i: number, prevClose: number) => Omit<SimpleBar, 'time'>,
  startTime = BASE_T
): SimpleBar[] {
  const out: SimpleBar[] = [];
  let prev = 1.1;
  for (let i = 0; i < count; i += 1) {
    const b = fn(i, prev);
    out.push({ time: startTime + i * 60, ...b });
    prev = b.close;
  }
  return out;
}

function makeRangeCondition(): OtcMarketConditionReport {
  return {
    condition: 'RANGING',
    confidence: 80,
    atrPct: 0.05,
    avgVolatilityRatio: 1,
    directionalEfficiency: 0.15,
    wickExpansionRatio: 0.35,
    preferredStrategies: ['SR_REJECTION', 'RANGE_REVERSAL', 'LIQUIDITY_SWEEP'],
    signalsPaused: false,
    reasons: ['Synthetic ranging test fixture.'],
  };
}

function makeTrendCondition(): OtcMarketConditionReport {
  return {
    condition: 'TRENDING',
    confidence: 82,
    atrPct: 0.06,
    avgVolatilityRatio: 1.05,
    directionalEfficiency: 0.72,
    wickExpansionRatio: 0.25,
    preferredStrategies: ['EMA_TREND_PULLBACK', 'BREAKOUT_RETEST'],
    signalsPaused: false,
    reasons: ['Synthetic trending test fixture.'],
  };
}

function makeCandidate(overrides: Partial<MarketScanCandidate> = {}): MarketScanCandidate {
  return {
    symbol: 'EURUSD_otc',
    marketName: 'EUR/USD OTC',
    marketType: 'OTC',
    direction: 'CALL',
    rawConfidence: 76,
    payout: 86,
    validForSignal: true,
    structureTrend: 'BULLISH',
    trendLabel: 'Bullish HH/HL',
    structureBreak: 'BOS_UP',
    confirmations: ['EMA trend aligned', '5M UP'],
    contradictions: [],
    rejectionReason: null,
    price: 1.0854,
    candleCount: 120,
    lastCandleTimeSec: BASE_T,
    ...overrides,
  };
}

describe('OTC Quant — Symbol Guard & Candle Validation', () => {
  it('strictly accepts OTC symbols and rejects Real Market symbols', () => {
    assert.equal(isOtcQuantSymbol('EURUSD_otc'), true);
    assert.equal(isOtcQuantSymbol('GBPJPY-otc'), true);
    assert.equal(isOtcQuantSymbol('EURUSD'), false);
    assert.equal(isOtcQuantSymbol('XAUUSD'), false);

    const bars = makeSeries(30, () => ({ open: 1.1, high: 1.1005, low: 1.0995, close: 1.1002 }));
    assert.throws(
      () => evaluateOtcQuantPair({ symbol: 'EURUSD', candles1m: bars, nowMs: (BASE_T + 30 * 60) * 1000 }),
      /strictly rejects non-OTC symbol/i
    );
  });

  it('detects missing candles, duplicates, invalid OHLC, and stale data', () => {
    const raw: SimpleBar[] = makeSeries(25, () => ({ open: 1.1, high: 1.1006, low: 1.0994, close: 1.1001 }));
    // Drop index 10 & 11 (2 missing intervals)
    const gapped = raw.filter((_, idx) => idx !== 10 && idx !== 11);
    // Add duplicate + invalid OHLC + bad timestamp
    gapped.push({ ...gapped[5] });
    gapped.push({ time: BASE_T + 26 * 60, open: 1.1, high: 1.09, low: 1.11, close: 1.1 });
    gapped.push({ time: 123, open: 1.1, high: 1.11, low: 1.09, close: 1.1 });

    const lastBarTime = raw[raw.length - 1].time;
    const { quality } = validateOtcCandleSeries(gapped, 60, lastBarTime + 30);
    assert.equal(quality.missingCandleCount, 2);
    assert.equal(quality.duplicateCount, 1);
    assert.equal(quality.invalidOhlcCount, 1);
    assert.equal(quality.invalidTimestampCount, 1);
    assert.equal(quality.isStale, false);
    assert.equal(quality.valid, false); // invalidOhlcCount > 0

    const stale = validateOtcCandleSeries(raw, 60, lastBarTime + 600);
    assert.equal(stale.quality.isStale, true);
    assert.equal(stale.quality.valid, false);
  });

  it('computes OHLC metrics, engulfing, pin bar, and estimated buyer/seller pressure summing to 100', () => {
    const bars: SimpleBar[] = [
      { time: BASE_T, open: 1.102, high: 1.1022, low: 1.1008, close: 1.101 }, // bearish
      { time: BASE_T + 60, open: 1.1009, high: 1.103, low: 1.1007, close: 1.1028 }, // bullish engulfing
      { time: BASE_T + 120, open: 1.1023, high: 1.1028, low: 1.1000, close: 1.1027 }, // bullish lower-wick pin bar (body > 10%)
    ];
    const analyzed = analyzeOtcCandles(bars);
    assert.equal(analyzed[1].isEngulfing, 'BULLISH');
    assert.equal(analyzed[2].isPinBar, 'BULLISH');
    assert.equal(analyzed[2].direction, 'BULLISH');
    for (const a of analyzed) {
      const sum = a.estimatedBuyerPressure + a.estimatedSellerPressure;
      assert.ok(Math.abs(sum - 100) < 0.2, `Expected pressure sum ~100, got ${sum}`);
    }
  });
});

describe('OTC Quant — Multi-Timeframe & Market Condition Detection', () => {
  it('aggregates 1M into 5M/15M/30M/1H/4H and detects higher-TF vs lower-TF conflicts', () => {
    // 180 bars rising, then 30 bars falling sharply -> HTF bullish vs 1M/5M bearish conflict
    const bars = makeSeries(210, (i, prev) => {
      if (i < 180) {
        return { open: prev, high: prev + 0.0005, low: prev - 0.0001, close: prev + 0.0004 };
      }
      return { open: prev, high: prev + 0.0001, low: prev - 0.0009, close: prev - 0.0008 };
    });
    const mtf = analyzeMultiTimeframe(bars);
    assert.ok(mtf.byTimeframe['1m'].barCount === 210);
    assert.ok(mtf.byTimeframe['5m'].barCount >= 40);
    assert.ok(mtf.byTimeframe['15m'].barCount >= 12);
    assert.ok(mtf.byTimeframe['1h'].barCount >= 3);
    assert.equal(mtf.byTimeframe['1m'].trend, 'BEARISH');
    assert.ok(mtf.conflicts.length >= 1, 'Expected conflict between HTF and LTF');
  });

  it('classifies TRENDING, RANGING, VOLATILE, and UNSTABLE conditions accurately', () => {
    const qualityOk = {
      valid: true,
      totalCandles: 60,
      missingCandleCount: 0,
      duplicateCount: 0,
      invalidTimestampCount: 0,
      invalidOhlcCount: 0,
      isStale: false,
      issues: [],
    };

    const trendingBars = makeSeries(60, (i, prev) => ({
      open: prev,
      high: prev + 0.00045,
      low: prev - 0.00005,
      close: prev + 0.0004 + (i % 7 === 0 ? -0.0005 : 0),
    }));
    const tCond = detectOtcMarketCondition(
      analyzeOtcCandles(trendingBars),
      qualityOk,
      analyzeMultiTimeframe(trendingBars)
    );
    assert.equal(tCond.condition, 'TRENDING');
    assert.equal(tCond.signalsPaused, false);

    const rangingBars = makeSeries(60, (i) => {
      const wave = i % 2 === 0 ? 1.1 : 1.1004;
      const close = i % 2 === 0 ? 1.1004 : 1.1;
      return { open: wave, high: 1.1006, low: 1.0998, close };
    });
    const rCond = detectOtcMarketCondition(
      analyzeOtcCandles(rangingBars),
      qualityOk,
      analyzeMultiTimeframe(rangingBars)
    );
    assert.equal(rCond.condition, 'RANGING');
    assert.equal(rCond.signalsPaused, false);

    const volatileBars = makeSeries(60, (i, prev) => {
      const isSpike = i === 59 || i === 58;
      if (isSpike) {
        return { open: prev, high: prev + 0.006, low: prev - 0.006, close: prev + 0.001 };
      }
      return { open: prev, high: prev + 0.0003, low: prev - 0.0003, close: prev + (i % 2 === 0 ? 0.0001 : -0.0001) };
    });
    const vCond = detectOtcMarketCondition(
      analyzeOtcCandles(volatileBars),
      qualityOk,
      analyzeMultiTimeframe(volatileBars)
    );
    assert.equal(vCond.condition, 'VOLATILE');
    assert.equal(vCond.signalsPaused, true);

    const unstableCond = detectOtcMarketCondition(
      analyzeOtcCandles(rangingBars),
      { ...qualityOk, valid: false, missingCandleCount: 4, issues: ['Missing bars'] },
      analyzeMultiTimeframe(rangingBars)
    );
    assert.equal(unstableCond.condition, 'UNSTABLE');
    assert.equal(unstableCond.signalsPaused, true);
  });
});

describe('OTC Quant — 5 Independent Strategies (Triggers & False-Signal Rejection)', () => {
  it('EMA Trend Pullback triggers on aligned pullback+rejection and ignores flat/tangled EMAs', () => {
    const flatBars = makeSeries(35, (i) => ({
      open: 1.1,
      high: 1.1004,
      low: 1.0996,
      close: i % 2 === 0 ? 1.1001 : 1.0999,
    }));
    const flatWait = analyzeEmaTrendPullback(
      flatBars,
      analyzeOtcCandles(flatBars),
      analyzeMultiTimeframe(flatBars),
      makeTrendCondition()
    );
    assert.equal(flatWait.direction, 'WAIT');

    const bullBars = makeSeries(36, (i, prev) => {
      if (i < 34) {
        return { open: prev, high: prev + 0.00055, low: prev - 0.00005, close: prev + 0.00045 };
      }
      if (i === 34) {
        // Pullback candle dipping near EMA
        return { open: prev, high: prev + 0.0001, low: prev - 0.0014, close: prev - 0.0008 };
      }
      // Strong lower-wick bullish pin bar confirming bounce off EMA zone
      return { open: prev, high: prev + 0.0009, low: prev - 0.0016, close: prev + 0.0008 };
    });
    const res = analyzeEmaTrendPullback(
      bullBars,
      analyzeOtcCandles(bullBars),
      analyzeMultiTimeframe(bullBars),
      makeTrendCondition()
    );
    assert.equal(res.direction, 'UP');
    assert.ok(res.qualityScore >= 62);
  });

  it('S/R Rejection rejects touch-only candle and triggers on repeated support + strong wick rejection', () => {
    const makeSupportHistory = (lastBar: Omit<SimpleBar, 'time'>): SimpleBar[] => {
      const bars: SimpleBar[] = [];
      for (let i = 0; i < 34; i += 1) {
        const mod = i % 10;
        if (mod === 2) bars.push({ time: BASE_T + i * 60, open: 1.1006, high: 1.1008, low: 1.1, close: 1.1005 });
        else if (mod === 7) bars.push({ time: BASE_T + i * 60, open: 1.1012, high: 1.102, low: 1.101, close: 1.1011 });
        else bars.push({ time: BASE_T + i * 60, open: 1.101, high: 1.1014, low: 1.1006, close: 1.1011 });
      }
      bars.push({ time: BASE_T + 34 * 60, ...lastBar });
      return bars;
    };

    // Touch-only bearish close at support -> MUST WAIT
    const touchOnly = makeSupportHistory({ open: 1.1005, high: 1.1006, low: 1.1, close: 1.1001 });
    assert.equal(analyzeSrRejection(touchOnly, analyzeOtcCandles(touchOnly), makeRangeCondition()).direction, 'WAIT');

    // Strong lower-wick bullish pin rejection at support -> MUST TRIGGER UP
    const rejected = makeSupportHistory({ open: 1.1008, high: 1.1011, low: 1.09995, close: 1.10105 });
    const srRes = analyzeSrRejection(rejected, analyzeOtcCandles(rejected), makeRangeCondition());
    assert.equal(srRes.direction, 'UP');
    assert.ok(srRes.qualityScore >= 65);
  });

  it('Breakout & Retest triggers after decisive close + retest hold and rejects fake breakout', () => {
    const base = makeSeries(32, (i) => ({
      open: 1.1002,
      high: 1.101,
      low: 1.1,
      close: i % 2 === 0 ? 1.1008 : 1.1002,
    }));
    // Breakout bar [32], mild hold [33], clean retest bar [34]
    const validBr: SimpleBar[] = [
      ...base,
      { time: BASE_T + 32 * 60, open: 1.1007, high: 1.1022, low: 1.1006, close: 1.1021 },
      { time: BASE_T + 33 * 60, open: 1.1021, high: 1.1024, low: 1.1017, close: 1.102 },
      { time: BASE_T + 34 * 60, open: 1.1018, high: 1.1025, low: 1.10105, close: 1.10245 },
    ];
    const brRes = analyzeBreakoutRetest(validBr, analyzeOtcCandles(validBr), makeTrendCondition());
    assert.equal(brRes.direction, 'UP');

    // Fake breakout falling back inside range -> MUST WAIT
    const fakeBr: SimpleBar[] = [
      ...base,
      { time: BASE_T + 32 * 60, open: 1.1007, high: 1.1022, low: 1.1006, close: 1.1021 },
      { time: BASE_T + 33 * 60, open: 1.102, high: 1.1021, low: 1.1003, close: 1.1004 },
      { time: BASE_T + 34 * 60, open: 1.1004, high: 1.1008, low: 1.1001, close: 1.1003 },
    ];
    assert.equal(analyzeBreakoutRetest(fakeBr, analyzeOtcCandles(fakeBr), makeTrendCondition()).direction, 'WAIT');
  });

  it('Liquidity Sweep triggers on sweep+recovery and rejects wick-only bearish close', () => {
    const base = makeSeries(26, (i) => ({
      open: 1.1005,
      high: 1.1015,
      low: 1.1,
      close: i % 2 === 0 ? 1.101 : 1.1004,
    }));

    const validSweep: SimpleBar[] = [
      ...base,
      { time: BASE_T + 26 * 60, open: 1.1006, high: 1.1011, low: 1.0992, close: 1.1010 },
    ];
    assert.equal(analyzeLiquiditySweep(validSweep, analyzeOtcCandles(validSweep), makeRangeCondition()).direction, 'UP');

    // Wick sweeps low, recovers slightly inside, but closes BEARISH -> MUST WAIT
    const wickOnly: SimpleBar[] = [
      ...base,
      { time: BASE_T + 26 * 60, open: 1.1008, high: 1.1009, low: 1.0993, close: 1.1002 },
    ];
    assert.equal(analyzeLiquiditySweep(wickOnly, analyzeOtcCandles(wickOnly), makeRangeCondition()).direction, 'WAIT');
  });

  it('Range Reversal rejects midpoint, disables on trending/breakout, and triggers at range extreme', () => {
    const base = makeSeries(26, (i) => ({
      open: 1.1005,
      high: 1.102,
      low: 1.1,
      close: i % 2 === 0 ? 1.1016 : 1.1004,
    }));

    // Midpoint -> MUST WAIT
    const midpoint: SimpleBar[] = [
      ...base,
      { time: BASE_T + 26 * 60, open: 1.1009, high: 1.1012, low: 1.1004, close: 1.1011 },
    ];
    assert.equal(analyzeRangeReversal(midpoint, analyzeOtcCandles(midpoint), makeRangeCondition()).direction, 'WAIT');

    // Trending condition -> DISABLED
    const lowerExtreme: SimpleBar[] = [
      ...base,
      { time: BASE_T + 26 * 60, open: 1.1003, high: 1.1005, low: 1.0996, close: 1.10045 },
    ];
    assert.equal(analyzeRangeReversal(lowerExtreme, analyzeOtcCandles(lowerExtreme), makeTrendCondition()).direction, 'WAIT');

    // Lower extreme in ranging market with bullish lower wick -> TRIGGER UP
    const rRes = analyzeRangeReversal(lowerExtreme, analyzeOtcCandles(lowerExtreme), makeRangeCondition());
    assert.equal(rRes.direction, 'UP');
  });
});

describe('OTC Quant — Validator Deduplication, Conflict Rejection & Tiers', () => {
  it('deduplicates overlapping evidence groups and rejects conflicting high-score strategies', () => {
    const baseQuality = {
      valid: true,
      totalCandles: 60,
      missingCandleCount: 0,
      duplicateCount: 0,
      invalidTimestampCount: 0,
      invalidOhlcCount: 0,
      isStale: false,
      issues: [],
    };
    const mtf = analyzeMultiTimeframe(
      makeSeries(40, (_, prev) => ({ open: prev, high: prev + 0.0003, low: prev - 0.0001, close: prev + 0.0002 }))
    );

    const sameGroupA: OtcStrategyResult = {
      id: 'EMA_TREND_PULLBACK',
      name: 'EMA Trend Pullback',
      shortName: 'EMA',
      direction: 'UP',
      qualityScore: 76,
      tier: 'GOOD',
      activeForCondition: true,
      evidenceGroup: 'SAME_GROUP',
      confirmations: ['EMA'],
      rejections: [],
      entryReason: 'test',
      metrics: {},
    };
    const sameGroupB: OtcStrategyResult = {
      ...sameGroupA,
      id: 'BREAKOUT_RETEST',
      name: 'Breakout & Retest',
      shortName: 'BR',
      qualityScore: 72,
      tier: 'MODERATE',
      evidenceGroup: 'SAME_GROUP', // Duplicate evidence group!
    };
    const dedup = validateOtcStrategies({
      symbol: 'EURUSD_otc',
      signalTimeMs: BASE_T * 1000,
      candleTimeSec: BASE_T,
      entryTimeSec: BASE_T + 60,
      dataQuality: baseQuality,
      mtf,
      marketCondition: makeTrendCondition(),
      strategies: [sameGroupA, sameGroupB],
      minScore: 65,
    });
    assert.equal(dedup.strategyAgreementCount, 2);
    assert.equal(dedup.independentConfirmationCount, 1);

    // Conflict rejection between two >=65 opposing strategies
    const opposing: OtcStrategyResult = {
      ...sameGroupB,
      direction: 'DOWN',
      qualityScore: 74,
      evidenceGroup: 'OTHER_GROUP',
    };
    const conflict = validateOtcStrategies({
      symbol: 'EURUSD_otc',
      signalTimeMs: BASE_T * 1000,
      candleTimeSec: BASE_T,
      entryTimeSec: BASE_T + 60,
      dataQuality: baseQuality,
      mtf,
      marketCondition: makeTrendCondition(),
      strategies: [sameGroupA, opposing],
      minScore: 65,
    });
    assert.equal(conflict.direction, 'WAIT');
    assert.match(conflict.rejectionReason ?? '', /Conflicting/i);
  });
});

describe('OTC Quant — Pair Performance & Walk-Forward Backtester', () => {
  it('tracks pair-wise & strategy-wise outcomes accurately and gates backtest at >= 200 setups', () => {
    let rec = createEmptyPairPerformance('EURUSD_otc');
    rec = recordPairStrategyOutcome(rec, 'EMA_TREND_PULLBACK', 'UP', 'WIN', 'TRENDING', 80);
    rec = recordPairStrategyOutcome(rec, 'EMA_TREND_PULLBACK', 'DOWN', 'LOSS', 'TRENDING', 80);
    assert.equal(rec.overall.total, 2);
    assert.equal(rec.overall.accuracyPct, 50);
    assert.equal(rec.byStrategy.EMA_TREND_PULLBACK.payoutAdjustedPnl, -0.2);

    const shortBars = makeSeries(120, (i, prev) => ({
      open: prev,
      high: prev + 0.0005,
      low: prev - 0.0003,
      close: prev + (i % 2 === 0 ? 0.0003 : -0.0002),
    }));
    const ins = runOtcWalkForwardBacktest('EURUSD_otc', shortBars);
    assert.equal(ins.status, 'INSUFFICIENT_DATA');
    assert.equal(ins.requiredMinSetups, MIN_BACKTEST_SETUPS);

    const fullBars = makeSeries(260, (i, prev) => ({
      open: prev,
      high: prev + 0.0006,
      low: prev - 0.0004,
      close: prev + Math.sin(i / 4) * 0.00035,
    }));
    const done = runOtcWalkForwardBacktest('EURUSD_otc', fullBars);
    assert.equal(done.status, 'COMPLETED');
    assert.ok(done.totalEligibleSetups >= MIN_BACKTEST_SETUPS);
    assert.ok(done.splitTimeSec !== null);
  });
});

describe('Real Wall-Clock 10-Minute Block & 5-Second Pre-Entry Scheduler', () => {
  it('aligns blocks to real clock :00/:10/:20 and detects exact :53–:58 5s pre-entry window', () => {
    // 12:14:55 UTC
    const tsMs = Date.UTC(2026, 11, 19, 12, 14, 55);
    const win = computeWallClockTenMinWindow(tsMs);
    assert.equal(win.blockStartMs, Date.UTC(2026, 11, 19, 12, 10, 0));
    assert.equal(win.blockEndMs, Date.UTC(2026, 11, 19, 12, 20, 0));
    assert.equal(win.isFiveSecPreEntry, true);
    assert.equal(win.inGuaranteeMinute, false);
    assert.equal(win.targetEntryTimeSec, Date.UTC(2026, 11, 19, 12, 15, 0) / 1000);

    // 12:19:55 UTC -> minute 9 guarantee zone + 5s pre-entry
    const min9 = computeWallClockTenMinWindow(Date.UTC(2026, 11, 19, 12, 19, 55));
    assert.equal(min9.inGuaranteeMinute, true);
    assert.equal(min9.isFiveSecPreEntry, true);

    // Custom sessionStartMs resets bar to 0 while keeping exact :53–:58 5s pre-entry
    const restartStart = Date.UTC(2026, 11, 19, 12, 14, 10);
    const restarted = computeWallClockTenMinWindow(restartStart, restartStart);
    assert.equal(restarted.elapsedMs, 0);
    assert.equal(restarted.remainingMs, 10 * 60 * 1000);
    assert.equal(restarted.inGuaranteeMinute, false);

    const restartedPreEntry = computeWallClockTenMinWindow(
      Date.UTC(2026, 11, 19, 12, 14, 55),
      restartStart
    );
    assert.equal(restartedPreEntry.elapsedMs, 45_000);
    assert.equal(restartedPreEntry.isFiveSecPreEntry, true);
  });

  it('waits outside 5s pre-entry and while a signal is PENDING, fires auto_ai on strong setup, and publishes funnel #1 in phase 3', () => {
    const strong = makeCandidate({ rawConfidence: 82, validForSignal: true });
    const weak = makeCandidate({ symbol: 'GBPJPY_otc', marketName: 'GBP/JPY OTC', rawConfidence: 55, validForSignal: false, direction: 'WAIT' });

    // Outside :53–:58 -> WAIT even with strong signal
    const outside = evaluateWallClockScheduler({
      nowMs: Date.UTC(2026, 11, 19, 12, 12, 30),
      selectedSymbols: ['EURUSD_otc'],
      candidates: [strong],
      signalsInCurrentBlock: 0,
      hasActivePendingSignal: false,
      existingSignalKeys: new Set(),
      signalMode: 'auto_ai',
    });
    assert.equal(outside.action, 'WAIT');

    // Inside :53–:58 while PENDING -> WAIT
    const busy = evaluateWallClockScheduler({
      nowMs: Date.UTC(2026, 11, 19, 12, 12, 55),
      selectedSymbols: ['EURUSD_otc'],
      candidates: [strong],
      signalsInCurrentBlock: 0,
      hasActivePendingSignal: true,
      existingSignalKeys: new Set(),
      signalMode: 'auto_ai',
    });
    assert.equal(busy.action, 'WAIT');

    // Strong setup in Auto AI mode -> PUBLISH_AUTO_AI
    const multiEarly = evaluateWallClockScheduler({
      nowMs: Date.UTC(2026, 11, 19, 12, 16, 55),
      selectedSymbols: ['EURUSD_otc'],
      candidates: [strong],
      signalsInCurrentBlock: 2,
      hasActivePendingSignal: false,
      existingSignalKeys: new Set(),
      signalMode: 'auto_ai',
    });
    assert.equal(multiEarly.action, 'PUBLISH_AUTO_AI');
    assert.equal(multiEarly.candidate?.symbol, 'EURUSD_otc');

    // Minute 9 in 10m_funnel guarantees #1 surviving market -> PUBLISH_FUNNEL_10M
    const guarantee = evaluateWallClockScheduler({
      nowMs: Date.UTC(2026, 11, 19, 12, 19, 55),
      selectedSymbols: ['GBPJPY_otc'],
      candidates: [weak],
      signalsInCurrentBlock: 0,
      hasActivePendingSignal: false,
      existingSignalKeys: new Set(),
      signalMode: '10m_funnel',
    });
    assert.equal(guarantee.action, 'PUBLISH_FUNNEL_10M');
    assert.equal(guarantee.candidate?.symbol, 'GBPJPY_otc');

    // Auto AI skips weak WAIT setups even in minute 9 -> WAIT
    const noWeakAuto = evaluateWallClockScheduler({
      nowMs: Date.UTC(2026, 11, 19, 12, 19, 55),
      selectedSymbols: ['GBPJPY_otc'],
      candidates: [weak],
      signalsInCurrentBlock: 1,
      hasActivePendingSignal: false,
      existingSignalKeys: new Set(),
      signalMode: 'auto_ai',
    });
    assert.equal(noWeakAuto.action, 'WAIT');
  });
});
