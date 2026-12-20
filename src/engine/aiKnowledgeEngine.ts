import { DHAKA_OFFSET_MS } from './timingAndSettlement.ts';
import {
  classifyVerificationTier,
  type BlueprintVerificationTier,
} from './otcBlueprintEngine.ts';
import type { SavedOtcSignal } from '../services/firebaseClient.ts';
import type { OtcSnrZone, OtcVolatilityRegime } from './otcCandlePatterns.ts';

export interface KnowledgeStatBucket {
  wins: number;
  losses: number;
  draws: number;
  winRate: number;
  lastUpdatedAtMs: number;
}

export interface LossLessonEntry {
  id: string;
  symbol: string;
  marketName: string;
  setupType: string;
  snrZone: string;
  trendContext: string;
  reasonCode: string;
  diagnosis: string;
  correctiveAction: string;
  timestampMs: number;
}

export interface SymbolKnowledgeProfile {
  symbol: string;
  marketName: string;
  wins: number;
  losses: number;
  winRate: number;
  bestSetup: string | null;
  avoidSetups: string[];
  weakHoursUtc6: number[];
  bestZone: string | null;
  lastUpdatedAtMs: number;
}

export interface PersistentAiKnowledgeState {
  version: number;
  updatedAtMs: number;
  totalVerified: number;
  wins: number;
  losses: number;
  winRate: number;
  setupStats: Record<string, KnowledgeStatBucket>;
  zoneTrendStats: Record<string, KnowledgeStatBucket>;
  symbolProfiles: Record<string, SymbolKnowledgeProfile>;
  recentLossLessons: LossLessonEntry[];
  learnedRules: string[];
  latestPlanNote: string;
}

export function createInitialAiKnowledgeState(): PersistentAiKnowledgeState {
  return {
    version: 1,
    updatedAtMs: Date.now(),
    totalVerified: 0,
    wins: 0,
    losses: 0,
    winRate: 0,
    setupStats: {},
    zoneTrendStats: {},
    symbolProfiles: {},
    recentLossLessons: [],
    learnedRules: [
      'Avoid Strict Doji & Small-Body Hammer/Pin-Bar inside 4-candle pattern windows.',
      'Prioritize MTF trendline alignment + S/R zone confirmation.',
    ],
    latestPlanNote: 'Observing live entries to build adaptive Firestore win-rate optimization.',
  };
}

function updateBucket(
  prev: KnowledgeStatBucket | undefined,
  outcome: 'WIN' | 'LOSS' | 'DRAW',
  nowMs: number
): KnowledgeStatBucket {
  const base = prev ?? { wins: 0, losses: 0, draws: 0, winRate: 0, lastUpdatedAtMs: nowMs };
  const wins = base.wins + (outcome === 'WIN' ? 1 : 0);
  const losses = base.losses + (outcome === 'LOSS' ? 1 : 0);
  const draws = base.draws + (outcome === 'DRAW' ? 1 : 0);
  const total = wins + losses;
  return {
    wins,
    losses,
    draws,
    winRate: total > 0 ? Math.round((wins / total) * 100) : 0,
    lastUpdatedAtMs: nowMs,
  };
}

function diagnoseLossCause(signal: SavedOtcSignal): {
  reasonCode: string;
  diagnosis: string;
  correctiveAction: string;
} {
  const trend = (signal.trendContext ?? signal.trendLabel ?? 'RANGING').toUpperCase();
  const snr = (signal.snrZone ?? 'MID_RANGE').toUpperCase();
  const setup = signal.setupType ?? 'SETUP';
  const vol = (signal.volatilityRegime ?? 'HEALTHY').toUpperCase();

  const counterTrend =
    (signal.direction === 'CALL' && trend.includes('BEARISH')) ||
    (signal.direction === 'PUT' && trend.includes('BULLISH'));

  if (counterTrend && snr === 'MID_RANGE') {
    return {
      reasonCode: 'COUNTER_TREND_MIDRANGE',
      diagnosis: `${signal.marketName} ${signal.direction} entered against ${trend} inside MID_RANGE.`,
      correctiveAction: `Avoid ${setup} counter-trend entries unless anchored at outer S/R zone.`,
    };
  }
  if (snr === 'MID_RANGE') {
    return {
      reasonCode: 'MID_RANGE_CHOP',
      diagnosis: `${signal.marketName} (${setup}) failed in dead MID_RANGE between S/R levels.`,
      correctiveAction: 'Require Support/Resistance or Demand/Supply zone confluence before entry.',
    };
  }
  if (vol === 'HIGH') {
    return {
      reasonCode: 'VOLATILE_SPIKE_TRAP',
      diagnosis: `${signal.marketName} experienced elevated volatility snap-back against ${signal.direction}.`,
      correctiveAction: `Tighten volatility cap and boost confirmation requirement on ${signal.marketName}.`,
    };
  }
  if (snr === 'AT_SUPPORT' || snr === 'AT_RESISTANCE') {
    return {
      reasonCode: 'SNR_BREAKTHROUGH',
      diagnosis: `${signal.marketName} level at ${snr} failed to hold (${setup}).`,
      correctiveAction: `Wait for stronger candle close confirmation at ${snr} on ${signal.marketName}.`,
    };
  }
  return {
    reasonCode: 'SETUP_UNDERPERFORMED',
    diagnosis: `${signal.marketName} ${signal.direction} via ${setup} missed direction in ${trend}.`,
    correctiveAction: `Lower weight for ${setup} in ${snr} + ${trend} until win rate recovers.`,
  };
}

/**
 * Updates persistent AI Knowledge from a newly settled signal.
 * Diagnoses every loss, records corrective rules, reinforces winning zones & setups,
 * and saves cleanly to Firestore (survives app closes and candle cache resets).
 */
export function learnFromSettledSignal(
  currentState: PersistentAiKnowledgeState,
  signal: SavedOtcSignal
): PersistentAiKnowledgeState {
  if (signal.finalOutcome === 'PENDING') return currentState;

  // Prevent double-counting the same signal id
  const alreadyRecorded = currentState.recentLossLessons.some((l) => l.id === signal.id);
  if (alreadyRecorded) return currentState;

  const nowMs = signal.settledAtMs ?? Date.now();
  const outcomeKind: 'WIN' | 'LOSS' | 'DRAW' =
    signal.finalOutcome === 'DIRECT_WIN' || signal.finalOutcome === 'MTG_WIN'
      ? 'WIN'
      : signal.finalOutcome === 'LOSS'
      ? 'LOSS'
      : 'DRAW';

  const setupType = signal.setupType ?? signal.mode ?? 'PATTERN_CONFLUENCE';
  const snrZone = signal.snrZone ?? 'MID_RANGE';
  const trendContext = signal.trendContext ?? 'RANGING';
  const zoneTrendKey = `${snrZone}::${trendContext}`;
  const hourUtc6 = new Date(signal.entryTimeSec * 1000 + DHAKA_OFFSET_MS).getUTCHours();

  const nextSetupStats = {
    ...currentState.setupStats,
    [setupType]: updateBucket(currentState.setupStats[setupType], outcomeKind, nowMs),
  };

  const nextZoneTrendStats = {
    ...currentState.zoneTrendStats,
    [zoneTrendKey]: updateBucket(currentState.zoneTrendStats[zoneTrendKey], outcomeKind, nowMs),
  };

  const prevSym = currentState.symbolProfiles[signal.symbol] ?? {
    symbol: signal.symbol,
    marketName: signal.marketName,
    wins: 0,
    losses: 0,
    winRate: 0,
    bestSetup: null,
    avoidSetups: [],
    weakHoursUtc6: [],
    bestZone: null,
    lastUpdatedAtMs: nowMs,
  };

  const symWins = prevSym.wins + (outcomeKind === 'WIN' ? 1 : 0);
  const symLosses = prevSym.losses + (outcomeKind === 'LOSS' ? 1 : 0);
  const symResolved = symWins + symLosses;
  const symWinRate = symResolved > 0 ? Math.round((symWins / symResolved) * 100) : 0;

  let nextBestSetup = prevSym.bestSetup;
  const nextAvoidSetups = new Set(prevSym.avoidSetups);
  const nextWeakHours = new Set(prevSym.weakHoursUtc6);
  let nextBestZone = prevSym.bestZone;
  const nextLossLessons = [...currentState.recentLossLessons];
  let latestPlanNote = currentState.latestPlanNote;

  if (outcomeKind === 'WIN') {
    nextBestSetup = setupType;
    nextBestZone = snrZone;
    nextAvoidSetups.delete(setupType);
    latestPlanNote = `Win reinforced on ${signal.marketName}: ${setupType} @ ${snrZone.replace(/_/g, ' ')} (${trendContext}).`;
  } else if (outcomeKind === 'LOSS') {
    const diag = diagnoseLossCause(signal);
    const setupStat = nextSetupStats[setupType];
    if (setupStat.losses >= 2 && setupStat.winRate < 45) {
      nextAvoidSetups.add(setupType);
    }
    if (symResolved >= 3 && symWinRate < 45 && !nextWeakHours.has(hourUtc6)) {
      nextWeakHours.add(hourUtc6);
    }
    nextLossLessons.unshift({
      id: signal.id,
      symbol: signal.symbol,
      marketName: signal.marketName,
      setupType,
      snrZone,
      trendContext,
      reasonCode: diag.reasonCode,
      diagnosis: diag.diagnosis,
      correctiveAction: diag.correctiveAction,
      timestampMs: nowMs,
    });
    latestPlanNote = `Loss diagnosed (${diag.reasonCode}): ${diag.correctiveAction}`;
  }

  const nextSymbolProfiles: Record<string, SymbolKnowledgeProfile> = {
    ...currentState.symbolProfiles,
    [signal.symbol]: {
      ...prevSym,
      wins: symWins,
      losses: symLosses,
      winRate: symWinRate,
      bestSetup: nextBestSetup,
      avoidSetups: [...nextAvoidSetups].slice(0, 8),
      weakHoursUtc6: [...nextWeakHours].slice(0, 8),
      bestZone: nextBestZone,
      lastUpdatedAtMs: nowMs,
    },
  };

  const totalWins = currentState.wins + (outcomeKind === 'WIN' ? 1 : 0);
  const totalLosses = currentState.losses + (outcomeKind === 'LOSS' ? 1 : 0);
  const totalVerified = currentState.totalVerified + (outcomeKind === 'DRAW' ? 0 : 1);
  const overallWinRate = totalVerified > 0 ? Math.round((totalWins / totalVerified) * 100) : 0;

  // Build concise human-readable learned rules for UI & planner transparency
  const dynamicRules: string[] = [];
  for (const [k, b] of Object.entries(nextZoneTrendStats)) {
    const tot = b.wins + b.losses;
    if (tot >= 2 && b.winRate >= 66) {
      dynamicRules.push(`High-Edge Zone: ${k.replace('::', ' in ')} (${b.winRate}% win)`);
    } else if (tot >= 2 && b.winRate <= 35) {
      dynamicRules.push(`Avoid Zone: ${k.replace('::', ' in ')} (${b.winRate}% win)`);
    }
  }
  for (const [setup, b] of Object.entries(nextSetupStats)) {
    const tot = b.wins + b.losses;
    if (tot >= 2 && b.winRate <= 35) {
      dynamicRules.push(`Caution on setup ${setup} (${b.winRate}% win rate)`);
    }
  }
  if (dynamicRules.length === 0) {
    dynamicRules.push(...currentState.learnedRules);
  }

  return {
    version: 1,
    updatedAtMs: nowMs,
    totalVerified,
    wins: totalWins,
    losses: totalLosses,
    winRate: overallWinRate,
    setupStats: nextSetupStats,
    zoneTrendStats: nextZoneTrendStats,
    symbolProfiles: nextSymbolProfiles,
    recentLossLessons: nextLossLessons.slice(0, 30),
    learnedRules: dynamicRules.slice(0, 8),
    latestPlanNote,
  };
}

export interface KnowledgePlanEvaluation {
  scoreDelta: number;
  avoid: boolean;
  avoidReason: string | null;
  planSummary: string;
  knowledgeTag: string;
  verificationTier: BlueprintVerificationTier;
  breakEvenWinRatePct: number;
  wilsonLowerPct: number;
  expectedValuePerUnit: number | null;
}

/**
 * Consults persistent AI Knowledge before issuing any signal to avoid repeated losing traps
 * and prioritize high-win-rate setups, S/R zones, and trends.
 * Uses payout-aware break-even probability (1 / (1 + r)) and Wilson 95% CI so small samples (<30)
 * are never treated as statistically verified.
 */
export function evaluateAiKnowledgePlan(
  state: PersistentAiKnowledgeState | null | undefined,
  input: {
    symbol: string;
    setupType: string;
    snrZone: OtcSnrZone | string;
    trendContext: string;
    volatilityRegime?: OtcVolatilityRegime | string;
    entryTimeSec?: number;
    payoutPct?: number;
  }
): KnowledgePlanEvaluation {
  const payoutPct = typeof input.payoutPct === 'number' && input.payoutPct > 0 ? input.payoutPct : 80;
  if (!state || state.totalVerified === 0) {
    const base = classifyVerificationTier({ wins: 0, losses: 0, payoutPct });
    return {
      scoreDelta: 0,
      avoid: false,
      avoidReason: null,
      planSummary: `${input.setupType} · ${String(input.snrZone).replace(/_/g, ' ')} (${input.trendContext})`,
      knowledgeTag: 'Learning Baseline',
      verificationTier: base.tier,
      breakEvenWinRatePct: Number((base.breakEven01 * 100).toFixed(1)),
      wilsonLowerPct: 0,
      expectedValuePerUnit: null,
    };
  }

  let scoreDelta = 0;
  let avoid = false;
  let avoidReason: string | null = null;
  const symProf = state.symbolProfiles[input.symbol];
  const zoneKey = `${input.snrZone}::${input.trendContext}`;
  const ztStat = state.zoneTrendStats[zoneKey];
  const setupStat = state.setupStats[input.setupType];

  if (symProf && symProf.avoidSetups.includes(input.setupType)) {
    avoid = true;
    avoidReason = `AI Knowledge avoiding ${input.setupType} on ${symProf.marketName} due to prior losses`;
    scoreDelta -= 14;
  }

  if (ztStat && ztStat.wins + ztStat.losses >= 3) {
    if (ztStat.winRate >= 68) {
      scoreDelta += 6;
    } else if (ztStat.winRate <= 34) {
      avoid = true;
      avoidReason = avoidReason ?? `AI Knowledge flagged ${zoneKey.replace('::', ' in ')} (${ztStat.winRate}% WR)`;
      scoreDelta -= 12;
    }
  }

  if (setupStat && setupStat.wins + setupStat.losses >= 3) {
    if (setupStat.winRate >= 68) scoreDelta += 5;
    else if (setupStat.winRate <= 34) scoreDelta -= 8;
  }

  if (symProf && symProf.wins + symProf.losses >= 3) {
    if (symProf.winRate >= 70) scoreDelta += 4;
    else if (symProf.winRate < 40) scoreDelta -= 6;
  }

  if (input.entryTimeSec && symProf?.weakHoursUtc6.length) {
    const h = new Date(input.entryTimeSec * 1000 + DHAKA_OFFSET_MS).getUTCHours();
    if (symProf.weakHoursUtc6.includes(h)) {
      scoreDelta -= 4;
    }
  }

  const bestZoneLabel = symProf?.bestZone ? symProf.bestZone.replace(/_/g, ' ') : String(input.snrZone).replace(/_/g, ' ');
  const planSummary = avoid
    ? avoidReason!
    : `AI Plan: ${input.setupType} · Best Zone: ${bestZoneLabel} (${input.trendContext})`;

  const knowledgeTag = avoid
    ? 'AI Avoided'
    : scoreDelta >= 4
    ? `AI Boost +${scoreDelta}`
    : `${state.winRate}% Global (${state.totalVerified})`;

  const statWins = setupStat?.wins ?? symProf?.wins ?? 0;
  const statLosses = setupStat?.losses ?? symProf?.losses ?? 0;
  const statsCheck = classifyVerificationTier({
    wins: statWins,
    losses: statLosses,
    payoutPct,
    hasOosValidation: statWins + statLosses >= 100,
  });

  if (statsCheck.tier === 'LOW_RELIABILITY') {
    avoid = true;
    avoidReason =
      avoidReason ??
      `Statistically below break-even (${(statsCheck.breakEven01 * 100).toFixed(1)}% needed at ${payoutPct}% payout)`;
    scoreDelta -= 10;
  }

  return {
    scoreDelta,
    avoid,
    avoidReason,
    planSummary,
    knowledgeTag,
    verificationTier: statsCheck.tier,
    breakEvenWinRatePct: Number((statsCheck.breakEven01 * 100).toFixed(1)),
    wilsonLowerPct: Number((statsCheck.wilsonLower * 100).toFixed(1)),
    expectedValuePerUnit: statsCheck.ev,
  };
}
