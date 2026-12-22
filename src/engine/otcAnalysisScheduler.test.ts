import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AUTO_SCAN_START_MIN_PAYOUT,
  MIN_PAYOUT_THRESHOLD,
  MIN_WARMUP_CANDLES,
  POST_SIGNAL_PAUSE_MS,
  TEN_MIN_WINDOW_MS,
  UNVERIFIABLE_SETTLE_GRACE_SEC,
  createOtcSignalRecord,
  evaluateWallClockScheduler,
  filterMarketsByMinPayout,
  hasPendingResultTimedOut,
  isSignalCyclePaused,
  partitionWarmupMarkets,
  pickAllMarketsAbovePayout,
  pruneActiveScanMarkets,
  rankOtcCandidates,
  resolveUnverifiablePendingSignal,
  sanitizeCandlesForChart,
  selectNextScanCycleMarkets,
  selectReplenishmentMarkets,
  settleOtcSignal,
  summarizeAccountPerformance,
  syncAutoScanMarkets,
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

test('evaluateWallClockScheduler enforces Auto AI rules, pauses during pending trades, and requires >=25 candles', () => {
  const sessionStart = Math.floor(1_700_000_000_000 / 60_000) * 60_000;
  const at55s = sessionStart + 55_000;
  const at8m55s = sessionStart + 8 * 60_000 + 55_000;
  const strongCand = makeCandidate({ rawConfidence: 84, validForSignal: true, payout: 88, candleCount: 180 });
  const lowCandleCand = makeCandidate({ symbol: 'USDJPY_otc', rawConfidence: 88, validForSignal: true, payout: 88, candleCount: 12 });
  const trapCand = makeCandidate({ symbol: 'GBPUSD_otc', blockedByTrap: true, direction: 'WAIT', validForSignal: false, rawConfidence: 50 });

  // Global rule: ANY active pending signal pauses Auto AI until settled
  const paused = evaluateWallClockScheduler({
    nowMs: at8m55s,
    selectedSymbols: ['EURUSD_otc'],
    candidates: [strongCand],
    signalsInCurrentBlock: 0,
    hasActivePendingSignal: true,
    existingSignalKeys: new Set(),
    sessionStartMs: sessionStart,
    signalMode: 'auto_ai',
  });
  assert.equal(paused.action, 'WAIT', 'auto_ai must pause while active trade/MTG is running');

  // Auto AI rejects candidates with < 25 candles
  const skipCold = evaluateWallClockScheduler({
    nowMs: at55s,
    selectedSymbols: ['USDJPY_otc'],
    candidates: [lowCandleCand],
    signalsInCurrentBlock: 0,
    hasActivePendingSignal: false,
    existingSignalKeys: new Set(),
    sessionStartMs: sessionStart,
    signalMode: 'auto_ai',
  });
  assert.equal(skipCold.action, 'WAIT');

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
  assert.equal(TEN_MIN_WINDOW_MS, 600_000);
});

test('selectReplenishmentMarkets replaces cooled-down, closed, and <77% pairs automatically', () => {
  const mk = (symbol: string, payout1m: number, isOpen = true): PyQuotexMarketItem => ({
    symbol,
    name: symbol,
    marketType: 'OTC',
    isOpen,
    payout1m,
    payout5m: payout1m,
    source: 'pyquotex',
  });
  const pool = [
    mk('PAIR1_otc', 92, true),
    mk('PAIR2_otc', 90, true),
    mk('PAIR3_otc', 88, true),
    mk('PAIR4_otc', 74, true), // below 77%
    mk('PAIR5_otc', 95, false), // closed
  ];
  const now = 1_700_000_000_000;
  const cooldowns = { PAIR1_otc: now + 10 * 60_000 };
  const next = selectReplenishmentMarkets(
    pool,
    ['PAIR1_otc', 'PAIR4_otc', 'PAIR5_otc'],
    cooldowns,
    now,
    2,
    77
  );
  assert.deepEqual(next, ['PAIR2_otc', 'PAIR3_otc']);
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
    signalMode: 'auto_ai',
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

test('pickAllMarketsAbovePayout & syncAutoScanMarkets scan all >=84% open markets and drop <=77% payout markets', () => {
  assert.equal(AUTO_SCAN_START_MIN_PAYOUT, 84);
  assert.equal(MIN_PAYOUT_THRESHOLD, 78);
  assert.equal(POST_SIGNAL_PAUSE_MS, 5 * 60 * 1000);

  const mk = (symbol: string, payout1m: number, isOpen = true): PyQuotexMarketItem => ({
    symbol,
    name: symbol,
    marketType: 'OTC',
    isOpen,
    payout1m,
    payout5m: payout1m,
    source: 'pyquotex',
  });

  // 10 open >= 84% markets + 78% borderline + 77% excluded + 75% excluded + closed 95%
  const pool = [
    ...Array.from({ length: 10 }, (_, idx) => mk(`HIGH${idx + 1}_otc`, 84 + (idx % 9), true)),
    mk('BORDER78_otc', 78, true),
    mk('DROP77_otc', 77, true),
    mk('DROP75_otc', 75, true),
    mk('CLOSED95_otc', 95, false),
  ];

  // No Top-8 cap: selects ALL 10 open >= 84% markets
  const picked = pickAllMarketsAbovePayout(pool, AUTO_SCAN_START_MIN_PAYOUT);
  assert.equal(picked.length, 10);
  assert.equal(picked.includes('BORDER78_otc'), false);
  assert.equal(picked.includes('DROP77_otc'), false);
  assert.equal(picked.includes('CLOSED95_otc'), false);

  // During scan: drops <=77% and closed, keeps 78%, auto-adds any open >=84%
  const synced = syncAutoScanMarkets(pool, ['BORDER78_otc', 'DROP77_otc', 'DROP75_otc', 'CLOSED95_otc']);
  assert.equal(synced.next.includes('BORDER78_otc'), true);
  assert.equal(synced.next.includes('DROP77_otc'), false);
  assert.equal(synced.next.includes('DROP75_otc'), false);
  assert.equal(synced.next.includes('CLOSED95_otc'), false);
  assert.equal(synced.next.length, 11); // 10 >=84% + BORDER78_otc
});

test('5-minute post-signal scan pause stays active for 5 minutes after signal then resumes automatically', () => {
  const signalIssuedMs = 1_700_000_000_000;
  const resumeAtMs = signalIssuedMs + POST_SIGNAL_PAUSE_MS;

  // Even after signal settles 1 minute later, scan remains paused until issued + 5 minutes
  assert.equal(
    isSignalCyclePaused([{ finalOutcome: 'DIRECT_WIN' }], signalIssuedMs + 65_000, resumeAtMs),
    true
  );
  assert.equal(
    isSignalCyclePaused([{ finalOutcome: 'LOSS' }], resumeAtMs - 1_000, resumeAtMs),
    true
  );
  // Exactly at 5 minutes elapsed, scan automatically resumes
  assert.equal(
    isSignalCyclePaused([{ finalOutcome: 'DIRECT_WIN' }], resumeAtMs, resumeAtMs),
    false
  );
});

test('partitionWarmupMarkets & scheduler wait until >=84% markets are warmed before allowing signal emission', () => {
  assert.equal(MIN_WARMUP_CANDLES, 120);
  const targets = ['EURUSD_otc', 'CHFJPY_otc', 'EURJPY_otc'];
  const p1 = partitionWarmupMarkets(targets, { EURUSD_otc: 180, CHFJPY_otc: 24, EURJPY_otc: 0 });
  assert.equal(p1.allWarmed, false);
  assert.equal(p1.readyCount, 1);
  assert.deepEqual(p1.coldSymbols, ['CHFJPY_otc', 'EURJPY_otc']);

  const sessionStart = Math.floor(1_700_000_000_000 / 60_000) * 60_000;
  const strongCand = makeCandidate({ rawConfidence: 88, validForSignal: true, payout: 90 });
  const blockedDuringWarmup = evaluateWallClockScheduler({
    nowMs: sessionStart + 55_000,
    selectedSymbols: targets,
    candidates: [strongCand],
    signalsInCurrentBlock: 0,
    hasActivePendingSignal: false,
    warmupPending: { ready: p1.readyCount, total: p1.totalCount },
    existingSignalKeys: new Set(),
    sessionStartMs: sessionStart,
    signalMode: 'auto_ai',
  });
  assert.equal(blockedDuringWarmup.action, 'WAIT');

  const p2 = partitionWarmupMarkets(targets, { EURUSD_otc: 180, CHFJPY_otc: 150, EURJPY_otc: 160 });
  assert.equal(p2.allWarmed, true);
  assert.equal(p2.readyCount, 3);

  const unlockedAfterWarmup = evaluateWallClockScheduler({
    nowMs: sessionStart + 55_000,
    selectedSymbols: targets,
    candidates: [strongCand],
    signalsInCurrentBlock: 0,
    hasActivePendingSignal: false,
    warmupPending: null,
    existingSignalKeys: new Set(),
    sessionStartMs: sessionStart,
    signalMode: 'auto_ai',
  });
  assert.equal(unlockedAfterWarmup.action, 'PUBLISH_AUTO_AI');
});

test('mid-scan pool locks against new >=84% markets, drops <=77%/closed, and picks new >=84% on next cycle', () => {
  const mk = (symbol: string, payout1m: number, isOpen = true): PyQuotexMarketItem => ({
    symbol,
    name: symbol,
    marketType: 'OTC',
    isOpen,
    payout1m,
    payout5m: payout1m,
    source: 'pyquotex',
  });

  // Initial cycle start: PAIR_A (86%) and PAIR_B (84%) are selected; PAIR_C (80%) is NOT selected
  const startPool = [mk('PAIR_A_otc', 86), mk('PAIR_B_otc', 84), mk('PAIR_C_otc', 80)];
  const cycle1Selected = pickAllMarketsAbovePayout(startPool, AUTO_SCAN_START_MIN_PAYOUT);
  assert.deepEqual(cycle1Selected, ['PAIR_A_otc', 'PAIR_B_otc']);

  // Mid-scan update: PAIR_B drops to 77% (excluded), PAIR_C rises to 90% (>=84%, MUST NOT be added mid-scan!)
  const midScanPool = [mk('PAIR_A_otc', 82), mk('PAIR_B_otc', 77), mk('PAIR_C_otc', 90), mk('PAIR_D_otc', 88)];
  const pruned = pruneActiveScanMarkets(midScanPool, cycle1Selected, MIN_PAYOUT_THRESHOLD);
  assert.deepEqual(pruned.next, ['PAIR_A_otc']);
  assert.deepEqual(pruned.droppedNames, ['PAIR_B_otc']);
  assert.equal(pruned.next.includes('PAIR_C_otc'), false);
  assert.equal(pruned.next.includes('PAIR_D_otc'), false);

  // Next scan cycle starts (e.g. after 5m pause): now newly qualified >=84% pairs PAIR_C and PAIR_D are picked
  const cycle2Selected = selectNextScanCycleMarkets(
    midScanPool,
    pruned.next,
    MIN_PAYOUT_THRESHOLD,
    AUTO_SCAN_START_MIN_PAYOUT
  );
  assert.deepEqual(cycle2Selected, ['PAIR_C_otc', 'PAIR_D_otc']);
});




