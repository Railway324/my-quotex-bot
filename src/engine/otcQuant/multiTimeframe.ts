import { computeAtrSeries, computeEmaSeries, detectSwingClusters, type SimpleBar } from './candleAnalyzer.ts';
import type {
  OtcDirection,
  OtcMultiTimeframeReport,
  OtcTimeframeKey,
  OtcTimeframeSummary,
} from './types.ts';

const TF_SECONDS: Record<OtcTimeframeKey, number> = {
  '1m': 60,
  '5m': 300,
  '15m': 900,
  '30m': 1800,
  '1h': 3600,
  '4h': 14400,
};

/**
 * Aggregates real OTC 1M bars into higher timeframes purely from real OTC data.
 * Never invents missing bars or uses Real Forex data.
 */
export function aggregateBarsFrom1m(bars1m: SimpleBar[], periodSec: number): SimpleBar[] {
  if (periodSec <= 60) return bars1m;
  const buckets = new Map<number, SimpleBar>();
  for (const b of bars1m) {
    const bucketTime = Math.floor(b.time / periodSec) * periodSec;
    const prev = buckets.get(bucketTime);
    if (!prev) {
      buckets.set(bucketTime, {
        time: bucketTime,
        open: b.open,
        high: b.high,
        low: b.low,
        close: b.close,
      });
    } else {
      prev.high = Math.max(prev.high, b.high);
      prev.low = Math.min(prev.low, b.low);
      prev.close = b.close;
    }
  }
  return [...buckets.values()].sort((a, b) => a.time - b.time);
}

function summarizeSingleTimeframe(
  tf: OtcTimeframeKey,
  bars: SimpleBar[]
): OtcTimeframeSummary {
  if (bars.length < 4) {
    const majorHigh = bars.length > 0 ? Math.max(...bars.map((b) => b.high)) : null;
    const majorLow = bars.length > 0 ? Math.min(...bars.map((b) => b.low)) : null;
    return {
      timeframe: tf,
      barCount: bars.length,
      trend: 'SIDEWAYS',
      trendStrength: 0,
      majorHigh,
      majorLow,
      support: majorLow,
      resistance: majorHigh,
      supplyZone: null,
      demandZone: null,
      structure: 'INSUFFICIENT',
      signalState: 'NEUTRAL',
      confirmation: 'WAIT',
      note: `Insufficient ${tf.toUpperCase()} OTC history (${bars.length} bars).`,
    };
  }

  const closes = bars.map((b) => b.close);
  const emaFast = computeEmaSeries(closes, Math.min(6, Math.max(2, bars.length - 1)));
  const emaSlow = computeEmaSeries(closes, Math.min(18, Math.max(3, bars.length)));
  const atr = computeAtrSeries(bars, Math.min(14, bars.length));
  const lastAtr = atr[atr.length - 1] || Math.abs(closes[closes.length - 1] * 0.0004);
  const last = bars[bars.length - 1];
  const prev = bars[bars.length - 2];

  const fastNow = emaFast[emaFast.length - 1];
  const slowNow = emaSlow[emaSlow.length - 1];
  const slope = fastNow - emaFast[Math.max(0, emaFast.length - 3)];
  const emaGapRatio = lastAtr > 1e-12 ? Math.abs(fastNow - slowNow) / lastAtr : 0;

  let trend: OtcTimeframeSummary['trend'] = 'SIDEWAYS';
  if (fastNow > slowNow && slope >= 0 && emaGapRatio >= 0.12) trend = 'BULLISH';
  else if (fastNow < slowNow && slope <= 0 && emaGapRatio >= 0.12) trend = 'BEARISH';

  const trendStrength = Number(Math.max(0, Math.min(100, emaGapRatio * 48 + (Math.abs(slope) / Math.max(lastAtr, 1e-12)) * 25)).toFixed(1));

  const lookback = bars.slice(-Math.min(40, bars.length));
  const majorHigh = Math.max(...lookback.map((b) => b.high));
  const majorLow = Math.min(...lookback.map((b) => b.low));

  const clusters = detectSwingClusters(bars, bars.length >= 12 ? 2 : 1, 60);
  const resistance = clusters.highs[0]?.price ?? majorHigh;
  const support = clusters.lows[0]?.price ?? majorLow;

  const zoneHalf = lastAtr * 0.35;
  const supplyZone = { low: resistance - zoneHalf, high: resistance + zoneHalf * 0.5 };
  const demandZone = { low: support - zoneHalf * 0.5, high: support + zoneHalf };

  let structure: OtcTimeframeSummary['structure'] = 'RANGING';
  if (prev && last.close > resistance && prev.close <= resistance) structure = 'BREAKOUT_UP';
  else if (prev && last.close < support && prev.close >= support) structure = 'BREAKOUT_DOWN';
  else if (trend === 'BULLISH') structure = 'HH_HL';
  else if (trend === 'BEARISH') structure = 'LH_LL';

  let signalState: OtcTimeframeSummary['signalState'] = 'NEUTRAL';
  if (structure === 'BREAKOUT_UP' || structure === 'BREAKOUT_DOWN') signalState = 'BREAKOUT';
  else if (trend === 'BULLISH' && last.close < fastNow) signalState = 'PULLBACK';
  else if (trend === 'BEARISH' && last.close > fastNow) signalState = 'PULLBACK';
  else if (trend === 'BULLISH' || trend === 'BEARISH') signalState = 'CONTINUATION';
  else signalState = 'RANGE';

  // Confirmation direction
  let confirmation: OtcDirection = 'WAIT';
  if (trend === 'BULLISH' && last.close >= slowNow) confirmation = 'UP';
  else if (trend === 'BEARISH' && last.close <= slowNow) confirmation = 'DOWN';
  else if (structure === 'BREAKOUT_UP') confirmation = 'UP';
  else if (structure === 'BREAKOUT_DOWN') confirmation = 'DOWN';

  const note =
    structure === 'BREAKOUT_UP'
      ? `${tf.toUpperCase()} broke above resistance`
      : structure === 'BREAKOUT_DOWN'
      ? `${tf.toUpperCase()} broke below support`
      : trend === 'BULLISH'
      ? `${tf.toUpperCase()} bullish (${signalState.toLowerCase()})`
      : trend === 'BEARISH'
      ? `${tf.toUpperCase()} bearish (${signalState.toLowerCase()})`
      : `${tf.toUpperCase()} sideways range`;

  return {
    timeframe: tf,
    barCount: bars.length,
    trend,
    trendStrength,
    majorHigh,
    majorLow,
    support,
    resistance,
    supplyZone,
    demandZone,
    structure,
    signalState,
    confirmation,
    note,
  };
}

export function analyzeMultiTimeframe(
  bars1m: SimpleBar[],
  externalByTf?: Partial<Record<OtcTimeframeKey, SimpleBar[]>>
): OtcMultiTimeframeReport {
  const keys: OtcTimeframeKey[] = ['1m', '5m', '15m', '30m', '1h', '4h'];
  const byTimeframe = {} as Record<OtcTimeframeKey, OtcTimeframeSummary>;

  for (const tf of keys) {
    const ext = externalByTf?.[tf];
    const bars = ext && ext.length >= 4 ? ext : aggregateBarsFrom1m(bars1m, TF_SECONDS[tf]);
    byTimeframe[tf] = summarizeSingleTimeframe(tf, bars);
  }

  // Weighted vote across available timeframes (1m entry + 5m/15m/30m/1h/4h context)
  const weights: Record<OtcTimeframeKey, number> = {
    '1m': 1.2,
    '5m': 1.8,
    '15m': 1.6,
    '30m': 1.2,
    '1h': 1.0,
    '4h': 0.8,
  };

  let upWeight = 0;
  let downWeight = 0;
  let totalActiveWeight = 0;

  for (const tf of keys) {
    const s = byTimeframe[tf];
    if (s.barCount < 4) continue;
    totalActiveWeight += weights[tf];
    if (s.confirmation === 'UP') upWeight += weights[tf];
    else if (s.confirmation === 'DOWN') downWeight += weights[tf];
  }

  const dominantDirection: OtcDirection =
    upWeight > downWeight * 1.15 && upWeight > 0
      ? 'UP'
      : downWeight > upWeight * 1.15 && downWeight > 0
      ? 'DOWN'
      : 'WAIT';

  const winWeight = dominantDirection === 'UP' ? upWeight : dominantDirection === 'DOWN' ? downWeight : 0;
  const alignmentScore =
    totalActiveWeight > 0 ? Number(((winWeight / totalActiveWeight) * 100).toFixed(1)) : 0;

  const conflicts: string[] = [];
  const tf1m = byTimeframe['1m'];
  for (const tf of ['5m', '15m', '30m', '1h', '4h'] as OtcTimeframeKey[]) {
    const s = byTimeframe[tf];
    if (s.barCount < 4) continue;
    if (
      (tf1m.confirmation === 'UP' && s.confirmation === 'DOWN') ||
      (tf1m.confirmation === 'DOWN' && s.confirmation === 'UP')
    ) {
      conflicts.push(`1M (${tf1m.confirmation}) opposes ${tf.toUpperCase()} (${s.confirmation})`);
    }
  }

  const summary =
    dominantDirection === 'WAIT'
      ? `Mixed multi-timeframe context (${conflicts.length} conflict${conflicts.length === 1 ? '' : 's'}).`
      : `${dominantDirection} multi-timeframe bias (${Math.round(alignmentScore)}% weighted alignment).`;

  return {
    byTimeframe,
    dominantDirection,
    alignmentScore,
    conflicts,
    summary,
  };
}
