import type {
  AnalyzedOtcCandle,
  OtcDataQualityReport,
  OtcMarketCondition,
  OtcMarketConditionReport,
  OtcMultiTimeframeReport,
  OtcStrategyId,
} from './types.ts';

export function detectOtcMarketCondition(
  analyzedCandles: AnalyzedOtcCandle[],
  dataQuality: OtcDataQualityReport,
  mtf: OtcMultiTimeframeReport
): OtcMarketConditionReport {
  const reasons: string[] = [];
  const recent = analyzedCandles.slice(-20);

  if (!dataQuality.valid || recent.length < 15) {
    return {
      condition: 'UNSTABLE',
      confidence: 85,
      atrPct: 0,
      avgVolatilityRatio: 1,
      directionalEfficiency: 0,
      wickExpansionRatio: 0,
      preferredStrategies: [],
      signalsPaused: true,
      reasons: dataQuality.issues.length > 0 ? dataQuality.issues : ['Insufficient OTC candle history.'],
    };
  }

  // Directional efficiency ratio (Kaufman ER: 0 = choppy/random, 1 = clean directional trend)
  const netMove = Math.abs(recent[recent.length - 1].close - recent[0].open);
  let sumMoves = 0;
  for (let i = 1; i < recent.length; i += 1) {
    sumMoves += Math.abs(recent[i].close - recent[i - 1].close);
  }
  const directionalEfficiency = sumMoves > 1e-12 ? Number((netMove / sumMoves).toFixed(3)) : 0;

  const avgVolRatio =
    recent.slice(-5).reduce((acc, c) => acc + c.volatilityRatio, 0) / Math.min(5, recent.length);
  const maxVolRatio = Math.max(...recent.slice(-4).map((c) => c.volatilityRatio));
  const avgRange = recent.reduce((acc, c) => acc + c.range, 0) / recent.length;
  const lastClose = recent[recent.length - 1].close || 1;
  const atrPct = Number(((avgRange / lastClose) * 100).toFixed(4));

  const avgWickPct =
    recent.slice(-6).reduce((acc, c) => acc + c.upperWickPct + c.lowerWickPct, 0) /
    Math.min(6, recent.length);
  const wickExpansionRatio = Number((avgWickPct / 100).toFixed(3));

  // Count alternating candle colors (random chop detector)
  let flips = 0;
  for (let i = 1; i < recent.length; i += 1) {
    if (
      recent[i].direction !== 'DOJI' &&
      recent[i - 1].direction !== 'DOJI' &&
      recent[i].direction !== recent[i - 1].direction
    ) {
      flips += 1;
    }
  }
  const flipRate = flips / Math.max(1, recent.length - 1);

  let condition: OtcMarketCondition = 'RANGING';
  let confidence = 65;
  let signalsPaused = false;
  let preferredStrategies: OtcStrategyId[] = ['SR_REJECTION', 'RANGE_REVERSAL'];

  if (maxVolRatio >= 2.4 || avgVolRatio >= 1.55) {
    condition = 'VOLATILE';
    confidence = Math.min(96, Math.round(62 + (maxVolRatio - 2.0) * 18));
    signalsPaused = maxVolRatio >= 2.9;
    preferredStrategies = ['LIQUIDITY_SWEEP', 'SR_REJECTION'];
    reasons.push(`Spike / volatility expansion detected (max ${maxVolRatio.toFixed(2)}× avg range).`);
    if (signalsPaused) reasons.push('Extreme spike detected — entries temporarily paused.');
  } else if (
    dataQuality.missingCandleCount >= 2 ||
    (flipRate >= 0.72 && wickExpansionRatio >= 0.65) ||
    mtf.conflicts.length >= 3
  ) {
    condition = 'UNSTABLE';
    confidence = 78;
    signalsPaused = true;
    preferredStrategies = [];
    if (dataQuality.missingCandleCount >= 2) {
      reasons.push(`Missing candle intervals (${dataQuality.missingCandleCount}).`);
    }
    if (flipRate >= 0.72) reasons.push('Excessive alternating noise / whipsaw candles.');
    if (wickExpansionRatio >= 0.65) reasons.push('Wide erratic wicks dominate recent bars.');
    if (mtf.conflicts.length >= 3) reasons.push('Heavy multi-timeframe structural conflict.');
  } else if (directionalEfficiency >= 0.36 && mtf.byTimeframe['5m'].trend !== 'SIDEWAYS') {
    condition = 'TRENDING';
    confidence = Math.min(95, Math.round(60 + directionalEfficiency * 65));
    preferredStrategies = ['EMA_TREND_PULLBACK', 'BREAKOUT_RETEST'];
    reasons.push(`Clean directional movement (ER ${directionalEfficiency.toFixed(2)}).`);
    reasons.push(`5M structure favors ${mtf.byTimeframe['5m'].trend.toLowerCase()} continuation.`);
  } else {
    condition = 'RANGING';
    confidence = Math.min(92, Math.round(60 + (1 - directionalEfficiency) * 35));
    preferredStrategies = ['SR_REJECTION', 'RANGE_REVERSAL', 'LIQUIDITY_SWEEP'];
    reasons.push(`Sideways / mean-reverting range (ER ${directionalEfficiency.toFixed(2)}).`);
  }

  return {
    condition,
    confidence,
    atrPct,
    avgVolatilityRatio: Number(avgVolRatio.toFixed(2)),
    directionalEfficiency,
    wickExpansionRatio,
    preferredStrategies,
    signalsPaused,
    reasons,
  };
}
