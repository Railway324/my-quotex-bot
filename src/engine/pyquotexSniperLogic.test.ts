import assert from 'node:assert/strict';
import test from 'node:test';
import {
  canPublishPyQuotexSignal,
  createPyQuotexSignalRecord,
  getPyQuotexSniperClock,
  pickBestPyQuotexCandidate,
  rankPyQuotexCandidates,
} from './pyquotexSniperLogic.ts';
import type { MarketAnalysisCard } from './types.ts';
import type { MarketStructureAnalysis } from './pyquotexStructure.ts';

function makeCard(overrides: Partial<MarketAnalysisCard>): MarketAnalysisCard {
  return {
    symbol: 'EURUSD_otc',
    name: 'EUR/USD (OTC)',
    category: 'Currency',
    price: 1.065,
    payout: 87,
    live: true,
    dataQuality: 'LIVE',
    delayedMinutes: 0,
    bias: 'UP',
    confidenceScore: 80,
    marketQualityScore: 80,
    marketRegime: 'TRENDING_CLEAN',
    setupType: 'CONTINUATION',
    bullishEvidenceScore: 82,
    bearishEvidenceScore: 18,
    candleStrength: 75,
    trends: { m1: 'BULLISH', m5: 'BULLISH', m15: 'BULLISH', m30: 'RANGING', h1: 'RANGING', h4: 'RANGING' },
    supportResistanceCondition: 'Support bounce',
    supplyDemandCondition: 'Demand zone',
    liquidityReaction: 'Clean',
    strategyConfirmation: 'Strong',
    confirmingStrategies: ['EMA Trend Continuation', 'Market Structure BOS/MSS'],
    contradictions: [],
    validForSignal: true,
    rejectionReason: null,
    aiKnowledgeStatus: 'Ready',
    ranking: 1,
    indicators: {
      price: 1.065,
      ema6: 1.0649,
      ema9: 1.0648,
      ema18: 1.0645,
      ema21: 1.0644,
      rsi9: 58,
      macdLine: 0.0002,
      macdSignal: 0.0001,
      macdHistogram: 0.0001,
      atr14: 0.0005,
      atrRatio: 1.0,
      bbUpper: 1.066,
      bbMiddle: 1.065,
      bbLower: 1.064,
      bbWidthPct: 0.2,
      momentum5: 0.1,
      supportLevel: 1.064,
      resistanceLevel: 1.066,
      priorSwingHigh: 1.0658,
      priorSwingLow: 1.0642,
      breakoutState: 'NONE',
      repeatedLevelState: 'NONE',
      repeatedLevelPrice: null,
      levelTestsLast6m: 1,
      fvgState: 'NONE',
      fvgZone: null,
      dojiCount10: 1,
      colorFlips10: 3,
      efficiencyRatio12: 0.65,
      continuationRate25: 0.6,
      demandZone: [1.064, 1.0642],
      supplyZone: [1.0658, 1.066],
      anatomy: {
        bodyRatio: 0.6,
        upperWickRatio: 0.2,
        lowerWickRatio: 0.2,
        closePosition: 0.8,
        range: 0.0005,
        isBullish: true,
        isDoji: false,
        bullishStreak: 2,
        bearishStreak: 0,
        buyerPowerPct: 72,
        sellerPowerPct: 28,
      },
      candlePattern: {
        code: 'BULLISH_ENGULFING',
        name: 'Bullish Engulfing',
        bias: 'UP',
        setupType: 'REVERSAL',
        reliability: 78,
        psychology: 'Buyers absorbed sellers.',
      },
    },
    strategies: [],
    analyzedAt: Date.now(),
    lastCandleTime: 1765000020,
    ...overrides,
  };
}

const BULL_STRUCTURE: MarketStructureAnalysis = {
  trend: 'BULLISH',
  trendLabel: 'UPTREND (HH / HL)',
  swings: [],
  recentSequence: ['HL', 'HH', 'HL', 'HH'],
  lastHigh: null,
  lastLow: null,
  prevHigh: null,
  prevLow: null,
  lastBreak: 'BOS_UP',
  lastBreakPrice: 1.0648,
  supportLevel: 1.064,
  resistanceLevel: 1.066,
  higherHighCount: 2,
  higherLowCount: 2,
  lowerHighCount: 0,
  lowerLowCount: 0,
  summary: 'Uptrend HH/HL',
};

test('5-second pre-entry clock locks at :45-:54, publishes at :55-:58, blocks at :59', () => {
  const minStart = 1765000020; // exact minute boundary: check mod 60
  const alignedStart = Math.floor(minStart / 60) * 60;

  const lockClock = getPyQuotexSniperClock((alignedStart + 50) * 1000);
  assert.equal(lockClock.isLockWindow, true);
  assert.equal(lockClock.isPublishWindow, false);
  assert.equal(lockClock.secondsToEntry, 10);

  const pubClock = getPyQuotexSniperClock((alignedStart + 55) * 1000);
  assert.equal(pubClock.isPublishWindow, true);
  assert.equal(pubClock.secondsToEntry, 5);
  assert.equal(pubClock.targetCandleTimeSec, alignedStart + 60);

  const lateClock = getPyQuotexSniperClock((alignedStart + 59) * 1000);
  assert.equal(lateClock.isPublishWindow, false);
  assert.equal(lateClock.isPastPublishWindow, true);

  assert.equal(canPublishPyQuotexSignal((alignedStart + 54) * 1000, alignedStart + 60, new Set()).allowed, false);
  assert.equal(canPublishPyQuotexSignal((alignedStart + 55) * 1000, alignedStart + 60, new Set()).allowed, true);
  assert.equal(
    canPublishPyQuotexSignal((alignedStart + 55) * 1000, alignedStart + 60, new Set([String(alignedStart + 60)])).allowed,
    false
  );
});

test('ranks multiple scanned markets and picks highest-conviction valid candidate', () => {
  const ranked = rankPyQuotexCandidates([
    {
      card: makeCard({ symbol: 'USDJPY_otc', confidenceScore: 76, payout: 82 }),
      structure: { ...BULL_STRUCTURE, trend: 'RANGING', lastBreak: 'NONE' },
      candleCount: 300,
    },
    {
      card: makeCard({ symbol: 'EURUSD_otc', confidenceScore: 84, payout: 88, validForSignal: true }),
      structure: BULL_STRUCTURE,
      candleCount: 300,
    },
    {
      card: makeCard({ symbol: 'GBPUSD_otc', confidenceScore: 92, payout: 85, validForSignal: false, bias: 'NEUTRAL' }),
      structure: BULL_STRUCTURE,
      candleCount: 300,
    },
  ]);

  assert.equal(ranked[0].card.symbol, 'EURUSD_otc');
  assert.equal(ranked[0].rank, 1);
  assert.equal(ranked[0].structureAligned, true);

  const chosen = pickBestPyQuotexCandidate(ranked, 75, 70);
  assert.equal(chosen?.card.symbol, 'EURUSD_otc');
  assert.equal(pickBestPyQuotexCandidate(ranked, 90, 70), null);

  const alignedStart = Math.floor(1765000020 / 60) * 60;
  const clock = getPyQuotexSniperClock((alignedStart + 55) * 1000);
  const sig = createPyQuotexSignalRecord(chosen!, clock, (alignedStart + 55) * 1000, true);
  assert.equal(sig.action, 'BUY');
  assert.equal(sig.direction, 'UP');
  assert.equal(sig.entryTime, alignedStart + 60);
  assert.equal(sig.expiryTime, alignedStart + 120);
  assert.equal(sig.mtgEnabled, true);
  assert.equal(sig.finalOutcome, 'PENDING');
});
