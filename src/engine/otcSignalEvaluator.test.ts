import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluateOtcSignalContract } from './otcSignalEvaluator.ts';
import type { Candle } from './types.ts';

const REQUIRED_KEYS = [
  'asset',
  'market_type',
  'market_valid',
  'data_valid',
  'signal',
  'strategy',
  'timeframe',
  'expiry_seconds',
  'entry_time_utc',
  'expiry_time_utc',
  'signal_valid_until_utc',
  'current_price',
  'entry_price_min',
  'entry_price_max',
  'market_regime',
  'trend_m1',
  'trend_m5',
  'trend_m15',
  'market_structure',
  'support_zones',
  'resistance_zones',
  'supply_zones',
  'demand_zones',
  'candlestick_patterns',
  'chart_patterns',
  'price_action',
  'momentum',
  'volatility',
  'market_quality',
  'breakout_status',
  'divergence',
  'liquidity_sweep_pattern',
  'indicator_summary',
  'call_evidence_score',
  'put_evidence_score',
  'signal_quality',
  'calibrated_win_probability',
  'historical_sample_size',
  'historical_win_rate',
  'payout_ratio',
  'break_even_probability',
  'expected_value',
  'risk_level',
  'confirmations',
  'contradictions',
  'rejection_reasons',
  'invalidation_conditions',
  'analysis_summary_bn',
  'signal_reason_bn',
  'execution_allowed',
] as const;

function makeTrendCandles(count: number, startSec: number, dir: 1 | -1): Candle[] {
  const out: Candle[] = [];
  let price = 1.08;
  for (let i = 0; i < count; i++) {
    const wave = Math.sin(i / 2.2) * 0.00018;
    const step = dir * 0.00014 + wave;
    const open = price;
    const close = open + step;
    const high = Math.max(open, close) + 0.00008;
    const low = Math.min(open, close) - 0.00006;
    out.push({
      time: startSec + i * 60,
      open,
      high,
      low,
      close,
      complete: true,
    });
    price = close;
  }
  return out;
}

test('evaluateOtcSignalContract returns exact required JSON schema with Bengali summaries and execution_allowed=false', () => {
  const nowSec = 1_700_000_000;
  const candles = makeTrendCandles(65, nowSec - 65 * 60, 1);
  const res = evaluateOtcSignalContract({
    asset: 'EURUSD_otc',
    marketType: 'OTC',
    marketActive: true,
    candles,
    periodSec: 60,
    expirySeconds: 60,
    serverNowMs: nowSec * 1000,
    dataLatencyMs: 250,
    payoutPct: 85,
  });

  for (const key of REQUIRED_KEYS) {
    assert.ok(Object.prototype.hasOwnProperty.call(res, key), `Missing required key: ${key}`);
  }
  assert.equal(res.execution_allowed, false);
  assert.equal(res.market_type, 'OTC');
  assert.equal(res.market_valid, true);
  assert.equal(res.data_valid, true);
  assert.ok(res.analysis_summary_bn.length > 10);
  assert.ok(res.signal_reason_bn.length > 10);
  assert.equal(res.indicator_summary.ema?.ema200, null, 'ema200 must be null when < 200 candles (never fabricated)');
  assert.equal(res.calibrated_win_probability, null, 'must never invent calibrated probability');
  assert.equal(res.expected_value, null, 'EV must be null when calibrated probability is unavailable');
  assert.equal(res.break_even_probability, Number((1 / 1.85).toFixed(4)));
  assert.ok(res.call_evidence_score !== null && res.call_evidence_score >= 0 && res.call_evidence_score <= 100);
  assert.ok(res.put_evidence_score !== null && res.put_evidence_score >= 0 && res.put_evidence_score <= 100);
});

test('evaluateOtcSignalContract returns signal=null on invalid, non-OTC, inactive, stale, or gapped data', () => {
  const nowSec = 1_700_000_000;
  const nonOtc = evaluateOtcSignalContract({
    asset: 'EURUSD',
    marketType: 'REAL',
    marketActive: true,
    candles: makeTrendCandles(40, nowSec - 40 * 60, 1),
    periodSec: 60,
    serverNowMs: nowSec * 1000,
    payoutPct: 85,
  });
  assert.equal(nonOtc.signal, null);
  assert.equal(nonOtc.market_valid, false);
  assert.ok(nonOtc.rejection_reasons.includes('NOT_VALIDATED_OTC_ASSET'));

  const gapped = makeTrendCandles(40, nowSec - 40 * 60, 1);
  gapped[35] = { ...gapped[35], time: gapped[34].time + 300 }; // 5-minute missing gap
  const gappedRes = evaluateOtcSignalContract({
    asset: 'GBPUSD_otc',
    marketType: 'OTC',
    marketActive: true,
    candles: gapped,
    periodSec: 60,
    serverNowMs: nowSec * 1000,
    payoutPct: 85,
  });
  assert.equal(gappedRes.signal, null);
  assert.equal(gappedRes.data_valid, false);
  assert.ok(gappedRes.rejection_reasons.includes('MISSING_RECENT_CANDLE_GAP'));

  const stale = makeTrendCandles(40, nowSec - 5000, 1);
  const staleRes = evaluateOtcSignalContract({
    asset: 'AUDCAD_otc',
    marketType: 'OTC',
    marketActive: true,
    candles: stale,
    periodSec: 60,
    serverNowMs: nowSec * 1000,
    payoutPct: 85,
  });
  assert.equal(staleRes.signal, null);
  assert.ok(staleRes.rejection_reasons.includes('STALE_MARKET_DATA'));
});

test('strictLiveMode stays silent (signal=null) when calibrated probability is null and computes exact EV when provided', () => {
  const nowSec = 1_700_000_000;
  const candles = makeTrendCandles(80, nowSec - 80 * 60, 1);

  const strictNoProb = evaluateOtcSignalContract({
    asset: 'EURUSD_otc',
    marketType: 'OTC',
    marketActive: true,
    candles,
    periodSec: 60,
    serverNowMs: nowSec * 1000,
    payoutPct: 85,
    strictLiveMode: true,
    minEvidenceScore: 50,
  });
  assert.equal(strictNoProb.signal, null);
  assert.ok(strictNoProb.rejection_reasons.includes('CALIBRATED_PROBABILITY_UNAVAILABLE'));

  const withCalibrated = evaluateOtcSignalContract({
    asset: 'EURUSD_otc',
    marketType: 'OTC',
    marketActive: true,
    candles,
    periodSec: 60,
    serverNowMs: nowSec * 1000,
    payoutPct: 80,
    calibratedModelProbability: 0.62,
    calibratedSampleSize: 250,
    minEvidenceScore: 50,
  });
  assert.equal(withCalibrated.calibrated_win_probability, 0.62);
  // EV = 0.62 * 0.80 - 0.38 = 0.496 - 0.38 = 0.116
  assert.equal(withCalibrated.expected_value, 0.116);

  // Legacy 15m single-loss cooldown must NOT block evaluator decisions when AI Labs is authoritative
  const withLegacyCooldown = evaluateOtcSignalContract({
    asset: 'EURUSD_otc',
    marketType: 'OTC',
    marketActive: true,
    candles,
    periodSec: 60,
    serverNowMs: nowSec * 1000,
    payoutPct: 80,
    minEvidenceScore: 50,
    aiKnowledge: {
      version: 2,
      updatedAtMs: nowSec * 1000,
      totalVerified: 1,
      wins: 0,
      losses: 1,
      draws: 0,
      directWins: 0,
      mtgWins: 0,
      winRate: 0,
      directWinRate: 0,
      totalNetPnl: -1,
      currentStreak: -1,
      maxWinStreak: 0,
      maxLossStreak: 1,
      processedSignalIds: ['x1'],
      setupStats: {},
      zoneTrendStats: {},
      hourStatsUtc6: {},
      modeStats: {},
      volatilityStats: {},
      confidenceBuckets: {},
      lossReasonCounts: {},
      symbolProfiles: {
        EURUSD_otc: {
          symbol: 'EURUSD_otc',
          marketName: 'EUR/USD (OTC)',
          wins: 0,
          losses: 1,
          winRate: 0,
          bestSetup: null,
          avoidSetups: ['TREND_CONTINUATION'],
          marketCooldownUntilMs: nowSec * 1000 + 600_000,
          weakHoursUtc6: [],
          bestZone: null,
          lastUpdatedAtMs: nowSec * 1000,
        },
      },
      recentLossLessons: [],
      recentEvents: [],
      learnedRules: [],
      latestPlanNote: '',
    },
  });
  assert.equal(
    withLegacyCooldown.rejection_reasons.includes('PAIR_15M_LOSS_COOLDOWN_ACTIVE'),
    false
  );
});
