import assert from 'node:assert/strict';
import test from 'node:test';
import type { PyQuotexNormalizedCandle, PyQuotexValidationReport } from './pyquotex.ts';
import {
  analyzeMarketStructure,
  applyLivePriceTick,
  evaluatePyQuotexSignal,
  mergePyQuotexCandles,
  verifySignalOutcome,
} from './pyquotexStructure.ts';

const BASE_TIME = 1765000020;
const ALIGNED = Math.floor(BASE_TIME / 60) * 60;

function mkCandle(time: number, open: number, high: number, low: number, close: number): PyQuotexNormalizedCandle {
  return {
    time,
    candleStartTimestamp: time,
    open,
    high,
    low,
    close,
    volume: null,
    period: 60,
    complete: true,
    latestPrice: close,
    sourceTimestamp: time,
    receivedAtTimestamp: time * 1000,
  };
}

function makeWaveCandles(peaksAndTroughs: number[]): PyQuotexNormalizedCandle[] {
  const out: PyQuotexNormalizedCandle[] = [];
  for (let i = 0; i < peaksAndTroughs.length; i += 1) {
    const p = peaksAndTroughs[i];
    const prev = i > 0 ? peaksAndTroughs[i - 1] : p;
    const t = ALIGNED + i * 60;
    const open = prev;
    const close = p;
    const high = Math.max(open, close) + 0.0005;
    const low = Math.min(open, close) - 0.0005;
    out.push(mkCandle(t, open, high, low, close));
  }
  return out;
}

const VALID_REPORT: PyQuotexValidationReport = {
  valid: true,
  qualityStatus: 'VALID',
  candleCount: 120,
  latestCandleTimestamp: ALIGNED + 100 * 60,
  checks: {
    connectionActive: true,
    symbolValid: true,
    categorySeparated: true,
    timestampsValid: true,
    dataFresh: true,
    noDuplicates: true,
    noMissingIntervals: true,
    ohlcConsistent: true,
    chronologicalOrder: true,
    realtimeUpdatesArriving: true,
    periodAligned: true,
  },
  issues: [],
};

test('mergePyQuotexCandles deduplicates, sorts ascending, and prefers fresh incoming bars', () => {
  const historical = [
    mkCandle(ALIGNED + 60, 1.0, 1.02, 0.99, 1.01),
    mkCandle(ALIGNED + 120, 1.01, 1.03, 1.0, 1.02),
    mkCandle(ALIGNED, 0.99, 1.01, 0.98, 1.0),
  ];
  const live = [
    mkCandle(ALIGNED + 120, 1.01, 1.05, 1.0, 1.04),
    mkCandle(ALIGNED + 180, 1.04, 1.06, 1.03, 1.05),
  ];
  const merged = mergePyQuotexCandles(historical, live, 60, { nowSec: ALIGNED + 200 });
  assert.equal(merged.length, 4);
  assert.deepEqual(
    merged.map((c) => c.time),
    [ALIGNED, ALIGNED + 60, ALIGNED + 120, ALIGNED + 180]
  );
  assert.equal(merged[2].close, 1.04);
  assert.equal(merged[3].complete, false);
});

test('applyLivePriceTick updates active candle bounds and opens immediate next bar', () => {
  const initial = [mkCandle(ALIGNED, 1.1, 1.11, 1.09, 1.105)];
  const updated = applyLivePriceTick(initial, 1.12, (ALIGNED + 25) * 1000, 60);
  assert.equal(updated.length, 1);
  assert.equal(updated[0].high, 1.12);
  assert.equal(updated[0].close, 1.12);

  const rolled = applyLivePriceTick(updated, 1.115, (ALIGNED + 62) * 1000, 60);
  assert.equal(rolled.length, 2);
  assert.equal(rolled[0].complete, true);
  assert.equal(rolled[1].time, ALIGNED + 60);
  assert.equal(rolled[1].open, 1.12);
  assert.equal(rolled[1].close, 1.115);
});

test('applyLivePriceTick never freezes on feed gaps (>1 period) or minor clock skew', () => {
  const initial = [mkCandle(ALIGNED, 1.1, 1.11, 1.09, 1.105)];
  // 3-minute gap: must mark prior bar complete and open the real current bar WITHOUT fabricating middle bars
  const afterGap = applyLivePriceTick(initial, 1.125, (ALIGNED + 185) * 1000, 60);
  assert.equal(afterGap.length, 2);
  assert.equal(afterGap[0].time, ALIGNED);
  assert.equal(afterGap[0].complete, true);
  assert.equal(afterGap[1].time, ALIGNED + 180);
  assert.equal(afterGap[1].open, 1.125);
  assert.equal(afterGap[1].close, 1.125);
  assert.equal(afterGap[1].complete, false);

  // Minor clock skew (tick timestamp 3s behind current incomplete bar start)
  const skewed = applyLivePriceTick(afterGap, 1.132, (ALIGNED + 177) * 1000, 60);
  assert.equal(skewed.length, 2);
  assert.equal(skewed[1].high, 1.132);
  assert.equal(skewed[1].close, 1.132);
});

test('mergePyQuotexCandles preserves fresher live ticks on active incomplete bar', () => {
  const base = [
    {
      ...mkCandle(ALIGNED, 1.1, 1.125, 1.095, 1.12),
      receivedAtTimestamp: (ALIGNED + 20) * 1000,
      complete: false,
    },
  ];
  const stalePoll = [
    {
      ...mkCandle(ALIGNED, 1.1, 1.11, 1.098, 1.104),
      receivedAtTimestamp: (ALIGNED + 10) * 1000,
      complete: false,
    },
  ];
  const merged = mergePyQuotexCandles(base, stalePoll, 60, { nowSec: ALIGNED + 25 });
  assert.equal(merged.length, 1);
  assert.equal(merged[0].close, 1.12);
  assert.equal(merged[0].high, 1.125);
  assert.equal(merged[0].low, 1.095);
});

test('mergePyQuotexCandles fixes green inverted hammer when broker open replaces tick-synthesized rollover open', () => {
  // Previous bar closed at 1.10005 on client 1s tick poll
  const prev = [
    {
      ...mkCandle(ALIGNED, 1.0998, 1.1001, 1.09975, 1.10005),
      openSource: 'BROKER' as const,
      complete: true,
    },
  ];
  // Client rolls over on live ticks: synthesizes open=1.10005, spikes to 1.10045, dips to 1.09998, current close=1.10002 (looks RED!)
  let ticked = applyLivePriceTick(prev, 1.10045, (ALIGNED + 65) * 1000, 60);
  ticked = applyLivePriceTick(ticked, 1.09998, (ALIGNED + 75) * 1000, 60);
  ticked = applyLivePriceTick(ticked, 1.10002, (ALIGNED + 88) * 1000, 60);
  assert.equal(ticked[1].openSource, 'TICK_SYNTHETIC');
  assert.ok(ticked[1].close < ticked[1].open, 'synthetic rollover makes it temporarily look red');

  // Authoritative Quotex candle arrives from a 5s-cached poll (receivedAtTimestamp is OLDER than the 1s tick!)
  // Official Quotex open is 1.10000 and close is 1.10002 -> GREEN inverted hammer!
  const brokerCandle: PyQuotexNormalizedCandle = {
    ...mkCandle(ALIGNED + 60, 1.10000, 1.10045, 1.09998, 1.10002),
    receivedAtTimestamp: (ALIGNED + 80) * 1000,
    complete: false,
    openSource: 'BROKER',
  };
  const merged = mergePyQuotexCandles(ticked, [brokerCandle], 60, { nowSec: ALIGNED + 90 });
  assert.equal(merged[1].open, 1.10000);
  assert.equal(merged[1].close, 1.10002);
  assert.ok(merged[1].close > merged[1].open, 'broker open must restore GREEN inverted hammer');
  assert.equal(merged[1].openSource, 'BROKER');

  // A tick-synthesized bar arriving later must NEVER overwrite an already closed broker bar
  const closedBroker = [{ ...brokerCandle, complete: true }];
  const syntheticLate: PyQuotexNormalizedCandle = {
    ...mkCandle(ALIGNED + 60, 1.10005, 1.10045, 1.09998, 1.10002),
    receivedAtTimestamp: (ALIGNED + 130) * 1000,
    complete: true,
    openSource: 'TICK_SYNTHETIC',
  };
  const protectedClosed = mergePyQuotexCandles(closedBroker, [syntheticLate], 60, { nowSec: ALIGNED + 130 });
  assert.equal(protectedClosed[0].open, 1.10000);
  assert.ok(protectedClosed[0].close > protectedClosed[0].open);
});

test('analyzeMarketStructure detects BULLISH uptrend (HH / HL)', () => {
  // Smooth uptrend with clear peaks and troughs spaced > 2 bars apart
  const prices = [
    1.00, 1.01, 1.02, 1.03, 1.02, 1.01, 1.015, // H1 ~ 1.03, L1 ~ 1.01
    1.025, 1.04, 1.05, 1.04, 1.03, 1.025, 1.03, // H2 ~ 1.05 (HH), L2 ~ 1.025 (HL)
    1.045, 1.06, 1.07, 1.06, 1.05, 1.045, 1.055, // H3 ~ 1.07 (HH), L3 ~ 1.045 (HL)
    1.065, 1.075,
  ];
  const structure = analyzeMarketStructure(makeWaveCandles(prices), { swingSpan: 2 });
  assert.equal(structure.trend, 'BULLISH');
  assert.ok(structure.higherHighCount >= 2);
  assert.ok(structure.higherLowCount >= 1);
  assert.ok(structure.swings.some((s) => s.label === 'HH'));
  assert.ok(structure.swings.some((s) => s.label === 'HL'));
});

test('analyzeMarketStructure detects BEARISH downtrend (LH / LL)', () => {
  const prices = [
    1.10, 1.09, 1.07, 1.08, 1.09, 1.085, 1.07,
    1.055, 1.04, 1.05, 1.065, 1.06, 1.045, 1.03,
    1.015, 1.025, 1.04, 1.03, 1.01, 0.995, 0.99,
  ];
  const structure = analyzeMarketStructure(makeWaveCandles(prices), { swingSpan: 2 });
  assert.equal(structure.trend, 'BEARISH');
  assert.ok(structure.lowerHighCount >= 1);
  assert.ok(structure.lowerLowCount >= 1);
});

test('evaluatePyQuotexSignal blocks invalid data and conflicts, emits CALL when aligned', () => {
  const bullStructure = analyzeMarketStructure(
    makeWaveCandles([
      1.00, 1.01, 1.02, 1.03, 1.02, 1.01, 1.015,
      1.025, 1.04, 1.05, 1.04, 1.03, 1.025, 1.03,
      1.045, 1.06, 1.07, 1.06, 1.05, 1.045, 1.055,
      1.065, 1.075,
    ]),
    { swingSpan: 2 }
  );

  // Blocked on invalid report
  const blocked = evaluatePyQuotexSignal({
    validation: { ...VALID_REPORT, valid: false, qualityStatus: 'STALE' },
    analysis: null,
    structure: bullStructure,
    latestPrice: 1.075,
    period: 60,
    nowSec: ALIGNED + 40,
  });
  assert.equal(blocked.action, 'WAIT');
  assert.ok(blocked.blockedReason?.includes('STALE'));

  // Blocked on counter-structure conflict
  const conflict = evaluatePyQuotexSignal({
    validation: VALID_REPORT,
    analysis: {
      symbol: 'EURUSD_otc',
      name: 'EURUSD (OTC)',
      bias: 'DOWN',
      confidenceScore: 72,
      validForSignal: true,
      rejectionReason: null,
      setupType: 'CONTINUATION',
      strategyCount: 20,
      confirmingStrategies: ['EMA crossover down'],
      contradictions: [],
      lastCandleTime: ALIGNED,
    },
    structure: bullStructure,
    latestPrice: 1.075,
    period: 60,
    nowSec: ALIGNED + 40,
  });
  assert.equal(conflict.action, 'WAIT');

  // Emits STRONG CALL when aligned
  const callSig = evaluatePyQuotexSignal({
    validation: VALID_REPORT,
    analysis: {
      symbol: 'EURUSD_otc',
      name: 'EURUSD (OTC)',
      bias: 'UP',
      confidenceScore: 76,
      validForSignal: true,
      rejectionReason: null,
      setupType: 'CONTINUATION',
      strategyCount: 20,
      confirmingStrategies: ['EMA trend continuation UP', 'Support bounce confirmed'],
      contradictions: [],
      lastCandleTime: ALIGNED,
    },
    structure: bullStructure,
    latestPrice: 1.075,
    period: 60,
    nowSec: ALIGNED + 40,
  });
  assert.equal(callSig.action, 'CALL');
  assert.equal(callSig.strength, 'STRONG');
  assert.equal(callSig.structureAligned, true);
  assert.ok(callSig.confidence >= 80);
});

test('verifySignalOutcome marks WIN, LOSS, and DRAW accurately after expiry', () => {
  const target = mkCandle(ALIGNED + 60, 1.1, 1.12, 1.09, 1.115);
  const sigUp = {
    id: 's1',
    symbol: 'EURUSD_otc',
    marketType: 'OTC' as const,
    period: 60,
    action: 'CALL' as const,
    direction: 'UP' as const,
    strength: 'STRONG' as const,
    confidence: 82,
    structureTrend: 'BULLISH' as const,
    structureBreak: 'BOS_UP' as const,
    entryTimeSec: ALIGNED + 60,
    expiryTimeSec: ALIGNED + 120,
    entryPrice: 1.1,
    exitPrice: null,
    outcome: 'PENDING' as const,
    createdAtMs: ALIGNED * 1000,
    verifiedAtMs: null,
    reason: 'Aligned',
  };

  assert.equal(verifySignalOutcome(sigUp, [target], ALIGNED + 100).outcome, 'PENDING');
  assert.equal(verifySignalOutcome(sigUp, [target], ALIGNED + 125).outcome, 'WIN');
  assert.equal(
    verifySignalOutcome({ ...sigUp, action: 'PUT', direction: 'DOWN' }, [target], ALIGNED + 125).outcome,
    'LOSS'
  );
  const flat = mkCandle(ALIGNED + 60, 1.1, 1.11, 1.09, 1.1);
  assert.equal(verifySignalOutcome(sigUp, [flat], ALIGNED + 125).outcome, 'DRAW');
});
