import { analyzeOtcCandles, type SimpleBar } from './candleAnalyzer.ts';
import { detectOtcMarketCondition } from './marketCondition.ts';
import { analyzeMultiTimeframe } from './multiTimeframe.ts';
import { runAllFiveOtcStrategies } from './strategies.ts';
import { validateOtcStrategies } from './validator.ts';
import type {
  OtcBacktestReport,
  OtcBacktestStrategyReport,
  OtcMarketCondition,
  OtcPairPerformanceRecord,
  OtcStrategyId,
  OtcStrategyPerfStats,
} from './types.ts';

export const MIN_BACKTEST_SETUPS = 200;

export const ALL_OTC_STRATEGY_IDS: OtcStrategyId[] = [
  'EMA_TREND_PULLBACK',
  'SR_REJECTION',
  'BREAKOUT_RETEST',
  'LIQUIDITY_SWEEP',
  'RANGE_REVERSAL',
];

const STRATEGY_NAMES: Record<OtcStrategyId, string> = {
  EMA_TREND_PULLBACK: 'EMA Trend Pullback',
  SR_REJECTION: 'S/R Rejection',
  BREAKOUT_RETEST: 'Breakout & Retest',
  LIQUIDITY_SWEEP: 'Liquidity Sweep',
  RANGE_REVERSAL: 'Range Reversal',
};

export function createEmptyStrategyPerf(): OtcStrategyPerfStats {
  return {
    total: 0,
    upSignals: 0,
    downSignals: 0,
    wins: 0,
    losses: 0,
    draws: 0,
    accuracyPct: 0,
    payoutAdjustedPnl: 0,
    consecutiveWins: 0,
    consecutiveLosses: 0,
    byCondition: {
      TRENDING: { wins: 0, losses: 0, draws: 0 },
      RANGING: { wins: 0, losses: 0, draws: 0 },
      VOLATILE: { wins: 0, losses: 0, draws: 0 },
      UNSTABLE: { wins: 0, losses: 0, draws: 0 },
    },
  };
}

export function createEmptyPairPerformance(symbol: string): OtcPairPerformanceRecord {
  const byStrategy = {} as Record<OtcStrategyId, OtcStrategyPerfStats>;
  for (const id of ALL_OTC_STRATEGY_IDS) {
    byStrategy[id] = createEmptyStrategyPerf();
  }
  return {
    symbol,
    marketType: 'OTC',
    updatedAtMs: Date.now(),
    overall: createEmptyStrategyPerf(),
    byStrategy,
  };
}

interface InternalTracker {
  curWinStreak: number;
  curLossStreak: number;
}

function applyOutcome(
  stats: OtcStrategyPerfStats,
  tracker: InternalTracker,
  direction: 'UP' | 'DOWN',
  outcome: 'WIN' | 'LOSS' | 'DRAW',
  condition: OtcMarketCondition,
  payoutRatio: number
): void {
  stats.total += 1;
  if (direction === 'UP') stats.upSignals += 1;
  else stats.downSignals += 1;

  if (outcome === 'WIN') {
    stats.wins += 1;
    stats.payoutAdjustedPnl = Number((stats.payoutAdjustedPnl + payoutRatio).toFixed(2));
    stats.byCondition[condition].wins += 1;
    tracker.curWinStreak += 1;
    tracker.curLossStreak = 0;
    if (tracker.curWinStreak > stats.consecutiveWins) stats.consecutiveWins = tracker.curWinStreak;
  } else if (outcome === 'LOSS') {
    stats.losses += 1;
    stats.payoutAdjustedPnl = Number((stats.payoutAdjustedPnl - 1).toFixed(2));
    stats.byCondition[condition].losses += 1;
    tracker.curLossStreak += 1;
    tracker.curWinStreak = 0;
    if (tracker.curLossStreak > stats.consecutiveLosses) stats.consecutiveLosses = tracker.curLossStreak;
  } else {
    stats.draws += 1;
    stats.byCondition[condition].draws += 1;
  }

  const resolved = stats.wins + stats.losses;
  stats.accuracyPct = resolved > 0 ? Number(((stats.wins / resolved) * 100).toFixed(1)) : 0;
}

export function recordPairStrategyOutcome(
  existing: OtcPairPerformanceRecord,
  strategyId: OtcStrategyId,
  direction: 'UP' | 'DOWN',
  outcome: 'WIN' | 'LOSS' | 'DRAW',
  condition: OtcMarketCondition,
  payoutPct = 82
): OtcPairPerformanceRecord {
  const payoutRatio = Math.max(0.1, payoutPct / 100);
  const next: OtcPairPerformanceRecord = {
    ...existing,
    updatedAtMs: Date.now(),
    overall: {
      ...existing.overall,
      byCondition: { ...existing.overall.byCondition },
    },
    byStrategy: { ...existing.byStrategy },
  };
  const sCopy: OtcStrategyPerfStats = {
    ...existing.byStrategy[strategyId],
    byCondition: { ...existing.byStrategy[strategyId].byCondition },
  };

  applyOutcome(next.overall, { curWinStreak: 0, curLossStreak: 0 }, direction, outcome, condition, payoutRatio);
  applyOutcome(sCopy, { curWinStreak: 0, curLossStreak: 0 }, direction, outcome, condition, payoutRatio);
  next.byStrategy[strategyId] = sCopy;
  return next;
}

/**
 * Zero-look-ahead chronological walk-forward OTC backtester.
 * Strictly splits past (training) and future (testing) data.
 * Never evaluates a bar using future candles; reports INSUFFICIENT_DATA below 200 eligible setups.
 */
export function runOtcWalkForwardBacktest(
  symbol: string,
  bars1m: SimpleBar[],
  options?: { payoutPct?: number; trainRatio?: number; minSetups?: number; minScore?: number }
): OtcBacktestReport {
  const payoutPct = options?.payoutPct ?? 82;
  const payoutRatio = Math.max(0.1, payoutPct / 100);
  const trainRatio = options?.trainRatio ?? 0.6;
  const minSetups = options?.minSetups ?? MIN_BACKTEST_SETUPS;
  const minScore = options?.minScore ?? 65;

  const warmup = 35;
  const sorted = [...bars1m].sort((a, b) => a.time - b.time);

  // Need warmup bars + at least 1 next bar to evaluate outcome cleanly
  const eligibleCount = Math.max(0, sorted.length - warmup - 1);

  const emptyStrategies = (): OtcBacktestStrategyReport[] =>
    ALL_OTC_STRATEGY_IDS.map((id) => ({
      strategyId: id,
      strategyName: STRATEGY_NAMES[id],
      status: 'INSUFFICIENT_DATA',
      trainSetups: 0,
      testSetups: 0,
      requiredMinSetups: minSetups,
      testStats: createEmptyStrategyPerf(),
    }));

  if (eligibleCount < minSetups) {
    return {
      symbol,
      marketType: 'OTC',
      status: 'INSUFFICIENT_DATA',
      totalEligibleSetups: eligibleCount,
      requiredMinSetups: minSetups,
      trainRatio,
      splitTimeSec: null,
      payoutAssumedPct: payoutPct,
      strategies: emptyStrategies(),
      overallTestStats: createEmptyStrategyPerf(),
      note: `Insufficient Data: ${eligibleCount}/${minSetups} historical 1M OTC bars available after warmup. More live history is required for honest walk-forward backtesting.`,
    };
  }

  const splitIdx = warmup + Math.floor(eligibleCount * trainRatio);
  const splitTimeSec = sorted[splitIdx]?.time ?? null;

  const trainCounts: Record<OtcStrategyId, number> = {
    EMA_TREND_PULLBACK: 0,
    SR_REJECTION: 0,
    BREAKOUT_RETEST: 0,
    LIQUIDITY_SWEEP: 0,
    RANGE_REVERSAL: 0,
  };
  const testCounts: Record<OtcStrategyId, number> = {
    EMA_TREND_PULLBACK: 0,
    SR_REJECTION: 0,
    BREAKOUT_RETEST: 0,
    LIQUIDITY_SWEEP: 0,
    RANGE_REVERSAL: 0,
  };
  const testStatsMap: Record<OtcStrategyId, OtcStrategyPerfStats> = {
    EMA_TREND_PULLBACK: createEmptyStrategyPerf(),
    SR_REJECTION: createEmptyStrategyPerf(),
    BREAKOUT_RETEST: createEmptyStrategyPerf(),
    LIQUIDITY_SWEEP: createEmptyStrategyPerf(),
    RANGE_REVERSAL: createEmptyStrategyPerf(),
  };
  const testTrackers: Record<OtcStrategyId, InternalTracker> = {
    EMA_TREND_PULLBACK: { curWinStreak: 0, curLossStreak: 0 },
    SR_REJECTION: { curWinStreak: 0, curLossStreak: 0 },
    BREAKOUT_RETEST: { curWinStreak: 0, curLossStreak: 0 },
    LIQUIDITY_SWEEP: { curWinStreak: 0, curLossStreak: 0 },
    RANGE_REVERSAL: { curWinStreak: 0, curLossStreak: 0 },
  };
  const overallTestStats = createEmptyStrategyPerf();
  const overallTracker: InternalTracker = { curWinStreak: 0, curLossStreak: 0 };

  // Step strictly forward using ONLY slice [0 .. i] (zero look-ahead)
  for (let i = warmup; i < sorted.length - 1; i += 1) {
    const windowStart = Math.max(0, i - 110);
    const pastWindow = sorted.slice(windowStart, i + 1);
    const nextBar = sorted[i + 1];
    const isTest = i >= splitIdx;

    const analyzed = analyzeOtcCandles(pastWindow);
    const mtf = analyzeMultiTimeframe(pastWindow);
    const dataQuality = {
      valid: true,
      totalCandles: pastWindow.length,
      missingCandleCount: 0,
      duplicateCount: 0,
      invalidTimestampCount: 0,
      invalidOhlcCount: 0,
      isStale: false,
      issues: [],
    };
    const cond = detectOtcMarketCondition(analyzed, dataQuality, mtf);
    const strategies = runAllFiveOtcStrategies(pastWindow, analyzed, mtf, cond);

    // Judge outcome purely on immediate nextBar close vs open
    const diff = nextBar.close - nextBar.open;
    const outcomeFor = (dir: 'UP' | 'DOWN'): 'WIN' | 'LOSS' | 'DRAW' => {
      if (Math.abs(diff) < 1e-9) return 'DRAW';
      return (dir === 'UP' && diff > 0) || (dir === 'DOWN' && diff < 0) ? 'WIN' : 'LOSS';
    };

    for (const st of strategies) {
      if (st.direction === 'WAIT' || st.qualityScore < minScore) continue;
      if (isTest) {
        testCounts[st.id] += 1;
        applyOutcome(
          testStatsMap[st.id],
          testTrackers[st.id],
          st.direction,
          outcomeFor(st.direction),
          cond.condition,
          payoutRatio
        );
      } else {
        trainCounts[st.id] += 1;
      }
    }

    if (isTest) {
      const decision = validateOtcStrategies({
        symbol,
        signalTimeMs: pastWindow[pastWindow.length - 1].time * 1000,
        candleTimeSec: pastWindow[pastWindow.length - 1].time,
        entryTimeSec: nextBar.time,
        dataQuality,
        mtf,
        marketCondition: cond,
        strategies,
        minScore,
      });
      if (decision.direction === 'UP' || decision.direction === 'DOWN') {
        applyOutcome(
          overallTestStats,
          overallTracker,
          decision.direction,
          outcomeFor(decision.direction),
          cond.condition,
          payoutRatio
        );
      }
    }
  }

  const strategyReports: OtcBacktestStrategyReport[] = ALL_OTC_STRATEGY_IDS.map((id) => ({
    strategyId: id,
    strategyName: STRATEGY_NAMES[id],
    status: 'COMPLETED',
    trainSetups: trainCounts[id],
    testSetups: testCounts[id],
    requiredMinSetups: minSetups,
    testStats: testStatsMap[id],
  }));

  return {
    symbol,
    marketType: 'OTC',
    status: 'COMPLETED',
    totalEligibleSetups: eligibleCount,
    requiredMinSetups: minSetups,
    trainRatio,
    splitTimeSec,
    payoutAssumedPct: payoutPct,
    strategies: strategyReports,
    overallTestStats,
    note: `Walk-forward out-of-sample test completed on ${eligibleCount} eligible OTC setups (${Math.round(
      trainRatio * 100
    )}% train / ${Math.round((1 - trainRatio) * 100)}% test, zero look-ahead).`,
  };
}
