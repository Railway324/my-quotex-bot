import type { MtfTimeframeStatus, PyQuotexMarketItem, PyQuotexNormalizedCandle } from './pyquotex';
import type { SavedOtcSignal, SignalFrequencyMode } from '../services/firebaseClient';

export const TEN_MIN_WINDOW_MS = 10 * 60 * 1000;
export const GUARANTEE_TRIGGER_MS = 9 * 60 * 1000; // Final minute of 10m cycle
export const EARLY_HIGH_ACCURACY_MIN_SCORE = 80;
export const MIN_PAYOUT_THRESHOLD = 78; // Markets <= 77% are excluded from scan
export const AUTO_SCAN_START_MIN_PAYOUT = 84; // Auto scan includes all open markets >= 84%
export const POST_SIGNAL_PAUSE_MS = 5 * 60 * 1000; // 5-minute scan pause after each signal
export const MIN_WARMUP_CANDLES = 120; // Minimum 1m candles per >=84% market before analysis begins (2h depth)
export const AUTO_RESELECT_MARKET_COUNT = 8;
export const MTG_STAKE_MULTIPLIER = 2.2;
const DEFAULT_LOSS_COOLDOWN_MS = 15 * 60 * 1000;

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
  mtfStatus?: MtfTimeframeStatus[];
  marketQuality?: string;
  momentumLabel?: string;
  analysisSummaryBn?: string;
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
 * Selects ALL open markets whose live 1m payout meets or exceeds `minPayout` (default >= 84%),
 * sorted by payout descending.
 */
export function pickAllMarketsAbovePayout(
  markets: PyQuotexMarketItem[],
  minPayout = AUTO_SCAN_START_MIN_PAYOUT
): string[] {
  return [...markets]
    .filter((m) => m.isOpen && typeof m.payout1m === 'number' && m.payout1m >= minPayout)
    .sort((a, b) => (b.payout1m ?? 0) - (a.payout1m ?? 0))
    .map((m) => m.symbol);
}

/**
 * Synchronizes the live Auto-Scan market pool:
 * - Drops any closed market or any market whose payout dropped to <= 77% (< minKeepPayout=78).
 * - Automatically adds all open markets with payout >= 84% (autoAddMinPayout).
 */
export function syncAutoScanMarkets(
  markets: PyQuotexMarketItem[],
  currentSelected: string[],
  minKeepPayout = MIN_PAYOUT_THRESHOLD,
  autoAddMinPayout = AUTO_SCAN_START_MIN_PAYOUT
): {
  next: string[];
  droppedNames: string[];
  addedNames: string[];
} {
  const bySymbol = new Map<string, PyQuotexMarketItem>(markets.map((m) => [m.symbol, m]));
  const next: string[] = [];
  const droppedNames: string[] = [];
  const addedNames: string[] = [];

  for (const sym of currentSelected) {
    const item = bySymbol.get(sym);
    if (!item) {
      next.push(sym);
      continue;
    }
    if (!item.isOpen || (typeof item.payout1m === 'number' && item.payout1m < minKeepPayout)) {
      droppedNames.push(item.name);
      continue;
    }
    if (!next.includes(sym)) {
      next.push(sym);
    }
  }

  const highPayoutOpen = [...markets]
    .filter((m) => m.isOpen && typeof m.payout1m === 'number' && m.payout1m >= autoAddMinPayout)
    .sort((a, b) => (b.payout1m ?? 0) - (a.payout1m ?? 0));

  for (const m of highPayoutOpen) {
    if (!next.includes(m.symbol)) {
      next.push(m.symbol);
      addedNames.push(m.name);
    }
  }

  return { next, droppedNames, addedNames };
}

/**
 * Prunes the currently locked Auto-Scan market pool DURING an active scan cycle:
 * - Removes any closed market or any market whose payout dropped to <= 77% (< minKeepPayout=78).
 * - NEVER adds new markets whose payout newly reached >= 84% mid-scan (wait until next scan cycle).
 */
export function pruneActiveScanMarkets(
  markets: PyQuotexMarketItem[],
  currentSelected: string[],
  minKeepPayout = MIN_PAYOUT_THRESHOLD
): {
  next: string[];
  droppedNames: string[];
} {
  const { kept, dropped } = filterMarketsByMinPayout(currentSelected, markets, minKeepPayout);
  return {
    next: kept,
    droppedNames: dropped.map((d) => d.name),
  };
}

/**
 * Refreshes the market pool when starting a NEW Auto-Scan cycle (at initial Start or after the 5m pause):
 * picks all currently open markets with payout >= autoStartMinPayout (84%).
 */
export function selectNextScanCycleMarkets(
  markets: PyQuotexMarketItem[],
  currentSelected: string[],
  minKeepPayout = MIN_PAYOUT_THRESHOLD,
  autoStartMinPayout = AUTO_SCAN_START_MIN_PAYOUT
): string[] {
  if (markets.length === 0) {
    return currentSelected;
  }
  const highPayout = pickAllMarketsAbovePayout(markets, autoStartMinPayout);
  if (highPayout.length > 0) {
    return highPayout;
  }
  return filterMarketsByMinPayout(currentSelected, markets, minKeepPayout).kept;
}

/**
 * Splits active >=84% scan targets into warmed markets (>= minWarmupCandles) and cold markets needing backfill.
 * Markets that exhausted retries (e.g. brand-new OTC pairs with <200 bars total) are marked settled so warm-up finishes cleanly.
 */
export function partitionWarmupMarkets(
  targets: readonly string[],
  candleCountBySymbol: Record<string, number | undefined>,
  settledSymbols?: ReadonlySet<string>,
  minWarmupCandles = MIN_WARMUP_CANDLES
): {
  readySymbols: string[];
  coldSymbols: string[];
  readyCount: number;
  totalCount: number;
  allWarmed: boolean;
} {
  const readySymbols: string[] = [];
  const coldSymbols: string[] = [];
  for (const sym of targets) {
    const count = candleCountBySymbol[sym] ?? 0;
    if (count >= minWarmupCandles || settledSymbols?.has(sym)) {
      readySymbols.push(sym);
    } else {
      coldSymbols.push(sym);
    }
  }
  return {
    readySymbols,
    coldSymbols,
    readyCount: readySymbols.length,
    totalCount: targets.length,
    allWarmed: coldSymbols.length === 0,
  };
}

/**
 * Selects the first `count` open markets meeting the minimum payout threshold,
 * ordered by open status first and payout descending.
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

/**
 * Keeps selected market pool healthy by replacing closed/<77%/cooldown-blocked pairs
 * with the highest-payout open eligible markets not currently on 15m loss cooldown.
 */
export function selectReplenishmentMarkets(
  markets: PyQuotexMarketItem[],
  currentSelected: string[],
  cooldownUntilBySymbol: Record<string, number | undefined>,
  nowMs: number,
  targetCount = AUTO_RESELECT_MARKET_COUNT,
  minPayout = MIN_PAYOUT_THRESHOLD
): string[] {
  const limit = Math.max(1, Math.floor(targetCount));
  const eligible = [...markets]
    .filter((m) => m.isOpen && (m.payout1m === null || m.payout1m >= minPayout))
    .sort((a, b) => (b.payout1m ?? 0) - (a.payout1m ?? 0));
  const eligibleSet = new Set(eligible.map((m) => m.symbol));
  const isCooling = (sym: string): boolean => {
    const until = cooldownUntilBySymbol[sym];
    return typeof until === 'number' && Number.isFinite(until) && until > nowMs;
  };

  // Preserve eligible, non-cooldown user selections first
  const next: string[] = [];
  for (const sym of currentSelected) {
    if (eligibleSet.has(sym) && !isCooling(sym) && !next.includes(sym)) {
      next.push(sym);
    }
  }
  // Fill remaining slots with highest-payout eligible markets not on cooldown
  for (const m of eligible) {
    if (next.length >= limit) break;
    if (!isCooling(m.symbol) && !next.includes(m.symbol)) {
      next.push(m.symbol);
    }
  }
  // Ultimate fallback: if almost all markets are simultaneously in cooldown, allow highest-payout open markets
  if (next.length === 0) {
    for (const m of eligible.slice(0, limit)) {
      if (!next.includes(m.symbol)) next.push(m.symbol);
    }
  }
  return next.slice(0, Math.max(limit, currentSelected.filter((s) => eligibleSet.has(s) && !isCooling(s)).length));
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

  // Empirical setup + zone edge weighting from live trade history
  if (c.snrZone === 'MID_RANGE') {
    score -= c.structureTrend === 'RANGING' ? 7 : 4;
  } else if (
    (c.snrZone === 'BREAKOUT_ZONE' && structureAligned) ||
    c.setupType === 'PULLBACK_RECLAIM'
  ) {
    score += 4;
  }
  if (c.setupType === 'REVERSAL' && c.structureTrend === 'RANGING') {
    score -= 6;
  }
  // Penalize trend-continuation entries firing straight into opposing S/R walls (main cause of SNR_BREAKTHROUGH losses)
  if (
    c.setupType === 'TREND_CONTINUATION' &&
    ((resolvedDirection === 'CALL' && c.snrZone === 'AT_RESISTANCE') ||
      (resolvedDirection === 'PUT' && c.snrZone === 'AT_SUPPORT'))
  ) {
    score -= 12;
  }
  // Penalize blind S/R reversals directly against strong structure trend
  if (
    c.setupType === 'REVERSAL' &&
    structureConflict &&
    (c.snrZone === 'AT_SUPPORT' || c.snrZone === 'AT_RESISTANCE')
  ) {
    score -= 9;
  }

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

  // Stability score for ranking clean markets (prefers clean structure, non-trap, good payout, AI-proven)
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

  // Multi-timeframe (1m / 5m / 15m / 30m / 1h / 4h) alignment & headwind evaluation
  if (Array.isArray(c.mtfStatus) && c.mtfStatus.length > 0) {
    const targetTrend = resolvedDirection === 'CALL' ? 'BULLISH' : 'BEARISH';
    const oppTrend = resolvedDirection === 'CALL' ? 'BEARISH' : 'BULLISH';
    const htfReady = c.mtfStatus.filter((tf) => tf.period > 60 && tf.sufficientForTrend);
    const alignedHtf = htfReady.filter((tf) => tf.trend === targetTrend);
    const opposedHtf = htfReady.filter((tf) => tf.trend === oppTrend);

    if (alignedHtf.length >= 4) {
      score += 6;
      stabilityScore += 8;
    } else if (alignedHtf.length >= 2) {
      score += 3.5;
      stabilityScore += 4;
    }
    if (opposedHtf.length >= 3) {
      score -= 10;
      stabilityScore -= 14;
    } else if (opposedHtf.length >= 2) {
      score -= 5;
      stabilityScore -= 7;
    }
  }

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
  nowMs: number,
  stakeMeta?: {
    stakeAmount: number;
    mtgStakeAmount: number;
    stakeTier?: string;
    stakeRationale?: string;
  }
): SavedOtcSignal {
  const id = `${candidate.symbol}-${entryTimeSec}-${nowMs}`;
  const mtgTimeSec = entryTimeSec + 60;
  const expiryTimeSec = entryTimeSec + 60;
  const mtfTrends: Partial<Record<'1m' | '5m' | '15m' | '30m' | '1h' | '4h', 'BULLISH' | 'BEARISH' | 'RANGING'>> = {};
  if (Array.isArray(candidate.mtfStatus)) {
    for (const tf of candidate.mtfStatus) {
      if (tf.sufficientForTrend) {
        mtfTrends[tf.label] = tf.trend;
      }
    }
  }
  const wantTrend = candidate.resolvedDirection === 'CALL' ? 'BULLISH' : 'BEARISH';
  const alignedLabels = Array.isArray(candidate.mtfStatus)
    ? candidate.mtfStatus.filter((tf) => tf.sufficientForTrend && tf.trend === wantTrend).map((tf) => tf.label)
    : [];
  const dirBn = candidate.resolvedDirection === 'CALL' ? 'আপট্রেন্ড / বাই (CALL)' : 'ডাউনট্রেন্ড / সেল (PUT)';
  const structBn =
    candidate.structureTrend === 'BULLISH'
      ? 'বুলিশ স্ট্রাকচার (HH + HL)'
      : candidate.structureTrend === 'BEARISH'
      ? 'বেয়ারিশ স্ট্রাকচার (LH + LL)'
      : 'রেঞ্জিং স্ট্রাকচার';
  const zoneBn = candidate.snrZone ? candidate.snrZone.replace(/_/g, ' ') : 'মূল্য জোন';
  const patBn = candidate.candlePattern ?? candidate.setupType ?? 'প্রাইস অ্যাকশন';
  const mtfTextBn =
    alignedLabels.length > 0
      ? `${alignedLabels.length}টি টাইমফ্রেমে (${alignedLabels.join(', ')}) সামঞ্জস্যপূর্ণ মোমেন্টাম নিশ্চিত হয়েছে।`
      : 'বর্তমান টাইমফ্রেম কনফ্লুয়েন্স অনুযায়ী এন্ট্রি তৈরি হয়েছে।';
  const computedBnSummary =
    candidate.analysisSummaryBn ??
    `মার্কেট বর্তমানে ${dirBn} মুডে রয়েছে এবং ${structBn}${candidate.structureBreak ? ` (${candidate.structureBreak})` : ''} দেখা যাচ্ছে। প্রাইস ${zoneBn} এলাকায় ${patBn} কনফার্মেশন দিয়েছে। ${mtfTextBn}`;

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
    reason: candidate.knowledgePlan ?? `Auto AI setup · ${candidate.trendLabel}`,
    confirmations: (() => {
      const base = candidate.confirmations.slice(0, 5);
      if (alignedLabels.length >= 2) {
        const summary = `MTF ${alignedLabels.length}/6 (${alignedLabels.join('·')})`;
        if (!base.some((item) => item.startsWith('MTF '))) {
          return [summary, ...base].slice(0, 5);
        }
      }
      return base;
    })(),
    setupType: candidate.setupType,
    snrZone: candidate.snrZone,
    candlePattern: candidate.candlePattern,
    trendContext: candidate.trendContext ?? candidate.structureTrend,
    volatilityRegime: candidate.volatilityRegime,
    marketQuality: candidate.marketQuality ?? (candidate.blockedByTrap ? 'NOISY' : 'CLEAN'),
    momentumLabel:
      candidate.momentumLabel ??
      (candidate.resolvedDirection === 'CALL' ? 'BULLISH' : 'BEARISH'),
    mtfTrends: Object.keys(mtfTrends).length > 0 ? mtfTrends : undefined,
    analysisSummaryBn: computedBnSummary,
    directOutcome: 'PENDING',
    mtgOutcome: mtgEnabled ? 'PENDING' : 'NOT_NEEDED',
    finalOutcome: 'PENDING',
    netPnl: 0,
    mtgEnabled,
    ...(stakeMeta
      ? {
          stakeAmount: stakeMeta.stakeAmount,
          mtgStakeAmount: stakeMeta.mtgStakeAmount,
          stakeTier: stakeMeta.stakeTier,
          stakeRationale: stakeMeta.stakeRationale,
        }
      : {}),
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
  const stake =
    typeof signal.stakeAmount === 'number' && Number.isFinite(signal.stakeAmount) && signal.stakeAmount >= 1
      ? signal.stakeAmount
      : 1;
  const mtgStake =
    typeof signal.mtgStakeAmount === 'number' && Number.isFinite(signal.mtgStakeAmount) && signal.mtgStakeAmount >= 1
      ? signal.mtgStakeAmount
      : Number((stake * MTG_STAKE_MULTIPLIER).toFixed(2));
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
      netPnl: Number((stake * payoutRatio).toFixed(2)),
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
      netPnl: Number((-stake).toFixed(2)),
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
      netPnl: Number((mtgStake * payoutRatio - stake).toFixed(2)),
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
      netPnl: Number((-stake).toFixed(2)),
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
    netPnl: Number((-(stake + mtgStake)).toFixed(2)),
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
  const isFiveSecPreEntry = secInMinute >= 52 && secInMinute <= 58;
  const secondsUntilNextPreEntry =
    secInMinute < 54 ? 54 - secInMinute : 60 - secInMinute + 54;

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
  signalsInCurrentBlock: number;
  hasActivePendingSignal: boolean;
  resultCooldownActive?: boolean;
  warmupPending?: { ready: number; total: number } | null;
  hasSignalForTargetMinute?: boolean;
  existingSignalKeys: Set<string>;
  minAutoScore?: number;
  sessionStartMs?: number;
  signalMode?: SignalFrequencyMode;
}

export interface WallClockSchedulerDecision {
  window: WallClockTenMinWindow;
  action: 'WAIT' | 'PUBLISH_AUTO_AI';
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
 * Clean Auto AI Signal Scheduler:
 * - Global lock: pauses ALL scanning & signal issuance while an active/MTG signal is PENDING.
 * - Continuously runs AI pattern + MTF + Knowledge analysis & fires whenever a qualifying setup clears.
 */
export function evaluateWallClockScheduler(
  input: WallClockSchedulerInput
): WallClockSchedulerDecision {
  const window = computeWallClockTenMinWindow(input.nowMs, input.sessionStartMs);
  const ranked = rankOtcCandidates(input.candidates);
  const entryTimeSec = window.targetEntryTimeSec;
  const minAutoScore = input.minAutoScore ?? EARLY_HIGH_ACCURACY_MIN_SCORE;

  // STRICT GLOBAL PAUSE: Never analyze/emit new signals while an active signal or MTG step is pending
  if (input.hasActivePendingSignal) {
    return {
      window,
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
      action: 'WAIT',
      candidate: null,
      entryTimeSec,
      ranked,
      reason: 'Signal cooldown (5m pause) — scan will resume automatically.',
    };
  }

  if (input.warmupPending && input.warmupPending.ready < input.warmupPending.total) {
    return {
      window,
      action: 'WAIT',
      candidate: null,
      entryTimeSec,
      ranked,
      reason: `Warming up ≥84% markets (${input.warmupPending.ready}/${input.warmupPending.total}) — analysis starts once ready.`,
    };
  }

  if (input.hasSignalForTargetMinute) {
    return {
      window,
      action: 'WAIT',
      candidate: null,
      entryTimeSec,
      ranked,
      reason: `Signal already scheduled for upcoming candle · Next in ${window.secondsUntilNextPreEntry}s`,
    };
  }

  if (!window.isFiveSecPreEntry) {
    return {
      window,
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
        !r.blueprintSrObstruction &&
        !r.blueprintOverextended &&
        r.blueprintVolState !== 'EXTREME' &&
        r.direction !== 'WAIT' &&
        r.candleCount >= 25 &&
        r.accuracyScore >= minAutoScore &&
        (r.sequenceMatched || r.validForSignal || r.accuracyScore >= minAutoScore + 4)
    ) ?? null;

  if (autoBest) {
    return {
      window,
      action: 'PUBLISH_AUTO_AI',
      candidate: autoBest,
      entryTimeSec,
      ranked,
      reason: `Auto AI entry on ${autoBest.marketName} (${Math.round(autoBest.accuracyScore)}%)`,
    };
  }

  return {
    window,
    action: 'WAIT',
    candidate: null,
    entryTimeSec,
    ranked,
    reason: `Auto AI analyzing ${ranked.length} markets — avoiding traps & awaiting clean entry`,
  };
}

export { DEFAULT_LOSS_COOLDOWN_MS };
