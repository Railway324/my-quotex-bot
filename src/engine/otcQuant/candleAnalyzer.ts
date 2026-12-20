import type { PyQuotexNormalizedCandle } from '../pyquotex';
import type { AnalyzedOtcCandle, OtcDataQualityReport } from './types';

export interface SimpleBar {
  time: number; // Unix seconds UTC
  open: number;
  high: number;
  low: number;
  close: number;
}

const MIN_VALID_UNIX_SEC = 1577836800; // 2020-01-01

export function isOtcQuantSymbol(symbol: string): boolean {
  const s = (symbol ?? '').trim().toLowerCase();
  return s.endsWith('_otc') || s.endsWith('-otc') || s.endsWith('otc');
}

export function validateOtcCandleSeries(
  rawCandles: ReadonlyArray<Pick<PyQuotexNormalizedCandle, 'time' | 'open' | 'high' | 'low' | 'close'>>,
  periodSec = 60,
  nowSec = Math.floor(Date.now() / 1000)
): { cleanBars: SimpleBar[]; quality: OtcDataQualityReport } {
  const issues: string[] = [];
  let duplicateCount = 0;
  let invalidTimestampCount = 0;
  let invalidOhlcCount = 0;

  const byTime = new Map<number, SimpleBar>();
  for (const c of rawCandles) {
    if (!c || !Number.isFinite(c.time) || c.time < MIN_VALID_UNIX_SEC) {
      invalidTimestampCount += 1;
      continue;
    }
    if (
      !Number.isFinite(c.open) ||
      !Number.isFinite(c.high) ||
      !Number.isFinite(c.low) ||
      !Number.isFinite(c.close) ||
      c.open <= 0 ||
      c.high <= 0 ||
      c.low <= 0 ||
      c.close <= 0 ||
      c.high < c.low
    ) {
      invalidOhlcCount += 1;
      continue;
    }
    const aligned = Math.floor(c.time / periodSec) * periodSec;
    if (byTime.has(aligned)) {
      duplicateCount += 1;
    }
    byTime.set(aligned, {
      time: aligned,
      open: c.open,
      high: Math.max(c.high, c.open, c.close),
      low: Math.min(c.low, c.open, c.close),
      close: c.close,
    });
  }

  const cleanBars = [...byTime.values()].sort((a, b) => a.time - b.time);

  let missingCandleCount = 0;
  for (let i = 1; i < cleanBars.length; i += 1) {
    const gap = cleanBars[i].time - cleanBars[i - 1].time;
    if (gap > periodSec) {
      missingCandleCount += Math.floor(gap / periodSec) - 1;
    }
  }

  const lastTime = cleanBars.length > 0 ? cleanBars[cleanBars.length - 1].time : 0;
  const isStale = cleanBars.length === 0 || nowSec - lastTime > periodSec * 4;

  if (cleanBars.length === 0) issues.push('No valid OTC candles available.');
  if (invalidTimestampCount > 0) issues.push(`${invalidTimestampCount} invalid timestamp(s) rejected.`);
  if (invalidOhlcCount > 0) issues.push(`${invalidOhlcCount} invalid OHLC bar(s) rejected.`);
  if (duplicateCount > 0) issues.push(`${duplicateCount} duplicate candle(s) deduplicated.`);
  if (missingCandleCount > 0) issues.push(`${missingCandleCount} missing candle interval(s) detected.`);
  if (isStale && cleanBars.length > 0) issues.push('Feed data is stale relative to real clock time.');

  const valid =
    cleanBars.length >= 20 &&
    invalidOhlcCount === 0 &&
    !isStale &&
    missingCandleCount <= Math.max(3, Math.floor(cleanBars.length * 0.05));

  return {
    cleanBars,
    quality: {
      valid,
      totalCandles: cleanBars.length,
      missingCandleCount,
      duplicateCount,
      invalidTimestampCount,
      invalidOhlcCount,
      isStale,
      issues,
    },
  };
}

export function computeEmaSeries(values: number[], period: number): number[] {
  if (values.length === 0 || period <= 0) return [];
  const k = 2 / (period + 1);
  const out: number[] = [values[0]];
  for (let i = 1; i < values.length; i += 1) {
    out.push(values[i] * k + out[i - 1] * (1 - k));
  }
  return out;
}

export function computeAtrSeries(bars: SimpleBar[], period = 14): number[] {
  if (bars.length === 0) return [];
  const trs: number[] = [Math.max(0, bars[0].high - bars[0].low)];
  for (let i = 1; i < bars.length; i += 1) {
    const cur = bars[i];
    const prevClose = bars[i - 1].close;
    const tr = Math.max(
      cur.high - cur.low,
      Math.abs(cur.high - prevClose),
      Math.abs(cur.low - prevClose)
    );
    trs.push(tr);
  }
  const out: number[] = [];
  let sum = 0;
  for (let i = 0; i < trs.length; i += 1) {
    sum += trs[i];
    if (i >= period) sum -= trs[i - period];
    const denom = Math.min(i + 1, period);
    out.push(sum / denom);
  }
  return out;
}

export function analyzeOtcCandles(bars: SimpleBar[]): AnalyzedOtcCandle[] {
  if (bars.length === 0) return [];
  const atr14 = computeAtrSeries(bars, 14);
  const result: AnalyzedOtcCandle[] = [];
  let streak = 0;

  for (let i = 0; i < bars.length; i += 1) {
    const b = bars[i];
    const prev = i > 0 ? bars[i - 1] : null;
    const prev2 = i > 1 ? bars[i - 2] : null;

    const range = Math.max(b.high - b.low, 0);
    const safeRange = range > 1e-12 ? range : 1e-12;
    const bodySize = Math.abs(b.close - b.open);
    const upperWick = Math.max(0, b.high - Math.max(b.open, b.close));
    const lowerWick = Math.max(0, Math.min(b.open, b.close) - b.low);

    const bodyPct = range > 1e-12 ? (bodySize / safeRange) * 100 : 0;
    const upperWickPct = range > 1e-12 ? (upperWick / safeRange) * 100 : 0;
    const lowerWickPct = range > 1e-12 ? (lowerWick / safeRange) * 100 : 0;

    const isDoji = range <= 1e-12 || bodyPct < 10;
    const direction: AnalyzedOtcCandle['direction'] = isDoji
      ? 'DOJI'
      : b.close > b.open
      ? 'BULLISH'
      : 'BEARISH';

    if (direction === 'BULLISH') streak = streak > 0 ? streak + 1 : 1;
    else if (direction === 'BEARISH') streak = streak < 0 ? streak - 1 : -1;
    else streak = 0;

    const closePosition = range > 1e-12 ? (b.close - b.low) / safeRange : 0.5;
    const avgRange = atr14[i] > 1e-12 ? atr14[i] : safeRange;
    const volatilityRatio = range > 1e-12 ? Number((range / avgRange).toFixed(2)) : 1;

    // Estimated Buyer/Seller Pressure derived strictly from OHLC structure (NOT real tick volume)
    const bullScore = Math.max(
      0,
      Math.min(100, closePosition * 60 + lowerWickPct * 0.35 + (direction === 'BULLISH' ? bodyPct * 0.25 : 0))
    );
    const estimatedBuyerPressure = Number(bullScore.toFixed(1));
    const estimatedSellerPressure = Number((100 - estimatedBuyerPressure).toFixed(1));

    // Candle strength combines body dominance and close conviction
    const directionalConviction = direction === 'BULLISH' ? closePosition : direction === 'BEARISH' ? 1 - closePosition : 0.2;
    const strength = Number(
      Math.max(0, Math.min(100, bodyPct * 0.55 + directionalConviction * 35 + Math.min(10, volatilityRatio * 6))).toFixed(1)
    );

    // Engulfing detection against immediate prior candle
    let isEngulfing: AnalyzedOtcCandle['isEngulfing'] = 'NONE';
    if (prev) {
      const prevBody = Math.abs(prev.close - prev.open);
      const prevBull = prev.close > prev.open;
      const prevBear = prev.close < prev.open;
      if (
        prevBear &&
        direction === 'BULLISH' &&
        bodySize > prevBody * 1.05 &&
        b.open <= prev.close &&
        b.close >= prev.open
      ) {
        isEngulfing = 'BULLISH';
      } else if (
        prevBull &&
        direction === 'BEARISH' &&
        bodySize > prevBody * 1.05 &&
        b.open >= prev.close &&
        b.close <= prev.open
      ) {
        isEngulfing = 'BEARISH';
      }
    }

    // Pin bar detection (dominant wick >= 55% of range & >= 2x body)
    let isPinBar: AnalyzedOtcCandle['isPinBar'] = 'NONE';
    const safeBody = Math.max(bodySize, range * 0.05);
    if (lowerWickPct >= 55 && lowerWick >= safeBody * 1.8 && upperWickPct <= 25) {
      isPinBar = 'BULLISH';
    } else if (upperWickPct >= 55 && upperWick >= safeBody * 1.8 && lowerWickPct <= 25) {
      isPinBar = 'BEARISH';
    }

    const rejectionStrength = Number(Math.min(100, Math.max(upperWickPct, lowerWickPct) * 1.1).toFixed(1));

    // Momentum shift vs previous 2 candles
    let momentumShift: AnalyzedOtcCandle['momentumShift'] = 'NONE';
    if (prev && prev2) {
      const prevMove = prev.close - prev2.close;
      const curMove = b.close - prev.close;
      if (prevMove < 0 && curMove > 0 && Math.abs(curMove) >= avgRange * 0.45 && strength >= 55) {
        momentumShift = 'BULLISH';
      } else if (prevMove > 0 && curMove < 0 && Math.abs(curMove) >= avgRange * 0.45 && strength >= 55) {
        momentumShift = 'BEARISH';
      }
    }

    const priceMove = prev ? b.close - prev.close : 0;
    const historicalBehaviorNote =
      isEngulfing !== 'NONE'
        ? `${isEngulfing === 'BULLISH' ? 'Bullish' : 'Bearish'} engulfing bar`
        : isPinBar !== 'NONE'
        ? `${isPinBar === 'BULLISH' ? 'Lower' : 'Upper'}-wick pin rejection`
        : Math.abs(streak) >= 4
        ? `${Math.abs(streak)}-bar ${streak > 0 ? 'bullish' : 'bearish'} run`
        : volatilityRatio >= 1.9
        ? 'Volatility expansion bar'
        : isDoji
        ? 'Indecision / doji bar'
        : `${direction === 'BULLISH' ? 'Bullish' : 'Bearish'} continuation bar`;

    result.push({
      time: b.time,
      open: b.open,
      high: b.high,
      low: b.low,
      close: b.close,
      bodySize,
      range,
      upperWick,
      lowerWick,
      bodyPct: Number(bodyPct.toFixed(1)),
      upperWickPct: Number(upperWickPct.toFixed(1)),
      lowerWickPct: Number(lowerWickPct.toFixed(1)),
      direction,
      strength,
      consecutiveStreak: streak,
      priceMove,
      closePosition: Number(closePosition.toFixed(3)),
      estimatedBuyerPressure,
      estimatedSellerPressure,
      isEngulfing,
      isPinBar,
      rejectionStrength,
      momentumShift,
      volatilityRatio,
      historicalBehaviorNote,
    });
  }

  return result;
}

export interface SwingCluster {
  price: number;
  touches: number;
  lastIndex: number;
  kind: 'HIGH' | 'LOW';
}

export function detectSwingClusters(
  bars: SimpleBar[],
  span = 2,
  lookback = 80
): { highs: SwingCluster[]; lows: SwingCluster[] } {
  const start = Math.max(0, bars.length - lookback);
  const slice = bars.slice(start);
  if (slice.length < span * 2 + 3) return { highs: [], lows: [] };

  const atr = computeAtrSeries(slice, Math.min(14, slice.length));
  const avgAtr = atr[atr.length - 1] || Math.abs(slice[slice.length - 1].close * 0.0005);
  const zoneTol = Math.max(avgAtr * 0.5, slice[slice.length - 1].close * 0.00005);

  const rawHighs: Array<{ price: number; index: number }> = [];
  const rawLows: Array<{ price: number; index: number }> = [];

  for (let i = span; i < slice.length - span; i += 1) {
    let isH = true;
    let isL = true;
    for (let j = i - span; j <= i + span; j += 1) {
      if (j === i) continue;
      if (slice[j].high > slice[i].high || (j < i && slice[j].high === slice[i].high)) isH = false;
      if (slice[j].low < slice[i].low || (j < i && slice[j].low === slice[i].low)) isL = false;
    }
    if (isH) rawHighs.push({ price: slice[i].high, index: start + i });
    if (isL) rawLows.push({ price: slice[i].low, index: start + i });
  }

  const clusterPoints = (pts: Array<{ price: number; index: number }>, kind: 'HIGH' | 'LOW'): SwingCluster[] => {
    const clusters: SwingCluster[] = [];
    for (const p of pts) {
      const existing = clusters.find((c) => Math.abs(c.price - p.price) <= zoneTol);
      if (existing) {
        existing.price = (existing.price * existing.touches + p.price) / (existing.touches + 1);
        existing.touches += 1;
        existing.lastIndex = Math.max(existing.lastIndex, p.index);
      } else {
        clusters.push({ price: p.price, touches: 1, lastIndex: p.index, kind });
      }
    }
    return clusters.sort((a, b) => b.touches - a.touches || b.lastIndex - a.lastIndex);
  };

  return {
    highs: clusterPoints(rawHighs, 'HIGH'),
    lows: clusterPoints(rawLows, 'LOW'),
  };
}
