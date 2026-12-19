import { STRATEGY_META } from './strategies.ts';
import { DHAKA_OFFSET_MS } from './timingAndSettlement.ts';
import {
  STRATEGY_IDS,
  type AiKnowledgeSummary,
  type MarketMemory,
  type SignalRecord,
  type StrategyId,
  type StrategyStats,
} from './types.ts';

export const MIN_OBSERVATIONS_FOR_WEIGHT_ADJUSTMENT = 30;

export function createInitialStrategyStats(): Record<string, StrategyStats> {
  const out: Record<string, StrategyStats> = {};
  for (const id of STRATEGY_IDS) {
    out[id] = {
      id,
      name: STRATEGY_META[id].name,
      weight: 1.0,
      observations: 0,
      directWins: 0,
      directLosses: 0,
      mtgWins: 0,
      mtgLosses: 0,
      winRate: 0,
      lastAdjustedAt: null,
      adjustmentNote: null,
    };
  }
  return out;
}

export function createEmptyMarketMemory(symbol: string, marketName: string): MarketMemory {
  return {
    symbol,
    marketName,
    marketState: 'Observing Baseline',
    bestHistoricalSetup: 'Insufficient Verified Data',
    observedCycles: 0,
    verifiedCycles: 0,
    directWins: 0,
    directLosses: 0,
    mtgWins: 0,
    mtgLosses: 0,
    draws: 0,
    netPnlUnits: 0,
    bestTimeHoursUtc6: [],
    recentPatterns: [],
    recentDiagnoses: [],
    lastUpdatedAt: null,
  };
}

export interface LearningUpdateResult {
  marketMemories: Record<string, MarketMemory>;
  strategyStats: Record<string, StrategyStats>;
  latestProfitDiscovery: string;
  latestLossDiagnosis: string;
  latestAdaptiveAdjustment: string;
}

/**
 * Updates per-symbol memory and per-strategy stats from a newly verified SignalRecord.
 * Uses statistical smoothing and requires >= 30 verified observations globally before
 * making significant strategy weight adjustments (bounded [0.60, 1.40]).
 */
export function applyVerifiedSignalToKnowledge(
  signal: SignalRecord,
  currentMemories: Record<string, MarketMemory>,
  currentStats: Record<string, StrategyStats>,
  totalVerifiedCountBefore: number,
  prevNotes: {
    latestProfitDiscovery: string;
    latestLossDiagnosis: string;
    latestAdaptiveAdjustment: string;
  },
  aiNotes?: {
    diagnosis?: string | null;
    winningPattern?: string | null;
  }
): LearningUpdateResult {
  const marketMemories = { ...currentMemories };
  const strategyStats = { ...currentStats };

  const existingMem =
    marketMemories[signal.symbol] ?? createEmptyMarketMemory(signal.symbol, signal.marketName);

  const isWin = signal.finalOutcome === 'DIRECT_WIN' || signal.finalOutcome === 'MTG_WIN';
  const isLoss = signal.finalOutcome === 'LOSS';
  const isVerifiedDecisive = isWin || isLoss;

  const hourUtc6 = new Date(signal.entryTime * 1000 + DHAKA_OFFSET_MS).getUTCHours();
  const updatedHours = [...existingMem.bestTimeHoursUtc6];
  if (isWin && !updatedHours.includes(hourUtc6)) {
    updatedHours.push(hourUtc6);
  }

  const winningCombo = signal.strategies.slice(0, 3).join(' + ') || 'Price Action Setup';
  const updatedPatterns = [...existingMem.recentPatterns];
  const updatedDiagnoses = [...existingMem.recentDiagnoses];

  let latestProfitDiscovery = prevNotes.latestProfitDiscovery;
  let latestLossDiagnosis = prevNotes.latestLossDiagnosis;
  let latestAdaptiveAdjustment = prevNotes.latestAdaptiveAdjustment;

  const setupTag = signal.setupType && signal.setupType !== 'NEUTRAL' ? `${signal.setupType} · ` : '';
  const patternTag = signal.candlePatternName ? `${signal.candlePatternName} · ` : '';

  if (isWin) {
    const note =
      aiNotes?.winningPattern ??
      `${signal.marketName} ${signal.direction} (${setupTag}${patternTag}${
        signal.finalOutcome === 'DIRECT_WIN' ? 'Direct' : 'MTG'
      }) via ${winningCombo} in ${signal.trendContext}`;
    updatedPatterns.unshift(note);
    latestProfitDiscovery = note;
  } else if (isLoss) {
    const diag =
      aiNotes?.diagnosis ??
      `${signal.marketName} ${signal.direction} (${setupTag}${patternTag}failed: ${signal.candleStructure}, RSI ${signal.indicatorSummary.rsi9.toFixed(1)}, ${signal.trendContext})`;
    updatedDiagnoses.unshift(diag);
    latestLossDiagnosis = diag;
  }

  const verifiedCycles = existingMem.verifiedCycles + (isVerifiedDecisive ? 1 : 0);
  const directWins = existingMem.directWins + (signal.directOutcome === 'WIN' ? 1 : 0);
  const directLosses = existingMem.directLosses + (signal.directOutcome === 'LOSS' ? 1 : 0);
  const mtgWins = existingMem.mtgWins + (signal.mtgOutcome === 'WIN' ? 1 : 0);
  const mtgLosses = existingMem.mtgLosses + (signal.mtgOutcome === 'LOSS' ? 1 : 0);
  const draws = existingMem.draws + (signal.finalOutcome === 'DRAW' ? 1 : 0);
  const netPnlUnits = Number((existingMem.netPnlUnits + signal.simulatedPnlUnits).toFixed(2));

  const marketWinRate =
    verifiedCycles > 0 ? ((directWins + mtgWins) / verifiedCycles) * 100 : 0;

  let marketState = 'Observing Baseline';
  if (verifiedCycles >= 3) {
    if (marketWinRate >= 65) marketState = 'High-Clarity Trend/Structure';
    else if (marketWinRate >= 50) marketState = 'Moderate / Selective';
    else marketState = 'Choppy / Elevated Caution';
  }

  marketMemories[signal.symbol] = {
    ...existingMem,
    marketState,
    bestHistoricalSetup:
      updatedPatterns.length > 0 ? winningCombo : existingMem.bestHistoricalSetup,
    observedCycles: existingMem.observedCycles + 1,
    verifiedCycles,
    directWins,
    directLosses,
    mtgWins,
    mtgLosses,
    draws,
    netPnlUnits,
    bestTimeHoursUtc6: updatedHours.slice(0, 6),
    recentPatterns: updatedPatterns.slice(0, 8),
    recentDiagnoses: updatedDiagnoses.slice(0, 8),
    lastUpdatedAt: Date.now(),
  };

  // Update per-strategy stats for each strategy named in the signal
  const totalVerifiedAfter = totalVerifiedCountBefore + (isVerifiedDecisive ? 1 : 0);
  const nameToId = new Map<string, StrategyId>(
    STRATEGY_IDS.map((id) => [STRATEGY_META[id].name.toLowerCase(), id])
  );

  for (const stratName of signal.strategies) {
    const id = nameToId.get(stratName.toLowerCase());
    if (!id) continue;
    const prevStat = strategyStats[id] ?? {
      id,
      name: STRATEGY_META[id].name,
      weight: 1.0,
      observations: 0,
      directWins: 0,
      directLosses: 0,
      mtgWins: 0,
      mtgLosses: 0,
      winRate: 0,
      lastAdjustedAt: null,
      adjustmentNote: null,
    };

    const obs = prevStat.observations + (isVerifiedDecisive ? 1 : 0);
    const dw = prevStat.directWins + (signal.directOutcome === 'WIN' ? 1 : 0);
    const dl = prevStat.directLosses + (signal.directOutcome === 'LOSS' ? 1 : 0);
    const mw = prevStat.mtgWins + (signal.mtgOutcome === 'WIN' ? 1 : 0);
    const ml = prevStat.mtgLosses + (signal.mtgOutcome === 'LOSS' ? 1 : 0);
    const totalWins = dw + mw;
    const winRate = obs > 0 ? Number(((totalWins / obs) * 100).toFixed(1)) : 0;

    let newWeight = prevStat.weight;
    let adjustmentNote = prevStat.adjustmentNote;
    let lastAdjustedAt = prevStat.lastAdjustedAt;

    // Only apply adaptive statistical weight adjustments once >= 30 global verified observations exist
    if (totalVerifiedAfter >= MIN_OBSERVATIONS_FOR_WEIGHT_ADJUSTMENT && obs >= 5) {
      // Laplace-smoothed win rate (prior of 6 observations at 50%)
      const smoothedRate = (totalWins + 3) / (obs + 6);
      const targetWeight = Math.max(0.6, Math.min(1.4, 1.0 + (smoothedRate - 0.5) * 1.2));
      // Exponential smoothing so weights never jump wildly
      newWeight = Number((prevStat.weight * 0.75 + targetWeight * 0.25).toFixed(3));
      if (Math.abs(newWeight - prevStat.weight) >= 0.01) {
        lastAdjustedAt = Date.now();
        adjustmentNote =
          newWeight > prevStat.weight
            ? `Promoted ${prevStat.name} weight to ${newWeight} (${winRate}% smoothed win rate across ${obs} obs)`
            : `Reduced ${prevStat.name} weight to ${newWeight} (${winRate}% smoothed win rate across ${obs} obs)`;
        latestAdaptiveAdjustment = adjustmentNote;
      }
    }

    strategyStats[id] = {
      ...prevStat,
      observations: obs,
      directWins: dw,
      directLosses: dl,
      mtgWins: mw,
      mtgLosses: ml,
      winRate,
      weight: newWeight,
      lastAdjustedAt,
      adjustmentNote,
    };
  }

  return {
    marketMemories,
    strategyStats,
    latestProfitDiscovery,
    latestLossDiagnosis,
    latestAdaptiveAdjustment,
  };
}

export function buildKnowledgeSummary(
  history: SignalRecord[],
  marketMemories: Record<string, MarketMemory>,
  strategyStats: Record<string, StrategyStats>,
  notes: {
    latestProfitDiscovery: string;
    latestLossDiagnosis: string;
    latestAdaptiveAdjustment: string;
  }
): AiKnowledgeSummary {
  const verifiedSignals = history.filter(
    (s) => s.finalOutcome === 'DIRECT_WIN' || s.finalOutcome === 'MTG_WIN' || s.finalOutcome === 'LOSS'
  );
  const verifiedResults = verifiedSignals.length;
  const directWins = verifiedSignals.filter((s) => s.directOutcome === 'WIN').length;
  const directDecisive = verifiedSignals.filter(
    (s) => s.directOutcome === 'WIN' || s.directOutcome === 'LOSS'
  ).length;
  const mtgWins = verifiedSignals.filter((s) => s.mtgOutcome === 'WIN').length;
  const mtgDecisive = verifiedSignals.filter(
    (s) => s.mtgOutcome === 'WIN' || s.mtgOutcome === 'LOSS'
  ).length;

  const directWinPct = directDecisive > 0 ? Number(((directWins / directDecisive) * 100).toFixed(1)) : 0;
  const mtgWinPct = mtgDecisive > 0 ? Number(((mtgWins / mtgDecisive) * 100).toFixed(1)) : 0;

  const observedMarkets = Object.values(marketMemories).filter((m) => m.observedCycles > 0);
  const sortedMarkets = observedMarkets
    .filter((m) => m.verifiedCycles > 0)
    .sort((a, b) => {
      const wrA = (a.directWins + a.mtgWins) / a.verifiedCycles;
      const wrB = (b.directWins + b.mtgWins) / b.verifiedCycles;
      if (wrB !== wrA) return wrB - wrA;
      return b.verifiedCycles - a.verifiedCycles;
    });

  const activeStrategies = Object.values(strategyStats)
    .filter((s) => s.observations > 0)
    .sort((a, b) => {
      if (b.winRate !== a.winRate) return b.winRate - a.winRate;
      return b.observations - a.observations;
    });

  const bestMarket = sortedMarkets[0]
    ? `${sortedMarkets[0].marketName} (${Math.round(
        ((sortedMarkets[0].directWins + sortedMarkets[0].mtgWins) / sortedMarkets[0].verifiedCycles) * 100
      )}%)`
    : 'Awaiting verified outcomes';

  const bestStrat = activeStrategies[0]
    ? `${activeStrategies[0].name} (${activeStrategies[0].winRate}%)`
    : 'Awaiting verified outcomes';

  const weakStrat =
    activeStrategies.length > 1
      ? `${activeStrategies[activeStrategies.length - 1].name} (${
          activeStrategies[activeStrategies.length - 1].winRate
        }%)`
      : 'None identified yet';

  // Knowledge score strictly calculated from verified sample maturity + win accuracy
  const maturityFactor = Math.min(1, verifiedResults / MIN_OBSERVATIONS_FOR_WEIGHT_ADJUSTMENT);
  const overallWinRate =
    verifiedResults > 0 ? ((directWins + mtgWins) / verifiedResults) * 100 : 0;
  const knowledgeScore =
    verifiedResults === 0
      ? 0
      : Math.round(maturityFactor * 45 + (overallWinRate / 100) * 55);

  const remaining = Math.max(0, MIN_OBSERVATIONS_FOR_WEIGHT_ADJUSTMENT - verifiedResults);
  const status =
    verifiedResults >= MIN_OBSERVATIONS_FOR_WEIGHT_ADJUSTMENT
      ? 'Adaptive Weights Active'
      : verifiedResults > 0
      ? `Collecting Baseline (${verifiedResults}/${MIN_OBSERVATIONS_FOR_WEIGHT_ADJUSTMENT})`
      : 'Baseline Ready (0 Verified)';

  return {
    knowledgeScore,
    status,
    totalMarketsObserved: observedMarkets.length,
    totalSignalsTracked: history.length,
    verifiedResults,
    directWinPct,
    mtgWinPct,
    bestPerformingMarket: bestMarket,
    bestPerformingStrategy: bestStrat,
    weakestStrategy: weakStrat,
    recentProfitDiscovery: notes.latestProfitDiscovery,
    recentLossDiagnosis: notes.latestLossDiagnosis,
    latestAdaptiveAdjustment: notes.latestAdaptiveAdjustment,
    observationsUntilNextWeightUpdate: remaining,
  };
}
