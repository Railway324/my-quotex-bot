import type { PersistentAiKnowledgeState } from './aiKnowledgeEngine';
import type { SavedOtcSignal } from '../services/firebaseClient';
import { MTG_STAKE_MULTIPLIER, type RankedOtcCandidate } from './otcAnalysisScheduler';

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
  lastUpdatedAtMs: number;
}

export interface AiStakeDecision {
  stakeAmount: number;
  mtgStakeAmount: number;
  worstCaseRisk: number;
  riskPct: number;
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
    lastUpdatedAtMs: Date.now(),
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
  } else if (cfg.balance < MIN_TRADE_STAKE) {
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
 * Enforces strict $1.00 minimum per signal, protects Stop Loss headroom,
 * scales gradually during compounding growth, and drops to $1 survival on drawdowns.
 */
export function computeAiTradeStake(input: {
  bankroll: BankrollConfig;
  candidate?: Pick<RankedOtcCandidate, 'symbol' | 'marketName' | 'accuracyScore' | 'payout' | 'setupType'> | null;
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
      tier: 'BASE_MIN',
      tierLabel: 'Stopped',
      rationale:
        status.stopReason === 'TARGET_REACHED'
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

  const accuracy = input.candidate?.accuracyScore ?? 76;
  const payout = input.candidate?.payout ?? 82;
  const payoutRatio = Math.max(0.5, payout / 100);
  const symProf = input.candidate?.symbol ? knowledge?.symbolProfiles?.[input.candidate.symbol] : undefined;
  const pairResolved = symProf ? symProf.wins + symProf.losses : 0;
  const globalStreak = knowledge?.currentStreak ?? 0;
  const globalWinRate = knowledge?.totalVerified && knowledge.totalVerified >= 5 ? knowledge.winRate : 60;

  // Determine risk budget based on compounding vs drawdown protection
  let effectiveRiskPct = learnedRiskPct;
  let tier: StakeGrowthTier = 'BASE_MIN';
  let tierLabel = 'Capital Guard ($1 Base)';
  const reasons: string[] = [];

  const inDrawdown = globalStreak <= -1 || cfg.sessionPnl < -0.5;
  const strongCompound =
    !inDrawdown &&
    globalWinRate >= 64 &&
    globalStreak >= 2 &&
    accuracy >= 82 &&
    (pairResolved < 2 || (symProf?.winRate ?? 0) >= 60);

  if (inDrawdown) {
    effectiveRiskPct = Math.min(learnedRiskPct, 2.2);
    tier = 'BASE_MIN';
    tierLabel = 'Drawdown Guard';
    reasons.push('Drawdown recovery -> safe minimum risk');
  } else if (strongCompound) {
    effectiveRiskPct = Math.min(5.5, learnedRiskPct * 1.3);
    tier = 'CONVICTION_HIGH';
    tierLabel = 'High-Conviction Compound';
    reasons.push(`${globalStreak}W streak & ${Math.round(accuracy)}% confluence`);
  } else if (cfg.balance >= 40 && globalWinRate >= 56 && accuracy >= 76) {
    tier = 'SCALED_MEDIUM';
    tierLabel = 'Steady Growth';
    reasons.push(`${effectiveRiskPct.toFixed(1)}% steady account compounding`);
  } else {
    reasons.push('Steady 1-unit account builder');
  }

  // Account risk ceiling (when MTG is active, 1st entry + MTG ~ 3.2x stake; scale first stake conservatively)
  const mtgTotalFactor = input.mtgEnabled ? 1 + MTG_STAKE_MULTIPLIER : 1;
  const maxSafeBudget =
    status.remainingSl !== null
      ? Math.min(cfg.balance, Math.max(MIN_TRADE_STAKE, status.remainingSl))
      : cfg.balance;

  const targetRiskDollars = (cfg.balance * effectiveRiskPct) / 100;
  let rawStake = input.mtgEnabled
    ? targetRiskDollars / 1.8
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

  // Cap primary stake so worst-case (stake + MTG) stays inside SL headroom & balance when possible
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
      // Never exceed remaining account balance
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
  >,
  nowMs = Date.now()
): { bankroll: BankrollConfig; tradePnl: number; stopReason: BankrollStopReason } {
  const cfg = normalizeBankrollConfig(rawBankroll);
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
