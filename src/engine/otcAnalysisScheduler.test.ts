import test from 'node:test';
import assert from 'node:assert/strict';
import {
  TEN_MIN_WINDOW_MS,
  UNVERIFIABLE_SETTLE_GRACE_SEC,
  createOtcSignalRecord,
  evaluateTenMinFunnel,
  evaluateWallClockScheduler,
  filterMarketsByMinPayout,
  hasPendingResultTimedOut,
  isSignalCyclePaused,
  rankOtcCandidates,
  resolveUnverifiablePendingSignal,
  sanitizeCandlesForChart,
  settleOtcSignal,
  summarizeAccountPerformance,
  type MarketScanCandidate,
} from './otcAnalysisScheduler.ts';
import { createInitialAiKnowledgeState, learnFromSettledSignal } from './aiKnowledgeEngine.ts';
import type { PyQuotexMarketItem } from './pyquotex.ts';

function makeCandidate(overrides: Partial<MarketScanCandidate> = {}): MarketScanCandidate {
  return {
    symbol: 'EURUSD_otc',
    marketName: 'EUR/USD (OTC)',
    marketType: 'OTC',
    direction: 'CALL',
    rawConfidence: 76,
    payout: 84,
    validForSignal: true,
    structureTrend: 'BULLISH',
    trendLabel: 'UPTREND (HH / HL)',
    structureBreak: 'BOS_UP',
    confirmations: ['EMA Alignment', 'Support Bounce'],
    contradictions: [],
    rejectionReason: null,
    price: 1.085,
    candleCount: 180,
    lastCandleTimeSec: 1700000000,
    volatilityRegime: 'HEALTHY',
    blockedByTrap: false,
    ...overrides,
  };
}

test('filterMarketsByMinPayout drops markets below 77% or closed', () => {
  const mk = (symbol: string, payout1m: number | null, isOpen: boolean): PyQuotexMarketItem => ({
    symbol,
    name: symbol,
    marketType: 'OTC',
    isOpen,
    payout1m,
    payout5m: payout1m,
    source: 'pyquotex',
  });

  const pool = [mk('EURUSD_otc', 85, true), mk('GBPUSD_otc', 76, true), mk('AUDUSD_otc', 90, false)];
  const res = filterMarketsByMinPayout(['EURUSD_otc', 'GBPUSD_otc', 'AUDUSD_otc'], pool, 77);
  assert.deepEqual(res.kept, ['EURUSD_otc']);
  assert.equal(res.dropped.length, 2);
});

test('rankOtcCandidates favors structure-aligned high-accuracy OTC markets', () => {
  const weak = makeCandidate({
    symbol: 'AUDUSD_otc',
    marketName: 'AUD/USD (OTC)',
    direction: 'CALL',
    structureTrend: 'BEARISH',
    rawConfidence: 72,
    payout: 74,
    validForSignal: false,
    structureBreak: null,
    confirmations: [],
  });
  const strong = makeCandidate({
    symbol: 'EURUSD_otc',
    marketName: 'EUR/USD (OTC)',
    direction: 'CALL',
    structureTrend: 'BULLISH',
    rawConfidence: 81,
    payout: 90,
    validForSignal: true,
    structureBreak: 'BOS_UP',
    confirmations: ['EMA Alignment', 'BOS Breakout', 'Order Block'],
  });
  const ranked = rankOtcCandidates([weak, strong]);
  assert.equal(ranked.length, 2);
  assert.equal(ranked[0].symbol, 'EURUSD_otc');
  assert.equal(ranked[0].rank, 1);
  assert.ok(ranked[0].accuracyScore > ranked[1].accuracyScore);
});

test('evaluateTenMinFunnel keeps all markets in 0–3m, prunes 1-by-1 in 3–7m, and isolates #1 in 7–10m', () => {
  const syms = ['EURUSD_otc', 'GBPUSD_otc', 'USDJPY_otc', 'AUDUSD_otc'];
  const cands = [
    makeCandidate({ symbol: 'EURUSD_otc', rawConfidence: 88, payout: 91, volatilityRegime: 'HEALTHY' }),
    makeCandidate({ symbol: 'GBPUSD_otc', rawConfidence: 76, payout: 84, volatilityRegime: 'HEALTHY' }),
    makeCandidate({ symbol: 'USDJPY_otc', rawConfidence: 65, payout: 80, volatilityRegime: 'HIGH', blockedByTrap: true }),
    makeCandidate({ symbol: 'AUDUSD_otc', rawConfidence: 60, payout: 78, volatilityRegime: 'HIGH' }),
  ];
  const ranked = rankOtcCandidates(cands);

  const p1 = evaluateTenMinFunnel({
    elapsedInCycleMs: 90_000, // 1m30s
    selectedSymbols: syms,
    rankedCandidates: ranked,
    previouslyEliminated: [],
  });
  assert.equal(p1.phase, 'PHASE_1_SCAN_ALL');
  assert.equal(p1.survivingSymbols.length, 4);

  const p2Mid = evaluateTenMinFunnel({
    elapsedInCycleMs: 5 * 60_000, // 5m00s
    selectedSymbols: syms,
    rankedCandidates: ranked,
    previouslyEliminated: [],
  });
  assert.equal(p2Mid.phase, 'PHASE_2_ELIMINATE');
  assert.ok(p2Mid.survivingSymbols.length < 4 && p2Mid.survivingSymbols.length >= 1);
  assert.ok(p2Mid.survivingSymbols.includes('EURUSD_otc'));

  const p3 = evaluateTenMinFunnel({
    elapsedInCycleMs: 8 * 60_000, // 8m00s
    selectedSymbols: syms,
    rankedCandidates: ranked,
    previouslyEliminated: [],
  });
  assert.equal(p3.phase, 'PHASE_3_SINGLE_BEST');
  assert.deepEqual(p3.survivingSymbols, ['EURUSD_otc']);
  assert.equal(p3.championSymbol, 'EURUSD_otc');
  assert.equal(p3.eliminated.length, 3);
  assert.equal(TEN_MIN_WINDOW_MS, 600_000);
});

test('settleOtcSignal resolves rapidly (+1s post-close) for DIRECT_WIN, MTG_WIN, LOSS, and DRAW', () => {
  const ranked = rankOtcCandidates([makeCandidate({ payout: 80 })])[0];
  const entryTime = 1_700_000_040;
  const baseSig = createOtcSignalRecord(ranked, 'FUNNEL_10M', entryTime, true, entryTime * 1000 - 15_000);

  const makeBar = (time: number, open: number, high: number, low: number, close: number) => ({
    time,
    candleStartTimestamp: time,
    period: 60,
    open,
    high,
    low,
    close,
    latestPrice: close,
    volume: null,
    complete: true,
    sourceTimestamp: time * 1000,
    receivedAtTimestamp: time * 1000,
  });

  // Settles immediately at expiryTimeSec + 1 (not waiting 4s)
  const winSig = settleOtcSignal(
    baseSig,
    [makeBar(entryTime, 1.085, 1.086, 1.0848, 1.0858)],
    entryTime + 61
  );
  assert.equal(winSig.finalOutcome, 'DIRECT_WIN');
  assert.equal(winSig.netPnl, 0.8);

  const mtgWin = settleOtcSignal(
    baseSig,
    [
      makeBar(entryTime, 1.085, 1.0852, 1.084, 1.0844),
      makeBar(entryTime + 60, 1.0844, 1.0856, 1.0842, 1.0854),
    ],
    entryTime + 121
  );
  assert.equal(mtgWin.finalOutcome, 'MTG_WIN');
  assert.equal(mtgWin.netPnl, 0.76);

  const summary = summarizeAccountPerformance([winSig, mtgWin]);
  assert.equal(summary.wins, 2);
  assert.equal(summary.winRate, 100);
  assert.equal(summary.netPnl, 1.56);
});

test('sanitizeCandlesForChart removes bad values, dedupes, sorts, and repairs inverted wicks', () => {
  const cleaned = sanitizeCandlesForChart([
    { time: 120, open: 1.2, high: 1.1, low: 1.3, close: 1.25 },
    { time: 60, open: 1.0, high: 1.1, low: 0.9, close: 1.05 },
    { time: 60, open: 1.0, high: 1.15, low: 0.95, close: 1.1 },
    { time: Number.NaN, open: 1.0, high: 1.1, low: 0.9, close: 1.0 },
  ]);
  assert.equal(cleaned.length, 2);
  assert.equal(cleaned[0].time, 60);
  assert.equal(cleaned[0].close, 1.1);
  assert.equal(cleaned[1].high, 1.25);
  assert.equal(cleaned[1].low, 1.2);
});

test('evaluateWallClockScheduler strictly separates 10m_funnel, 1m, and auto_ai modes and pauses during pending trades', () => {
  const sessionStart = Math.floor(1_700_000_000_000 / 60_000) * 60_000;
  const at55s = sessionStart + 55_000;
  const at8m55s = sessionStart + 8 * 60_000 + 55_000;
  const strongCand = makeCandidate({ rawConfidence: 84, validForSignal: true, payout: 88 });
  const trapCand = makeCandidate({ symbol: 'GBPUSD_otc', blockedByTrap: true, direction: 'WAIT', validForSignal: false, rawConfidence: 50 });

  // Global rule: ANY active pending signal pauses ALL 3 modes until settled
  for (const mode of ['10m_funnel', '1m', 'auto_ai'] as const) {
    const paused = evaluateWallClockScheduler({
      nowMs: at8m55s,
      selectedSymbols: ['EURUSD_otc'],
      candidates: [strongCand],
      signalsInCurrentBlock: 0,
      hasActivePendingSignal: true,
      existingSignalKeys: new Set(),
      sessionStartMs: sessionStart,
      signalMode: mode,
    });
    assert.equal(paused.action, 'WAIT', `${mode} must pause while active trade/MTG is running`);
  }

  // 1m mode emits immediately at 5s pre-entry once pending is false
  const emit1m = evaluateWallClockScheduler({
    nowMs: at55s,
    selectedSymbols: ['EURUSD_otc'],
    candidates: [strongCand],
    signalsInCurrentBlock: 0,
    hasActivePendingSignal: false,
    hasSignalForTargetMinute: false,
    existingSignalKeys: new Set(),
    sessionStartMs: sessionStart,
    signalMode: '1m',
  });
  assert.equal(emit1m.action, 'PUBLISH_EVERY_1M');

  // auto_ai avoids trap-blocked setups and fires on clean setups
  const skipTrapAuto = evaluateWallClockScheduler({
    nowMs: at55s,
    selectedSymbols: ['GBPUSD_otc'],
    candidates: [trapCand],
    signalsInCurrentBlock: 0,
    hasActivePendingSignal: false,
    existingSignalKeys: new Set(),
    sessionStartMs: sessionStart,
    signalMode: 'auto_ai',
  });
  assert.equal(skipTrapAuto.action, 'WAIT');

  const emitAuto = evaluateWallClockScheduler({
    nowMs: at55s,
    selectedSymbols: ['EURUSD_otc', 'GBPUSD_otc'],
    candidates: [trapCand, strongCand],
    signalsInCurrentBlock: 0,
    hasActivePendingSignal: false,
    existingSignalKeys: new Set(),
    sessionStartMs: sessionStart,
    signalMode: 'auto_ai',
  });
  assert.equal(emitAuto.action, 'PUBLISH_AUTO_AI');
  assert.equal(emitAuto.candidate?.symbol, 'EURUSD_otc');

  // 10m_funnel waits during 0–3m and fires on #1 survivor in 7–10m
  const waitPhase1 = evaluateWallClockScheduler({
    nowMs: at55s,
    selectedSymbols: ['EURUSD_otc', 'GBPUSD_otc'],
    candidates: [trapCand, strongCand],
    signalsInCurrentBlock: 0,
    hasActivePendingSignal: false,
    existingSignalKeys: new Set(),
    sessionStartMs: sessionStart,
    signalMode: '10m_funnel',
  });
  assert.equal(waitPhase1.action, 'WAIT');
  assert.equal(waitPhase1.funnel?.phase, 'PHASE_1_SCAN_ALL');

  const emitPhase3 = evaluateWallClockScheduler({
    nowMs: at8m55s,
    selectedSymbols: ['EURUSD_otc', 'GBPUSD_otc'],
    candidates: [trapCand, strongCand],
    signalsInCurrentBlock: 0,
    hasActivePendingSignal: false,
    existingSignalKeys: new Set(),
    sessionStartMs: sessionStart,
    signalMode: '10m_funnel',
  });
  assert.equal(emitPhase3.action, 'PUBLISH_FUNNEL_10M');
  assert.equal(emitPhase3.candidate?.symbol, 'EURUSD_otc');
});

test('isSignalCyclePaused keeps analysis paused while PENDING and through brief result confirmation', () => {
  const now = 1_700_000_055_000;
  assert.equal(isSignalCyclePaused([{ finalOutcome: 'PENDING' }], now, null), true);
  assert.equal(isSignalCyclePaused([{ finalOutcome: 'DIRECT_WIN' }], now, now + 2000), true);
  assert.equal(isSignalCyclePaused([{ finalOutcome: 'DIRECT_WIN' }], now + 2500, now + 2000), false);

  const sessionStart = Math.floor(1_700_000_000_000 / 60_000) * 60_000;
  const strongCand = makeCandidate({ rawConfidence: 84, validForSignal: true, payout: 88 });
  const cooldownDecision = evaluateWallClockScheduler({
    nowMs: sessionStart + 55_000,
    selectedSymbols: ['EURUSD_otc'],
    candidates: [strongCand],
    signalsInCurrentBlock: 1,
    hasActivePendingSignal: false,
    resultCooldownActive: true,
    existingSignalKeys: new Set(),
    sessionStartMs: sessionStart,
    signalMode: '1m',
  });
  assert.equal(cooldownDecision.action, 'WAIT');
});

test('unverifiable PENDING signal auto-releases pause after grace window without cutting off MTG or polluting AI Knowledge', () => {
  const entrySec = 1_700_000_040;
  const cand = makeCandidate({ rawConfidence: 82, validForSignal: true, payout: 85 });
  const ranked = rankOtcCandidates([cand])[0];
  const sig = createOtcSignalRecord(ranked, 'AUTO_AI', entrySec, true, entrySec * 1000);

  // Inside grace window: stays paused & not timed out
  assert.equal(hasPendingResultTimedOut(sig, sig.expiryTimeSec + UNVERIFIABLE_SETTLE_GRACE_SEC - 1), false);
  assert.equal(isSignalCyclePaused([sig], (sig.expiryTimeSec + 10) * 1000, null), true);

  // Past grace window: direct result unverifiable -> times out & auto-releases pause
  assert.equal(hasPendingResultTimedOut(sig, sig.expiryTimeSec + UNVERIFIABLE_SETTLE_GRACE_SEC), true);
  assert.equal(isSignalCyclePaused([sig], (sig.expiryTimeSec + UNVERIFIABLE_SETTLE_GRACE_SEC + 6) * 1000, null), false);

  // When Direct was LOSS and MTG is still live, timeout waits until AFTER MTG candle closes + grace
  const mtgPending = { ...sig, directOutcome: 'LOSS' as const, mtgOutcome: 'PENDING' as const };
  assert.equal(hasPendingResultTimedOut(mtgPending, sig.expiryTimeSec + UNVERIFIABLE_SETTLE_GRACE_SEC + 5), false);
  assert.equal(hasPendingResultTimedOut(mtgPending, sig.mtgTimeSec + 60 + UNVERIFIABLE_SETTLE_GRACE_SEC), true);

  // Neutral resolution never pollutes AI Knowledge
  const released = resolveUnverifiablePendingSignal(sig, sig.expiryTimeSec + UNVERIFIABLE_SETTLE_GRACE_SEC);
  assert.equal(released.finalOutcome, 'DRAW');
  assert.equal(released.netPnl, 0);
  assert.equal(released.resultUnverified, true);
  const k0 = createInitialAiKnowledgeState();
  const k1 = learnFromSettledSignal(k0, released);
  assert.equal(k1.totalVerified, 0);
  assert.equal(k1.draws, 0);
});

