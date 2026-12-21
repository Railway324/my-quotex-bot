import type {
  PyQuotexMarketType,
  PyQuotexNormalizedCandle,
  PyQuotexValidationReport,
} from './pyquotex.ts';

export type SwingLabel = 'HH' | 'LH' | 'EQH' | 'HL' | 'LL' | 'EQL';
export type StructureTrend = 'BULLISH' | 'BEARISH' | 'RANGING';
export type StructureBreakType = 'BOS_UP' | 'BOS_DOWN' | 'CHOCH_UP' | 'CHOCH_DOWN' | 'NONE';

export interface SwingPoint {
  index: number;
  time: number; // Unix seconds UTC
  price: number;
  kind: 'HIGH' | 'LOW';
  label: SwingLabel;
}

export interface MarketStructureAnalysis {
  trend: StructureTrend;
  trendLabel: string;
  swings: SwingPoint[];
  recentSequence: SwingLabel[];
  lastHigh: SwingPoint | null;
  lastLow: SwingPoint | null;
  prevHigh: SwingPoint | null;
  prevLow: SwingPoint | null;
  lastBreak: StructureBreakType;
  lastBreakPrice: number | null;
  supportLevel: number | null;
  resistanceLevel: number | null;
  higherHighCount: number;
  higherLowCount: number;
  lowerHighCount: number;
  lowerLowCount: number;
  summary: string;
}

export type PyQuotexSignalAction = 'CALL' | 'PUT' | 'WAIT';
export type PyQuotexSignalStrength = 'STRONG' | 'MODERATE' | 'WAIT';

export interface PyQuotexSignalDecision {
  action: PyQuotexSignalAction;
  direction: 'UP' | 'DOWN' | 'NEUTRAL';
  strength: PyQuotexSignalStrength;
  confidence: number;
  structureAligned: boolean;
  entryTimeSec: number;
  expiryTimeSec: number;
  entryPrice: number | null;
  period: number;
  setupType: string;
  reasons: string[];
  warnings: string[];
  blockedReason: string | null;
}

export interface PyQuotexSignalRecord {
  id: string;
  symbol: string;
  marketType: PyQuotexMarketType;
  period: number;
  action: 'CALL' | 'PUT';
  direction: 'UP' | 'DOWN';
  strength: PyQuotexSignalStrength;
  confidence: number;
  structureTrend: StructureTrend;
  structureBreak: StructureBreakType;
  entryTimeSec: number;
  expiryTimeSec: number;
  entryPrice: number;
  exitPrice: number | null;
  outcome: 'PENDING' | 'WIN' | 'LOSS' | 'DRAW';
  createdAtMs: number;
  verifiedAtMs: number | null;
  reason: string;
}

export interface EngineAnalysisSummary {
  symbol: string;
  name: string;
  bias: 'UP' | 'DOWN' | 'NEUTRAL';
  confidenceScore: number;
  validForSignal: boolean;
  rejectionReason: string | null;
  setupType: string;
  marketRegime?: string;
  candlePsychology?: string;
  strategyCount: number;
  confirmingStrategies: string[];
  contradictions: string[];
  lastCandleTime: number;
  trends?: {
    m1: string;
    m5: string;
    m15: string;
    m30: string;
    h1: string;
    h4: string;
  };
  supportResistanceCondition?: string;
  indicators?: {
    rsi9: number;
    ema6: number;
    ema18: number;
    ema21: number;
    macdHistogram: number;
    atr14: number;
    candlePatternName: string;
  };
}

/**
 * Merges historical and fresh live normalized candles without ever fabricating missing bars.
 * Identical aligned timestamps keep the fresher/higher-priority record (`incoming`).
 */
export function mergePyQuotexCandles(
  base: PyQuotexNormalizedCandle[],
  incoming: PyQuotexNormalizedCandle[],
  period: number,
  options?: { nowSec?: number; limit?: number }
): PyQuotexNormalizedCandle[] {
  const byTime = new Map<number, PyQuotexNormalizedCandle>();
  const nowSec = options?.nowSec ?? Math.floor(Date.now() / 1000);

  for (const c of base) {
    if (!Number.isFinite(c.time) || !Number.isFinite(c.close)) continue;
    const aligned = Math.floor(c.time / period) * period;
    byTime.set(aligned, { ...c, time: aligned, candleStartTimestamp: aligned, period });
  }

  for (const c of incoming) {
    if (!Number.isFinite(c.time) || !Number.isFinite(c.close)) continue;
    const aligned = Math.floor(c.time / period) * period;
    const existing = byTime.get(aligned);
    if (!existing) {
      byTime.set(aligned, { ...c, time: aligned, candleStartTimestamp: aligned, period });
    } else {
      const isIncomplete = nowSec < aligned + period;
      const existingIsSynthetic = existing.openSource === 'TICK_SYNTHETIC';
      const incomingIsSynthetic = c.openSource === 'TICK_SYNTHETIC';
      const incomingUpgradesOpen =
        (c.openSource === 'BROKER' && existing.openSource !== 'BROKER') ||
        (!incomingIsSynthetic && existingIsSynthetic);
      const existingProtectsClosed = !isIncomplete && incomingIsSynthetic && !existingIsSynthetic;

      if (existingProtectsClosed) {
        continue;
      }

      const existingNewer =
        isIncomplete &&
        typeof existing.receivedAtTimestamp === 'number' &&
        typeof c.receivedAtTimestamp === 'number' &&
        existing.receivedAtTimestamp > c.receivedAtTimestamp;

      // Always prefer authoritative broker `open` over a tick-synthesized rollover open so tiny-body
      // candles (e.g., green inverted hammers) never flip color due to a 1-tick rollover offset.
      // For the active live candle, keep fresher live tick close & wider bounds.
      const mergedOpen = !isIncomplete
        ? c.open
        : incomingUpgradesOpen
        ? c.open
        : existingNewer
        ? existing.open
        : c.open;
      const mergedClose = existingNewer ? existing.close : c.close;
      const mergedOpenSource =
        c.openSource === 'BROKER' || existing.openSource === 'BROKER'
          ? 'BROKER'
          : c.openSource ?? existing.openSource;
      const high = isIncomplete
        ? Math.max(existing.high, c.high, mergedOpen, mergedClose)
        : Math.max(c.high, Math.max(c.open, c.close));
      const low = isIncomplete
        ? Math.min(existing.low, c.low, mergedOpen, mergedClose)
        : Math.min(c.low, Math.min(c.open, c.close));
      byTime.set(aligned, {
        ...existing,
        ...c,
        time: aligned,
        candleStartTimestamp: aligned,
        period,
        open: mergedOpen,
        close: mergedClose,
        openSource: mergedOpenSource,
        latestPrice: existingNewer ? existing.latestPrice ?? existing.close : c.latestPrice ?? c.close,
        receivedAtTimestamp: existingNewer ? existing.receivedAtTimestamp : c.receivedAtTimestamp,
        high,
        low,
        complete: !isIncomplete,
      });
    }
  }

  const sorted = [...byTime.values()].sort((a, b) => a.time - b.time);
  const refreshed = sorted.map((c) => ({
    ...c,
    complete: nowSec >= c.time + period,
  }));

  if (options?.limit && options.limit > 0 && refreshed.length > options.limit) {
    return refreshed.slice(refreshed.length - options.limit);
  }
  return refreshed;
}

/**
 * Applies a real live price tick to the active candle (updates close/high/low).
 * Opens a new aligned bar when crossing the period boundary without fabricating skipped bars.
 */
export function applyLivePriceTick(
  candles: PyQuotexNormalizedCandle[],
  price: number,
  timestampMs: number,
  period: number
): PyQuotexNormalizedCandle[] {
  if (!Number.isFinite(price) || price <= 0 || !Number.isFinite(period) || period <= 0) {
    return candles;
  }
  const tickSec = Math.floor(timestampMs / 1000);
  const barStart = Math.floor(tickSec / period) * period;

  if (candles.length === 0) {
    return [
      {
        time: barStart,
        candleStartTimestamp: barStart,
        open: price,
        high: price,
        low: price,
        close: price,
        volume: null,
        period,
        complete: false,
        latestPrice: price,
        sourceTimestamp: tickSec,
        receivedAtTimestamp: timestampMs,
        openSource: 'TICK_SYNTHETIC',
      },
    ];
  }

  const next = candles.slice();
  const last = next[next.length - 1];
  const lastTimeAligned = Math.floor(last.time / period) * period;

  if (barStart === lastTimeAligned) {
    next[next.length - 1] = {
      ...last,
      time: lastTimeAligned,
      candleStartTimestamp: lastTimeAligned,
      high: Math.max(last.high, price),
      low: Math.min(last.low, price),
      close: price,
      latestPrice: price,
      complete: false,
      receivedAtTimestamp: timestampMs,
    };
    return next;
  }

  if (barStart > lastTimeAligned) {
    next[next.length - 1] = {
      ...last,
      time: lastTimeAligned,
      candleStartTimestamp: lastTimeAligned,
      complete: true,
    };
    // Open the real current bar immediately. For continuous rollover use last.close;
    // after a feed gap (>1 period), NEVER fabricate skipped middle bars — anchor open at the real live tick!
    const isImmediateNext = barStart - lastTimeAligned === period;
    const barOpen = isImmediateNext ? last.close : price;
    next.push({
      time: barStart,
      candleStartTimestamp: barStart,
      open: barOpen,
      high: Math.max(barOpen, price),
      low: Math.min(barOpen, price),
      close: price,
      volume: null,
      period,
      complete: false,
      latestPrice: price,
      sourceTimestamp: tickSec,
      receivedAtTimestamp: timestampMs,
      openSource: 'TICK_SYNTHETIC',
    });
    return next;
  }

  // Minor client/server clock skew (<1 period) on an active incomplete candle: still animate the live bar
  if (!last.complete && lastTimeAligned - barStart <= period) {
    next[next.length - 1] = {
      ...last,
      time: lastTimeAligned,
      candleStartTimestamp: lastTimeAligned,
      high: Math.max(last.high, price),
      low: Math.min(last.low, price),
      close: price,
      latestPrice: price,
      complete: false,
      receivedAtTimestamp: Math.max(last.receivedAtTimestamp ?? 0, timestampMs),
    };
  }

  return next;
}

/**
 * Deterministic Market Structure analysis: detects Swing Highs/Lows labeled
 * HH (Higher High), HL (Higher Low), LH (Lower High), LL (Lower Low), EQH, EQL,
 * plus BOS (Break of Structure) and CHOCH (Change of Character).
 */
export function analyzeMarketStructure(
  candles: PyQuotexNormalizedCandle[],
  options?: { swingSpan?: number; equalToleranceRatio?: number }
): MarketStructureAnalysis {
  const span = Math.max(1, Math.min(options?.swingSpan ?? 2, 5));
  const empty: MarketStructureAnalysis = {
    trend: 'RANGING',
    trendLabel: 'INSUFFICIENT DATA',
    swings: [],
    recentSequence: [],
    lastHigh: null,
    lastLow: null,
    prevHigh: null,
    prevLow: null,
    lastBreak: 'NONE',
    lastBreakPrice: null,
    supportLevel: null,
    resistanceLevel: null,
    higherHighCount: 0,
    higherLowCount: 0,
    lowerHighCount: 0,
    lowerLowCount: 0,
    summary: 'Need more OHLC candles to detect reliable HH/HL/LH/LL market structure.',
  };

  if (candles.length < span * 2 + 5) {
    return empty;
  }

  // Average candle range gives a price-scale-independent tolerance for EQH/EQL
  const recentForRange = candles.slice(-30);
  const avgRange =
    recentForRange.reduce((acc, c) => acc + Math.max(0, c.high - c.low), 0) /
    Math.max(recentForRange.length, 1);
  const eqTol = Math.max(avgRange * (options?.equalToleranceRatio ?? 0.12), candles[candles.length - 1].close * 0.00002);

  const rawSwings: Array<{ index: number; time: number; price: number; kind: 'HIGH' | 'LOW' }> = [];

  for (let i = span; i < candles.length - span; i += 1) {
    const cur = candles[i];
    let isHigh = true;
    let isLow = true;

    for (let j = i - span; j <= i + span; j += 1) {
      if (j === i) continue;
      if (candles[j].high > cur.high || (j < i && candles[j].high === cur.high)) isHigh = false;
      if (candles[j].low < cur.low || (j < i && candles[j].low === cur.low)) isLow = false;
      if (!isHigh && !isLow) break;
    }

    if (isHigh) {
      const prev = rawSwings[rawSwings.length - 1];
      if (prev && prev.kind === 'HIGH') {
        if (cur.high > prev.price) {
          rawSwings[rawSwings.length - 1] = { index: i, time: cur.time, price: cur.high, kind: 'HIGH' };
        }
      } else {
        rawSwings.push({ index: i, time: cur.time, price: cur.high, kind: 'HIGH' });
      }
    } else if (isLow) {
      const prev = rawSwings[rawSwings.length - 1];
      if (prev && prev.kind === 'LOW') {
        if (cur.low < prev.price) {
          rawSwings[rawSwings.length - 1] = { index: i, time: cur.time, price: cur.low, kind: 'LOW' };
        }
      } else {
        rawSwings.push({ index: i, time: cur.time, price: cur.low, kind: 'LOW' });
      }
    }
  }

  let prevHighPrice: number | null = null;
  let prevLowPrice: number | null = null;
  const swings: SwingPoint[] = [];

  for (const s of rawSwings) {
    if (s.kind === 'HIGH') {
      let label: SwingLabel = 'HH';
      if (prevHighPrice === null) {
        label = 'HH';
      } else if (Math.abs(s.price - prevHighPrice) <= eqTol) {
        label = 'EQH';
      } else {
        label = s.price > prevHighPrice ? 'HH' : 'LH';
      }
      swings.push({ ...s, label });
      prevHighPrice = s.price;
    } else {
      let label: SwingLabel = 'HL';
      if (prevLowPrice === null) {
        label = 'HL';
      } else if (Math.abs(s.price - prevLowPrice) <= eqTol) {
        label = 'EQL';
      } else {
        label = s.price > prevLowPrice ? 'HL' : 'LL';
      }
      swings.push({ ...s, label });
      prevLowPrice = s.price;
    }
  }

  const highs = swings.filter((s) => s.kind === 'HIGH');
  const lows = swings.filter((s) => s.kind === 'LOW');
  const lastHigh = highs.length >= 1 ? highs[highs.length - 1] : null;
  const prevHigh = highs.length >= 2 ? highs[highs.length - 2] : null;
  const lastLow = lows.length >= 1 ? lows[lows.length - 1] : null;
  const prevLow = lows.length >= 2 ? lows[lows.length - 2] : null;

  // Count structural labels over the most recent 6 swings
  const windowSwings = swings.slice(-6);
  const higherHighCount = windowSwings.filter((s) => s.label === 'HH').length;
  const higherLowCount = windowSwings.filter((s) => s.label === 'HL').length;
  const lowerHighCount = windowSwings.filter((s) => s.label === 'LH').length;
  const lowerLowCount = windowSwings.filter((s) => s.label === 'LL').length;

  let trend: StructureTrend = 'RANGING';
  if (lastHigh && lastLow) {
    const recentBull = (lastHigh.label === 'HH' && lastLow.label === 'HL') || (higherHighCount + higherLowCount >= 4 && lowerLowCount === 0);
    const recentBear = (lastHigh.label === 'LH' && lastLow.label === 'LL') || (lowerHighCount + lowerLowCount >= 4 && higherHighCount === 0);
    if (recentBull && !recentBear) trend = 'BULLISH';
    else if (recentBear && !recentBull) trend = 'BEARISH';
  }

  // Detect live BOS / CHOCH from latest candle close against last confirmed swing
  const latestClose = candles[candles.length - 1].close;
  let lastBreak: StructureBreakType = 'NONE';
  let lastBreakPrice: number | null = null;

  if (lastHigh && latestClose > lastHigh.price) {
    lastBreak = trend === 'BEARISH' ? 'CHOCH_UP' : 'BOS_UP';
    lastBreakPrice = lastHigh.price;
    if (trend === 'RANGING') trend = 'BULLISH';
  } else if (lastLow && latestClose < lastLow.price) {
    lastBreak = trend === 'BULLISH' ? 'CHOCH_DOWN' : 'BOS_DOWN';
    lastBreakPrice = lastLow.price;
    if (trend === 'RANGING') trend = 'BEARISH';
  }

  // Nearest S/R from recent confirmed swings (fallback to last 20-bar extremes)
  const last20 = candles.slice(-20);
  const resistanceLevel = lastHigh ? lastHigh.price : Math.max(...last20.map((c) => c.high));
  const supportLevel = lastLow ? lastLow.price : Math.min(...last20.map((c) => c.low));

  const recentSequence = swings.slice(-6).map((s) => s.label);
  const seqText = recentSequence.join(' → ');

  let trendLabel = 'RANGING (Sideways)';
  if (trend === 'BULLISH') trendLabel = 'UPTREND (HH / HL)';
  else if (trend === 'BEARISH') trendLabel = 'DOWNTREND (LH / LL)';

  let summary = `Structure: ${trendLabel}.`;
  if (seqText) summary += ` Swings: ${seqText}.`;
  if (lastBreak === 'BOS_UP') summary += ` Bullish BOS above ${lastBreakPrice?.toFixed(5)}.`;
  else if (lastBreak === 'BOS_DOWN') summary += ` Bearish BOS below ${lastBreakPrice?.toFixed(5)}.`;
  else if (lastBreak === 'CHOCH_UP') summary += ` Bullish CHOCH reversal above ${lastBreakPrice?.toFixed(5)}.`;
  else if (lastBreak === 'CHOCH_DOWN') summary += ` Bearish CHOCH reversal below ${lastBreakPrice?.toFixed(5)}.`;

  return {
    trend,
    trendLabel,
    swings,
    recentSequence,
    lastHigh,
    lastLow,
    prevHigh,
    prevLow,
    lastBreak,
    lastBreakPrice,
    supportLevel,
    resistanceLevel,
    higherHighCount,
    higherLowCount,
    lowerHighCount,
    lowerLowCount,
    summary,
  };
}

/**
 * Evaluates a read-only live signal strictly gated by PyQuotex validation,
 * unmodified AI engine output, and HH/HL/LH/LL market structure confluence.
 */
export function evaluatePyQuotexSignal(input: {
  validation: PyQuotexValidationReport | null;
  analysis: EngineAnalysisSummary | null;
  structure: MarketStructureAnalysis;
  latestPrice: number | null;
  period: number;
  nowSec?: number;
  minConfidence?: number;
}): PyQuotexSignalDecision {
  const nowSec = input.nowSec ?? Math.floor(Date.now() / 1000);
  const period = input.period > 0 ? input.period : 60;
  const entryTimeSec = Math.floor(nowSec / period) * period + period;
  const expiryTimeSec = entryTimeSec + period;
  const minConf = input.minConfidence ?? 68;

  const baseWait = (blockedReason: string, warnings: string[] = []): PyQuotexSignalDecision => ({
    action: 'WAIT',
    direction: 'NEUTRAL',
    strength: 'WAIT',
    confidence: input.analysis?.confidenceScore ?? 0,
    structureAligned: false,
    entryTimeSec,
    expiryTimeSec,
    entryPrice: input.latestPrice,
    period,
    setupType: input.analysis?.setupType ?? 'NEUTRAL',
    reasons: [],
    warnings,
    blockedReason,
  });

  if (!input.validation || !input.validation.valid) {
    return baseWait(
      `Data validation blocked (${input.validation?.qualityStatus ?? 'DISCONNECTED'}).`,
      input.validation?.issues ?? ['Waiting for clean live PyQuotex candles.']
    );
  }

  if (input.validation.candleCount < 30) {
    return baseWait(
      `Insufficient OHLC candle history (${input.validation.candleCount} / 30+ needed).`,
      ['Merging historical + live candles before enabling signals.']
    );
  }

  if (!input.analysis) {
    return baseWait('Waiting for AI engine evaluation.');
  }

  const { analysis, structure } = input;
  const reasons: string[] = [];
  const warnings: string[] = [...analysis.contradictions.slice(0, 3)];

  if (analysis.bias === 'NEUTRAL') {
    return {
      action: 'WAIT',
      direction: 'NEUTRAL',
      strength: 'WAIT',
      confidence: analysis.confidenceScore,
      structureAligned: false,
      entryTimeSec,
      expiryTimeSec,
      entryPrice: input.latestPrice,
      period,
      setupType: analysis.setupType,
      reasons: structure.recentSequence.length ? [`Structure: ${structure.trendLabel} (${structure.recentSequence.join(' → ')})`] : [],
      warnings: [analysis.rejectionReason ?? 'No directional bias confirmed by AI engine yet.', ...warnings],
      blockedReason: null,
    };
  }

  const isUp = analysis.bias === 'UP';
  const structureAligned = isUp
    ? structure.trend === 'BULLISH' || structure.lastBreak === 'BOS_UP' || structure.lastBreak === 'CHOCH_UP'
    : structure.trend === 'BEARISH' || structure.lastBreak === 'BOS_DOWN' || structure.lastBreak === 'CHOCH_DOWN';

  const structureOpposes = isUp
    ? structure.trend === 'BEARISH' && structure.lastBreak !== 'CHOCH_UP' && structure.lastBreak !== 'BOS_UP'
    : structure.trend === 'BULLISH' && structure.lastBreak !== 'CHOCH_DOWN' && structure.lastBreak !== 'BOS_DOWN';

  if (structureAligned) {
    reasons.push(`Market Structure aligned: ${structure.trendLabel}`);
    if (structure.lastBreak !== 'NONE') {
      reasons.push(`Structure Break confirmed: ${structure.lastBreak.replace('_', ' ')}`);
    }
  } else if (structureOpposes) {
    warnings.unshift(`Counter-structure warning: AI ${analysis.bias} vs ${structure.trendLabel}`);
  }

  for (const s of analysis.confirmingStrategies.slice(0, 4)) {
    reasons.push(s);
  }

  // Adjust confidence modestly for structure confluence (transparent, capped 0..99)
  let adjustedConfidence = analysis.confidenceScore;
  if (structureAligned) adjustedConfidence = Math.min(99, adjustedConfidence + 5);
  else if (structureOpposes) adjustedConfidence = Math.max(10, adjustedConfidence - 12);

  // Strict gate: refuse opposing structure unless AI engine explicitly validated a strong reversal
  const strongReversalOverride =
    analysis.setupType === 'REVERSAL' && analysis.validForSignal && analysis.confidenceScore >= 80;

  if (structureOpposes && !strongReversalOverride) {
    return {
      action: 'WAIT',
      direction: 'NEUTRAL',
      strength: 'WAIT',
      confidence: adjustedConfidence,
      structureAligned: false,
      entryTimeSec,
      expiryTimeSec,
      entryPrice: input.latestPrice,
      period,
      setupType: analysis.setupType,
      reasons,
      warnings,
      blockedReason: `Blocked: AI ${analysis.bias} conflicts with ${structure.trendLabel}. Waiting for alignment or CHOCH.`,
    };
  }

  if (adjustedConfidence < minConf) {
    return {
      action: 'WAIT',
      direction: 'NEUTRAL',
      strength: 'WAIT',
      confidence: adjustedConfidence,
      structureAligned,
      entryTimeSec,
      expiryTimeSec,
      entryPrice: input.latestPrice,
      period,
      setupType: analysis.setupType,
      reasons,
      warnings,
      blockedReason: `Confidence ${adjustedConfidence}% is below minimum ${minConf}% threshold.`,
    };
  }

  const strength: PyQuotexSignalStrength =
    adjustedConfidence >= 78 && structureAligned ? 'STRONG' : 'MODERATE';

  return {
    action: isUp ? 'CALL' : 'PUT',
    direction: isUp ? 'UP' : 'DOWN',
    strength,
    confidence: adjustedConfidence,
    structureAligned,
    entryTimeSec,
    expiryTimeSec,
    entryPrice: input.latestPrice,
    period,
    setupType: analysis.setupType,
    reasons,
    warnings,
    blockedReason: null,
  };
}

/**
 * Resolves a pending signal's outcome once its expiry candle has closed.
 */
export function verifySignalOutcome(
  signal: PyQuotexSignalRecord,
  candles: PyQuotexNormalizedCandle[],
  nowSec: number
): PyQuotexSignalRecord {
  if (signal.outcome !== 'PENDING' || nowSec < signal.expiryTimeSec) {
    return signal;
  }

  const targetCandle = candles.find((c) => c.time === signal.entryTimeSec);
  if (!targetCandle) {
    return signal;
  }

  const entryRef = targetCandle.open || signal.entryPrice;
  const exitPrice = targetCandle.close;
  let outcome: PyQuotexSignalRecord['outcome'] = 'DRAW';
  if (exitPrice > entryRef) {
    outcome = signal.direction === 'UP' ? 'WIN' : 'LOSS';
  } else if (exitPrice < entryRef) {
    outcome = signal.direction === 'DOWN' ? 'WIN' : 'LOSS';
  }

  return {
    ...signal,
    entryPrice: entryRef,
    exitPrice,
    outcome,
    verifiedAtMs: nowSec * 1000,
  };
}
