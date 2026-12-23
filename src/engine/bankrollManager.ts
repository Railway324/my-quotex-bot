import type { PersistentAiKnowledgeState } from './aiKnowledgeEngine.ts';
import type { SavedOtcSignal } from '../services/firebaseClient.ts';
import { MTG_STAKE_MULTIPLIER, type RankedOtcCandidate } from './otcAnalysisScheduler.ts';

export const MIN_TRADE_STAKE = 1;

export type BankrollStopReason =
  | 'NONE'
  | 'TARGET_REACHED'
  | 'STOP_LOSS_HIT'
  | 'INSUFFICIENT_BALANCE';

export type StakeGrowthTier = 'BASE_MIN' | 'SCALED_MEDIUM' | 'CONVICTION_HIGH';

export interface BankrollConfig {
  balance: number;
  targetProfit: number; // > 0 target profit from session start (0 = disabled)
  stopLoss: number; // > 0 max loss limit from session start (0 = disabled)
  sessionStartBalance: number | null;
  sessionPnl: number;
  sessionTrades: number;
  sessionWins: number;
  sessionLosses: number;
  stopReason: BankrollStopReason;
  sessionEpochMs?: number; // Separates each refreshed session so old trades never affect a new session
  lastUpdatedAtMs: number;
}

export interface AiStakeCandidateContext
  extends Pick<RankedOtcCandidate, 'symbol' | 'marketName' | 'accuracyScore' | 'payout' | 'setupType'> {
  rawConfidence?: number;
  sequenceMatched?: boolean;
  volatilityRegime?: string;
  snrZone?: string;
  structureTrend?: string;
  blueprintAlignedGroups?: number;
  blueprintConflictScore?: number;
  blueprintScore?: number;
}

export interface AiStakeDecision {
  stakeAmount: number;
  mtgStakeAmount: number;
  worstCaseRisk: number;
  riskPct: number;
  convictionPct: number;
  tier: StakeGrowthTier;
  tierLabel: string;
  rationale: string;
}

export interface BankrollSessionStatus {
  balance: number;
  targetProfit: number;
  stopLoss: number;
  sessionPnl: number;
  remainingTarget: number;
  targetProgressPct: number;
  remainingSl: number | null;
  slUsedPct: number;
  canTrade: boolean;
  stopReason: BankrollStopReason;
}

function roundMoney(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Number(Math.max(0, value).toFixed(2));
}

function roundSignedMoney(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Number(value.toFixed(2));
}

export function createDefaultBankrollConfig(): BankrollConfig {
  const now = Date.now();
  return {
    balance: 20,
    targetProfit: 10,
    stopLoss: 6,
    sessionStartBalance: null,
    sessionPnl: 0,
    sessionTrades: 0,
    sessionWins: 0,
    sessionLosses: 0,
    stopReason: 'NONE',
    lastUpdatedAtMs: now,
  };
}

export function normalizeBankrollConfig(raw: unknown): BankrollConfig {
  const def = createDefaultBankrollConfig();
  if (!raw || typeof raw !== 'object') return def;
  const r = raw as Partial<BankrollConfig>;
  const balance =
    typeof r.balance === 'number' && Number.isFinite(r.balance) && r.balance >= 0
      ? roundMoney(r.balance)
      : def.balance;
  const targetProfit =
    typeof r.targetProfit === 'number' && Number.isFinite(r.targetProfit) && r.targetProfit >= 0
      ? roundMoney(r.targetProfit)
      : def.targetProfit;
  const stopLoss =
    typeof r.stopLoss === 'number' && Number.isFinite(r.stopLoss) && r.stopLoss >= 0
      ? roundMoney(r.stopLoss)
      : def.stopLoss;
  const stopReason: BankrollStopReason =
    r.stopReason === 'TARGET_REACHED' ||
    r.stopReason === 'STOP_LOSS_HIT' ||
    r.stopReason === 'INSUFFICIENT_BALANCE'
      ? r.stopReason
      : 'NONE';

  return {
    balance,
    targetProfit,
    stopLoss,
    sessionStartBalance:
      typeof r.sessionStartBalance === 'number' && Number.isFinite(r.sessionStartBalance)
        ? roundMoney(r.sessionStartBalance)
        : null,
    sessionPnl:
      typeof r.sessionPnl === 'number' && Number.isFinite(r.sessionPnl)
        ? roundSignedMoney(r.sessionPnl)
        : 0,
    sessionTrades:
      typeof r.sessionTrades === 'number' && Number.isFinite(r.sessionTrades) && r.sessionTrades >= 0
        ? Math.floor(r.sessionTrades)
        : 0,
    sessionWins:
      typeof r.sessionWins === 'number' && Number.isFinite(r.sessionWins) && r.sessionWins >= 0
        ? Math.floor(r.sessionWins)
        : 0,
    sessionLosses:
      typeof r.sessionLosses === 'number' && Number.isFinite(r.sessionLosses) && r.sessionLosses >= 0
        ? Math.floor(r.sessionLosses)
        : 0,
    stopReason,
    sessionEpochMs:
      typeof r.sessionEpochMs === 'number' && Number.isFinite(r.sessionEpochMs)
        ? r.sessionEpochMs
        : undefined,
    lastUpdatedAtMs:
      typeof r.lastUpdatedAtMs === 'number' && Number.isFinite(r.lastUpdatedAtMs)
        ? r.lastUpdatedAtMs
        : Date.now(),
  };
}

export function startBankrollSession(cfg: BankrollConfig, nowMs = Date.now()): BankrollConfig {
  const norm = normalizeBankrollConfig(cfg);
  return {
    ...norm,
    sessionStartBalance: norm.balance,
    sessionPnl: 0,
    sessionTrades: 0,
    sessionWins: 0,
    sessionLosses: 0,
    stopReason: norm.balance < MIN_TRADE_STAKE ? 'INSUFFICIENT_BALANCE' : 'NONE',
    sessionEpochMs: norm.sessionEpochMs,
    lastUpdatedAtMs: nowMs,
  };
}

/**
 * Completely wipes Balance, Target Profit, SL, and active session counters
 * so the user can configure an independent account/session with zero link to prior runs.
 */
export function resetBankrollFreshSession(nowMs = Date.now()): BankrollConfig {
  return {
    balance: 0,
    targetProfit: 0,
    stopLoss: 0,
    sessionStartBalance: null,
    sessionPnl: 0,
    sessionTrades: 0,
    sessionWins: 0,
    sessionLosses: 0,
    stopReason: 'NONE',
    sessionEpochMs: nowMs,
    lastUpdatedAtMs: nowMs,
  };
}

export function getBankrollSessionStatus(raw: BankrollConfig): BankrollSessionStatus {
  const cfg = normalizeBankrollConfig(raw);
  const targetProfit = cfg.targetProfit;
  const stopLoss = cfg.stopLoss;
  const sessionPnl = cfg.sessionPnl;

  const remainingTarget =
    targetProfit > 0 ? roundMoney(Math.max(0, targetProfit - sessionPnl)) : 0;
  const targetProgressPct =
    targetProfit > 0
      ? Math.max(0, Math.min(100, Math.round((Math.max(0, sessionPnl) / targetProfit) * 100)))
      : 0;

  const lossUsed = Math.max(0, -sessionPnl);
  const remainingSl = stopLoss > 0 ? roundMoney(Math.max(0, stopLoss - lossUsed)) : null;
  const slUsedPct =
    stopLoss > 0
      ? Math.max(0, Math.min(100, Math.round((lossUsed / stopLoss) * 100)))
      : 0;

  let stopReason: BankrollStopReason = 'NONE';
  if (targetProfit > 0 && sessionPnl >= targetProfit - 0.005) {
    stopReason = 'TARGET_REACHED';
  } else if (stopLoss > 0 && lossUsed >= stopLoss - 0.005) {
    stopReason = 'STOP_LOSS_HIT';
  } else if (cfg.balance < MIN_TRADE_STAKE && (cfg.balance > 0 || cfg.sessionTrades > 0)) {
    stopReason = 'INSUFFICIENT_BALANCE';
  } else if (cfg.stopReason !== 'NONE' && cfg.sessionTrades > 0) {
    stopReason = cfg.stopReason;
  }

  return {
    balance: cfg.balance,
    targetProfit,
    stopLoss,
    sessionPnl,
    remainingTarget,
    targetProgressPct,
    remainingSl,
    slUsedPct,
    canTrade: stopReason === 'NONE' && cfg.balance >= MIN_TRADE_STAKE,
    stopReason,
  };
}

/**
 * Self-learning AI Money Management & Stake Sizing Engine.
 * Evaluates Balance, Remaining Target Profit, Market Quality, Pair Knowledge,
 * and Signal Certainty so high-conviction setups can scale up meaningfully
 * while enforcing $1 minimum & strict Stop Loss capital protection.
 */
export function computeAiTradeStake(input: {
  bankroll: BankrollConfig;
  candidate?: AiStakeCandidateContext | null;
  mtgEnabled: boolean;
  aiKnowledge?: PersistentAiKnowledgeState | null;
}): AiStakeDecision {
  const cfg = normalizeBankrollConfig(input.bankroll);
  const status = getBankrollSessionStatus(cfg);
  const knowledge = input.aiKnowledge;

  if (cfg.balance < MIN_TRADE_STAKE || !status.canTrade) {
    return {
      stakeAmount: 0,
      mtgStakeAmount: 0,
      worstCaseRisk: 0,
      riskPct: 0,
      convictionPct: 0,
      tier: 'BASE_MIN',
      tierLabel: cfg.balance === 0 && cfg.sessionTrades === 0 ? 'Set Balance' : 'Stopped',
      rationale:
        cfg.balance === 0 && cfg.sessionTrades === 0
          ? 'Enter new Balance, Target (TP) & SL to activate AI stake sizing.'
          : status.stopReason === 'TARGET_REACHED'
          ? 'Target Profit completed — trading halted.'
          : status.stopReason === 'STOP_LOSS_HIT'
          ? 'Stop Loss limit reached — capital protected.'
          : 'Balance below $1.00 minimum required per signal.',
    };
  }

  const learnedRiskPct =
    knowledge?.moneyManagement?.optimalRiskPct && Number.isFinite(knowledge.moneyManagement.optimalRiskPct)
      ? knowledge.moneyManagement.optimalRiskPct
      : 3.5;

  const accuracy = Math.max(50, Math.min(99, input.candidate?.accuracyScore ?? 76));
  const payout = input.candidate?.payout ?? 82;
  const payoutRatio = Math.max(0.5, payout / 100);
  const symProf = input.candidate?.symbol ? knowledge?.symbolProfiles?.[input.candidate.symbol] : undefined;
  const pairResolved = symProf ? symProf.wins + symProf.losses : 0;
  const globalStreak = knowledge?.currentStreak ?? 0;
  const globalWinRate = knowledge?.totalVerified && knowledge.totalVerified >= 5 ? knowledge.winRate : 60;

  // 1. Signal Certainty (0..1) from accuracy, pattern confluence & multi-group agreement
  let certainty = Math.max(0, Math.min(1, (accuracy - 68) / 26));
  if (input.candidate?.sequenceMatched) certainty += 0.08;
  if (
    typeof input.candidate?.blueprintAlignedGroups === 'number' &&
    input.candidate.blueprintAlignedGroups >= 4 &&
    (input.candidate.blueprintConflictScore ?? 0) <= 0.15
  ) {
    certainty += 0.08;
  } else if (
    typeof input.candidate?.blueprintAlignedGroups === 'number' &&
    input.candidate.blueprintAlignedGroups <= 1
  ) {
    certainty -= 0.08;
  }
  if ((input.candidate?.blueprintConflictScore ?? 0) >= 0.3) {
    certainty -= 0.12;
  }
  certainty = Math.max(0.05, Math.min(0.99, certainty));

  // 2. Market Edge Multiplier from payout, trend/zone quality, volatility & pair track record
  let marketDelta = 0;
  if (payout >= 88) marketDelta += 0.08;
  else if (payout >= 82) marketDelta += 0.03;
  else if (payout < 78) marketDelta -= 0.08;

  if (input.candidate?.structureTrend === 'RANGING') marketDelta -= 0.08;
  else if (input.candidate?.structureTrend) marketDelta += 0.06;

  if (input.candidate?.snrZone === 'MID_RANGE') marketDelta -= 0.08;
  else if (input.candidate?.snrZone) marketDelta += 0.04;

  if (input.candidate?.volatilityRegime === 'HIGH') marketDelta -= 0.25;
  else if (input.candidate?.volatilityRegime === 'HEALTHY') marketDelta += 0.06;

  if (pairResolved >= 2 && symProf) {
    if (symProf.winRate >= 72) marketDelta += 0.14;
    else if (symProf.winRate >= 58) marketDelta += 0.05;
    else if (symProf.winRate < 48) marketDelta -= 0.2;
  }
  if (globalStreak >= 3) marketDelta += 0.1;
  else if (globalStreak >= 1) marketDelta += 0.04;
  else if (globalStreak <= -1) marketDelta -= 0.16;

  const marketEdge = Math.max(0.65, Math.min(1.35, 1 + marketDelta));
  const convictionScore = Math.max(0, Math.min(1.25, certainty * marketEdge));
  const convictionPct = Math.round(certainty * 100);

  // 3. Target Profit Appetite: scales pace intelligently toward remaining TP
  const targetBasis = cfg.targetProfit > 0 ? Math.max(0, status.remainingTarget) : cfg.balance * 0.25;
  const targetRatio = targetBasis / Math.max(1, cfg.balance);
  const targetUrgency =
    targetRatio >= 0.75 ? 1.35 : targetRatio >= 0.35 ? 1.15 : targetRatio >= 0.15 ? 1.0 : 0.85;

  // 4. Risk Percentage & Tier Selection
  let effectiveRiskPct = learnedRiskPct;
  let tier: StakeGrowthTier = 'BASE_MIN';
  let tierLabel = 'Capital Guard ($1 Base)';
  const reasons: string[] = [];

  const inDrawdown = globalStreak <= -1 || cfg.sessionPnl < -0.5;
  const strongCompound =
    !inDrawdown &&
    (convictionScore >= 0.74 ||
      (globalWinRate >= 64 &&
        globalStreak >= 2 &&
        accuracy >= 82 &&
        (pairResolved < 2 || (symProf?.winRate ?? 0) >= 60)));

  if (inDrawdown) {
    effectiveRiskPct = Math.min(learnedRiskPct, 2.4);
    tier = 'BASE_MIN';
    tierLabel = 'Drawdown Guard';
    reasons.push('Drawdown protection -> conservative risk');
  } else if (strongCompound) {
    effectiveRiskPct = Math.min(20, Math.max(learnedRiskPct * 1.4, (7.5 + convictionScore * 9) * targetUrgency));
    tier = 'CONVICTION_HIGH';
    tierLabel = 'High-Conviction Compound';
    reasons.push(`${convictionPct}% sure · clean market edge`);
  } else if (convictionScore >= 0.45 && (cfg.balance >= 25 || targetRatio >= 0.35)) {
    effectiveRiskPct = Math.min(11, Math.max(learnedRiskPct, (4.2 + convictionScore * 4.8) * targetUrgency));
    tier = 'SCALED_MEDIUM';
    tierLabel = 'Target-Paced Growth';
    reasons.push(`${convictionPct}% setup · ${effectiveRiskPct.toFixed(1)}% TP pace`);
  } else {
    effectiveRiskPct = Math.max(2.5, Math.min(learnedRiskPct, 4.0));
    reasons.push('Steady 1-unit account builder');
  }

  // Account risk ceiling (when MTG is active, reserve room for recovery inside remaining SL)
  const mtgTotalFactor = input.mtgEnabled ? 1 + MTG_STAKE_MULTIPLIER : 1;
  const maxSafeBudget =
    status.remainingSl !== null
      ? Math.min(cfg.balance, Math.max(MIN_TRADE_STAKE, status.remainingSl))
      : cfg.balance;

  const targetRiskDollars = (cfg.balance * effectiveRiskPct) / 100;
  let rawStake = input.mtgEnabled
    ? targetRiskDollars / (tier === 'CONVICTION_HIGH' ? 1.5 : 1.75)
    : targetRiskDollars;

  // Target-Finish optimization: if close to completing target profit, size neatly to hit TP without over-risking
  if (cfg.targetProfit > 0 && status.remainingTarget > 0) {
    const exactFinishStake = status.remainingTarget / payoutRatio;
    if (exactFinishStake <= rawStake * 1.15 && exactFinishStake >= MIN_TRADE_STAKE) {
      rawStake = Math.min(rawStake, exactFinishStake);
      tierLabel = 'Target Finish';
      reasons.push(`Sized to complete remaining $${status.remainingTarget.toFixed(2)} TP`);
    }
  }

  // Cap primary stake so worst-case (stake + MTG) respects remaining SL headroom & balance
  const maxStakeWithinBudget = input.mtgEnabled
    ? Math.max(MIN_TRADE_STAKE, Math.floor(maxSafeBudget / mtgTotalFactor))
    : Math.max(MIN_TRADE_STAKE, Math.floor(maxSafeBudget));

  let stakeAmount = Math.max(MIN_TRADE_STAKE, Math.min(maxStakeWithinBudget, Math.round(rawStake)));
  // Ensure at least $1 minimum whenever balance >= $1
  stakeAmount = Math.max(MIN_TRADE_STAKE, Math.min(Math.floor(cfg.balance), stakeAmount));

  let mtgStakeAmount = 0;
  if (input.mtgEnabled) {
    const remainingAfterEntry = Math.max(0, roundMoney(cfg.balance - stakeAmount));
    if (remainingAfterEntry >= MIN_TRADE_STAKE) {
      const slRemainingAfterEntry =
        status.remainingSl !== null
          ? Math.max(0, roundMoney(status.remainingSl - stakeAmount))
          : remainingAfterEntry;
      const recoveryIdeal = Math.max(MIN_TRADE_STAKE, Math.round(stakeAmount * MTG_STAKE_MULTIPLIER));
      const allowedMtgCap = Math.min(
        Math.floor(remainingAfterEntry),
        status.remainingSl !== null && slRemainingAfterEntry >= MIN_TRADE_STAKE
          ? Math.floor(slRemainingAfterEntry)
          : Math.floor(remainingAfterEntry)
      );
      mtgStakeAmount = Math.max(
        MIN_TRADE_STAKE,
        Math.min(recoveryIdeal, Math.max(MIN_TRADE_STAKE, allowedMtgCap))
      );
      if (mtgStakeAmount > remainingAfterEntry) {
        mtgStakeAmount = Math.floor(remainingAfterEntry);
      }
    }
  }

  const worstCaseRisk = roundMoney(stakeAmount + mtgStakeAmount);
  const riskPct = Number(((worstCaseRisk / Math.max(1, cfg.balance)) * 100).toFixed(1));

  return {
    stakeAmount,
    mtgStakeAmount,
    worstCaseRisk,
    riskPct,
    convictionPct,
    tier,
    tierLabel,
    rationale: `${tierLabel}: $${stakeAmount.toFixed(0)} entry${
      mtgStakeAmount > 0 ? ` (MTG $${mtgStakeAmount.toFixed(0)})` : ''
    } · ${reasons[0] ?? 'Balanced compounding'}`,
  };
}

export function settleBankrollAfterSignal(
  rawBankroll: BankrollConfig,
  signal: Pick<
    SavedOtcSignal,
    | 'finalOutcome'
    | 'directOutcome'
    | 'mtgOutcome'
    | 'mtgEnabled'
    | 'payout'
    | 'netPnl'
    | 'stakeAmount'
    | 'mtgStakeAmount'
    | 'resultUnverified'
  > & { createdAtMs?: number },
  nowMs = Date.now()
): { bankroll: BankrollConfig; tradePnl: number; stopReason: BankrollStopReason } {
  const cfg = normalizeBankrollConfig(rawBankroll);
  // Ignore settlements from signals belonging to an older bankroll session before Refresh
  if (
    typeof cfg.sessionEpochMs === 'number' &&
    typeof signal.createdAtMs === 'number' &&
    signal.createdAtMs < cfg.sessionEpochMs
  ) {
    return {
      bankroll: cfg,
      tradePnl: 0,
      stopReason: getBankrollSessionStatus(cfg).stopReason,
    };
  }

  if (signal.finalOutcome === 'PENDING' || signal.resultUnverified) {
    return {
      bankroll: cfg,
      tradePnl: 0,
      stopReason: getBankrollSessionStatus(cfg).stopReason,
    };
  }

  const stake = typeof signal.stakeAmount === 'number' && signal.stakeAmount >= MIN_TRADE_STAKE
    ? signal.stakeAmount
    : MIN_TRADE_STAKE;
  const mtgStake =
    typeof signal.mtgStakeAmount === 'number' && signal.mtgStakeAmount >= MIN_TRADE_STAKE
      ? signal.mtgStakeAmount
      : Number((stake * MTG_STAKE_MULTIPLIER).toFixed(2));
  const payoutRatio = Math.max(0.1, (signal.payout || 80) / 100);

  let tradePnl = 0;
  if (signal.finalOutcome === 'DIRECT_WIN') {
    tradePnl = roundSignedMoney(stake * payoutRatio);
  } else if (signal.finalOutcome === 'MTG_WIN') {
    tradePnl = roundSignedMoney(mtgStake * payoutRatio - stake);
  } else if (signal.finalOutcome === 'LOSS') {
    const usedMtg = signal.mtgEnabled && signal.mtgOutcome === 'LOSS';
    tradePnl = roundSignedMoney(-(stake + (usedMtg ? mtgStake : 0)));
  } else if (signal.finalOutcome === 'DRAW') {
    tradePnl = signal.directOutcome === 'LOSS' && signal.mtgOutcome === 'DRAW' ? -stake : 0;
  }

  // Fallback to signal.netPnl if explicit custom value already set differently when stake was 1
  if (signal.stakeAmount === undefined && typeof signal.netPnl === 'number' && Number.isFinite(signal.netPnl)) {
    tradePnl = roundSignedMoney(signal.netPnl);
  }

  const nextBalance = roundMoney(Math.max(0, cfg.balance + tradePnl));
  const nextSessionPnl = roundSignedMoney(cfg.sessionPnl + tradePnl);
  const isWin = signal.finalOutcome === 'DIRECT_WIN' || signal.finalOutcome === 'MTG_WIN';
  const isLoss = signal.finalOutcome === 'LOSS';

  const preliminary: BankrollConfig = {
    ...cfg,
    balance: nextBalance,
    sessionPnl: nextSessionPnl,
    sessionTrades: cfg.sessionTrades + 1,
    sessionWins: cfg.sessionWins + (isWin ? 1 : 0),
    sessionLosses: cfg.sessionLosses + (isLoss ? 1 : 0),
    stopReason: 'NONE',
    lastUpdatedAtMs: nowMs,
  };

  const status = getBankrollSessionStatus(preliminary);
  return {
    bankroll: {
      ...preliminary,
      stopReason: status.stopReason,
    },
    tradePnl,
    stopReason: status.stopReason,
  };
}
