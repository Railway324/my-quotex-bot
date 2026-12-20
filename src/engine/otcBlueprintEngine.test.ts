import test from 'node:test';
import assert from 'node:assert/strict';

import type { Candle } from './types.ts';
import {
  buildAtrSrZones,
  classifyVerificationTier,
  computeExpectedValue,
  computePayoutBreakEven,
  detectDeterministicTraps,
  detectObservableSmcFeatures,
  detectVolatilityState,
  evaluateOtcBlueprintSnapshot,
  extractConfirmedSwings,
  separateCompletedAndPartial,
  wilsonConfidenceInterval,
} from './otcBlueprintEngine.ts';
import {
  AUTO_RESELECT_MARKET_COUNT,
  computeWallClockTenMinWindow,
  evaluateWallClockScheduler,
  formatElapsedTimer,
  FUNNEL_PHASE2_END_MS,
  GUARANTEE_TRIGGER_MS,
  pickTopEligibleMarkets,
  TEN_MIN_WINDOW_MS,
  type MarketScanCandidate,
} from './otcAnalysisScheduler.ts';

function makeCandles(
  count: number,
  startSec = 1_700_000_040,
  stepSec = 60,
  builder?: (i: number, prevClose: number) => { o: number; h: number; l: number; c: number }
): Candle[] {
  const out: Candle[] = [];
  let prev = 1.1000;
  for (let i = 0; i < count; i++) {
    const t = startSec + i * stepSec;
    const bar = builder
      ? builder(i, prev)
      : {
          o: prev,
          h: prev + 0.0005,
          l: prev - 0.0004,
          c: prev + 0.0002,
        };
    out.push({
      time: t,
      open: Number(bar.o.toFixed(5)),
      high: Number(bar.h.toFixed(5)),
      low: Number(bar.l.toFixed(5)),
      close: Number(bar.c.toFixed(5)),
      complete: true,
    });
    prev = bar.c;
  }
  return out;
}

function makeBaseCandidate(overrides: Partial<MarketScanCandidate> = {}): MarketScanCandidate {
  return {
    symbol: 'EURUSD_otc',
    marketName: 'EUR/USD OTC',
    marketType: 'OTC',
    direction: 'CALL',
    rawConfidence: 82,
    payout: 85,
    validForSignal: true,
    structureTrend: 'BULLISH',
    trendLabel: 'Bullish BOS',
    structureBreak: 'BOS_UP',
    confirmations: ['EMA aligned', 'Support bounce'],
    contradictions: [],
    rejectionReason: null,
    price: 1.105,
    candleCount: 40,
    lastCandleTimeSec: 1_700_000_600,
    volatilityRegime: 'HEALTHY',
    blockedByTrap: false,
    ...overrides,
  };
}

test('payout break-even, EV, Wilson 95% CI, and verification tiers', () => {
  assert.equal(computePayoutBreakEven(80), 55.56);
  assert.equal(computePayoutBreakEven(85), 54.05);

  const evBreakEven = computeExpectedValue(1 / 1.8, 80);
  assert.ok(Math.abs(evBreakEven) < 0.002);

  const evPositive = computeExpectedValue(0.65, 80);
  assert.ok(evPositive > 0.16);

  const ci = wilsonConfidenceInterval(60, 100);
  assert.ok(ci.lower > 0.49 && ci.lower < 0.51);
  assert.ok(ci.upper > 0.68 && ci.upper < 0.70);

  assert.equal(classifyVerificationTier({ wins: 15, losses: 10, payoutPct: 80 }).tier, 'UNVERIFIED');
  assert.equal(classifyVerificationTier({ wins: 10, losses: 30, payoutPct: 80 }).tier, 'LOW_RELIABILITY');
  assert.equal(
    classifyVerificationTier({ wins: 70, losses: 30, payoutPct: 80, hasOosValidation: true }).tier,
    'VERIFIED'
  );
  assert.equal(
    classifyVerificationTier({ wins: 65, losses: 35, payoutPct: 80, hasOosValidation: false }).tier,
    'CONDITIONALLY_VERIFIED'
  );
});

test('separateCompletedAndPartial enforces strict no-lookahead cutoff', () => {
  const start = 1_700_000_040;
  const candles = makeCandles(5, start, 60);
  // cutoffSec is 45s into candle index 3 (start + 180 + 45)
  const cutoffSec = start + 180 + 45;

  const { completed, partial } = separateCompletedAndPartial(candles, 60, cutoffSec);
  assert.equal(completed.length, 3);
  assert.ok(partial !== null);
  assert.equal(partial?.time, start + 180);
  assert.equal(partial?.elapsedSec, 45);
  // Future candle index 4 (start + 240) must be excluded completely
  assert.ok(completed.every((c) => c.time + 60 <= cutoffSec));
});

test('no-lookahead replay: appending extreme future candles does not alter snapshot at cutoffSec', () => {
  const start = 1_700_000_040;
  const history = makeCandles(40, start, 60, (i, prev) => {
    const step = Math.sin(i * 0.5) * 0.0004 + 0.0001;
    return {
      o: prev,
      h: Math.max(prev, prev + step) + 0.0003,
      l: Math.min(prev, prev + step) - 0.0003,
      c: prev + step,
    };
  });
  const cutoffSec = start + 40 * 60;

  const snapBefore = evaluateOtcBlueprintSnapshot({
    candles: history,
    periodSec: 60,
    cutoffSec,
    payoutPct: 82,
    trends: { '5m': 'BULLISH', '15m': 'BULLISH' },
  });

  const withWildFuture: Candle[] = [
    ...history,
    {
      time: cutoffSec,
      open: 1.1,
      high: 1.5,
      low: 0.7,
      close: 0.72,
      complete: true,
    },
    {
      time: cutoffSec + 60,
      open: 0.72,
      high: 0.73,
      low: 0.5,
      close: 0.51,
      complete: true,
    },
  ];

  const snapAfter = evaluateOtcBlueprintSnapshot({
    candles: withWildFuture,
    periodSec: 60,
    cutoffSec,
    payoutPct: 82,
    trends: { '5m': 'BULLISH', '15m': 'BULLISH' },
  });

  assert.deepEqual(snapAfter, snapBefore);
  assert.equal(snapBefore.calibratedProbability, null);
  assert.equal(snapBefore.calibrationStatus, 'NOT_CALIBRATED');
});

test('buildAtrSrZones detects opposite-zone obstruction within 0.7 * ATR', () => {
  const start = 1_700_000_040;
  // Build clean range with repeated high around 1.1020 and low around 1.1000
  const candles = makeCandles(30, start, 60, (i) => {
    const wave = i % 6;
    if (wave === 2) return { o: 1.1014, h: 1.1021, l: 1.1012, c: 1.1015 }; // swing high
    if (wave === 5) return { o: 1.1006, h: 1.1008, l: 1.0999, c: 1.1005 }; // swing low
    return { o: 1.1009, h: 1.1013, l: 1.1007, c: 1.1011 };
  });

  const swings = extractConfirmedSwings(candles, 2);
  const atr = 0.0006;
  const srCallBlocked = buildAtrSrZones(candles, swings, atr, 1.1018);
  assert.equal(srCallBlocked.obstructionForCall, true);

  const srPutBlocked = buildAtrSrZones(candles, swings, atr, 1.1002);
  assert.equal(srPutBlocked.obstructionForPut, true);
});

test('detectDeterministicTraps catches ABNORMAL_SPIKE, WHIPSAW_CHOP, OVEREXTENDED_LATE_MOVE, and BULL_TRAP', () => {
  const start = 1_700_000_040;
  // 1) Abnormal spike
  const spikeBars = makeCandles(25, start, 60, (i, prev) => {
    if (i === 24) return { o: prev, h: prev + 0.005, l: prev - 0.005, c: prev + 0.004 };
    return { o: prev, h: prev + 0.0004, l: prev - 0.0003, c: prev + 0.0001 };
  });
  const spikeVol = detectVolatilityState(spikeBars);
  assert.equal(spikeVol.spikeDetected, true);
  assert.equal(spikeVol.state, 'EXTREME');
  const spikeSr = buildAtrSrZones(spikeBars, extractConfirmedSwings(spikeBars, 2), spikeVol.atr14, spikeBars[24].close);
  const spikeSmc = detectObservableSmcFeatures(spikeBars, extractConfirmedSwings(spikeBars, 2), spikeVol.atr14);
  const spikeTraps = detectDeterministicTraps(spikeBars, spikeSr, spikeSmc, spikeVol, 0.5, 'CALL');
  assert.ok(spikeTraps.some((t) => t.code === 'ABNORMAL_SPIKE' && t.severity === 'HARD'));

  // 2) Whipsaw chop (last 3 bars with huge wicks)
  const chopBars = makeCandles(20, start, 60, (i, prev) => {
    if (i >= 17) return { o: prev, h: prev + 0.0008, l: prev - 0.0008, c: prev + 0.00005 };
    return { o: prev, h: prev + 0.0004, l: prev - 0.0003, c: prev + 0.0001 };
  });
  const chopVol = detectVolatilityState(chopBars);
  const chopSr = buildAtrSrZones(chopBars, extractConfirmedSwings(chopBars, 2), chopVol.atr14, chopBars[19].close);
  const chopSmc = detectObservableSmcFeatures(chopBars, extractConfirmedSwings(chopBars, 2), chopVol.atr14);
  const chopTraps = detectDeterministicTraps(chopBars, chopSr, chopSmc, chopVol, 0.2, 'CALL');
  assert.ok(chopTraps.some((t) => t.code === 'WHIPSAW_CHOP' && t.severity === 'HARD'));

  // 3) Overextended late move
  const overTraps = detectDeterministicTraps(spikeBars, spikeSr, spikeSmc, { ...spikeVol, state: 'NORMAL', spikeDetected: false, spikeCooldownActive: false }, 2.6, 'CALL');
  assert.ok(overTraps.some((t) => t.code === 'OVEREXTENDED_LATE_MOVE' && t.severity === 'HARD'));

  // 4) Bull trap (prev bar closed above resistance, last bar closed back inside)
  const resPrice = 1.1020;
  const trapBars = makeCandles(20, start, 60, (i) => {
    if (i === 18) return { o: 1.1018, h: 1.1028, l: 1.1017, c: 1.1025 };
    if (i === 19) return { o: 1.1025, h: 1.1026, l: 1.1014, c: 1.1016 };
    return { o: 1.1010, h: 1.1013, l: 1.1008, c: 1.1011 };
  });
  const manualSr = {
    zones: [],
    nearestSupport: null,
    nearestResistance: {
      kind: 'RESISTANCE' as const,
      center: resPrice,
      low: resPrice - 0.0001,
      high: resPrice + 0.0001,
      touches: 2,
      createdAtSec: start,
      ageBars: 5,
      fresh: false,
      roleReversed: false,
    },
    supportDistanceAtr: null,
    resistanceDistanceAtr: 0.9,
    inMidrange: false,
    obstructionForCall: false,
    obstructionForPut: false,
  };
  const bullTraps = detectDeterministicTraps(
    trapBars,
    manualSr,
    { eqhLevel: null, eqlLevel: null, displacement: 'NONE', fvg: 'NONE', premiumDiscount: 'EQUILIBRIUM', liquiditySweep: 'NONE', summary: '' },
    { state: 'NORMAL', atr14: 0.0005, atrPct: 0.05, relRange: 1, volPercentile: 50, squeeze: false, spikeDetected: false, spikeCooldownActive: false },
    0.5,
    'CALL'
  );
  assert.ok(bullTraps.some((t) => t.code === 'BULL_TRAP' && t.severity === 'HARD'));
});

test('evaluateOtcBlueprintSnapshot detects 5-group conflict and forces NO_TRADE', () => {
  const start = 1_700_000_040;
  // Strong bullish 1m candle history vs bearish 5m/15m MTF context
  const bullishBars = makeCandles(35, start, 60, (i, prev) => ({
    o: prev,
    h: prev + 0.0006,
    l: prev - 0.0001,
    c: prev + 0.00045,
  }));

  const snap = evaluateOtcBlueprintSnapshot({
    candles: bullishBars,
    periodSec: 60,
    cutoffSec: start + 35 * 60,
    proposedDirection: 'CALL',
    trends: { '5m': 'BEARISH', '15m': 'BEARISH' },
    rsiValue: 62,
  });

  assert.equal(snap.calibratedProbability, null);
  assert.equal(snap.calibrationStatus, 'NOT_CALIBRATED');
  assert.equal(snap.evidenceGroups.length, 5);
  assert.ok(snap.conflictScore > 0);
  if (snap.hardVetoes.length > 0) {
    assert.equal(snap.direction, 'NO_TRADE');
  }
});

test('3 signal modes honor blueprint hard vetoes safely while preserving schedule guarantees', () => {
  const sessionStartMs = 1_700_000_040_000; // aligned cleanly to :00

  // 1) auto_ai skips candidates with blueprintHardVetoes
  const preEntryAutoMs = sessionStartMs + 55_000;
  const blockedCand = makeBaseCandidate({
    symbol: 'EURUSD_otc',
    rawConfidence: 95,
    blueprintHardVetoes: ['ABNORMAL_SPIKE'],
    blueprintVolState: 'EXTREME',
  });
  const autoBlocked = evaluateWallClockScheduler({
    nowMs: preEntryAutoMs,
    sessionStartMs,
    selectedSymbols: ['EURUSD_otc'],
    candidates: [blockedCand],
    signalsInCurrentBlock: 0,
    hasActivePendingSignal: false,
    existingSignalKeys: new Set(),
    signalMode: 'auto_ai',
  });
  assert.equal(autoBlocked.action, 'WAIT');

  // 2) 1m prefers blueprint-clean candidate over higher-rawConfidence vetoed candidate
  const cleanCand = makeBaseCandidate({
    symbol: 'GBPUSD_otc',
    marketName: 'GBP/USD OTC',
    rawConfidence: 76,
    blueprintHardVetoes: [],
    blueprintDirection: 'CALL',
    blueprintAlignedGroups: 4,
    blueprintConflictScore: 0.1,
  });
  const oneMinDecision = evaluateWallClockScheduler({
    nowMs: preEntryAutoMs,
    sessionStartMs,
    selectedSymbols: ['EURUSD_otc', 'GBPUSD_otc'],
    candidates: [blockedCand, cleanCand],
    signalsInCurrentBlock: 0,
    hasActivePendingSignal: false,
    existingSignalKeys: new Set(),
    signalMode: '1m',
  });
  assert.equal(oneMinDecision.action, 'PUBLISH_EVERY_1M');
  assert.equal(oneMinDecision.candidate?.symbol, 'GBPUSD_otc');

  // 3) 10m_funnel Phase 3 avoids EXTREME volatility even inside the final guarantee minute
  const guaranteePreEntryMs = sessionStartMs + GUARANTEE_TRIGGER_MS + 55_000;
  const funnelExtreme = evaluateWallClockScheduler({
    nowMs: guaranteePreEntryMs,
    sessionStartMs,
    selectedSymbols: ['EURUSD_otc'],
    candidates: [blockedCand],
    signalsInCurrentBlock: 0,
    hasActivePendingSignal: false,
    existingSignalKeys: new Set(),
    signalMode: '10m_funnel',
  });
  assert.equal(funnelExtreme.action, 'WAIT');

  // Clean champion in Phase 3 publishes normally
  const phase3PreEntryMs = sessionStartMs + FUNNEL_PHASE2_END_MS + 55_000;
  const funnelClean = evaluateWallClockScheduler({
    nowMs: phase3PreEntryMs,
    sessionStartMs,
    selectedSymbols: ['GBPUSD_otc'],
    candidates: [cleanCand],
    signalsInCurrentBlock: 0,
    hasActivePendingSignal: false,
    existingSignalKeys: new Set(),
    signalMode: '10m_funnel',
  });
  assert.equal(funnelClean.action, 'PUBLISH_FUNNEL_10M');
  assert.equal(funnelClean.candidate?.symbol, 'GBPUSD_otc');
});

test('pickTopEligibleMarkets selects first 8 open markets meeting >=77% payout', () => {
  const sample = Array.from({ length: 12 }, (_, idx) => ({
    symbol: `PAIR${idx + 1}_otc`,
    name: `PAIR ${idx + 1} OTC`,
    marketType: 'OTC' as const,
    isOpen: idx !== 0, // PAIR1 closed
    payout1m: idx === 1 ? 72 : 78 + idx, // PAIR2 below 77%
    payout5m: 80,
    source: 'pyquotex' as const,
  }));

  const top8 = pickTopEligibleMarkets(sample, AUTO_RESELECT_MARKET_COUNT, 77);
  assert.equal(top8.length, 8);
  assert.ok(!top8.includes('PAIR1_otc'));
  assert.ok(!top8.includes('PAIR2_otc'));
  assert.equal(top8[0], 'PAIR12_otc'); // highest payout first

  // When fewer than 8 are eligible, returns all eligible without padding
  const small = sample.slice(0, 5);
  assert.deepEqual(pickTopEligibleMarkets(small, 8, 77), ['PAIR5_otc', 'PAIR4_otc', 'PAIR3_otc']);
});

test('formatElapsedTimer and computeWallClockTenMinWindow reset cleanly to 00:00', () => {
  assert.equal(formatElapsedTimer(0), '00:00');
  assert.equal(formatElapsedTimer(999), '00:00');
  assert.equal(formatElapsedTimer(1_000), '00:01');
  assert.equal(formatElapsedTimer(65_500), '01:05');

  const futureStart = 1_700_000_600_000;
  // During 2.5s post-result hold (nowMs < sessionStartMs), elapsed must stay strictly 0 and remaining 10:00
  const duringHold = computeWallClockTenMinWindow(futureStart - 1_500, futureStart);
  assert.equal(duringHold.blockId, 0);
  assert.equal(duringHold.elapsedMs, 0);
  assert.equal(duringHold.remainingMs, TEN_MIN_WINDOW_MS);
  assert.equal(duringHold.blockStartMs, futureStart);

  // Immediately after resume
  const afterResume = computeWallClockTenMinWindow(futureStart + 2_000, futureStart);
  assert.equal(afterResume.blockId, 0);
  assert.equal(afterResume.elapsedMs, 2_000);
  assert.equal(afterResume.remainingMs, TEN_MIN_WINDOW_MS - 2_000);
});

