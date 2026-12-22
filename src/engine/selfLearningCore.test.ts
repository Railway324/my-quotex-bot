import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  analyzeSettledTrade,
  buildAssistProfile,
  calculateBreakEvenWinRate,
  calculateExpectedValue,
  countIndependentSamples,
  createEmptySelfLearningState,
  createSignalSnapshot,
  detectConceptDrift,
  detectMarketRegime,
  evaluateAdaptiveSignalDecision,
  evaluateAssistCandidate,
  evaluateCounterfactualResearch,
  findSimilarHistoricalPatterns,
  trainAndValidateCandidateModel,
  transitionKnowledgeStatus,
  verifySignalSettlement,
} from './selfLearningCore.ts';
import type { CandleWindowItem } from './selfLearningTypes.ts';
import { SelfLearningStore } from '../server/selfLearningStore.ts';

function buildCandles(count: number, startPrice: number, step: number, baseSec = 1730000000): CandleWindowItem[] {
  const out: CandleWindowItem[] = [];
  let p = startPrice;
  for (let i = 0; i < count; i++) {
    const o = p;
    const c = o + step + (i % 3 === 0 ? step * 0.2 : -step * 0.1);
    const hi = Math.max(o, c) + Math.abs(step) * 0.6 + 0.0001;
    const lo = Math.min(o, c) - Math.abs(step) * 0.6 - 0.0001;
    out.push({ time: baseSec + i * 60, open: o, high: hi, low: lo, close: c, complete: true });
    p = c;
  }
  return out;
}

test('EV & break-even formulas match exact payout math and handle unknown payout', () => {
  assert.equal(calculateBreakEvenWinRate(80), 0.5556);
  const ev = calculateExpectedValue({ winProbability: 0.6, payoutPct: 80 });
  assert.equal(ev.status, 'VALID');
  assert.equal(ev.ev, 0.08);
  const unknown = calculateExpectedValue({ winProbability: 0.6, payoutPct: null });
  assert.equal(unknown.status, 'UNKNOWN_PAYOUT');
  assert.equal(unknown.ev, null);
});

test('immutable snapshot creation and WIN/LOSS/DRAW/DATA_ERROR settlement never turn missing price into LOSS', () => {
  const snap = createSignalSnapshot({
    signalId: 'sig_1',
    userId: 'u1',
    symbol: 'EURUSD_otc',
    marketName: 'EUR/USD OTC',
    marketType: 'OTC',
    timeframeSec: 60,
    expirySec: 60,
    entryTimeSec: 1730001000,
    entryPrice: 1.1,
    payoutPct: 80,
    originalStrategyDirection: 'CALL',
    publishedDirection: 'CALL',
    finalDecision: 'BUY',
    originalConfidence: 76,
    marketTrend: 'STRONG_BULLISH',
    marketStructure: 'TREND_CONTINUATION',
    marketRegime: 'STRONG_BULLISH|NORMAL_VOLATILITY|TREND_CONTINUATION',
    candleComplete: true,
    dataQualityScore: 90,
    strategyName: 'TREND_PULLBACK',
    operatingModeAtDecision: 'LEARNING_ONLY',
  });
  assert.equal(snap.immutable, true);
  assert.equal(snap.expectedExpirySec, 1730001060);

  const winRes = verifySignalSettlement({
    snapshot: snap,
    verifiedSettlementPrice: 1.101,
    settlementTimestampSec: 1730001060,
    instrumentVerified: true,
    marketTypeVerified: true,
    feedFreshAtSettlement: true,
    dataSource: 'pyquotex',
  });
  assert.equal(winRes.status, 'WIN');
  assert.equal(winRes.netPnlUnit, 0.8);

  const lossRes = verifySignalSettlement({
    snapshot: snap,
    verifiedSettlementPrice: 1.099,
    settlementTimestampSec: 1730001060,
    instrumentVerified: true,
    marketTypeVerified: true,
    feedFreshAtSettlement: true,
    dataSource: 'pyquotex',
  });
  assert.equal(lossRes.status, 'LOSS');
  assert.equal(lossRes.netPnlUnit, -1);

  const drawRes = verifySignalSettlement({
    snapshot: snap,
    verifiedSettlementPrice: 1.1,
    settlementTimestampSec: 1730001060,
    instrumentVerified: true,
    marketTypeVerified: true,
    feedFreshAtSettlement: true,
    dataSource: 'pyquotex',
  });
  assert.equal(drawRes.status, 'DRAW');
  assert.equal(drawRes.netPnlUnit, 0);

  // Missing price -> DATA_ERROR, excludedFromTraining=true (NEVER LOSS!)
  const missRes = verifySignalSettlement({
    snapshot: snap,
    verifiedSettlementPrice: null,
    settlementTimestampSec: null,
    instrumentVerified: true,
    marketTypeVerified: true,
    feedFreshAtSettlement: false,
    dataSource: 'pyquotex',
  });
  assert.equal(missRes.status, 'DATA_ERROR');
  assert.equal(missRes.excludedFromTraining, true);

  // Stale substitute timestamp rejected -> UNKNOWN
  const staleRes = verifySignalSettlement({
    snapshot: snap,
    verifiedSettlementPrice: 1.09,
    settlementTimestampSec: 1730002500,
    instrumentVerified: true,
    marketTypeVerified: true,
    feedFreshAtSettlement: true,
    dataSource: 'pyquotex',
  });
  assert.equal(staleRes.status, 'UNKNOWN');
  assert.equal(staleRes.excludedFromTraining, true);
});

test('Scenario A & B: single loss or win never auto-reverses and never activates a live rule', () => {
  const tmpFile = path.join(os.tmpdir(), `sl-test-${Date.now()}-${Math.random().toString(36).slice(2)}.json`);
  const store = new SelfLearningStore({ filePath: tmpFile });
  try {
    const rec = store.recordSnapshot({
      signalId: 'single_loss_1',
      userId: 'u1',
      symbol: 'EURUSD_otc',
      marketName: 'EUR/USD OTC',
      marketType: 'OTC',
      timeframeSec: 60,
      expirySec: 60,
      entryTimeSec: 1730001000,
      entryPrice: 1.1,
      payoutPct: 80,
      direction: 'CALL',
      originalConfidence: 74,
      strategyName: 'TREND_CONT',
      candles: buildCandles(35, 1.1, 0.0002),
    });
    assert.equal(rec.created, true);
    const v1 = store.verifyAndAnalyzeResult({
      signalId: 'single_loss_1',
      verifiedSettlementPrice: 1.099,
      settlementTimestampSec: 1730001060,
      dataSource: 'pyquotex',
    });
    assert.equal(v1.result?.status, 'LOSS');
    // Duplicate verification prevented (idempotent!)
    const vDup = store.verifyAndAnalyzeResult({
      signalId: 'single_loss_1',
      verifiedSettlementPrice: 1.105,
      settlementTimestampSec: 1730001060,
      dataSource: 'pyquotex',
    });
    assert.equal(vDup.duplicate, true);
    assert.equal(vDup.result?.status, 'LOSS');

    // No ACTIVE knowledge rule created from a single loss
    assert.equal(store.getState().ai_knowledge_base.filter((k) => k.status === 'ACTIVE').length, 0);
    assert.equal(store.getState().ai_knowledge_base[0]?.status, 'OBSERVED');

    // Evaluate similar next CALL setup -> NEVER blind-reverses to SELL
    const ctx = detectMarketRegime({
      signalId: 'next_1',
      symbol: 'EURUSD_otc',
      marketType: 'OTC',
      timeframeSec: 60,
      candles: buildCandles(35, 1.1, 0.0002),
      direction: 'CALL',
    });
    const nextEval = evaluateAdaptiveSignalDecision({
      state: store.getState(),
      symbol: 'EURUSD_otc',
      marketName: 'EUR/USD OTC',
      marketType: 'OTC',
      timeframeSec: 60,
      expirySec: 60,
      payoutPct: 80,
      originalDirection: 'CALL',
      originalConfidence: 74,
      strategyName: 'TREND_CONT',
      context: ctx,
      confirmations: ['EMA aligned'],
      dataQualityScore: 88,
      candleComplete: true,
    });
    assert.equal(nextEval.finalDecision, 'BUY');
    assert.equal(nextEval.explanation.neverAutoReversed, true);
  } finally {
    store.stopBackgroundWorker();
    if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
    if (fs.existsSync(`${tmpFile}.bak.json`)) fs.unlinkSync(`${tmpFile}.bak.json`);
  }
});

test('knowledge lifecycle enforces strict step-by-step approval and blocks shortcut activation', () => {
  const base = {
    knowledgeId: 'kb_test',
    title: 'Test Rule',
    description: 'Desc',
    category: 'REPEATED_MISTAKE' as const,
    marketScope: 'ALL_OTC',
    marketType: 'OTC' as const,
    timeframeSec: 60,
    expirySec: 60,
    marketRegime: 'ALL',
    applicableConditions: [],
    requiredConfirmations: [],
    directionBias: 'AVOID_BUY' as const,
    supportingSampleCount: 10,
    independentSampleCount: 10,
    winCount: 2,
    lossCount: 8,
    drawCount: 0,
    estimatedWinProb: 0.2,
    estimatedLossProb: 0.8,
    expectedValue: -0.64,
    uncertaintyHalfWidth: 0.2,
    historicalValidationWinRate: null,
    forwardTestWinRate: null,
    recentPerformanceWinRate: null,
    evidenceStrength: 'WEAK' as const,
    status: 'OBSERVED' as const,
    version: 1,
    parentVersion: null,
    createdAtUtc: new Date().toISOString(),
    lastValidatedAtUtc: null,
    reviewAfterUtc: new Date().toISOString(),
    expiresAtUtc: null,
    lastTransitionReason: 'init',
    sourceSignalIds: [],
  };

  // Illegal jump OBSERVED -> ACTIVE blocked
  assert.equal(transitionKnowledgeStatus({ record: base, toStatus: 'ACTIVE', actor: 'admin', reason: 'skip' }).ok, false);

  const s1 = transitionKnowledgeStatus({ record: base, toStatus: 'CANDIDATE', actor: 'admin', reason: '1' });
  assert.equal(s1.ok, true);
  if (!s1.ok) return;
  const s2 = transitionKnowledgeStatus({ record: s1.record, toStatus: 'TESTING', actor: 'admin', reason: '2' });
  assert.equal(s2.ok, true);
  if (!s2.ok) return;
  const s3 = transitionKnowledgeStatus({ record: s2.record, toStatus: 'VALIDATED', actor: 'admin', reason: '3' });
  assert.equal(s3.ok, true);
  if (!s3.ok) return;
  const s4 = transitionKnowledgeStatus({ record: s3.record, toStatus: 'APPROVED', actor: 'admin', reason: '4' });
  assert.equal(s4.ok, true);
  if (!s4.ok) return;
  const s5 = transitionKnowledgeStatus({ record: s4.record, toStatus: 'ACTIVE', actor: 'admin', reason: '5' });
  assert.equal(s5.ok, true);
  if (!s5.ok) return;
  assert.equal(s5.record.status, 'ACTIVE');
  assert.equal(s5.record.version, 6);
});

test('OTC and REAL market knowledge are strictly isolated and overlapping windows deduplicated', () => {
  assert.equal(
    countIndependentSamples([
      { entryTimeSec: 1000, expirySec: 120 },
      { entryTimeSec: 1050, expirySec: 120 }, // overlaps!
      { entryTimeSec: 1200, expirySec: 120 }, // independent
    ]),
    2
  );

  const st = createEmptySelfLearningState();
  const baseCandles = buildCandles(32, 1.2, 0.0002);
  for (let i = 0; i < 6; i++) {
    const t = 1730000000 + i * 300;
    const snap = createSignalSnapshot({
      signalId: `otc_${i}`,
      userId: 'u1',
      symbol: 'EURUSD_otc',
      marketName: 'EUR/USD OTC',
      marketType: 'OTC',
      timeframeSec: 60,
      expirySec: 60,
      entryTimeSec: t,
      entryPrice: 1.2,
      payoutPct: 80,
      originalStrategyDirection: 'CALL',
      publishedDirection: 'CALL',
      finalDecision: 'BUY',
      originalConfidence: 75,
      marketTrend: 'STRONG_BULLISH',
      marketStructure: 'TREND_CONTINUATION',
      marketRegime: 'STRONG_BULLISH|NORMAL_VOLATILITY|TREND_CONTINUATION',
      candleComplete: true,
      dataQualityScore: 85,
      strategyName: 'TREND',
      operatingModeAtDecision: 'LEARNING_ONLY',
    });
    const ctx = detectMarketRegime({ signalId: snap.signalId, symbol: snap.symbol, marketType: 'OTC', timeframeSec: 60, candles: baseCandles, direction: 'CALL' });
    const res = verifySignalSettlement({
      snapshot: snap,
      verifiedSettlementPrice: i < 5 ? 1.201 : 1.199,
      settlementTimestampSec: t + 60,
      instrumentVerified: true,
      marketTypeVerified: true,
      feedFreshAtSettlement: true,
      dataSource: 'pyquotex',
    });
    st.ai_signal_snapshots.push(snap);
    st.ai_market_contexts.push(ctx);
    st.ai_signal_results.push(res);
  }

  // REAL query must NOT match OTC history!
  const realQuery = detectMarketRegime({ signalId: 'q_real', symbol: 'EURUSD', marketType: 'REAL', timeframeSec: 60, candles: baseCandles, direction: 'CALL' });
  const realMatch = findSimilarHistoricalPatterns({
    queryContext: realQuery,
    timeframeSec: 60,
    expirySec: 60,
    payoutPct: 80,
    snapshots: st.ai_signal_snapshots,
    results: st.ai_signal_results,
    contexts: st.ai_market_contexts,
    analyses: [],
    knowledge: [],
  });
  assert.equal(realMatch.status, 'INSUFFICIENT_HISTORY');
  assert.equal(realMatch.matchingSampleCount, 0);

  // OTC query matches cleanly
  const otcQuery = detectMarketRegime({ signalId: 'q_otc', symbol: 'EURUSD_otc', marketType: 'OTC', timeframeSec: 60, candles: baseCandles, direction: 'CALL' });
  const otcMatch = findSimilarHistoricalPatterns({
    queryContext: otcQuery,
    timeframeSec: 60,
    expirySec: 60,
    payoutPct: 80,
    snapshots: st.ai_signal_snapshots,
    results: st.ai_signal_results,
    contexts: st.ai_market_contexts,
    analyses: [],
    knowledge: [],
  });
  assert.equal(otcMatch.status, 'MATCHED');
  assert.equal(otcMatch.independentSampleCount, 6);
});

test('chronological training, Platt calibration, drift detection, counterfactual research & restart persistence', () => {
  const tmpFile = path.join(os.tmpdir(), `sl-persist-${Date.now()}-${Math.random().toString(36).slice(2)}.json`);
  const store1 = new SelfLearningStore({ filePath: tmpFile });
  try {
    for (let i = 0; i < 30; i++) {
      const t = 1730000000 + i * 300;
      const isUp = i < 20 ? i % 4 !== 0 : i % 4 === 0; // Regime shift in last 10 -> triggers drift!
      const candles = buildCandles(32, 1.1 + i * 0.0001, isUp ? 0.00025 : -0.00025, t - 2000);
      store1.recordSnapshot({
        signalId: `tr_${i}`,
        userId: 'u1',
        symbol: 'EURUSD_otc',
        marketName: 'EUR/USD OTC',
        marketType: 'OTC',
        timeframeSec: 60,
        expirySec: 60,
        entryTimeSec: t,
        entryPrice: 1.1,
        payoutPct: 80,
        direction: 'CALL',
        originalConfidence: 76,
        strategyName: 'TREND_PULLBACK',
        candles,
      });
      store1.verifyAndAnalyzeResult({
        signalId: `tr_${i}`,
        verifiedSettlementPrice: isUp ? 1.101 : 1.099,
        settlementTimestampSec: t + 60,
        dataSource: 'pyquotex',
      });
    }

    const trained = trainAndValidateCandidateModel({
      snapshots: store1.getState().ai_signal_snapshots,
      results: store1.getState().ai_signal_results,
      contexts: store1.getState().ai_market_contexts,
      dataVersion: 1,
    });
    assert.equal(trained.validationMetrics.trainCount > 0, true);
    assert.equal(trained.validationMetrics.testCount > 0, true);
    assert.notEqual(trained.validationMetrics.brierScore, null);

    // Drift detection catches late win-rate drop
    const drifts = detectConceptDrift({
      snapshots: store1.getState().ai_signal_snapshots,
      results: store1.getState().ai_signal_results,
      contexts: store1.getState().ai_market_contexts,
      champion: null,
    });
    assert.equal(drifts.length > 0, true);

    // Counterfactual research marks researchOnly=true
    const cf = evaluateCounterfactualResearch(
      store1.getState().ai_signal_snapshots[0],
      store1.getState().ai_signal_results[0]
    );
    assert.equal(cf?.researchOnly, true);

    // Post-trade analysis preserves honest uncertainty when context missing
    const anl = analyzeSettledTrade({
      snapshot: store1.getState().ai_signal_snapshots[0],
      result: { ...store1.getState().ai_signal_results[0], status: 'LOSS' },
      context: null,
    });
    assert.equal(anl.findings.length > 0, true);

    // Restart persistence test
    const store2 = new SelfLearningStore({ filePath: tmpFile });
    assert.equal(store2.getState().ai_signal_snapshots.length, 30);
    assert.equal(store2.getState().ai_signal_results.length, 30);
    store2.stopBackgroundWorker();
  } finally {
    store1.stopBackgroundWorker();
    if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
    if (fs.existsSync(`${tmpFile}.bak.json`)) fs.unlinkSync(`${tmpFile}.bak.json`);
  }
});

test('candidate knowledge never blocks live signals and rollback restores clean state', () => {
  const tmpFile = path.join(os.tmpdir(), `sl-rb-${Date.now()}-${Math.random().toString(36).slice(2)}.json`);
  const store = new SelfLearningStore({ filePath: tmpFile });
  try {
    // Default mode is LEARNING_ONLY -> knowledge usage OFF
    assert.equal(store.getState().ai_settings.operatingMode, 'LEARNING_ONLY');
    assert.equal(store.getState().ai_settings.enableAiKnowledgeUsage, false);

    // Promote a synthetic validated model and roll back cleanly
    store.getState().ai_model_versions.push({
      modelId: 'm_prev',
      version: 'v1-stable',
      algorithm: 'LOGISTIC_REGRESSION_L2_PLATT',
      role: 'ARCHIVED',
      deploymentStatus: 'SUSPENDED',
      featureSchema: [],
      trainingPeriodStartUtc: null,
      trainingPeriodEndUtc: null,
      dataVersion: 1,
      config: { learningRate: 0.08, l2Penalty: 0.05, epochs: 10, trainRatio: 0.6, calibrationRatio: 0.2, embargoCount: 1 },
      artifact: { means: [], stds: [], weights: [], bias: 0, plattA: 1, plattB: 0, trainedOnCount: 20 },
      validationMetrics: {
        sampleCount: 20, trainCount: 12, calibrationCount: 4, testCount: 4,
        winRate: 0.65, baselineWinRate: 0.6, expectedValue: 0.1, baselineExpectedValue: 0.05,
        signalCoveragePct: 75, skippedSignals: 1, brierScore: 0.21, logLoss: 0.6, calibrationError: 0.05,
        maxDrawdownUnits: 2, maxLosingStreak: 2, worstRegime: null, worstRegimeWinRate: null,
        reliabilityCurve: [], overconfidenceDetected: false, stabilityScore: 0.95, byMarketType: {}, byTimeframe: {},
      },
      promotionDecision: 'PROMOTE_RECOMMENDED',
      promotionReason: 'ok',
      parentModelId: null,
      createdAtUtc: new Date().toISOString(),
      deployedAtUtc: null,
      rolledBackAtUtc: null,
      rollbackReason: null,
    });
    store.getState().ai_model_versions.push({
      modelId: 'm_cur',
      version: 'v2-bad',
      algorithm: 'LOGISTIC_REGRESSION_L2_PLATT',
      role: 'CHAMPION',
      deploymentStatus: 'ACTIVE',
      featureSchema: [],
      trainingPeriodStartUtc: null,
      trainingPeriodEndUtc: null,
      dataVersion: 2,
      config: { learningRate: 0.08, l2Penalty: 0.05, epochs: 10, trainRatio: 0.6, calibrationRatio: 0.2, embargoCount: 1 },
      artifact: { means: [], stds: [], weights: [], bias: 0, plattA: 1, plattB: 0, trainedOnCount: 25 },
      validationMetrics: {
        sampleCount: 25, trainCount: 15, calibrationCount: 5, testCount: 5,
        winRate: 0.4, baselineWinRate: 0.55, expectedValue: -0.2, baselineExpectedValue: 0.0,
        signalCoveragePct: 60, skippedSignals: 2, brierScore: 0.35, logLoss: 0.8, calibrationError: 0.2,
        maxDrawdownUnits: 5, maxLosingStreak: 4, worstRegime: null, worstRegimeWinRate: null,
        reliabilityCurve: [], overconfidenceDetected: true, stabilityScore: 0.8, byMarketType: {}, byTimeframe: {},
      },
      promotionDecision: 'ACTIVE',
      promotionReason: 'active',
      parentModelId: 'm_prev',
      createdAtUtc: new Date().toISOString(),
      deployedAtUtc: new Date().toISOString(),
      rolledBackAtUtc: null,
      rollbackReason: null,
    });

    const rb = store.rollbackModel('Calibration drift detected', 'admin');
    assert.equal(rb.ok, true);
    if (rb.ok) assert.equal(rb.restoredVersion, 'v1-stable');
  } finally {
    store.stopBackgroundWorker();
    if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
    if (fs.existsSync(`${tmpFile}.bak.json`)) fs.unlinkSync(`${tmpFile}.bak.json`);
  }
});

test('importFromSignals syncs real History newest-first, preserves directions/prices, and is idempotent', () => {
  const tmpFile = path.join(os.tmpdir(), `sl-sync-${Date.now()}.json`);
  const store = new SelfLearningStore({ filePath: tmpFile });
  try {
    const signals = [
      {
        id: 'sig_old',
        symbol: 'EURUSD_otc',
        marketName: 'EUR/USD (OTC)',
        marketType: 'OTC' as const,
        direction: 'CALL' as const,
        entryTimeSec: 1797700000,
        expiryTimeSec: 1797700060,
        entryPrice: 1.085,
        exitPrice: 1.086,
        payout: 82,
        accuracyScore: 79,
        setupType: 'TREND_CONTINUATION',
        snrZone: 'BREAKOUT_ZONE',
        trendContext: 'BULLISH',
        finalOutcome: 'DIRECT_WIN',
      },
      {
        id: 'sig_new',
        symbol: 'XAGUSD_otc',
        marketName: 'Silver (OTC)',
        marketType: 'OTC' as const,
        direction: 'PUT' as const,
        entryTimeSec: 1797860160,
        expiryTimeSec: 1797860220,
        entryPrice: 30.12,
        exitPrice: 30.18,
        payout: 85,
        accuracyScore: 81,
        setupType: 'PULLBACK_RECLAIM',
        snrZone: 'AT_SUPPORT',
        trendContext: 'BEARISH',
        finalOutcome: 'LOSS',
      },
      {
        id: 'sig_pending_skip',
        symbol: 'GBPUSD_otc',
        direction: 'CALL' as const,
        entryTimeSec: 1797860280,
        finalOutcome: 'PENDING',
      },
    ];

    const first = store.importFromSignals(signals, 'tester');
    assert.equal(first.importedSnapshots, 2);
    const summary = store.getSummary();
    assert.equal(summary.wins, 1);
    assert.equal(summary.losses, 1);
    assert.equal(summary.totalVerifiedOutcomes, 2);
    // Newest signal must appear first!
    assert.equal(store.getState().ai_signal_snapshots[0].signalId, 'sig_new');
    assert.equal(store.getState().ai_signal_snapshots[0].publishedDirection, 'PUT');
    assert.equal(store.getState().ai_signal_snapshots[0].entryPrice, 30.12);
    assert.equal(store.getState().ai_trade_analysis[0].signalId, 'sig_new');

    // Re-running must be strictly idempotent
    const second = store.importFromSignals(signals, 'tester');
    assert.equal(second.importedSnapshots, 0);
    assert.equal(second.enrichedSnapshots, 0);
  } finally {
    store.stopBackgroundWorker();
    if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
    if (fs.existsSync(`${tmpFile}.bak.json`)) fs.unlinkSync(`${tmpFile}.bak.json`);
  }
});

test('quickActivateKnowledge walks audited lifecycle and evaluateAssistCandidate honors operatingMode', () => {
  const tmpFile = path.join(os.tmpdir(), `sl-assist-${Date.now()}.json`);
  const store = new SelfLearningStore({ filePath: tmpFile });
  try {
    store.getState().ai_knowledge_base.push({
      knowledgeId: 'kb_test_trap',
      title: 'OTC Trap at AT_SUPPORT',
      description: 'Block weak entries into support.',
      category: 'REPEATED_MISTAKE',
      marketScope: 'ALL_OTC',
      marketType: 'OTC',
      timeframeSec: 60,
      expirySec: 60,
      marketRegime: 'BEARISH',
      applicableConditions: ['zone:AT_SUPPORT'],
      requiredConfirmations: [],
      directionBias: 'AVOID_ALL',
      supportingSampleCount: 5,
      independentSampleCount: 5,
      winCount: 0,
      lossCount: 5,
      drawCount: 0,
      estimatedWinProb: 0,
      estimatedLossProb: 1,
      expectedValue: null,
      uncertaintyHalfWidth: 0.2,
      historicalValidationWinRate: null,
      forwardTestWinRate: null,
      recentPerformanceWinRate: null,
      evidenceStrength: 'WEAK',
      status: 'OBSERVED',
      version: 1,
      parentVersion: null,
      createdAtUtc: new Date().toISOString(),
      lastValidatedAtUtc: null,
      reviewAfterUtc: new Date().toISOString(),
      expiresAtUtc: null,
      lastTransitionReason: 'Observed 5 losses',
      sourceSignalIds: [],
    });

    const activated = store.quickActivateKnowledge('kb_test_trap', 'admin', 'Confirmed trap');
    assert.equal(activated.ok, true);
    if (activated.ok) assert.equal(activated.record.status, 'ACTIVE');
    // Audited steps: CANDIDATE, TESTING, VALIDATED, APPROVED, ACTIVE
    assert.equal(store.getState().ai_knowledge_versions.length, 5);

    // In LEARNING_ONLY mode -> strictly zero effect
    const learnProfile = buildAssistProfile(store.getState());
    const learnEval = evaluateAssistCandidate(learnProfile, {
      symbol: 'EURUSD_otc',
      marketType: 'OTC',
      direction: 'PUT',
      snrZone: 'AT_SUPPORT',
      trendContext: 'BEARISH',
    });
    assert.equal(learnEval.scoreDelta, 0);
    assert.equal(learnEval.avoid, false);

    // In ASSISTED mode -> warns and lowers score without hard blocking
    store.updateSettings({ operatingMode: 'ASSISTED', enableAiKnowledgeUsage: true }, 'admin');
    const assistEval = evaluateAssistCandidate(store.getAssistProfile(), {
      symbol: 'EURUSD_otc',
      marketType: 'OTC',
      direction: 'PUT',
      snrZone: 'AT_SUPPORT',
      trendContext: 'BEARISH',
    });
    assert.equal(assistEval.avoid, false);
    assert.ok(assistEval.scoreDelta < 0);
    assert.ok(assistEval.appliedRuleIds.includes('kb_test_trap'));

    // In VALIDATED_ADAPTIVE mode -> blocks active rule cleanly
    store.updateSettings({ operatingMode: 'VALIDATED_ADAPTIVE', enableAiKnowledgeUsage: true, enableMistakePrevention: true }, 'admin');
    const adaptiveEval = evaluateAssistCandidate(store.getAssistProfile(), {
      symbol: 'EURUSD_otc',
      marketType: 'OTC',
      direction: 'PUT',
      snrZone: 'AT_SUPPORT',
      trendContext: 'BEARISH',
    });
    assert.equal(adaptiveEval.avoid, true);
    assert.ok(adaptiveEval.scoreDelta <= -18);
  } finally {
    store.stopBackgroundWorker();
    if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
    if (fs.existsSync(`${tmpFile}.bak.json`)) fs.unlinkSync(`${tmpFile}.bak.json`);
  }
});

test('marketEdges isolate OTC vs REAL, shadow metrics resolve accurately, and exportKnowledgeSnapshot returns clean JSON', () => {
  const tmpFile = path.join(os.tmpdir(), `sl-shadow-${Date.now()}.json`);
  const store = new SelfLearningStore({ filePath: tmpFile });
  try {
    store.updateSettings({ operatingMode: 'ASSISTED', enableAiKnowledgeUsage: true, enableAdaptiveStrategyWeighting: true, enableShadowTesting: true }, 'user');
    // Seed 4 verified OTC wins for EURUSD_otc
    for (let i = 0; i < 4; i++) {
      const id = `s_win_${i}`;
      store.recordSnapshot({
        signalId: id,
        userId: 'u1',
        symbol: 'EURUSD_otc',
        marketName: 'EUR/USD (OTC)',
        marketType: 'OTC',
        timeframeSec: 60,
        expirySec: 60,
        entryTimeSec: 1797860000 + i * 120,
        entryPrice: 1.08,
        payoutPct: 82,
        direction: 'CALL',
        originalConfidence: 78,
        strategyName: 'TREND_CONTINUATION',
      });
      store.verifyAndAnalyzeResult({
        signalId: id,
        verifiedSettlementPrice: 1.082,
        settlementTimestampSec: 1797860060 + i * 120,
        dataSource: 'test',
        explicitOutcome: 'WIN',
      });
    }

    const profile = store.getAssistProfile();
    // OTC edge boosts EURUSD_otc OTC, does NOT leak to REAL
    const otcEval = evaluateAssistCandidate(profile, {
      symbol: 'EURUSD_otc',
      marketType: 'OTC',
      direction: 'CALL',
      setupType: 'TREND_CONTINUATION',
      snrZone: 'MID_RANGE',
      trendContext: 'BULLISH',
    });
    assert.ok(otcEval.scoreDelta > 0);
    assert.equal(otcEval.reversalStatus, 'BLIND_REVERSAL_DISABLED');

    const realEval = evaluateAssistCandidate(profile, {
      symbol: 'EURUSD_otc',
      marketType: 'REAL',
      direction: 'CALL',
      setupType: 'TREND_CONTINUATION',
      snrZone: 'MID_RANGE',
      trendContext: 'BULLISH',
    });
    assert.ok(!realEval.summary?.includes('EURUSD_otc strong'));

    // Shadow evaluation resolution on settlement
    store.recordSnapshot({
      signalId: 'shd_1',
      userId: 'u1',
      symbol: 'GBPUSD_otc',
      marketName: 'GBP/USD (OTC)',
      marketType: 'OTC',
      timeframeSec: 60,
      expirySec: 60,
      entryTimeSec: 1797861000,
      entryPrice: 1.25,
      payoutPct: 80,
      direction: 'CALL',
      originalConfidence: 70,
      strategyName: 'AUTO_AI',
    });
    store.getState().ai_shadow_predictions.push({
      shadowId: 'shd_shd_1',
      signalId: 'shd_1',
      symbol: 'GBPUSD_otc',
      marketType: 'OTC',
      baselineDirection: 'CALL',
      aiDecision: 'NO_TRADE',
      aiDirection: null,
      calibratedProb: null,
      expectedValue: null,
      agreedWithBaseline: false,
      actualOutcome: 'PENDING',
      baselineWouldWin: null,
      aiWouldWin: null,
      recordedAtUtc: new Date().toISOString(),
    });
    store.verifyAndAnalyzeResult({
      signalId: 'shd_1',
      verifiedSettlementPrice: 1.24,
      settlementTimestampSec: 1797861060,
      dataSource: 'test',
      explicitOutcome: 'LOSS',
    });
    const metrics = store.getShadowMetrics();
    assert.equal(metrics.settled, 1);
    assert.equal(metrics.avoidedLosses, 1);
    assert.equal(metrics.missedWins, 0);

    const exported = store.exportKnowledgeSnapshot();
    assert.equal(exported.settings.operatingMode, 'ASSISTED');
    assert.equal(exported.shadowMetrics.avoidedLosses, 1);
  } finally {
    store.stopBackgroundWorker();
    if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
    if (fs.existsSync(`${tmpFile}.bak.json`)) fs.unlinkSync(`${tmpFile}.bak.json`);
  }
});

test('newly observed losses stay regime/zone-scoped and never leak across unrelated regimes in ASSISTED mode', () => {
  const tmpFile = path.join(os.tmpdir(), `sl-scoped-${Date.now()}.json`);
  const store = new SelfLearningStore({ filePath: tmpFile });
  try {
    store.updateSettings({ operatingMode: 'ASSISTED', enableAiKnowledgeUsage: true, enableMistakePrevention: true, minIndependentSamplesForCandidate: 2 }, 'user');
    for (let i = 0; i < 3; i++) {
      const id = `obs_bear_${i}`;
      store.recordSnapshot({
        signalId: id,
        userId: 'u1',
        symbol: 'AUDCAD_otc',
        marketName: 'AUD/CAD (OTC)',
        marketType: 'OTC',
        timeframeSec: 60,
        expirySec: 60,
        entryTimeSec: 1797870000 + i * 240,
        entryPrice: 0.91,
        payoutPct: 84,
        direction: 'CALL',
        originalConfidence: 72,
        strategyName: 'REVERSAL',
        snrZone: 'AT_RESISTANCE',
        hintTrend: 'BEARISH',
      });
      store.verifyAndAnalyzeResult({
        signalId: id,
        verifiedSettlementPrice: 0.908,
        settlementTimestampSec: 1797870060 + i * 240,
        dataSource: 'test',
        explicitOutcome: 'LOSS',
      });
    }
    const kb = store.getState().ai_knowledge_base;
    assert.ok(kb.length >= 1);
    assert.ok(kb[0].marketRegime !== 'ALL');

    const profile = store.getAssistProfile();
    // Unrelated BULLISH regime must NOT trigger BEARISH candidate trap watch
    const unrelatedEval = evaluateAssistCandidate(profile, {
      symbol: 'EURUSD_otc',
      marketType: 'OTC',
      direction: 'CALL',
      setupType: 'TREND_CONTINUATION',
      snrZone: 'AT_SUPPORT',
      trendContext: 'BULLISH',
    });
    assert.equal(unrelatedEval.avoid, false);
    assert.ok(!unrelatedEval.warnings.some((w) => w.includes('Self-Learning trap watch')));
  } finally {
    store.stopBackgroundWorker();
    if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
    if (fs.existsSync(`${tmpFile}.bak.json`)) fs.unlinkSync(`${tmpFile}.bak.json`);
  }
});


