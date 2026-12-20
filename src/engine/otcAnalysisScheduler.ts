import type { PyQuotexMarketItem, PyQuotexNormalizedCandle } from './pyquotex';
import type { SavedOtcSignal, SignalFrequencyMode } from '../services/firebaseClient';

export const TEN_MIN_WINDOW_MS = 10 * 60 * 1000;
export const FUNNEL_PHASE1_END_MS = 3 * 60 * 1000; // First 3 min: Scan all selected markets
export const FUNNEL_PHASE2_END_MS = 7 * 60 * 1000; // Next 4 min (3->7): Eliminate weak/volatile 1-by-1 down to 1 best
export const GUARANTEE_TRIGGER_MS = 9 * 60 * 1000; // Final minute of 10m cycle
export const EARLY_HIGH_ACCURACY_MIN_SCORE = 74;
export const MIN_PAYOUT_THRESHOLD = 77;
export const AUTO_RESELECT_MARKET_COUNT = 8;
export const MTG_STAKE_MULTIPLIER = 2.2;

export interface MarketScanCandidate {
  symbol: string;
  marketName: string;
  marketType: 'OTC' | 'REAL';
  direction: 'CALL' | 'PUT' | 'WAIT';
  rawConfidence: number;
  payout: number;
  validForSignal: boolean;
  structureTrend: 'BULLISH' | 'BEARISH' | 'RANGING';
  trendLabel: string;
  structureBreak: 'BOS_UP' | 'BOS_DOWN' | 'CHOCH_UP' | 'CHOCH_DOWN' | null;
  confirmations: string[];
  contradictions: string[];
  rejectionReason: string | null;
  price: number;
  latestOpen?: number | null;
  prevClose?: number | null;
  candleCount: number;
  lastCandleTimeSec: number;
  // Enhanced pattern + trap + AI Knowledge metadata
  setupType?: string;
  snrZone?: string;
  candlePattern?: string;
  trendContext?: string;
  volatilityRegime?: 'LOW' | 'HEALTHY' | 'HIGH';
  sequenceMatched?: boolean;
  blockedByTrap?: boolean;
  trapWarnings?: string[];
  knowledgeScoreDelta?: number;
  knowledgeAvoid?: boolean;
  knowledgeAvoidReason?: string | null;
  knowledgePlan?: string;
  // Quantitative Blueprint Intelligence (optional additive metadata)
  blueprintDirection?: 'CALL' | 'PUT' | 'NO_TRADE';
  blueprintScore?: number;
  blueprintConflictScore?: number;
  blueprintAlignedGroups?: number;
  blueprintHardVetoes?: string[];
  blueprintReasonCodes?: string[];
  blueprintVolState?: 'LOW' | 'NORMAL' | 'HIGH' | 'EXTREME';
  blueprintSrObstruction?: boolean;
  blueprintOverextended?: boolean;
  blueprintSmcSummary?: string;
  blueprintPatternNames?: string[];
  blueprintSummary?: string;
}

export interface RankedOtcCandidate extends MarketScanCandidate {
  resolvedDirection: 'CALL' | 'PUT';
  structureAligned: boolean;
  accuracyScore: number;
  stabilityScore: number;
  rank: number;
}

export function filterMarketsByMinPayout(
  selectedSymbols: string[],
  markets: PyQuotexMarketItem[],
  minPayout = MIN_PAYOUT_THRESHOLD
): {
  kept: string[];
  dropped: Array<{ symbol: string; name: string; payout: number | null; reason: string }>;
} {
  const bySymbol = new Map<string, PyQuotexMarketItem>(markets.map((m) => [m.symbol, m]));
  const kept: string[] = [];
  const dropped: Array<{ symbol: string; name: string; payout: number | null; reason: string }> = [];

  for (const sym of selectedSymbols) {
    const item = bySymbol.get(sym);
    // Keep if catalogue hasn't arrived yet so user selection isn't wiped prematurely during boot
    if (!item) {
      kept.push(sym);
      continue;
    }
    if (!item.isOpen) {
      dropped.push({ symbol: sym, name: item.name, payout: item.payout1m, reason: 'Market closed' });
      continue;
    }
    if (typeof item.payout1m === 'number' && item.payout1m < minPayout) {
      dropped.push({
        symbol: sym,
        name: item.name,
        payout: item.payout1m,
        reason: `Payout ${item.payout1m}% < ${minPayout}% minimum`,
      });
      continue;
    }
    kept.push(sym);
  }

  return { kept, dropped };
}

/**
 * Selects the first `count` open markets meeting the minimum payout threshold,
 * ordered by open status first and payout descending (matching the UI Top 8 order).
 */
export function pickTopEligibleMarkets(
  markets: PyQuotexMarketItem[],
  count = AUTO_RESELECT_MARKET_COUNT,
  minPayout = MIN_PAYOUT_THRESHOLD
): string[] {
  const limit = Math.max(1, Math.floor(count));
  return [...markets]
    .filter((m) => m.isOpen && (m.payout1m === null || m.payout1m >= minPayout))
    .sort((a, b) => (b.payout1m ?? 0) - (a.payout1m ?? 0))
    .slice(0, limit)
    .map((m) => m.symbol);
}

export function computeCandidateAccuracy(c: MarketScanCandidate): RankedOtcCandidate | null {
  if (!Number.isFinite(c.price) || c.price <= 0 || c.candleCount < 5) {
    return null;
  }

  const resolvedDirection: 'CALL' | 'PUT' =
    c.direction === 'CALL'
      ? 'CALL'
      : c.direction === 'PUT'
      ? 'PUT'
      : c.structureTrend === 'BULLISH'
      ? 'CALL'
      : c.structureTrend === 'BEARISH'
      ? 'PUT'
      : c.structureBreak === 'BOS_UP' || c.structureBreak === 'CHOCH_UP'
      ? 'CALL'
      : c.structureBreak === 'BOS_DOWN' || c.structureBreak === 'CHOCH_DOWN'
      ? 'PUT'
      : 'CALL';

  const structureAligned =
    (resolvedDirection === 'CALL' && c.structureTrend === 'BULLISH') ||
    (resolvedDirection === 'PUT' && c.structureTrend === 'BEARISH');
  const structureConflict =
    (resolvedDirection === 'CALL' && c.structureTrend === 'BEARISH') ||
    (resolvedDirection === 'PUT' && c.structureTrend === 'BULLISH');
  const breakAligned =
    (resolvedDirection === 'CALL' && (c.structureBreak === 'BOS_UP' || c.structureBreak === 'CHOCH_UP')) ||
    (resolvedDirection === 'PUT' && (c.structureBreak === 'BOS_DOWN' || c.structureBreak === 'CHOCH_DOWN'));

  let score = Math.max(0, Math.min(99, c.rawConfidence));
  if (c.candleCount < 20) score -= 5;
  if (c.direction === 'WAIT') score -= 14;
  if (c.validForSignal) score += 6;
  if (c.sequenceMatched) score += 8;

  if (structureAligned) score += 7;
  if (structureConflict) score -= 9;
  if (breakAligned) score += 4;

  if (c.payout >= 88) score += 4;
  else if (c.payout >= 82) score += 2.5;
  else if (c.payout >= MIN_PAYOUT_THRESHOLD) score += 1;
  else score -= 12;

  score += Math.min(6, c.confirmations.length * 1.5);
  score -= Math.min(10, c.contradictions.length * 2.0);

  if (c.blockedByTrap) score -= 22;
  if (c.volatilityRegime === 'HIGH') score -= 8;
  else if (c.volatilityRegime === 'HEALTHY') score += 2;

  if (typeof c.knowledgeScoreDelta === 'number') {
    score += c.knowledgeScoreDelta;
  }
  if (c.knowledgeAvoid) {
    score -= 16;
  }

  // Quantitative Blueprint intelligence adjustments (keeps score grounded & reduces false positives)
  const hardVetoCount = c.blueprintHardVetoes?.length ?? 0;
  if (hardVetoCount > 0) {
    score -= Math.min(24, hardVetoCount * 10);
  } else if (c.blueprintDirection === resolvedDirection) {
    score += 4;
  }
  if (typeof c.blueprintAlignedGroups === 'number') {
    if (c.blueprintAlignedGroups >= 4) score += 5;
    else if (c.blueprintAlignedGroups === 3) score += 2.5;
  }
  if (typeof c.blueprintConflictScore === 'number') {
    if (c.blueprintConflictScore >= 0.45) score -= 12;
    else if (c.blueprintConflictScore >= 0.3) score -= 5;
  }
  if (c.blueprintSrObstruction) score -= 9;
  if (c.blueprintOverextended) score -= 9;
  if (c.blueprintVolState === 'EXTREME') score -= 14;

  // Stability score for 10m funnel market selection (prefers clean structure, non-trap, good payout, AI-proven)
  let stabilityScore = 50;
  if (c.volatilityRegime === 'HEALTHY') stabilityScore += 18;
  else if (c.volatilityRegime === 'HIGH') stabilityScore -= 24;
  else stabilityScore -= 8;
  if (!c.blockedByTrap) stabilityScore += 14;
  else stabilityScore -= 25;
  if (c.structureTrend !== 'RANGING') stabilityScore += 10;
  if (c.validForSignal || c.sequenceMatched) stabilityScore += 10;
  if (c.payout >= MIN_PAYOUT_THRESHOLD) stabilityScore += Math.min(8, (c.payout - MIN_PAYOUT_THRESHOLD) * 0.6);
  else stabilityScore -= 20;
  if (typeof c.knowledgeScoreDelta === 'number') stabilityScore += c.knowledgeScoreDelta;
  if (c.knowledgeAvoid) stabilityScore -= 20;
  if (hardVetoCount > 0) stabilityScore -= Math.min(26, hardVetoCount * 12);
  if (c.blueprintVolState === 'EXTREME') stabilityScore -= 18;
  if (typeof c.blueprintConflictScore === 'number' && c.blueprintConflictScore >= 0.45) stabilityScore -= 14;
  if (typeof c.blueprintAlignedGroups === 'number' && c.blueprintAlignedGroups >= 4) stabilityScore += 8;

  const accuracyScore = Number(Math.max(10, Math.min(98, score)).toFixed(1));
  return {
    ...c,
    resolvedDirection,
    structureAligned,
    accuracyScore,
    stabilityScore: Number(Math.max(0, Math.min(100, stabilityScore)).toFixed(1)),
    rank: 0,
  };
}

export function rankOtcCandidates(candidates: MarketScanCandidate[]): RankedOtcCandidate[] {
  const scored: RankedOtcCandidate[] = [];
  for (const item of candidates) {
    const res = computeCandidateAccuracy(item);
    if (res) scored.push(res);
  }
  scored.sort((a, b) => {
    const aHasVeto = (a.blueprintHardVetoes?.length ?? 0) > 0;
    const bHasVeto = (b.blueprintHardVetoes?.length ?? 0) > 0;
    const aReady = !a.blockedByTrap && !a.knowledgeAvoid && !aHasVeto && a.direction !== 'WAIT';
    const bReady = !b.blockedByTrap && !b.knowledgeAvoid && !bHasVeto && b.direction !== 'WAIT';
    if (aReady !== bReady) return Number(bReady) - Number(aReady);
    if (b.accuracyScore !== a.accuracyScore) return b.accuracyScore - a.accuracyScore;
    if (b.stabilityScore !== a.stabilityScore) return b.stabilityScore - a.stabilityScore;
    if (b.payout !== a.payout) return b.payout - a.payout;
    return b.candleCount - a.candleCount;
  });
  return scored.map((item, idx) => ({ ...item, rank: idx + 1 }));
}

export interface TenMinFunnelStatus {
  phase: 'PHASE_1_SCAN_ALL' | 'PHASE_2_ELIMINATE' | 'PHASE_3_SINGLE_BEST';
  cycleElapsedMs: number;
  cycleRemainingMs: number;
  survivingSymbols: string[];
  eliminated: Array<{ symbol: string; marketName: string; reason: string }>;
  championSymbol: string | null;
  championName: string | null;
  targetActiveCount: number;
}

/**
 * 10-Minute Progressive Funnel Process:
 * - Minutes 0:00 -> 3:00 (Phase 1): Monitor ALL selected markets equally to baseline stability & strategy fit.
 * - Minutes 3:00 -> 7:00 (Phase 2): Progressively eliminate volatile/choppy/trap/low-fit markets 1-by-1.
 * - Minutes 7:00 -> 10:00 (Phase 3): Keep strictly the #1 best surviving market and trade only that pair!
 */
export function evaluateTenMinFunnel(input: {
  elapsedInCycleMs: number;
  selectedSymbols: string[];
  rankedCandidates: RankedOtcCandidate[];
  previouslyEliminated: string[];
}): TenMinFunnelStatus {
  const { elapsedInCycleMs, selectedSymbols, rankedCandidates, previouslyEliminated } = input;
  const boundedElapsed = Math.max(0, elapsedInCycleMs % TEN_MIN_WINDOW_MS);
  const cycleRemainingMs = Math.max(0, TEN_MIN_WINDOW_MS - boundedElapsed);
  const totalSelected = selectedSymbols.length;

  const bySym = new Map(rankedCandidates.map((c) => [c.symbol, c]));

  if (totalSelected <= 1 || boundedElapsed < FUNNEL_PHASE1_END_MS) {
    return {
      phase: totalSelected === 1 && boundedElapsed >= FUNNEL_PHASE2_END_MS
        ? 'PHASE_3_SINGLE_BEST'
        : 'PHASE_1_SCAN_ALL',
      cycleElapsedMs: boundedElapsed,
      cycleRemainingMs,
      survivingSymbols: [...selectedSymbols],
      eliminated: [],
      championSymbol:
        boundedElapsed >= FUNNEL_PHASE2_END_MS ? (selectedSymbols[0] ?? null) : null,
      championName:
        boundedElapsed >= FUNNEL_PHASE2_END_MS
          ? (bySym.get(selectedSymbols[0] ?? '')?.marketName ?? selectedSymbols[0] ?? null)
          : null,
      targetActiveCount: totalSelected,
    };
  }

  // Sort active selected markets from strongest to weakest stability/accuracy
  const orderedAll = [...selectedSymbols].sort((a, b) => {
    const ca = bySym.get(a);
    const cb = bySym.get(b);
    const sa = ca ? ca.stabilityScore * 0.6 + ca.accuracyScore * 0.4 : -10;
    const sb = cb ? cb.stabilityScore * 0.6 + cb.accuracyScore * 0.4 : -10;
    return sb - sa;
  });

  if (boundedElapsed >= FUNNEL_PHASE2_END_MS) {
    const champion = orderedAll[0] ?? null;
    const elimSet = orderedAll.slice(1);
    return {
      phase: 'PHASE_3_SINGLE_BEST',
      cycleElapsedMs: boundedElapsed,
      cycleRemainingMs,
      survivingSymbols: champion ? [champion] : [],
      eliminated: elimSet.map((sym) => {
        const c = bySym.get(sym);
        return {
          symbol: sym,
          marketName: c?.marketName ?? sym,
          reason: c?.blockedByTrap
            ? c.trapWarnings?.[0] ?? 'Trap/Volatility filtered'
            : c?.volatilityRegime === 'HIGH'
            ? 'High volatility noise'
            : c?.knowledgeAvoidReason ?? 'Lower strategy alignment than #1 survivor',
        };
      }),
      championSymbol: champion,
      championName: champion ? (bySym.get(champion)?.marketName ?? champion) : null,
      targetActiveCount: champion ? 1 : 0,
    };
  }

  // Phase 2 (3:00 -> 7:00): Progressively drop weak/volatile markets one-by-one from N down to 1
  const phase2Duration = FUNNEL_PHASE2_END_MS - FUNNEL_PHASE1_END_MS; // 4 minutes
  const progress = Math.max(0, Math.min(1, (boundedElapsed - FUNNEL_PHASE1_END_MS) / phase2Duration));
  const desiredCount = Math.max(1, totalSelected - Math.floor(progress * (totalSelected - 1)));

  // Keep previously eliminated markets dropped if already eliminated (stable progressive pruning)
  const elimPoolSet = new Set(previouslyEliminated.filter((s) => selectedSymbols.includes(s)));
  const remainingPool = orderedAll.filter((s) => !elimPoolSet.has(s));

  while (remainingPool.length > desiredCount) {
    const droppedSym = remainingPool.pop()!;
    elimPoolSet.add(droppedSym);
  }

  // In case selected pool grew or count < desiredCount
  const survivingSymbols = orderedAll.filter((s) => !elimPoolSet.has(s));
  const eliminated = [...elimPoolSet].map((sym) => {
    const c = bySym.get(sym);
    return {
      symbol: sym,
      marketName: c?.marketName ?? sym,
      reason: c?.blockedByTrap
        ? c.trapWarnings?.[0] ?? 'OTC trap filtered'
        : c?.volatilityRegime === 'HIGH'
        ? 'Volatile / unstable bars'
        : c?.knowledgeAvoidReason ?? 'Outranked in 4m filter',
    };
  });

  return {
    phase: 'PHASE_2_ELIMINATE',
    cycleElapsedMs: boundedElapsed,
    cycleRemainingMs,
    survivingSymbols,
    eliminated,
    championSymbol: survivingSymbols.length === 1 ? survivingSymbols[0] : null,
    championName:
      survivingSymbols.length === 1
        ? (bySym.get(survivingSymbols[0])?.marketName ?? survivingSymbols[0])
        : null,
    targetActiveCount: survivingSymbols.length,
  };
}

export function formatCountdown(ms: number): string {
  const totalSec = Math.max(0, Math.ceil(ms / 1000));
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function formatElapsedTimer(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function createOtcSignalRecord(
  candidate: RankedOtcCandidate,
  mode: SavedOtcSignal['mode'],
  entryTimeSec: number,
  mtgEnabled: boolean,
  nowMs: number
): SavedOtcSignal {
  const id = `${candidate.symbol}-${entryTimeSec}-${nowMs}`;
  const mtgTimeSec = entryTimeSec + 60;
  const expiryTimeSec = entryTimeSec + 60;
  return {
    id,
    symbol: candidate.symbol,
    marketName: candidate.marketName,
    marketType: candidate.marketType,
    direction: candidate.resolvedDirection,
    entryTimeSec,
    mtgTimeSec,
    expiryTimeSec,
    entryPrice: candidate.price,
    exitPrice: null,
    mtgExitPrice: null,
    confidence: Math.round(candidate.rawConfidence),
    accuracyScore: Math.round(candidate.accuracyScore),
    payout: candidate.payout,
    mode,
    trendLabel: candidate.trendLabel,
    reason:
      candidate.knowledgePlan ??
      (mode === 'EVERY_1M'
        ? `Every 1-min top AI setup · ${candidate.trendLabel}`
        : mode === 'FUNNEL_10M'
        ? `10m Funnel #1 Best Market · ${candidate.trendLabel}`
        : `Auto AI setup · ${candidate.trendLabel}`),
    confirmations: candidate.confirmations.slice(0, 5),
    setupType: candidate.setupType,
    snrZone: candidate.snrZone,
    candlePattern: candidate.candlePattern,
    trendContext: candidate.trendContext ?? candidate.structureTrend,
    volatilityRegime: candidate.volatilityRegime,
    directOutcome: 'PENDING',
    mtgOutcome: mtgEnabled ? 'PENDING' : 'NOT_NEEDED',
    finalOutcome: 'PENDING',
    netPnl: 0,
    mtgEnabled,
    createdAtMs: nowMs,
    settledAtMs: null,
  };
}

function judgeCandleDirection(
  direction: 'CALL' | 'PUT',
  open: number,
  close: number
): 'WIN' | 'LOSS' | 'DRAW' {
  if (Math.abs(close - open) < 1e-9) return 'DRAW';
  const up = close > open;
  return (direction === 'CALL' && up) || (direction === 'PUT' && !up) ? 'WIN' : 'LOSS';
}

function findCandleForMinute(
  candles1m: PyQuotexNormalizedCandle[],
  targetTimeSec: number
): PyQuotexNormalizedCandle | undefined {
  const targetBucket = Math.floor(targetTimeSec / 60) * 60;
  return candles1m.find((c) => Math.floor(c.time / 60) * 60 === targetBucket);
}

export function hasSignalSettledStateChanged(prev: SavedOtcSignal, next: SavedOtcSignal): boolean {
  return (
    prev.finalOutcome !== next.finalOutcome ||
    prev.directOutcome !== next.directOutcome ||
    prev.mtgOutcome !== next.mtgOutcome ||
    prev.exitPrice !== next.exitPrice ||
    prev.mtgExitPrice !== next.mtgExitPrice ||
    prev.netPnl !== next.netPnl ||
    prev.settledAtMs !== next.settledAtMs
  );
}

export const UNVERIFIABLE_SETTLE_GRACE_SEC = 25;

export function getExpectedCloseSec(
  signal: Pick<SavedOtcSignal, 'directOutcome' | 'mtgEnabled' | 'mtgOutcome' | 'mtgTimeSec' | 'expiryTimeSec'>
): number {
  const waitingForMtg =
    signal.directOutcome === 'LOSS' && signal.mtgEnabled && signal.mtgOutcome === 'PENDING';
  return waitingForMtg ? signal.mtgTimeSec + 60 : signal.expiryTimeSec;
}

export function hasPendingResultTimedOut(
  signal: Pick<SavedOtcSignal, 'finalOutcome' | 'directOutcome' | 'mtgEnabled' | 'mtgOutcome' | 'mtgTimeSec' | 'expiryTimeSec'>,
  nowSec: number,
  graceSec: number = UNVERIFIABLE_SETTLE_GRACE_SEC
): boolean {
  if (signal.finalOutcome !== 'PENDING') return false;
  return nowSec >= getExpectedCloseSec(signal) + graceSec;
}

export function resolveUnverifiablePendingSignal(
  signal: SavedOtcSignal,
  nowSec: number
): SavedOtcSignal {
  if (signal.finalOutcome !== 'PENDING') return signal;
  const note = 'Result unverifiable — pause released';
  const reason = signal.reason?.includes(note)
    ? signal.reason
    : `${signal.reason ? `${signal.reason} • ` : ''}${note}`;
  return {
    ...signal,
    directOutcome: signal.directOutcome === 'LOSS' ? 'LOSS' : 'DRAW',
    mtgOutcome: signal.mtgOutcome === 'WIN' || signal.mtgOutcome === 'LOSS' ? signal.mtgOutcome : 'NOT_NEEDED',
    finalOutcome: 'DRAW',
    netPnl: 0,
    reason,
    resultUnverified: true,
    settledAtMs: nowSec * 1000,
  };
}

/**
 * Rapid 1-second post-close settlement so the next AI analysis starts without delay.
 */
export function settleOtcSignal(
  signal: SavedOtcSignal,
  candles1m: PyQuotexNormalizedCandle[],
  nowSec: number
): SavedOtcSignal {
  if (signal.finalOutcome !== 'PENDING') return signal;

  const entryCandle = findCandleForMinute(candles1m, signal.entryTimeSec);
  const payoutRatio = Math.max(0.1, signal.payout / 100);
  const entryCloseReady = nowSec >= signal.expiryTimeSec + 1;

  if (!entryCandle || !entryCloseReady) {
    return signal;
  }

  const directOutcome = judgeCandleDirection(signal.direction, entryCandle.open, entryCandle.close);
  if (directOutcome === 'WIN') {
    return {
      ...signal,
      entryPrice: entryCandle.open,
      exitPrice: entryCandle.close,
      directOutcome: 'WIN',
      mtgOutcome: 'NOT_NEEDED',
      finalOutcome: 'DIRECT_WIN',
      netPnl: Number(payoutRatio.toFixed(2)),
      settledAtMs: nowSec * 1000,
    };
  }
  if (directOutcome === 'DRAW') {
    return {
      ...signal,
      entryPrice: entryCandle.open,
      exitPrice: entryCandle.close,
      directOutcome: 'DRAW',
      mtgOutcome: 'NOT_NEEDED',
      finalOutcome: 'DRAW',
      netPnl: 0,
      settledAtMs: nowSec * 1000,
    };
  }

  // Direct LOSS
  if (!signal.mtgEnabled) {
    return {
      ...signal,
      entryPrice: entryCandle.open,
      exitPrice: entryCandle.close,
      directOutcome: 'LOSS',
      mtgOutcome: 'NOT_NEEDED',
      finalOutcome: 'LOSS',
      netPnl: -1,
      settledAtMs: nowSec * 1000,
    };
  }

  // Wait for 1-step MTG candle to close (rapid +1s settlement)
  const mtgCandle = findCandleForMinute(candles1m, signal.mtgTimeSec);
  if (!mtgCandle || nowSec < signal.mtgTimeSec + 61) {
    const intermediate: SavedOtcSignal = {
      ...signal,
      entryPrice: entryCandle.open,
      exitPrice: entryCandle.close,
      directOutcome: 'LOSS',
      mtgOutcome: 'PENDING',
      finalOutcome: 'PENDING',
    };
    return hasSignalSettledStateChanged(signal, intermediate) ? intermediate : signal;
  }

  const mtgOutcome = judgeCandleDirection(signal.direction, mtgCandle.open, mtgCandle.close);
  if (mtgOutcome === 'WIN') {
    return {
      ...signal,
      entryPrice: entryCandle.open,
      exitPrice: entryCandle.close,
      mtgExitPrice: mtgCandle.close,
      directOutcome: 'LOSS',
      mtgOutcome: 'WIN',
      finalOutcome: 'MTG_WIN',
      netPnl: Number((MTG_STAKE_MULTIPLIER * payoutRatio - 1).toFixed(2)),
      settledAtMs: nowSec * 1000,
    };
  }
  if (mtgOutcome === 'DRAW') {
    return {
      ...signal,
      entryPrice: entryCandle.open,
      exitPrice: entryCandle.close,
      mtgExitPrice: mtgCandle.close,
      directOutcome: 'LOSS',
      mtgOutcome: 'DRAW',
      finalOutcome: 'DRAW',
      netPnl: -1,
      settledAtMs: nowSec * 1000,
    };
  }

  return {
    ...signal,
    entryPrice: entryCandle.open,
    exitPrice: entryCandle.close,
    mtgExitPrice: mtgCandle.close,
    directOutcome: 'LOSS',
    mtgOutcome: 'LOSS',
    finalOutcome: 'LOSS',
    netPnl: Number((-(1 + MTG_STAKE_MULTIPLIER)).toFixed(2)),
    settledAtMs: nowSec * 1000,
  };
}

export interface MarketSignalStats {
  total: number;
  wins: number;
  losses: number;
  draws: number;
  pending: number;
}

export function summarizeMarketStats(signals: SavedOtcSignal[], symbol: string): MarketSignalStats {
  let total = 0;
  let wins = 0;
  let losses = 0;
  let draws = 0;
  let pending = 0;
  for (const s of signals) {
    if (s.symbol !== symbol) continue;
    total += 1;
    if (s.finalOutcome === 'DIRECT_WIN' || s.finalOutcome === 'MTG_WIN') wins += 1;
    else if (s.finalOutcome === 'LOSS') losses += 1;
    else if (s.finalOutcome === 'DRAW') draws += 1;
    else pending += 1;
  }
  return { total, wins, losses, draws, pending };
}

export interface AccountPerformanceSummary {
  total: number;
  directWins: number;
  mtgWins: number;
  wins: number;
  losses: number;
  draws: number;
  pending: number;
  winRate: number;
  netPnl: number;
  bestStreak: number;
  bestMarket: string;
}

export function summarizeAccountPerformance(signals: SavedOtcSignal[]): AccountPerformanceSummary {
  let directWins = 0;
  let mtgWins = 0;
  let losses = 0;
  let draws = 0;
  let pending = 0;
  let netPnl = 0;
  let curStreak = 0;
  let bestStreak = 0;
  const byMarket = new Map<string, { w: number; l: number; name: string }>();

  const ordered = [...signals].sort((a, b) => a.createdAtMs - b.createdAtMs);
  for (const s of ordered) {
    if (s.finalOutcome === 'PENDING') {
      pending += 1;
      continue;
    }
    netPnl += s.netPnl;
    const entry = byMarket.get(s.symbol) ?? { w: 0, l: 0, name: s.marketName };
    if (s.finalOutcome === 'DIRECT_WIN') {
      directWins += 1;
      curStreak += 1;
      entry.w += 1;
    } else if (s.finalOutcome === 'MTG_WIN') {
      mtgWins += 1;
      curStreak += 1;
      entry.w += 1;
    } else if (s.finalOutcome === 'LOSS') {
      losses += 1;
      curStreak = 0;
      entry.l += 1;
    } else if (s.finalOutcome === 'DRAW') {
      draws += 1;
    }
    byMarket.set(s.symbol, entry);
    if (curStreak > bestStreak) bestStreak = curStreak;
  }

  const wins = directWins + mtgWins;
  const resolved = wins + losses;
  const winRate = resolved > 0 ? Math.round((wins / resolved) * 100) : 0;

  let bestMarket = '—';
  let bestMarketRate = -1;
  for (const [, stat] of byMarket) {
    const total = stat.w + stat.l;
    if (total === 0) continue;
    const rate = stat.w / total;
    if (rate > bestMarketRate) {
      bestMarketRate = rate;
      bestMarket = `${stat.name} (${Math.round(rate * 100)}%)`;
    }
  }

  return {
    total: signals.length,
    directWins,
    mtgWins,
    wins,
    losses,
    draws,
    pending,
    winRate,
    netPnl: Number(netPnl.toFixed(2)),
    bestStreak,
    bestMarket,
  };
}

export interface ChartSafeCandle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
}

export function sanitizeCandlesForChart(
  candles: Array<{ time: number; open: number; high: number; low: number; close: number }>
): ChartSafeCandle[] {
  const byTime = new Map<number, ChartSafeCandle>();
  for (const c of candles) {
    if (
      !c ||
      !Number.isFinite(c.time) ||
      !Number.isFinite(c.open) ||
      !Number.isFinite(c.high) ||
      !Number.isFinite(c.low) ||
      !Number.isFinite(c.close)
    ) {
      continue;
    }
    const t = Math.floor(c.time);
    if (t <= 0) continue;
    const safeHigh = Math.max(c.high, c.open, c.close);
    const safeLow = Math.min(c.low, c.open, c.close);
    byTime.set(t, {
      time: t,
      open: c.open,
      high: safeHigh,
      low: safeLow,
      close: c.close,
    });
  }
  return [...byTime.values()].sort((a, b) => a.time - b.time);
}

export function formatSymbolPrice(price: number | null | undefined, symbol = ''): string {
  if (typeof price !== 'number' || !Number.isFinite(price)) return '—';
  const upper = symbol.toUpperCase();
  if (upper.includes('JPY') || price >= 100) return price.toFixed(3);
  if (price >= 10) return price.toFixed(4);
  return price.toFixed(5);
}

export interface WallClockTenMinWindow {
  blockId: number;
  blockStartMs: number;
  blockEndMs: number;
  elapsedMs: number;
  remainingMs: number;
  inGuaranteeMinute: boolean;
  secInMinute: number;
  targetEntryTimeSec: number;
  isFiveSecPreEntry: boolean;
  secondsUntilNextPreEntry: number;
}

export function computeWallClockTenMinWindow(
  nowMs: number,
  sessionStartMs?: number
): WallClockTenMinWindow {
  let blockId: number;
  let blockStartMs: number;
  if (typeof sessionStartMs === 'number' && Number.isFinite(sessionStartMs)) {
    if (nowMs < sessionStartMs) {
      blockId = 0;
      blockStartMs = sessionStartMs;
    } else {
      blockId = Math.floor((nowMs - sessionStartMs) / TEN_MIN_WINDOW_MS);
      blockStartMs = sessionStartMs + blockId * TEN_MIN_WINDOW_MS;
    }
  } else {
    blockStartMs = Math.floor(nowMs / TEN_MIN_WINDOW_MS) * TEN_MIN_WINDOW_MS;
    blockId = Math.floor(blockStartMs / TEN_MIN_WINDOW_MS);
  }
  const blockEndMs = blockStartMs + TEN_MIN_WINDOW_MS;
  const elapsedMs = Math.max(0, nowMs - blockStartMs);
  const remainingMs = Math.max(0, Math.min(TEN_MIN_WINDOW_MS, blockEndMs - Math.max(nowMs, blockStartMs)));
  const nowSec = Math.floor(nowMs / 1000);
  const secInMinute = nowSec % 60;
  const targetEntryTimeSec = Math.floor(nowSec / 60) * 60 + 60;
  const isFiveSecPreEntry = secInMinute >= 53 && secInMinute <= 58;
  const secondsUntilNextPreEntry =
    secInMinute < 55 ? 55 - secInMinute : 60 - secInMinute + 55;

  return {
    blockId,
    blockStartMs,
    blockEndMs,
    elapsedMs,
    remainingMs,
    inGuaranteeMinute: elapsedMs >= GUARANTEE_TRIGGER_MS,
    secInMinute,
    targetEntryTimeSec,
    isFiveSecPreEntry,
    secondsUntilNextPreEntry,
  };
}

export interface WallClockSchedulerInput {
  nowMs: number;
  selectedSymbols: string[];
  candidates: MarketScanCandidate[];
  previouslyEliminated?: string[];
  signalsInCurrentBlock: number;
  hasActivePendingSignal: boolean;
  resultCooldownActive?: boolean;
  hasSignalForTargetMinute?: boolean;
  existingSignalKeys: Set<string>;
  minAutoScore?: number;
  sessionStartMs?: number;
  signalMode: SignalFrequencyMode;
}

export interface WallClockSchedulerDecision {
  window: WallClockTenMinWindow;
  funnel: TenMinFunnelStatus | null;
  action: 'WAIT' | 'PUBLISH_FUNNEL_10M' | 'PUBLISH_EVERY_1M' | 'PUBLISH_AUTO_AI';
  candidate: RankedOtcCandidate | null;
  entryTimeSec: number;
  ranked: RankedOtcCandidate[];
  reason: string;
}

export function isSignalCyclePaused(
  signals: ReadonlyArray<
    Pick<SavedOtcSignal, 'finalOutcome'> &
      Partial<Pick<SavedOtcSignal, 'directOutcome' | 'mtgEnabled' | 'mtgOutcome' | 'mtgTimeSec' | 'expiryTimeSec'>>
  >,
  nowMs: number,
  resultHoldUntilMs: number | null | undefined,
  unverifiableGraceSec: number = UNVERIFIABLE_SETTLE_GRACE_SEC + 5
): boolean {
  const nowSec = Math.floor(nowMs / 1000);
  const hasBlockingPending = signals.some((s) => {
    if (s.finalOutcome !== 'PENDING') return false;
    if (typeof s.expiryTimeSec !== 'number' || !Number.isFinite(s.expiryTimeSec)) return true;
    const waitingForMtg =
      s.directOutcome === 'LOSS' && s.mtgEnabled && s.mtgOutcome === 'PENDING' && typeof s.mtgTimeSec === 'number';
    const expectedCloseSec = waitingForMtg ? (s.mtgTimeSec as number) + 60 : s.expiryTimeSec;
    return nowSec < expectedCloseSec + unverifiableGraceSec;
  });
  if (hasBlockingPending) {
    return true;
  }
  return typeof resultHoldUntilMs === 'number' && Number.isFinite(resultHoldUntilMs) && nowMs < resultHoldUntilMs;
}

/**
 * Clean 3-Mode Scheduler (strictly separated, never mixed):
 * - Global lock: pauses ALL scanning & signal issuance while an active/MTG signal is PENDING.
 * - '10m_funnel': 0–3m All selected -> 3–7m Progressive eliminate -> 7–10m #1 survivor market signals only.
 * - '1m': Guarantees 1 top-ranked clean signal every minute at 5s pre-entry (:53..:58) once previous settles.
 * - 'auto_ai': Continuously runs AI pattern + MTF + Knowledge analysis & fires whenever a qualifying setup clears.
 */
export function evaluateWallClockScheduler(
  input: WallClockSchedulerInput
): WallClockSchedulerDecision {
  const window = computeWallClockTenMinWindow(input.nowMs, input.sessionStartMs);
  const ranked = rankOtcCandidates(input.candidates);
  const entryTimeSec = window.targetEntryTimeSec;
  const mode = input.signalMode;
  const minAutoScore = input.minAutoScore ?? EARLY_HIGH_ACCURACY_MIN_SCORE;

  const funnel =
    mode === '10m_funnel'
      ? evaluateTenMinFunnel({
          elapsedInCycleMs: window.elapsedMs,
          selectedSymbols: input.selectedSymbols,
          rankedCandidates: ranked,
          previouslyEliminated: input.previouslyEliminated ?? [],
        })
      : null;

  // STRICT GLOBAL PAUSE: Never analyze/emit new signals while an active signal or MTG step is pending
  if (input.hasActivePendingSignal) {
    return {
      window,
      funnel,
      action: 'WAIT',
      candidate: null,
      entryTimeSec,
      ranked,
      reason: 'Signal active — analysis paused until result arrives.',
    };
  }

  if (input.resultCooldownActive) {
    return {
      window,
      funnel,
      action: 'WAIT',
      candidate: null,
      entryTimeSec,
      ranked,
      reason: 'Result arrived — resuming AI analysis for next signal...',
    };
  }

  if (input.hasSignalForTargetMinute) {
    return {
      window,
      funnel,
      action: 'WAIT',
      candidate: null,
      entryTimeSec,
      ranked,
      reason: `Signal already scheduled for upcoming candle · Next in ${window.secondsUntilNextPreEntry}s`,
    };
  }

  // MODE 1: 10-MINUTE PROGRESSIVE FUNNEL (0-3m ALL -> 3-7m FILTER -> 7-10m #1 SURVIVOR)
  if (mode === '10m_funnel' && funnel) {
    if (funnel.phase === 'PHASE_1_SCAN_ALL') {
      return {
        window,
        funnel,
        action: 'WAIT',
        candidate: null,
        entryTimeSec,
        ranked,
        reason: `Funnel Phase 1 (0–3m): Analyzing all ${input.selectedSymbols.length} markets (${formatCountdown(
          FUNNEL_PHASE1_END_MS - funnel.cycleElapsedMs
        )} to filter)`,
      };
    }

    if (funnel.phase === 'PHASE_2_ELIMINATE') {
      return {
        window,
        funnel,
        action: 'WAIT',
        candidate: null,
        entryTimeSec,
        ranked,
        reason: `Funnel Phase 2 (3–7m): Filtering weak/volatile markets · ${funnel.survivingSymbols.length}/${input.selectedSymbols.length} active`,
      };
    }

    // Phase 3 (7:00 -> 10:00): Exclusively trade #1 surviving best market!
    const champion = funnel.championSymbol;
    if (!window.isFiveSecPreEntry) {
      return {
        window,
        funnel,
        action: 'WAIT',
        candidate: null,
        entryTimeSec,
        ranked,
        reason: `Funnel Phase 3 (7–10m): Focused on #1 ${funnel.championName ?? ''} · 5s pre-entry in ${
          window.secondsUntilNextPreEntry
        }s`,
      };
    }

    const championCand = champion
      ? ranked.find(
          (r) => r.symbol === champion && !input.existingSignalKeys.has(`${r.symbol}:${entryTimeSec}`)
        ) ?? null
      : ranked.find((r) => !input.existingSignalKeys.has(`${r.symbol}:${entryTimeSec}`)) ?? null;

    if (!championCand) {
      return {
        window,
        funnel,
        action: 'WAIT',
        candidate: null,
        entryTimeSec,
        ranked,
        reason: 'Funnel Phase 3 waiting for live bars on surviving #1 market...',
      };
    }

    // Fire when champion isn't blocked by strict hammer/doji/blueprint hard veto, OR on final guarantee minute
    const championHasHardVeto = (championCand.blueprintHardVetoes?.length ?? 0) > 0;
    const isQualityReady =
      (!championCand.blockedByTrap &&
        !championCand.knowledgeAvoid &&
        !championHasHardVeto &&
        championCand.direction !== 'WAIT' &&
        (championCand.sequenceMatched ||
          championCand.validForSignal ||
          championCand.accuracyScore >= 70)) ||
      (window.inGuaranteeMinute && !championCand.blockedByTrap && championCand.blueprintVolState !== 'EXTREME');

    if (isQualityReady) {
      return {
        window,
        funnel,
        action: 'PUBLISH_FUNNEL_10M',
        candidate: championCand,
        entryTimeSec,
        ranked,
        reason: `10m Funnel #1 Best Market signal: ${championCand.marketName} (${Math.round(
          championCand.accuracyScore
        )}%)`,
      };
    }

    return {
      window,
      funnel,
      action: 'WAIT',
      candidate: null,
      entryTimeSec,
      ranked,
      reason: `Funnel Phase 3 avoiding trap on ${championCand.marketName} — waiting for clean bar`,
    };
  }

  // MODE 2: EVERY 1-MINUTE MODE
  if (mode === '1m') {
    if (!window.isFiveSecPreEntry) {
      return {
        window,
        funnel: null,
        action: 'WAIT',
        candidate: null,
        entryTimeSec,
        ranked,
        reason: `Every 1m active · 5s pre-entry in ${window.secondsUntilNextPreEntry}s`,
      };
    }

    const freshRanked = ranked.filter(
      (r) => !input.existingSignalKeys.has(`${r.symbol}:${entryTimeSec}`) && r.payout >= MIN_PAYOUT_THRESHOLD
    );
    // Prefer blueprint-clean & trap-free market first; fallback to highest-scored fresh market to honor 1m signal guarantee
    const bestCleanBlueprint = freshRanked.find(
      (r) =>
        !r.blockedByTrap &&
        !r.knowledgeAvoid &&
        (r.blueprintHardVetoes?.length ?? 0) === 0 &&
        r.direction !== 'WAIT'
    );
    const bestNonTrap = freshRanked.find((r) => !r.blockedByTrap && !r.knowledgeAvoid && r.direction !== 'WAIT');
    const best = bestCleanBlueprint ?? bestNonTrap ?? freshRanked[0] ?? null;
    if (best) {
      return {
        window,
        funnel: null,
        action: 'PUBLISH_EVERY_1M',
        candidate: best,
        entryTimeSec,
        ranked,
        reason: `1m signal: #1 ${best.marketName} (${Math.round(best.accuracyScore)}%) issued 5s pre-entry`,
      };
    }
    return {
      window,
      funnel: null,
      action: 'WAIT',
      candidate: null,
      entryTimeSec,
      ranked,
      reason: '1m mode waiting for live candle snapshots...',
    };
  }

  // MODE 3: CONTINUOUS AUTO AI ANALYSIS MODE
  if (!window.isFiveSecPreEntry) {
    return {
      window,
      funnel: null,
      action: 'WAIT',
      candidate: null,
      entryTimeSec,
      ranked,
      reason: `Auto AI scanning ${input.selectedSymbols.length} markets · Check in ${window.secondsUntilNextPreEntry}s`,
    };
  }

  const autoBest =
    ranked.find(
      (r) =>
        !input.existingSignalKeys.has(`${r.symbol}:${entryTimeSec}`) &&
        r.payout >= MIN_PAYOUT_THRESHOLD &&
        !r.blockedByTrap &&
        !r.knowledgeAvoid &&
        (r.blueprintHardVetoes?.length ?? 0) === 0 &&
        r.direction !== 'WAIT' &&
        (r.sequenceMatched || r.validForSignal || r.accuracyScore >= minAutoScore)
    ) ?? null;

  if (autoBest) {
    return {
      window,
      funnel: null,
      action: 'PUBLISH_AUTO_AI',
      candidate: autoBest,
      entryTimeSec,
      ranked,
      reason: `Auto AI entry on ${autoBest.marketName} (${Math.round(autoBest.accuracyScore)}%)`,
    };
  }

  return {
    window,
    funnel: null,
    action: 'WAIT',
    candidate: null,
    entryTimeSec,
    ranked,
    reason: `Auto AI analyzing ${ranked.length} markets — avoiding traps & awaiting clean entry`,
  };
}
