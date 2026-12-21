import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MIN_TRADE_STAKE,
  computeAiTradeStake,
  createDefaultBankrollConfig,
  getBankrollSessionStatus,
  resetBankrollFreshSession,
  settleBankrollAfterSignal,
  startBankrollSession,
} from './bankrollManager.ts';
import {
  createInitialAiKnowledgeState,
  learnFromSettledSignal,
  recordBankrollSessionOutcomeToKnowledge,
} from './aiKnowledgeEngine.ts';
import type { SavedOtcSignal } from '../services/firebaseClient.ts';

function makeSignal(
  overrides: Partial<SavedOtcSignal> & { finalOutcome: SavedOtcSignal['finalOutcome'] }
): SavedOtcSignal {
  return {
    id: overrides.id ?? 'sig-test-1',
    symbol: overrides.symbol ?? 'EURUSD_otc',
    marketName: overrides.marketName ?? 'EUR/USD (OTC)',
    marketType: 'OTC',
    direction: overrides.direction ?? 'CALL',
    entryTimeSec: 1_700_000_000,
    mtgTimeSec: 1_700_000_060,
    expiryTimeSec: 1_700_000_060,
    entryPrice: 1.085,
    exitPrice: 1.086,
    mtgExitPrice: null,
    confidence: 80,
    accuracyScore: 82,
    payout: 85,
    mode: 'AUTO_AI',
    trendLabel: 'BULLISH',
    reason: 'Setup aligned',
    confirmations: [],
    setupType: 'PULLBACK_RECLAIM',
    snrZone: 'AT_SUPPORT',
    trendContext: 'BULLISH',
    volatilityRegime: 'HEALTHY',
    directOutcome: overrides.finalOutcome === 'DIRECT_WIN' ? 'WIN' : 'LOSS',
    mtgOutcome: overrides.finalOutcome === 'MTG_WIN' ? 'WIN' : overrides.finalOutcome === 'LOSS' ? 'LOSS' : 'NOT_NEEDED',
    netPnl: 0,
    mtgEnabled: false,
    stakeAmount: 1,
    createdAtMs: 1_700_000_000_000,
    settledAtMs: 1_700_000_060_000,
    ...overrides,
  };
}

test('computeAiTradeStake enforces strict $1 minimum whenever balance >= $1 and stops below $1', () => {
  const lowCfg = startBankrollSession({
    ...createDefaultBankrollConfig(),
    balance: 0.75,
    targetProfit: 10,
    stopLoss: 5,
  });
  const stoppedStake = computeAiTradeStake({ bankroll: lowCfg, mtgEnabled: true });
  assert.equal(stoppedStake.stakeAmount, 0);

  const smallCfg = startBankrollSession({
    ...createDefaultBankrollConfig(),
    balance: 20,
    targetProfit: 10,
    stopLoss: 6,
  });
  const validStake = computeAiTradeStake({ bankroll: smallCfg, mtgEnabled: true });
  assert.ok(validStake.stakeAmount >= MIN_TRADE_STAKE);
  assert.ok(validStake.stakeAmount + validStake.mtgStakeAmount <= smallCfg.balance);
});

test('Wins grow balance, shrink remaining target, and auto-stop on TARGET_REACHED', () => {
  let br = startBankrollSession({
    ...createDefaultBankrollConfig(),
    balance: 20,
    targetProfit: 5,
    stopLoss: 6,
  });

  // 1st win: $4 stake @ 80% payout => +$3.20 profit (remaining TP becomes $1.80)
  const r1 = settleBankrollAfterSignal(
    br,
    makeSignal({
      finalOutcome: 'DIRECT_WIN',
      payout: 80,
      stakeAmount: 4,
      mtgEnabled: false,
    })
  );
  br = r1.bankroll;
  assert.equal(r1.tradePnl, 3.2);
  assert.equal(br.balance, 23.2);
  const s1 = getBankrollSessionStatus(br);
  assert.equal(s1.remainingTarget, 1.8);
  assert.equal(s1.canTrade, true);

  // 2nd win: $3 stake @ 80% payout => +$2.40 (total +$5.60 >= $5 TP)
  const r2 = settleBankrollAfterSignal(
    br,
    makeSignal({
      id: 'sig-test-2',
      finalOutcome: 'DIRECT_WIN',
      payout: 80,
      stakeAmount: 3,
      mtgEnabled: false,
    })
  );
  assert.equal(r2.stopReason, 'TARGET_REACHED');
  assert.equal(getBankrollSessionStatus(r2.bankroll).remainingTarget, 0);
  assert.equal(getBankrollSessionStatus(r2.bankroll).canTrade, false);
});

test('Losses reduce SL headroom and auto-stop immediately on STOP_LOSS_HIT', () => {
  let br = startBankrollSession({
    ...createDefaultBankrollConfig(),
    balance: 20,
    targetProfit: 15,
    stopLoss: 4,
  });

  const r1 = settleBankrollAfterSignal(
    br,
    makeSignal({
      finalOutcome: 'LOSS',
      stakeAmount: 1,
      mtgStakeAmount: 2,
      mtgEnabled: true,
    })
  );
  br = r1.bankroll;
  assert.equal(r1.tradePnl, -3);
  assert.equal(br.balance, 17);
  assert.equal(getBankrollSessionStatus(br).remainingSl, 1);
  assert.equal(r1.stopReason, 'NONE');

  // 2nd loss ($1) exhausts SL ($4 loss vs $4 SL limit)
  const r2 = settleBankrollAfterSignal(
    br,
    makeSignal({
      id: 'sig-loss-2',
      finalOutcome: 'LOSS',
      stakeAmount: 1,
      mtgEnabled: false,
    })
  );
  assert.equal(r2.stopReason, 'STOP_LOSS_HIT');
  assert.equal(getBankrollSessionStatus(r2.bankroll).canTrade, false);
});

test('AI stake scales up on win streaks & compounding tier and updates AI Knowledge Money Management', () => {
  let knowledge = createInitialAiKnowledgeState();
  for (let i = 1; i <= 5; i += 1) {
    knowledge = learnFromSettledSignal(
      knowledge,
      makeSignal({
        id: `win-comp-${i}`,
        finalOutcome: 'DIRECT_WIN',
        stakeAmount: 2,
        stakeTier: 'CONVICTION_HIGH',
        netPnl: 1.7,
        settledAtMs: 1_700_000_000_000 + i * 60_000,
      })
    );
  }
  knowledge = recordBankrollSessionOutcomeToKnowledge(knowledge, 'TARGET_REACHED', 8.5, 1_700_000_500_000);
  assert.equal(knowledge.moneyManagement?.targetHitsCount, 1);
  assert.equal(knowledge.moneyManagement?.stakeTierStats.CONVICTION_HIGH.wins, 5);

  const bigBr = startBankrollSession({
    ...createDefaultBankrollConfig(),
    balance: 150,
    targetProfit: 40,
    stopLoss: 25,
  });
  const decision = computeAiTradeStake({
    bankroll: bigBr,
    candidate: {
      symbol: 'EURUSD_otc',
      marketName: 'EUR/USD (OTC)',
      accuracyScore: 88,
      payout: 85,
      setupType: 'PULLBACK_RECLAIM',
    },
    mtgEnabled: false,
    aiKnowledge: knowledge,
  });
  assert.equal(decision.tier, 'CONVICTION_HIGH');
  assert.ok(decision.stakeAmount > MIN_TRADE_STAKE);
});

test('resetBankrollFreshSession clears prior session completely and ignores pre-refresh signal settlements', () => {
  const tOld = 1_700_000_000_000;
  const tRefresh = 1_700_000_500_000;
  const fresh = resetBankrollFreshSession(tRefresh);

  assert.equal(fresh.balance, 0);
  assert.equal(fresh.targetProfit, 0);
  assert.equal(fresh.stopLoss, 0);
  assert.equal(fresh.sessionPnl, 0);
  assert.equal(fresh.sessionTrades, 0);
  assert.equal(fresh.stopReason, 'NONE');
  assert.equal(getBankrollSessionStatus(fresh).stopReason, 'NONE');

  // Enter brand-new balance / TP / SL
  const newSession = startBankrollSession(
    { ...fresh, balance: 50, targetProfit: 30, stopLoss: 15 },
    tRefresh + 1000
  );
  // Pre-refresh signal settling late MUST NOT touch the refreshed session
  const ignored = settleBankrollAfterSignal(
    newSession,
    makeSignal({
      id: 'old-pre-refresh-loss',
      finalOutcome: 'LOSS',
      stakeAmount: 10,
      createdAtMs: tOld,
    })
  );
  assert.equal(ignored.tradePnl, 0);
  assert.equal(ignored.bankroll.balance, 50);
  assert.equal(ignored.bankroll.sessionTrades, 0);
});

test('AI stake dynamically sizes larger for high-surety market setups + ambitious Target Profit', () => {
  const br = startBankrollSession({
    ...createDefaultBankrollConfig(),
    balance: 60,
    targetProfit: 45,
    stopLoss: 25,
  });

  const cautious = computeAiTradeStake({
    bankroll: br,
    candidate: {
      symbol: 'GBPUSD_otc',
      marketName: 'GBP/USD (OTC)',
      accuracyScore: 73,
      payout: 77,
      setupType: 'MID_FADE',
      structureTrend: 'RANGING',
      snrZone: 'MID_RANGE',
      volatilityRegime: 'HIGH',
      blueprintAlignedGroups: 1,
      blueprintConflictScore: 0.35,
    },
    mtgEnabled: false,
  });

  const highSurety = computeAiTradeStake({
    bankroll: br,
    candidate: {
      symbol: 'EURUSD_otc',
      marketName: 'EUR/USD (OTC)',
      accuracyScore: 90,
      payout: 90,
      setupType: 'PULLBACK_RECLAIM',
      sequenceMatched: true,
      structureTrend: 'BULLISH',
      snrZone: 'AT_SUPPORT',
      volatilityRegime: 'HEALTHY',
      blueprintAlignedGroups: 4,
      blueprintConflictScore: 0.08,
    },
    mtgEnabled: false,
  });

  assert.equal(highSurety.tier, 'CONVICTION_HIGH');
  assert.ok(highSurety.convictionPct > cautious.convictionPct);
  assert.ok(highSurety.stakeAmount > cautious.stakeAmount);
  assert.ok(highSurety.stakeAmount >= 8);
});
