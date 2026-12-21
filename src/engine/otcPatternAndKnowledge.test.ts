import test from 'node:test';
import assert from 'node:assert/strict';
import { TickMarkType } from 'lightweight-charts';
import { classifyStrictCandle, evaluateEnhancedOtcConfluence } from './otcCandlePatterns.ts';
import {
  WEAK_TRAP_EXPIRY_MS,
  buildKnowledgeTransferContext,
  createInitialAiKnowledgeState,
  diagnoseLossCauseDetailed,
  evaluateAiKnowledgePlan,
  getAiKnowledgeInsights,
  learnFromSettledSignal,
  mergeAiKnowledgeStates,
  normalizeAiKnowledgeState,
  parseKnowledgeBackup,
  reconcileKnowledgeWithSignals,
  serializeKnowledgeBackup,
} from './aiKnowledgeEngine.ts';
import type { MarketStructureAnalysis } from './pyquotexStructure.ts';
import type { Candle, Timeframe, TrendState } from './types.ts';
import type { SavedOtcSignal } from '../services/firebaseClient.ts';
import { formatDhakaTickMark, formatDhakaTimeLabel } from '../components/ProfessionalOtcChart.tsx';

function makeCandle(time: number, open: number, high: number, low: number, close: number): Candle {
  return { time, open, high, low, close, complete: true };
}

const DEFAULT_TRENDS: Record<Timeframe, TrendState> = {
  '4h': 'RANGING',
  '1h': 'RANGING',
  '30m': 'RANGING',
  '15m': 'BEARISH',
  '5m': 'BEARISH',
  '1m': 'BEARISH',
};

function makeStructure(trend: 'BULLISH' | 'BEARISH' | 'RANGING'): MarketStructureAnalysis {
  return {
    trend,
    trendLabel: trend,
    swings: [],
    recentSequence: [],
    lastHigh: null,
    lastLow: null,
    prevHigh: null,
    prevLow: null,
    lastBreak: 'NONE',
    lastBreakPrice: null,
    supportLevel: 1.080,
    resistanceLevel: 1.095,
    higherHighCount: trend === 'BULLISH' ? 2 : 0,
    higherLowCount: trend === 'BULLISH' ? 2 : 0,
    lowerHighCount: trend === 'BEARISH' ? 2 : 0,
    lowerLowCount: trend === 'BEARISH' ? 2 : 0,
    summary: trend,
  };
}

test('classifyStrictCandle detects genuine Hammer/Doji and NEVER mislabels thick bodies with wicks as Hammer', () => {
  // True Doji (body <= 14%)
  const doji = classifyStrictCandle(makeCandle(60, 1.100, 1.105, 1.095, 1.1005));
  assert.equal(doji.isStrictDoji, true);
  assert.equal(doji.isStrictHammer, false);

  // True Hammer (small body 20% + 68% lower wick)
  const trueHammer = classifyStrictCandle(makeCandle(120, 1.108, 1.110, 1.100, 1.110));
  assert.equal(trueHammer.isStrictHammer, true);
  assert.equal(trueHammer.hammerKind, 'HAMMER');

  // Medium/thick bearish body (55% body + 40% wick) must NOT be called Hammer!
  const thickBodyWithWick = classifyStrictCandle(makeCandle(180, 1.108, 1.109, 1.099, 1.1025));
  assert.equal(thickBodyWithWick.isStrictHammer, false);
  assert.equal(thickBodyWithWick.isStrictDoji, false);
});

test('evaluateEnhancedOtcConfluence matches Red+Green+Green+Red -> DOWN and avoids if Hammer/Doji appears', () => {
  const historyBase: Candle[] = [
    makeCandle(60, 1.092, 1.093, 1.090, 1.091),
    makeCandle(120, 1.091, 1.092, 1.089, 1.090),
    makeCandle(180, 1.090, 1.091, 1.088, 1.089),
    makeCandle(240, 1.089, 1.090, 1.087, 1.088),
    makeCandle(300, 1.088, 1.089, 1.086, 1.087),
  ];

  // Clean R + G + G + R sequence (no Hammer, no Doji)
  const cleanSequence = [
    ...historyBase,
    makeCandle(360, 1.0875, 1.0880, 1.0840, 1.0845), // Red (solid body)
    makeCandle(420, 1.0845, 1.0868, 1.0842, 1.0864), // Green (solid body)
    makeCandle(480, 1.0864, 1.0888, 1.0861, 1.0884), // Green (solid body)
    makeCandle(540, 1.0884, 1.0888, 1.0852, 1.0858), // Red confirmation (solid body)
  ];

  const validRes = evaluateEnhancedOtcConfluence({
    candles1m: cleanSequence,
    trends: DEFAULT_TRENDS,
    structure: makeStructure('BEARISH'),
  });
  assert.equal(validRes.direction, 'DOWN');
  assert.equal(validRes.sequenceMatched, true);
  assert.equal(validRes.blockedByTrap, false);
  assert.ok(validRes.confidence >= 78);

  // Same R+G+G+R colors, EXCEPT Candle 2 is a strict Hammer -> must be avoided!
  const withHammerTrap = [
    ...historyBase,
    makeCandle(360, 1.0875, 1.0880, 1.0840, 1.0845), // Red
    makeCandle(420, 1.0860, 1.0865, 1.0810, 1.0864), // Strict Hammer (tiny body + long lower wick)
    makeCandle(480, 1.0864, 1.0888, 1.0861, 1.0884), // Green
    makeCandle(540, 1.0884, 1.0888, 1.0852, 1.0858), // Red
  ];
  const avoidedRes = evaluateEnhancedOtcConfluence({
    candles1m: withHammerTrap,
    trends: DEFAULT_TRENDS,
    structure: makeStructure('BEARISH'),
  });
  assert.equal(avoidedRes.direction, 'NEUTRAL');
  assert.equal(avoidedRes.blockedByTrap, true);
});

test('evaluateEnhancedOtcConfluence matches Green+Red+Red+Green -> UP when clean', () => {
  const historyBase: Candle[] = [
    makeCandle(60, 1.081, 1.082, 1.080, 1.0815),
    makeCandle(120, 1.0815, 1.0825, 1.0810, 1.0820),
    makeCandle(180, 1.0820, 1.0830, 1.0815, 1.0825),
    makeCandle(240, 1.0825, 1.0835, 1.0820, 1.0830),
    makeCandle(300, 1.0830, 1.0840, 1.0825, 1.0835),
  ];
  const bullSeq = [
    ...historyBase,
    makeCandle(360, 1.0835, 1.0865, 1.0832, 1.0860), // Green
    makeCandle(420, 1.0860, 1.0863, 1.0840, 1.0844), // Red
    makeCandle(480, 1.0844, 1.0847, 1.0825, 1.0829), // Red
    makeCandle(540, 1.0829, 1.0860, 1.0826, 1.0856), // Green
  ];
  const bullRes = evaluateEnhancedOtcConfluence({
    candles1m: bullSeq,
    trends: { ...DEFAULT_TRENDS, '5m': 'BULLISH', '15m': 'BULLISH', '1m': 'BULLISH' },
    structure: makeStructure('BULLISH'),
  });
  assert.equal(bullRes.direction, 'UP');
  assert.equal(bullRes.sequenceMatched, true);
  assert.equal(bullRes.blockedByTrap, false);
});

test('AI Knowledge diagnoses LOSS reasons, builds corrective plan, and avoids repeated losing setups', () => {
  let state = createInitialAiKnowledgeState();
  const makeLoss = (id: string, ts: number): SavedOtcSignal => ({
    id,
    symbol: 'EURUSD_otc',
    marketName: 'EUR/USD (OTC)',
    marketType: 'OTC',
    direction: 'CALL',
    entryTimeSec: Math.floor(ts / 1000),
    mtgTimeSec: Math.floor(ts / 1000) + 60,
    expiryTimeSec: Math.floor(ts / 1000) + 60,
    entryPrice: 1.085,
    exitPrice: 1.084,
    mtgExitPrice: 1.0835,
    confidence: 76,
    accuracyScore: 78,
    payout: 85,
    mode: 'FUNNEL_10M',
    trendLabel: 'BEARISH',
    reason: 'Test trade',
    confirmations: [],
    setupType: 'PULLBACK_RECLAIM',
    snrZone: 'MID_RANGE',
    trendContext: 'BEARISH',
    volatilityRegime: 'HEALTHY',
    directOutcome: 'LOSS',
    mtgOutcome: 'LOSS',
    finalOutcome: 'LOSS',
    netPnl: -3.2,
    mtgEnabled: true,
    createdAtMs: ts - 60_000,
    settledAtMs: ts,
  });

  const lossTs = 1_700_000_240_000;
  state = learnFromSettledSignal(state, makeLoss('sig-1', 1_700_000_120_000));
  state = learnFromSettledSignal(state, makeLoss('sig-2', lossTs));

  assert.equal(state.losses, 2);
  assert.equal(state.recentLossLessons[0].reasonCode, 'COUNTER_TREND_MIDRANGE');
  assert.ok(Boolean(state.recentLossLessons[0].whatWouldPrevent));
  assert.ok((state.recentLossLessons[0].fixChecklist?.length ?? 0) >= 2);
  assert.ok(state.symbolProfiles['EURUSD_otc'].avoidSetups.includes('PULLBACK_RECLAIM'));

  // Within 15 minutes of loss -> blocked under Weak / Avoided Traps
  const planDuringCooldown = evaluateAiKnowledgePlan(state, {
    symbol: 'EURUSD_otc',
    setupType: 'PULLBACK_RECLAIM',
    snrZone: 'MID_RANGE',
    trendContext: 'BEARISH',
    nowMs: lossTs + 60_000,
  });
  assert.equal(planDuringCooldown.avoid, true);
  assert.ok(planDuringCooldown.scoreDelta < 0);

  const insightsDuringCooldown = getAiKnowledgeInsights(state, lossTs + 60_000);
  assert.ok(insightsDuringCooldown.weakSetups.some((s) => s.key === 'PULLBACK_RECLAIM'));
  assert.ok(insightsDuringCooldown.weakPairs.some((p) => p.key === 'EURUSD_otc'));

  // After 15 minutes -> market & setup auto-clear from Weak / Avoided Traps & become eligible again
  const planAfter15m = evaluateAiKnowledgePlan(state, {
    symbol: 'EURUSD_otc',
    setupType: 'PULLBACK_RECLAIM',
    snrZone: 'MID_RANGE',
    trendContext: 'BEARISH',
    nowMs: lossTs + WEAK_TRAP_EXPIRY_MS + 1000,
  });
  assert.equal(planAfter15m.avoid, false);

  const insightsAfter15m = getAiKnowledgeInsights(state, lossTs + WEAK_TRAP_EXPIRY_MS + 1000);
  assert.equal(insightsAfter15m.weakSetups.length, 0);
  assert.equal(insightsAfter15m.weakPairs.length, 0);

  const diag = diagnoseLossCauseDetailed(makeLoss('sig-diag', lossTs));
  assert.equal(diag.reasonCode, 'COUNTER_TREND_MIDRANGE');
  assert.ok(diag.whatWouldPrevent.length > 10);
  assert.ok(diag.fixChecklist.length >= 2);
});

test('Chart Dhaka UTC+6 formatter shifts UTC timestamps by +6 hours accurately', () => {
  // 2026-12-20 06:05:00 UTC -> 12:05:00 UTC+6 Dhaka
  const utcSec = Math.floor(Date.UTC(2026, 11, 20, 6, 5, 0) / 1000);
  const label = formatDhakaTimeLabel(utcSec);
  const tick = formatDhakaTickMark(utcSec, TickMarkType.Time);
  assert.equal(tick, '12:05');
  assert.ok(label.includes('12:05:00') && label.includes('UTC+6'));
});

test('AI Knowledge v2 deduplicates WIN/LOSS/DRAW strictly, tracks Direct vs MTG & streaks, and migrates v1 safely', () => {
  const mkSig = (
    id: string,
    symbol: string,
    finalOutcome: SavedOtcSignal['finalOutcome'],
    setupType: string,
    netPnl: number,
    ts: number
  ): SavedOtcSignal => ({
    id,
    symbol,
    marketName: symbol,
    marketType: 'OTC',
    direction: 'CALL',
    entryTimeSec: Math.floor(ts / 1000),
    mtgTimeSec: Math.floor(ts / 1000) + 60,
    expiryTimeSec: Math.floor(ts / 1000) + 60,
    entryPrice: 1.08,
    exitPrice: 1.081,
    mtgExitPrice: null,
    confidence: 82,
    accuracyScore: 84,
    payout: 85,
    mode: 'AUTO_AI',
    trendLabel: 'BULLISH',
    reason: 'Aligned',
    confirmations: [],
    setupType,
    snrZone: 'AT_SUPPORT',
    trendContext: 'BULLISH',
    volatilityRegime: 'HEALTHY',
    directOutcome: finalOutcome === 'DIRECT_WIN' ? 'WIN' : finalOutcome === 'DRAW' ? 'DRAW' : 'LOSS',
    mtgOutcome: finalOutcome === 'MTG_WIN' ? 'WIN' : finalOutcome === 'LOSS' ? 'LOSS' : 'NOT_NEEDED',
    finalOutcome,
    netPnl,
    mtgEnabled: true,
    createdAtMs: ts - 60_000,
    settledAtMs: ts,
  });

  let s = createInitialAiKnowledgeState();
  const win1 = mkSig('w-1', 'AUDCAD_otc', 'DIRECT_WIN', 'BREAKOUT_RETEST', 1.7, 1_700_000_120_000);
  const win2 = mkSig('w-2', 'AUDCAD_otc', 'MTG_WIN', 'BREAKOUT_RETEST', 1.1, 1_700_000_240_000);
  const draw1 = mkSig('d-1', 'AUDCAD_otc', 'DRAW', 'BREAKOUT_RETEST', 0, 1_700_000_360_000);
  s = learnFromSettledSignal(s, win1);
  // Duplicate call on the SAME win MUST NOT double-count!
  s = learnFromSettledSignal(s, win1);
  s = learnFromSettledSignal(s, win2);
  s = learnFromSettledSignal(s, draw1);
  s = learnFromSettledSignal(s, draw1);

  assert.equal(s.totalVerified, 2);
  assert.equal(s.wins, 2);
  assert.equal(s.directWins, 1);
  assert.equal(s.mtgWins, 1);
  assert.equal(s.draws, 1);
  assert.equal(s.directWinRate, 50);
  assert.equal(s.winRate, 100);
  assert.equal(s.currentStreak, 2);
  assert.equal(s.maxWinStreak, 2);
  assert.equal(s.processedSignalIds.length, 3);

  // Merge two divergent devices without losing either pair's profile
  let deviceB = createInitialAiKnowledgeState();
  const lossB = mkSig('l-b', 'AXSUSD_otc', 'LOSS', 'RANGE_FADE', -2.0, 1_700_000_480_000);
  deviceB = learnFromSettledSignal(deviceB, lossB);
  const merged = mergeAiKnowledgeStates(s, deviceB);
  assert.ok(merged.symbolProfiles['AUDCAD_otc']);
  assert.ok(merged.symbolProfiles['AXSUSD_otc']);
  assert.ok(merged.processedSignalIds.includes('w-1'));
  assert.ok(merged.processedSignalIds.includes('l-b'));

  // Reconcile catches up missed settled signal without double-counting existing ones
  const missed = mkSig('w-missed', 'GBPNZD_otc', 'DIRECT_WIN', 'EMA_PULLBACK', 1.7, 1_700_000_600_000);
  const rec = reconcileKnowledgeWithSignals(merged, [win1, win2, lossB, missed]);
  assert.equal(rec.addedCount, 1);
  assert.ok(rec.nextState.symbolProfiles['GBPNZD_otc']);

  // Backup round-trip & corrupt rejection
  const raw = serializeKnowledgeBackup(rec.nextState);
  const restored = parseKnowledgeBackup(raw);
  assert.ok(restored);
  assert.equal(restored!.version, 2);
  assert.equal(parseKnowledgeBackup('{invalid-json'), null);
  assert.equal(parseKnowledgeBackup('{"hello":"world"}'), null);

  // Legacy v1 migration retains existing counters & profiles
  const migrated = normalizeAiKnowledgeState({
    version: 1,
    updatedAtMs: 1_700_000_000_000,
    totalVerified: 5,
    wins: 4,
    losses: 1,
    winRate: 80,
    setupStats: { PULLBACK: { wins: 4, losses: 1, draws: 0, winRate: 80, lastUpdatedAtMs: 1_700_000_000_000 } },
    zoneTrendStats: {},
    symbolProfiles: {},
    recentLossLessons: [],
    learnedRules: ['Keep rule'],
    latestPlanNote: 'Legacy note',
  });
  assert.equal(migrated.version, 2);
  assert.equal(migrated.wins, 4);
  assert.equal(migrated.setupStats['PULLBACK'].wins, 4);

  const insights = getAiKnowledgeInsights(rec.nextState);
  assert.ok(insights.topSetups.length >= 1);
  assert.ok(insights.confidenceCalibration.length >= 1);
});

test('buildKnowledgeTransferContext transfers prior model wins, losses, rules, weak setups, and lessons losslessly', () => {
  const emptyCtx = buildKnowledgeTransferContext(null, 'EURUSD_otc');
  assert.equal(emptyCtx.hasKnowledge, false);
  assert.equal(emptyCtx.totalVerified, 0);

  let state = createInitialAiKnowledgeState();
  const baseSig = (
    id: string,
    symbol: string,
    finalOutcome: SavedOtcSignal['finalOutcome'],
    setupType: string,
    ts: number
  ): SavedOtcSignal => ({
    id,
    symbol,
    marketName: symbol === 'EURUSD_otc' ? 'EUR/USD (OTC)' : 'GBP/USD (OTC)',
    marketType: 'OTC',
    direction: 'CALL',
    entryTimeSec: Math.floor(ts / 1000),
    mtgTimeSec: Math.floor(ts / 1000) + 60,
    expiryTimeSec: Math.floor(ts / 1000) + 60,
    entryPrice: 1.09,
    exitPrice: finalOutcome === 'LOSS' ? 1.089 : 1.091,
    mtgExitPrice: null,
    confidence: 80,
    accuracyScore: 82,
    payout: 86,
    mode: 'AUTO_AI',
    trendLabel: finalOutcome === 'LOSS' ? 'BEARISH' : 'BULLISH',
    reason: 'Model continuity check',
    confirmations: [],
    setupType,
    snrZone: finalOutcome === 'LOSS' ? 'MID_RANGE' : 'AT_SUPPORT',
    trendContext: finalOutcome === 'LOSS' ? 'BEARISH' : 'BULLISH',
    volatilityRegime: 'HEALTHY',
    directOutcome: finalOutcome === 'DIRECT_WIN' ? 'WIN' : 'LOSS',
    mtgOutcome: finalOutcome === 'LOSS' ? 'LOSS' : 'NOT_NEEDED',
    finalOutcome,
    netPnl: finalOutcome === 'LOSS' ? -2.0 : 1.72,
    mtgEnabled: true,
    createdAtMs: ts - 60_000,
    settledAtMs: ts,
  });

  state = learnFromSettledSignal(state, baseSig('kt-1', 'EURUSD_otc', 'DIRECT_WIN', 'EMA_PULLBACK', 1_700_000_120_000));
  state = learnFromSettledSignal(state, baseSig('kt-2', 'EURUSD_otc', 'DIRECT_WIN', 'EMA_PULLBACK', 1_700_000_240_000));
  state = learnFromSettledSignal(state, baseSig('kt-3', 'EURUSD_otc', 'LOSS', 'MID_FADE', 1_700_000_360_000));
  state = learnFromSettledSignal(state, baseSig('kt-4', 'EURUSD_otc', 'LOSS', 'MID_FADE', 1_700_000_480_000));

  const ctx = buildKnowledgeTransferContext(state, 'EURUSD_otc');
  assert.equal(ctx.hasKnowledge, true);
  assert.equal(ctx.totalVerified, 4);
  assert.equal(ctx.winRate, 50);
  assert.ok(ctx.symbolSummary?.includes('EUR/USD (OTC)'));
  assert.ok(ctx.symbolSummary?.includes('MID_FADE'));
  assert.ok(ctx.recentLessons.length >= 1);
  assert.ok(ctx.summaryPrompt.includes('Global Memory: 4 verified trades'));
  assert.ok(ctx.summaryPrompt.includes('Target Pair Memory'));
});

test('AI Knowledge 15m cooldown anchors strictly to lastLossAtMs so new wins never trigger false lockouts', () => {
  const t0 = 1_700_000_000_000;
  const mkTrade = (
    id: string,
    outcome: SavedOtcSignal['finalOutcome'],
    ts: number
  ): SavedOtcSignal => ({
    id,
    symbol: 'NZDUSD_otc',
    marketName: 'NZD/USD (OTC)',
    marketType: 'OTC',
    direction: 'CALL',
    entryTimeSec: Math.floor(ts / 1000),
    mtgTimeSec: Math.floor(ts / 1000) + 60,
    expiryTimeSec: Math.floor(ts / 1000) + 60,
    entryPrice: 0.61,
    exitPrice: outcome === 'LOSS' ? 0.609 : 0.611,
    mtgExitPrice: null,
    confidence: 82,
    accuracyScore: 84,
    payout: 86,
    mode: 'AUTO_AI',
    trendLabel: 'BULLISH',
    reason: 'Trend pullback',
    confirmations: ['EMA Align'],
    setupType: 'PULLBACK_RECLAIM',
    snrZone: 'AT_SUPPORT',
    trendContext: 'BULLISH',
    volatilityRegime: 'HEALTHY',
    directOutcome: outcome === 'DIRECT_WIN' ? 'WIN' : 'LOSS',
    mtgOutcome: outcome === 'LOSS' ? 'LOSS' : 'NOT_NEEDED',
    finalOutcome: outcome,
    netPnl: outcome === 'LOSS' ? -1.0 : 0.86,
    mtgEnabled: true,
    createdAtMs: ts - 60_000,
    settledAtMs: ts,
  });

  // Two old losses settled > 25 minutes ago -> expired 15m cooldown
  let state = createInitialAiKnowledgeState();
  state = learnFromSettledSignal(state, mkTrade('old-l1', 'LOSS', t0));
  state = learnFromSettledSignal(state, mkTrade('old-l2', 'LOSS', t0 + 60_000));

  // Then a fresh WIN settled just 1 minute ago (overall setup winRate still < 50%: 1W / 2L = 33%)
  const winTs = t0 + 30 * 60_000;
  state = learnFromSettledSignal(state, mkTrade('fresh-w1', 'DIRECT_WIN', winTs));

  // Checking 2 minutes after the WIN: must NOT put setup back on 15m loss cooldown!
  const insights = getAiKnowledgeInsights(state, winTs + 120_000);
  assert.equal(insights.weakSetups.some((x) => x.key === 'PULLBACK_RECLAIM'), false);

  const plan = evaluateAiKnowledgePlan(state, {
    symbol: 'GBPUSD_otc',
    setupType: 'PULLBACK_RECLAIM',
    snrZone: 'AT_SUPPORT',
    trendContext: 'BULLISH',
    nowMs: winTs + 120_000,
  });
  assert.equal(plan.avoid, false);
});

test('GlobalTrapGuard applies loss fix learned on one market across ALL markets and survives merge', () => {
  const t0 = 1_700_050_000_000;
  const snrLoss = (id: string, symbol: string, marketName: string, ts: number): SavedOtcSignal => ({
    id,
    symbol,
    marketName,
    marketType: 'OTC',
    direction: 'PUT',
    entryTimeSec: Math.floor(ts / 1000),
    mtgTimeSec: Math.floor(ts / 1000) + 60,
    expiryTimeSec: Math.floor(ts / 1000) + 60,
    entryPrice: 1.08,
    exitPrice: 1.082,
    mtgExitPrice: null,
    confidence: 78,
    accuracyScore: 80,
    payout: 86,
    mode: 'AUTO_AI',
    trendLabel: 'RANGING',
    reason: 'Resistance bounce',
    confirmations: [],
    setupType: 'REVERSAL',
    snrZone: 'AT_RESISTANCE',
    trendContext: 'RANGING',
    volatilityRegime: 'HEALTHY',
    directOutcome: 'LOSS',
    mtgOutcome: 'LOSS',
    finalOutcome: 'LOSS',
    netPnl: -3.2,
    mtgEnabled: true,
    createdAtMs: ts - 60_000,
    settledAtMs: ts,
  });

  let state = createInitialAiKnowledgeState();
  state = learnFromSettledSignal(state, snrLoss('lin-1', 'LINUSD_otc', 'Chainlink (OTC)', t0));

  // Unrelated pair EURCHF_otc (zero losses of its own!) must be blocked globally within 15m for AT_RESISTANCE breakthrough risk
  const otherPairDuringCooldown = evaluateAiKnowledgePlan(state, {
    symbol: 'EURCHF_otc',
    setupType: 'TREND_CONTINUATION',
    snrZone: 'AT_RESISTANCE',
    trendContext: 'BULLISH',
    nowMs: t0 + 5 * 60_000,
  });
  assert.equal(otherPairDuringCooldown.avoid, true);
  assert.ok(otherPairDuringCooldown.avoidReason?.includes('Global all-market fix'));
  assert.ok(otherPairDuringCooldown.scoreDelta < -10);

  // Record a second global SNR_BREAKTHROUGH loss on EURCHF_otc -> after 15m expiry, AUDCAD_otc still gets lasting global tightening penalty
  state = learnFromSettledSignal(state, snrLoss('chf-2', 'EURCHF_otc', 'EUR/CHF (OTC)', t0 + 60_000));
  const afterExpiry = evaluateAiKnowledgePlan(state, {
    symbol: 'AUDCAD_otc',
    setupType: 'TREND_CONTINUATION',
    snrZone: 'AT_RESISTANCE',
    trendContext: 'BULLISH',
    nowMs: t0 + WEAK_TRAP_EXPIRY_MS + 5 * 60_000,
  });
  assert.equal(afterExpiry.avoid, false);
  assert.ok(afterExpiry.scoreDelta <= -6);

  // Global guard survives lossless merge and surfaces in insights
  const merged = mergeAiKnowledgeStates(createInitialAiKnowledgeState(), state);
  const insights = getAiKnowledgeInsights(merged, t0 + 5 * 60_000);
  const guard = insights.globalFixes.find((g) => g.key === 'SNR_BREAKTHROUGH::AT_RESISTANCE');
  assert.ok(guard);
  assert.equal(guard.lossCount, 2);
  assert.equal(guard.affectedCount, 2);
  assert.equal(guard.cooldownActive, true);
  assert.ok(state.recentLossLessons[0].correctiveAction.includes('ALL markets'));
});
