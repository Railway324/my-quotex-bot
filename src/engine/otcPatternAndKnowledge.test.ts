import test from 'node:test';
import assert from 'node:assert/strict';
import { TickMarkType } from 'lightweight-charts';
import { classifyStrictCandle, evaluateEnhancedOtcConfluence } from './otcCandlePatterns.ts';
import {
  createInitialAiKnowledgeState,
  evaluateAiKnowledgePlan,
  learnFromSettledSignal,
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

  state = learnFromSettledSignal(state, makeLoss('sig-1', 1_700_000_120_000));
  state = learnFromSettledSignal(state, makeLoss('sig-2', 1_700_000_240_000));

  assert.equal(state.losses, 2);
  assert.equal(state.recentLossLessons[0].reasonCode, 'COUNTER_TREND_MIDRANGE');
  assert.ok(state.symbolProfiles['EURUSD_otc'].avoidSetups.includes('PULLBACK_RECLAIM'));

  const plan = evaluateAiKnowledgePlan(state, {
    symbol: 'EURUSD_otc',
    setupType: 'PULLBACK_RECLAIM',
    snrZone: 'MID_RANGE',
    trendContext: 'BEARISH',
  });
  assert.equal(plan.avoid, true);
  assert.ok(plan.scoreDelta < 0);
});

test('Chart Dhaka UTC+6 formatter shifts UTC timestamps by +6 hours accurately', () => {
  // 2026-12-20 06:05:00 UTC -> 12:05:00 UTC+6 Dhaka
  const utcSec = Math.floor(Date.UTC(2026, 11, 20, 6, 5, 0) / 1000);
  const label = formatDhakaTimeLabel(utcSec);
  const tick = formatDhakaTickMark(utcSec, TickMarkType.Time);
  assert.equal(tick, '12:05');
  assert.ok(label.includes('12:05:00') && label.includes('UTC+6'));
});
