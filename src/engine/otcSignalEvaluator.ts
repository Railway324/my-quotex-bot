/**
 * 27-Point Institutional OTC Market Analysis & Binary Options Signal Evaluation Engine
 *
 * Strict guarantees:
 * - Pure deterministic calculation from backend-validated OTC OHLC candles only (zero lookahead).
 * - Never fabricates missing indicators, volume, institutional orders, or win probabilities.
 * - Evaluates CALL and PUT evidence scores separately using exact 100-point heuristic weights
 *   without double-counting correlated indicators.
 * - Keeps `calibrated_win_probability: null` unless a validated OOS model probability is provided.
 * - Always returns `execution_allowed: false` (signal evaluation engine, never auto-executes trades).
 * - Writes `analysis_summary_bn` and `signal_reason_bn` in clear Bengali while keeping all JSON keys
 *   and categorical values in English.
 */

import type { PersistentAiKnowledgeState } from './aiKnowledgeEngine.ts';
import {
  computeExpectedValue,
  computePayoutBreakEven,
  evaluateOtcBlueprintSnapshot,
  type OtcBlueprintSnapshot,
} from './otcBlueprintEngine.ts';
import { analyzeMarketStructure, type MarketStructureAnalysis } from './pyquotexStructure.ts';
import type { Candle, TrendState } from './types.ts';

export type EvaluatorDecision = 'CALL' | 'PUT' | null;

export type EvaluatorMarketRegime =
  | 'STRONG_UPTREND'
  | 'WEAK_UPTREND'
  | 'STRONG_DOWNTREND'
  | 'WEAK_DOWNTREND'
  | 'RANGING'
  | 'CONSOLIDATION'
  | 'TRANSITION'
  | 'UNSTABLE';

export type EvaluatorVolatility = 'EXTREMELY_LOW' | 'LOW' | 'NORMAL' | 'HIGH' | 'EXTREME';

export type EvaluatorMarketQuality = 'CLEAN' | 'ACCEPTABLE' | 'NOISY' | 'UNSTABLE' | 'INVALID';

export type EvaluatorSignalQuality =
  | 'EXCELLENT_SETUP'
  | 'STRONG_SETUP'
  | 'MODERATE_SETUP'
  | 'WEAK_SETUP'
  | 'REJECT';

export type EvaluatorStrategy =
  | 'STRATEGY_A_TREND_CONTINUATION'
  | 'STRATEGY_B_TREND_PULLBACK'
  | 'STRATEGY_C_SR_REVERSAL'
  | 'STRATEGY_D_BREAKOUT_RETEST'
  | 'STRATEGY_E_FALSE_BREAKOUT_REVERSAL'
  | 'STRATEGY_F_RANGE_REJECTION'
  | 'STRATEGY_G_MOMENTUM_CONTINUATION'
  | 'STRATEGY_H_LIQUIDITY_SWEEP_REVERSAL'
  | 'STRATEGY_I_DIVERGENCE_REVERSAL'
  | 'STRATEGY_J_VOLATILITY_EXPANSION_BREAKOUT';

export interface OtcEvaluationZone {
  type: 'SUPPORT' | 'RESISTANCE' | 'SUPPLY' | 'DEMAND';
  pattern?: 'RBR' | 'DBD' | 'RBD' | 'DBR' | 'SWING_ZONE';
  low: number;
  high: number;
  center: number;
  touches: number;
  fresh: boolean;
  strength: 'HIGH' | 'MEDIUM' | 'LOW';
}

export interface OtcEvaluationIndicatorSummary {
  ema: {
    ema9: number | null;
    ema21: number | null;
    ema50: number | null;
    ema100: number | null;
    ema200: number | null;
    alignment: 'BULLISH' | 'BEARISH' | 'MIXED' | null;
  } | null;
  rsi: {
    rsi7: number | null;
    rsi14: number | null;
    state: 'OVERBOUGHT' | 'OVERSOLD' | 'BULLISH_ZONE' | 'BEARISH_ZONE' | 'NEUTRAL' | null;
  } | null;
  macd: {
    macd: number | null;
    signal: number | null;
    histogram: number | null;
    cross: 'BULLISH' | 'BEARISH' | 'NONE' | null;
  } | null;
  stochastic: {
    k: number | null;
    d: number | null;
    state: 'OVERBOUGHT' | 'OVERSOLD' | 'NEUTRAL' | null;
  } | null;
  bollinger_bands: {
    upper: number | null;
    middle: number | null;
    lower: number | null;
    width_pct: number | null;
    state: 'SQUEEZE' | 'EXPANSION' | 'NORMAL' | null;
  } | null;
  adx: {
    adx14: number | null;
    plus_di: number | null;
    minus_di: number | null;
    strength: 'STRONG' | 'MODERATE' | 'WEAK' | null;
  } | null;
  atr: {
    atr14: number | null;
    ratio_to_avg: number | null;
    cci20: number | null;
  } | null;
}

/** Exact JSON contract specified for the 27-point OTC Signal Evaluation Engine */
export interface OtcSignalEvaluationOutput {
  asset: string | null;
  market_type: 'OTC';
  market_valid: boolean;
  data_valid: boolean;
  signal: EvaluatorDecision;
  strategy: EvaluatorStrategy | null;
  timeframe: string | null;
  expiry_seconds: number | null;
  entry_time_utc: string | null;
  expiry_time_utc: string | null;
  signal_valid_until_utc: string | null;
  current_price: number | null;
  entry_price_min: number | null;
  entry_price_max: number | null;
  market_regime: EvaluatorMarketRegime | null;
  trend_m1: TrendState | null;
  trend_m5: TrendState | null;
  trend_m15: TrendState | null;
  trend_m30?: TrendState | null;
  trend_h1?: TrendState | null;
  trend_h4?: TrendState | null;
  market_structure: string | null;
  support_zones: OtcEvaluationZone[];
  resistance_zones: OtcEvaluationZone[];
  supply_zones: OtcEvaluationZone[];
  demand_zones: OtcEvaluationZone[];
  candlestick_patterns: string[];
  chart_patterns: string[];
  price_action: string | null;
  momentum: string | null;
  volatility: EvaluatorVolatility | null;
  market_quality: EvaluatorMarketQuality | null;
  breakout_status: string | null;
  divergence: string | null;
  liquidity_sweep_pattern: string | null;
  indicator_summary: OtcEvaluationIndicatorSummary;
  call_evidence_score: number | null;
  put_evidence_score: number | null;
  signal_quality: EvaluatorSignalQuality | null;
  calibrated_win_probability: number | null;
  historical_sample_size: number | null;
  historical_win_rate: number | null;
  payout_ratio: number | null;
  break_even_probability: number | null;
  expected_value: number | null;
  risk_level: 'LOW' | 'MEDIUM' | 'HIGH' | null;
  confirmations: string[];
  contradictions: string[];
  rejection_reasons: string[];
  invalidation_conditions: string[];
  analysis_summary_bn: string;
  signal_reason_bn: string;
  execution_allowed: false;
}

export interface EvaluateOtcSignalInput {
  asset: string | null;
  marketType: 'OTC' | 'REAL' | string;
  marketActive: boolean;
  candles: Candle[]; // Ascending chronological OHLC bars from backend
  higherTimeframeCandles?: {
    m5?: Candle[];
    m15?: Candle[];
    m30?: Candle[];
    h1?: Candle[];
    h4?: Candle[];
  };
  periodSec: number;
  expirySeconds?: number;
  serverNowMs?: number;
  dataLatencyMs?: number | null;
  maxLatencyMs?: number;
  payoutPct: number | null; // e.g., 85 for 85% payout
  aiKnowledge?: PersistentAiKnowledgeState | null;
  calibratedModelProbability?: number | null; // Only supplied by an OOS-validated probability model
  calibratedSampleSize?: number | null;
  minEvidenceScore?: number; // Default 85
  strictLiveMode?: boolean; // When true, stays silent (signal: null) if calibrated probability is null
  activeSignalExists?: boolean;
  duplicateSignalExists?: boolean;
  dailyLossLimitHit?: boolean;
  maxConsecutiveLossHit?: boolean;
  cooldownActive?: boolean;
  refundableTies?: boolean;
  evSafetyMargin?: number; // Default 0.02
}

const EPS = 1e-12;

function roundNum(val: number, digits = 6): number {
  const f = 10 ** digits;
  return Math.round(val * f) / f;
}

function formatTfLabel(periodSec: number): string {
  if (periodSec === 60) return 'M1';
  if (periodSec === 300) return 'M5';
  if (periodSec === 900) return 'M15';
  if (periodSec === 1800) return 'M30';
  if (periodSec === 3600) return 'H1';
  if (periodSec === 14400) return 'H4';
  if (periodSec < 60) return `S${periodSec}`;
  return `${Math.round(periodSec / 60)}M`;
}

function computeEmaSeries(values: number[], period: number): Array<number | null> {
  const out = new Array<number | null>(values.length).fill(null);
  if (values.length < period) return out;
  let sum = 0;
  for (let i = 0; i < period; i++) sum += values[i];
  let ema = sum / period;
  out[period - 1] = ema;
  const k = 2 / (period + 1);
  for (let i = period; i < values.length; i++) {
    ema = values[i] * k + ema * (1 - k);
    out[i] = ema;
  }
  return out;
}

function lastValid(arr: Array<number | null>): number | null {
  for (let i = arr.length - 1; i >= 0; i--) {
    if (arr[i] !== null && Number.isFinite(arr[i] as number)) return arr[i] as number;
  }
  return null;
}

function computeRsiSeries(closes: number[], period: number): Array<number | null> {
  const out = new Array<number | null>(closes.length).fill(null);
  if (closes.length <= period) return out;
  let gains = 0;
  let losses = 0;
  for (let i = 1; i <= period; i++) {
    const d = closes[i] - closes[i - 1];
    if (d >= 0) gains += d;
    else losses -= d;
  }
  let avgGain = gains / period;
  let avgLoss = losses / period;
  out[period] = avgLoss <= EPS ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  for (let i = period + 1; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    const g = d > 0 ? d : 0;
    const l = d < 0 ? -d : 0;
    avgGain = (avgGain * (period - 1) + g) / period;
    avgLoss = (avgLoss * (period - 1) + l) / period;
    out[i] = avgLoss <= EPS ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  }
  return out;
}

function computeMacd(closes: number[]): {
  macdSeries: Array<number | null>;
  signalSeries: Array<number | null>;
  histSeries: Array<number | null>;
} {
  const ema12 = computeEmaSeries(closes, 12);
  const ema26 = computeEmaSeries(closes, 26);
  const macdSeries = closes.map((_, i) =>
    ema12[i] !== null && ema26[i] !== null ? (ema12[i] as number) - (ema26[i] as number) : null
  );
  const validMacdVals: number[] = [];
  const validIndices: number[] = [];
  for (let i = 0; i < macdSeries.length; i++) {
    if (macdSeries[i] !== null) {
      validMacdVals.push(macdSeries[i] as number);
      validIndices.push(i);
    }
  }
  const signalCompact = computeEmaSeries(validMacdVals, 9);
  const signalSeries = new Array<number | null>(closes.length).fill(null);
  const histSeries = new Array<number | null>(closes.length).fill(null);
  for (let j = 0; j < validIndices.length; j++) {
    const idx = validIndices[j];
    if (signalCompact[j] !== null && macdSeries[idx] !== null) {
      signalSeries[idx] = signalCompact[j];
      histSeries[idx] = (macdSeries[idx] as number) - (signalCompact[j] as number);
    }
  }
  return { macdSeries, signalSeries, histSeries };
}

function computeStochastic(candles: Candle[], kPeriod = 14, dSmooth = 3): {
  k: number | null;
  d: number | null;
} {
  if (candles.length < kPeriod + dSmooth) return { k: null, d: null };
  const rawK: number[] = [];
  for (let i = kPeriod - 1; i < candles.length; i++) {
    const win = candles.slice(i - kPeriod + 1, i + 1);
    const hi = Math.max(...win.map((c) => c.high));
    const lo = Math.min(...win.map((c) => c.low));
    const span = hi - lo;
    rawK.push(span <= EPS ? 50 : ((candles[i].close - lo) / span) * 100);
  }
  const smoothK: number[] = [];
  for (let i = 2; i < rawK.length; i++) {
    smoothK.push((rawK[i] + rawK[i - 1] + rawK[i - 2]) / 3);
  }
  if (smoothK.length < dSmooth) return { k: null, d: null };
  const k = smoothK[smoothK.length - 1];
  const dSlice = smoothK.slice(-dSmooth);
  const d = dSlice.reduce((a, b) => a + b, 0) / dSmooth;
  return { k: roundNum(k, 2), d: roundNum(d, 2) };
}

function computeBollinger(closes: number[], period = 20, stdMult = 2): {
  upper: number | null;
  middle: number | null;
  lower: number | null;
  widthPct: number | null;
  state: 'SQUEEZE' | 'EXPANSION' | 'NORMAL' | null;
} {
  if (closes.length < period) {
    return { upper: null, middle: null, lower: null, widthPct: null, state: null };
  }
  const win = closes.slice(-period);
  const mid = win.reduce((a, b) => a + b, 0) / period;
  const variance = win.reduce((a, b) => a + (b - mid) ** 2, 0) / period;
  const std = Math.sqrt(variance);
  const upper = mid + stdMult * std;
  const lower = mid - stdMult * std;
  const widthPct = mid > EPS ? ((upper - lower) / mid) * 100 : 0;

  let state: 'SQUEEZE' | 'EXPANSION' | 'NORMAL' = 'NORMAL';
  if (closes.length >= period + 10) {
    const widths: number[] = [];
    for (let end = closes.length - 10; end <= closes.length; end++) {
      const w = closes.slice(end - period, end);
      const m = w.reduce((a, b) => a + b, 0) / period;
      const v = w.reduce((a, b) => a + (b - m) ** 2, 0) / period;
      widths.push(m > EPS ? ((2 * stdMult * Math.sqrt(v)) / m) * 100 : 0);
    }
    const avgW = widths.reduce((a, b) => a + b, 0) / Math.max(1, widths.length);
    if (widthPct < avgW * 0.72) state = 'SQUEEZE';
    else if (widthPct > avgW * 1.32) state = 'EXPANSION';
  }
  return {
    upper: roundNum(upper, 6),
    middle: roundNum(mid, 6),
    lower: roundNum(lower, 6),
    widthPct: roundNum(widthPct, 4),
    state,
  };
}

function computeAdx14(candles: Candle[]): {
  adx14: number | null;
  plusDi: number | null;
  minusDi: number | null;
  strength: 'STRONG' | 'MODERATE' | 'WEAK' | null;
} {
  const period = 14;
  if (candles.length < period * 2) {
    return { adx14: null, plusDi: null, minusDi: null, strength: null };
  }
  const trs: number[] = [];
  const pDm: number[] = [];
  const mDm: number[] = [];
  for (let i = 1; i < candles.length; i++) {
    const cur = candles[i];
    const prev = candles[i - 1];
    trs.push(Math.max(cur.high - cur.low, Math.abs(cur.high - prev.close), Math.abs(cur.low - prev.close)));
    const up = cur.high - prev.high;
    const dn = prev.low - cur.low;
    pDm.push(up > dn && up > 0 ? up : 0);
    mDm.push(dn > up && dn > 0 ? dn : 0);
  }
  let smTr = trs.slice(0, period).reduce((a, b) => a + b, 0);
  let smP = pDm.slice(0, period).reduce((a, b) => a + b, 0);
  let smM = mDm.slice(0, period).reduce((a, b) => a + b, 0);
  const dxList: number[] = [];
  let lastP = 0;
  let lastM = 0;
  for (let i = period; i < trs.length; i++) {
    smTr = smTr - smTr / period + trs[i];
    smP = smP - smP / period + pDm[i];
    smM = smM - smM / period + mDm[i];
    lastP = smTr > EPS ? (100 * smP) / smTr : 0;
    lastM = smTr > EPS ? (100 * smM) / smTr : 0;
    const sumDi = lastP + lastM;
    dxList.push(sumDi > EPS ? (100 * Math.abs(lastP - lastM)) / sumDi : 0);
  }
  if (dxList.length < period) {
    return { adx14: null, plusDi: null, minusDi: null, strength: null };
  }
  let adx = dxList.slice(0, period).reduce((a, b) => a + b, 0) / period;
  for (let i = period; i < dxList.length; i++) {
    adx = (adx * (period - 1) + dxList[i]) / period;
  }
  const strength = adx >= 28 ? 'STRONG' : adx >= 20 ? 'MODERATE' : 'WEAK';
  return {
    adx14: roundNum(adx, 2),
    plusDi: roundNum(lastP, 2),
    minusDi: roundNum(lastM, 2),
    strength,
  };
}

function computeCci20(candles: Candle[]): number | null {
  const period = 20;
  if (candles.length < period) return null;
  const win = candles.slice(-period);
  const tps = win.map((c) => (c.high + c.low + c.close) / 3);
  const mean = tps.reduce((a, b) => a + b, 0) / period;
  const md = tps.reduce((a, b) => a + Math.abs(b - mean), 0) / period;
  if (md <= EPS) return 0;
  return roundNum((tps[tps.length - 1] - mean) / (0.015 * md), 2);
}

function aggregateBars(candles: Candle[], groupSec: number): Candle[] {
  const map = new Map<number, Candle>();
  for (const c of candles) {
    const bucket = Math.floor(c.time / groupSec) * groupSec;
    const existing = map.get(bucket);
    if (!existing) {
      map.set(bucket, { ...c, time: bucket });
    } else {
      existing.high = Math.max(existing.high, c.high);
      existing.low = Math.min(existing.low, c.low);
      existing.close = c.close;
      existing.complete = c.complete;
    }
  }
  return [...map.values()].sort((a, b) => a.time - b.time);
}

function inferTrendFromBars(bars: Candle[]): TrendState | null {
  if (bars.length < 8) return null;
  const closes = bars.map((b) => b.close);
  const eFast = lastValid(computeEmaSeries(closes, 5));
  const eSlow = lastValid(computeEmaSeries(closes, Math.min(13, closes.length - 1)));
  if (eFast === null || eSlow === null) return null;
  const avgRange =
    bars.slice(-10).reduce((a, b) => a + Math.max(b.high - b.low, 0), 0) / Math.min(10, bars.length);
  const diff = eFast - eSlow;
  if (avgRange <= EPS) return 'RANGING';
  if (diff > avgRange * 0.22) return 'BULLISH';
  if (diff < -avgRange * 0.22) return 'BEARISH';
  return 'RANGING';
}

function detectSupplyDemandZones(candles: Candle[], atr: number): {
  supply: OtcEvaluationZone[];
  demand: OtcEvaluationZone[];
} {
  const supply: OtcEvaluationZone[] = [];
  const demand: OtcEvaluationZone[] = [];
  if (candles.length < 10 || atr <= EPS) return { supply, demand };
  const start = Math.max(2, candles.length - 45);
  for (let i = start; i < candles.length - 2; i++) {
    const pre = candles[i - 1];
    const base = candles[i];
    const dep = candles[i + 1];
    const baseRange = Math.max(base.high - base.low, EPS);
    const baseBody = Math.abs(base.close - base.open);
    const depBody = Math.abs(dep.close - dep.open);
    if (baseBody / baseRange > 0.48 || depBody < atr * 0.85) continue;

    const preBull = pre.close > pre.open;
    const depBull = dep.close > dep.open;
    const future = candles.slice(i + 2);
    const touches = future.filter((f) => f.low <= base.high && f.high >= base.low).length;
    const fresh = touches === 0;
    const pattern: 'RBR' | 'DBD' | 'RBD' | 'DBR' = preBull
      ? depBull
        ? 'RBR'
        : 'RBD'
      : depBull
      ? 'DBR'
      : 'DBD';

    const zone: OtcEvaluationZone = {
      type: depBull ? 'DEMAND' : 'SUPPLY',
      pattern,
      low: roundNum(base.low, 6),
      high: roundNum(base.high, 6),
      center: roundNum((base.low + base.high) / 2, 6),
      touches,
      fresh,
      strength: fresh && depBody >= atr * 1.25 ? 'HIGH' : touches <= 1 ? 'MEDIUM' : 'LOW',
    };
    if (depBull) demand.push(zone);
    else supply.push(zone);
  }
  return {
    supply: supply.slice(-3),
    demand: demand.slice(-3),
  };
}

function detectDivergence(
  candles: Candle[],
  rsiSeries: Array<number | null>,
  macdHist: Array<number | null>
): string | null {
  if (candles.length < 25) return null;
  const lows: Array<{ i: number; price: number }> = [];
  const highs: Array<{ i: number; price: number }> = [];
  // Strictly confirmed non-lookahead swing points (span 2, ending at length-3)
  for (let i = Math.max(2, candles.length - 40); i <= candles.length - 3; i++) {
    const l = candles[i].low;
    const h = candles[i].high;
    if (
      l < candles[i - 1].low &&
      l < candles[i - 2].low &&
      l <= candles[i + 1].low &&
      l <= candles[i + 2].low
    ) {
      lows.push({ i, price: l });
    }
    if (
      h > candles[i - 1].high &&
      h > candles[i - 2].high &&
      h >= candles[i + 1].high &&
      h >= candles[i + 2].high
    ) {
      highs.push({ i, price: h });
    }
  }
  if (lows.length >= 2) {
    const p1 = lows[lows.length - 2];
    const p2 = lows[lows.length - 1];
    const r1 = rsiSeries[p1.i];
    const r2 = rsiSeries[p2.i];
    const m1 = macdHist[p1.i];
    const m2 = macdHist[p2.i];
    if (p2.price < p1.price && r1 !== null && r2 !== null && r2 > r1 + 2.5) {
      return 'REGULAR_BULLISH_RSI_DIVERGENCE';
    }
    if (p2.price < p1.price && m1 !== null && m2 !== null && m2 > m1) {
      return 'REGULAR_BULLISH_MACD_DIVERGENCE';
    }
    if (p2.price > p1.price && r1 !== null && r2 !== null && r2 < r1 - 2.5) {
      return 'HIDDEN_BULLISH_RSI_DIVERGENCE';
    }
  }
  if (highs.length >= 2) {
    const p1 = highs[highs.length - 2];
    const p2 = highs[highs.length - 1];
    const r1 = rsiSeries[p1.i];
    const r2 = rsiSeries[p2.i];
    const m1 = macdHist[p1.i];
    const m2 = macdHist[p2.i];
    if (p2.price > p1.price && r1 !== null && r2 !== null && r2 < r1 - 2.5) {
      return 'REGULAR_BEARISH_RSI_DIVERGENCE';
    }
    if (p2.price > p1.price && m1 !== null && m2 !== null && m2 < m1) {
      return 'REGULAR_BEARISH_MACD_DIVERGENCE';
    }
    if (p2.price < p1.price && r1 !== null && r2 !== null && r2 > r1 + 2.5) {
      return 'HIDDEN_BEARISH_RSI_DIVERGENCE';
    }
  }
  return 'NONE';
}

function detectChartPatterns(candles: Candle[], atr: number): string[] {
  const hits: string[] = [];
  if (candles.length < 24 || atr <= EPS) return hits;
  const highs: Array<{ i: number; v: number }> = [];
  const lows: Array<{ i: number; v: number }> = [];
  for (let i = Math.max(2, candles.length - 36); i <= candles.length - 3; i++) {
    if (candles[i].high >= candles[i - 1].high && candles[i].high >= candles[i + 1].high && candles[i].high >= candles[i - 2].high && candles[i].high >= candles[i + 2].high) {
      highs.push({ i, v: candles[i].high });
    }
    if (candles[i].low <= candles[i - 1].low && candles[i].low <= candles[i + 1].low && candles[i].low <= candles[i - 2].low && candles[i].low <= candles[i + 2].low) {
      lows.push({ i, v: candles[i].low });
    }
  }
  if (highs.length >= 2) {
    const a = highs[highs.length - 2];
    const b = highs[highs.length - 1];
    if (b.i - a.i >= 4 && Math.abs(b.v - a.v) <= atr * 0.45) {
      hits.push('DOUBLE_TOP_DEVELOPING');
    }
  }
  if (lows.length >= 2) {
    const a = lows[lows.length - 2];
    const b = lows[lows.length - 1];
    if (b.i - a.i >= 4 && Math.abs(b.v - a.v) <= atr * 0.45) {
      hits.push('DOUBLE_BOTTOM_DEVELOPING');
    }
  }
  if (highs.length >= 2 && lows.length >= 2) {
    const hSlope = highs[highs.length - 1].v - highs[highs.length - 2].v;
    const lSlope = lows[lows.length - 1].v - lows[lows.length - 2].v;
    if (Math.abs(hSlope) <= atr * 0.4 && lSlope > atr * 0.35) hits.push('ASCENDING_TRIANGLE_DEVELOPING');
    else if (Math.abs(lSlope) <= atr * 0.4 && hSlope < -atr * 0.35) hits.push('DESCENDING_TRIANGLE_DEVELOPING');
    else if (hSlope < -atr * 0.25 && lSlope > atr * 0.25) hits.push('SYMMETRICAL_TRIANGLE_DEVELOPING');
    else if (hSlope > atr * 0.35 && lSlope > atr * 0.35) hits.push('ASCENDING_CHANNEL');
    else if (hSlope < -atr * 0.35 && lSlope < -atr * 0.35) hits.push('DESCENDING_CHANNEL');
    else if (Math.abs(hSlope) <= atr * 0.35 && Math.abs(lSlope) <= atr * 0.35) hits.push('RECTANGLE_RANGE');
  }
  return hits;
}

function emptyIndicatorSummary(): OtcEvaluationIndicatorSummary {
  return {
    ema: null,
    rsi: null,
    macd: null,
    stochastic: null,
    bollinger_bands: null,
    adx: null,
    atr: null,
  };
}

function makeNoTradeResult(
  base: Partial<OtcSignalEvaluationOutput>,
  rejectionReasons: string[],
  summaryBn: string,
  reasonBn: string
): OtcSignalEvaluationOutput {
  return {
    asset: base.asset ?? null,
    market_type: 'OTC',
    market_valid: base.market_valid ?? false,
    data_valid: base.data_valid ?? false,
    signal: null,
    strategy: null,
    timeframe: base.timeframe ?? null,
    expiry_seconds: base.expiry_seconds ?? null,
    entry_time_utc: null,
    expiry_time_utc: null,
    signal_valid_until_utc: null,
    current_price: base.current_price ?? null,
    entry_price_min: null,
    entry_price_max: null,
    market_regime: base.market_regime ?? null,
    trend_m1: base.trend_m1 ?? null,
    trend_m5: base.trend_m5 ?? null,
    trend_m15: base.trend_m15 ?? null,
    trend_m30: base.trend_m30 ?? null,
    trend_h1: base.trend_h1 ?? null,
    trend_h4: base.trend_h4 ?? null,
    market_structure: base.market_structure ?? null,
    support_zones: base.support_zones ?? [],
    resistance_zones: base.resistance_zones ?? [],
    supply_zones: base.supply_zones ?? [],
    demand_zones: base.demand_zones ?? [],
    candlestick_patterns: base.candlestick_patterns ?? [],
    chart_patterns: base.chart_patterns ?? [],
    price_action: base.price_action ?? null,
    momentum: base.momentum ?? null,
    volatility: base.volatility ?? null,
    market_quality: base.market_quality ?? 'INVALID',
    breakout_status: base.breakout_status ?? null,
    divergence: base.divergence ?? null,
    liquidity_sweep_pattern: base.liquidity_sweep_pattern ?? null,
    indicator_summary: base.indicator_summary ?? emptyIndicatorSummary(),
    call_evidence_score: base.call_evidence_score ?? null,
    put_evidence_score: base.put_evidence_score ?? null,
    signal_quality: 'REJECT',
    calibrated_win_probability: null,
    historical_sample_size: base.historical_sample_size ?? null,
    historical_win_rate: base.historical_win_rate ?? null,
    payout_ratio: base.payout_ratio ?? null,
    break_even_probability: base.break_even_probability ?? null,
    expected_value: base.expected_value ?? null,
    risk_level: 'HIGH',
    confirmations: base.confirmations ?? [],
    contradictions: base.contradictions ?? [],
    rejection_reasons: [...new Set(rejectionReasons)],
    invalidation_conditions: base.invalidation_conditions ?? [],
    analysis_summary_bn: summaryBn,
    signal_reason_bn: reasonBn,
    execution_allowed: false,
  };
}

function validateCandleSeries(candles: Candle[], periodSec: number, nowSec: number): {
  valid: boolean;
  reasons: string[];
} {
  const reasons: string[] = [];
  if (!Array.isArray(candles) || candles.length < 25) {
    reasons.push('INSUFFICIENT_HISTORICAL_CANDLES');
    return { valid: false, reasons };
  }
  const seen = new Set<number>();
  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    if (
      !Number.isFinite(c.time) ||
      !Number.isFinite(c.open) ||
      !Number.isFinite(c.high) ||
      !Number.isFinite(c.low) ||
      !Number.isFinite(c.close)
    ) {
      reasons.push('INVALID_OHLC_VALUE');
      break;
    }
    if (c.high < Math.max(c.open, c.close) - EPS || c.low > Math.min(c.open, c.close) + EPS || c.high < c.low) {
      reasons.push('OHLC_CONSISTENCY_VIOLATION');
      break;
    }
    if (seen.has(c.time)) {
      reasons.push('DUPLICATE_CANDLE_TIMESTAMP');
      break;
    }
    seen.add(c.time);
    if (i > 0) {
      const diff = c.time - candles[i - 1].time;
      if (diff <= 0) {
        reasons.push('NON_CHRONOLOGICAL_TIMESTAMPS');
        break;
      }
      if (diff > periodSec * 1.5 && i >= candles.length - 12) {
        reasons.push('MISSING_RECENT_CANDLE_GAP');
        break;
      }
    }
  }
  const lastTime = candles[candles.length - 1].time;
  if (nowSec - lastTime > Math.max(periodSec * 2.5, 180)) {
    reasons.push('STALE_MARKET_DATA');
  }
  if (lastTime > nowSec + 15) {
    reasons.push('FUTURE_TIMESTAMP_DETECTED');
  }
  return { valid: reasons.length === 0, reasons };
}

function classifyVolatility(bpVol: OtcBlueprintSnapshot['volatility']): EvaluatorVolatility {
  if (bpVol.state === 'EXTREME') return 'EXTREME';
  if (bpVol.state === 'HIGH') return 'HIGH';
  if (bpVol.state === 'LOW') return bpVol.volPercentile < 12 ? 'EXTREMELY_LOW' : 'LOW';
  return 'NORMAL';
}

function classifyMarketQuality(
  bp: OtcBlueprintSnapshot,
  vol: EvaluatorVolatility,
  flips10: number
): EvaluatorMarketQuality {
  if (bp.dataQualityStatus !== 'VALID') return 'INVALID';
  if (vol === 'EXTREME' || bp.volatility.spikeCooldownActive) return 'UNSTABLE';
  if (flips10 >= 8 || bp.conflictScore >= 0.45) return 'NOISY';
  if (bp.hardVetoes.length === 0 && vol === 'NORMAL' && flips10 <= 6) return 'CLEAN';
  return 'ACCEPTABLE';
}

function classifyMarketRegime(
  structure: MarketStructureAnalysis,
  adxStrength: 'STRONG' | 'MODERATE' | 'WEAK' | null,
  vol: EvaluatorVolatility,
  bbState: 'SQUEEZE' | 'EXPANSION' | 'NORMAL' | null
): EvaluatorMarketRegime {
  if (vol === 'EXTREME') return 'UNSTABLE';
  if (bbState === 'SQUEEZE') return 'CONSOLIDATION';
  if (structure.lastBreak && structure.lastBreak.startsWith('CHOCH')) return 'TRANSITION';
  if (structure.trend === 'BULLISH') return adxStrength === 'STRONG' ? 'STRONG_UPTREND' : 'WEAK_UPTREND';
  if (structure.trend === 'BEARISH') return adxStrength === 'STRONG' ? 'STRONG_DOWNTREND' : 'WEAK_DOWNTREND';
  return 'RANGING';
}

function selectStrategy(
  side: 'CALL' | 'PUT',
  regime: EvaluatorMarketRegime,
  bp: OtcBlueprintSnapshot,
  divergence: string | null
): EvaluatorStrategy | null {
  if (bp.smc.liquiditySweep === (side === 'CALL' ? 'BULL_SWEEP_LOW' : 'BEAR_SWEEP_HIGH')) {
    return 'STRATEGY_H_LIQUIDITY_SWEEP_REVERSAL';
  }
  if (
    divergence &&
    ((side === 'CALL' && divergence.includes('BULLISH')) ||
      (side === 'PUT' && divergence.includes('BEARISH')))
  ) {
    return 'STRATEGY_I_DIVERGENCE_REVERSAL';
  }
  if (regime === 'RANGING' || regime === 'CONSOLIDATION') {
    if (bp.sr.nearestSupport && side === 'CALL') return 'STRATEGY_F_RANGE_REJECTION';
    if (bp.sr.nearestResistance && side === 'PUT') return 'STRATEGY_F_RANGE_REJECTION';
    return null;
  }
  if (bp.volatility.squeeze && bp.smc.displacement !== 'NONE') {
    return 'STRATEGY_J_VOLATILITY_EXPANSION_BREAKOUT';
  }
  if (bp.traps.some((t) => t.code.includes('FAKEOUT'))) {
    return 'STRATEGY_E_FALSE_BREAKOUT_REVERSAL';
  }
  if (
    (side === 'CALL' && bp.sr.nearestSupport && bp.sr.supportDistanceAtr !== null && bp.sr.supportDistanceAtr <= 1.2) ||
    (side === 'PUT' && bp.sr.nearestResistance && bp.sr.resistanceDistanceAtr !== null && bp.sr.resistanceDistanceAtr <= 1.2)
  ) {
    return 'STRATEGY_C_SR_REVERSAL';
  }
  if (regime === 'STRONG_UPTREND' || regime === 'STRONG_DOWNTREND') {
    return 'STRATEGY_A_TREND_CONTINUATION';
  }
  if (regime === 'WEAK_UPTREND' || regime === 'WEAK_DOWNTREND') {
    return 'STRATEGY_B_TREND_PULLBACK';
  }
  return 'STRATEGY_G_MOMENTUM_CONTINUATION';
}

function classifySignalQuality(score: number): EvaluatorSignalQuality {
  if (score >= 90) return 'EXCELLENT_SETUP';
  if (score >= 85) return 'STRONG_SETUP';
  if (score >= 80) return 'MODERATE_SETUP';
  if (score >= 70) return 'WEAK_SETUP';
  return 'REJECT';
}

/**
 * Evaluates a validated OTC market snapshot against all 27 specification sections
 * and returns the exact strict JSON output schema.
 */
export function evaluateOtcSignalContract(input: EvaluateOtcSignalInput): OtcSignalEvaluationOutput {
  const nowMs = input.serverNowMs ?? Date.now();
  const nowSec = Math.floor(nowMs / 1000);
  const tfLabel = formatTfLabel(input.periodSec);
  const expirySec = input.expirySeconds ?? input.periodSec;
  const maxLatencyMs = input.maxLatencyMs ?? 4_500;
  const minEvidenceScore = input.minEvidenceScore ?? 85;
  const evMargin = input.evSafetyMargin ?? 0.02;

  const isOtc = String(input.marketType).toUpperCase() === 'OTC' && /_otc$/i.test(input.asset ?? '');
  const marketValid = Boolean(input.asset && isOtc && input.marketActive);
  const payoutValid = typeof input.payoutPct === 'number' && Number.isFinite(input.payoutPct) && input.payoutPct > 0;
  const payoutRatio = payoutValid ? roundNum((input.payoutPct as number) / 100, 4) : null;
  const breakEvenProb = payoutValid ? roundNum(computePayoutBreakEven(input.payoutPct as number) / 100, 4) : null;

  const preRejections: string[] = [];
  if (!input.asset) preRejections.push('MISSING_ASSET_SYMBOL');
  if (!isOtc) preRejections.push('NOT_VALIDATED_OTC_ASSET');
  if (!input.marketActive) preRejections.push('MARKET_INACTIVE');
  if (!payoutValid) preRejections.push('PAYOUT_UNAVAILABLE');
  if (typeof input.dataLatencyMs === 'number' && input.dataLatencyMs > maxLatencyMs) {
    preRejections.push('EXCESSIVE_DATA_LATENCY');
  }
  if (input.activeSignalExists) preRejections.push('ACTIVE_SIGNAL_RUNNING');
  if (input.duplicateSignalExists) preRejections.push('DUPLICATE_SIGNAL_EXISTS');
  if (input.dailyLossLimitHit) preRejections.push('DAILY_LOSS_LIMIT_REACHED');
  if (input.maxConsecutiveLossHit) preRejections.push('MAX_CONSECUTIVE_LOSS_LIMIT');
  if (input.cooldownActive) preRejections.push('ASSET_COOLDOWN_ACTIVE');

  const candleCheck = validateCandleSeries(input.candles, input.periodSec, nowSec);
  const dataValid = candleCheck.valid && !(typeof input.dataLatencyMs === 'number' && input.dataLatencyMs > maxLatencyMs);
  if (!candleCheck.valid) preRejections.push(...candleCheck.reasons);

  if (!dataValid || input.candles.length < 25) {
    const latestPrice =
      input.candles.length > 0 && Number.isFinite(input.candles[input.candles.length - 1].close)
        ? roundNum(input.candles[input.candles.length - 1].close, 6)
        : null;
    return makeNoTradeResult(
      {
        asset: input.asset,
        market_valid: marketValid,
        data_valid: false,
        timeframe: tfLabel,
        expiry_seconds: expirySec,
        current_price: latestPrice,
        payout_ratio: payoutRatio,
        break_even_probability: breakEvenProb,
      },
      preRejections.length > 0 ? preRejections : ['DATA_VALIDATION_FAILED'],
      'পর্যাপ্ত বা নির্ভরযোগ্য OTC ক্যান্ডেল ডেটা না থাকায় বিশ্লেষণ অপেক্ষমাণ আছে।',
      'ভুল বা অসম্পূর্ণ ডেটায় অটো স্ক্যান কোনো সিগন্যাল দেয় না।'
    );
  }

  // Strictly use closed candles for indicator & structure confirmation (no lookahead)
  const latestBar = input.candles[input.candles.length - 1];
  const lastIsClosed = nowSec >= latestBar.time + input.periodSec;
  const closedBars = lastIsClosed ? input.candles : input.candles.slice(0, -1);
  if (closedBars.length < 20) {
    return makeNoTradeResult(
      {
        asset: input.asset,
        market_valid: marketValid,
        data_valid: false,
        timeframe: tfLabel,
        expiry_seconds: expirySec,
        current_price: roundNum(latestBar.close, 6),
        payout_ratio: payoutRatio,
        break_even_probability: breakEvenProb,
      },
      [...preRejections, 'INSUFFICIENT_CLOSED_CANDLES'],
      'পর্যাপ্ত ক্লোজড ক্যান্ডেল না থাকায় সিগন্যাল বাতিল করা হয়েছে।',
      'অসমাপ্ত ক্যান্ডেল দিয়ে কখনো নিশ্চিত সিগন্যাল তৈরি করা হয় না।'
    );
  }

  const closes = closedBars.map((c) => c.close);
  const ema9 = lastValid(computeEmaSeries(closes, 9));
  const ema21 = lastValid(computeEmaSeries(closes, 21));
  const ema50 = lastValid(computeEmaSeries(closes, 50));
  const ema100 = lastValid(computeEmaSeries(closes, 100));
  const ema200 = lastValid(computeEmaSeries(closes, 200));
  const emaAlign: 'BULLISH' | 'BEARISH' | 'MIXED' | null =
    ema9 !== null && ema21 !== null
      ? ema9 > ema21 && (ema50 === null || ema21 >= ema50)
        ? 'BULLISH'
        : ema9 < ema21 && (ema50 === null || ema21 <= ema50)
        ? 'BEARISH'
        : 'MIXED'
      : null;

  const rsi7 = lastValid(computeRsiSeries(closes, 7));
  const rsi14Series = computeRsiSeries(closes, 14);
  const rsi14 = lastValid(rsi14Series);
  const rsiState =
    rsi14 === null
      ? null
      : rsi14 >= 70
      ? 'OVERBOUGHT'
      : rsi14 <= 30
      ? 'OVERSOLD'
      : rsi14 >= 55
      ? 'BULLISH_ZONE'
      : rsi14 <= 45
      ? 'BEARISH_ZONE'
      : 'NEUTRAL';

  const macdData = computeMacd(closes);
  const macdVal = lastValid(macdData.macdSeries);
  const macdSig = lastValid(macdData.signalSeries);
  const macdHist = lastValid(macdData.histSeries);
  const macdPrevHist =
    macdData.histSeries.length >= 2 ? macdData.histSeries[macdData.histSeries.length - 2] : null;
  const macdCross: 'BULLISH' | 'BEARISH' | 'NONE' | null =
    macdHist !== null && macdPrevHist !== null
      ? macdPrevHist <= 0 && macdHist > 0
        ? 'BULLISH'
        : macdPrevHist >= 0 && macdHist < 0
        ? 'BEARISH'
        : 'NONE'
      : null;

  const stoch = computeStochastic(closedBars, 14, 3);
  const stochState =
    stoch.k === null
      ? null
      : stoch.k >= 80
      ? 'OVERBOUGHT'
      : stoch.k <= 20
      ? 'OVERSOLD'
      : 'NEUTRAL';
  const bb = computeBollinger(closes, 20, 2);
  const adx = computeAdx14(closedBars);
  const cci20 = computeCci20(closedBars);

  // Multi-timeframe trends: prefer real upstream HTF candles (5m, 15m, 30m, 1h, 4h) when provided,
  // falling back strictly to deterministic aggregation of validated lower-timeframe candles.
  const pickHtf = (supplied: Candle[] | undefined, tfSec: number): Candle[] =>
    supplied && supplied.length >= 10 ? supplied : aggregateBars(closedBars, tfSec);
  const m1Trend = inferTrendFromBars(closedBars);
  const m5Bars = pickHtf(input.higherTimeframeCandles?.m5, 300);
  const m15Bars = pickHtf(input.higherTimeframeCandles?.m15, 900);
  const m30Bars = pickHtf(input.higherTimeframeCandles?.m30, 1800);
  const h1Bars = pickHtf(input.higherTimeframeCandles?.h1, 3600);
  const h4Bars = pickHtf(input.higherTimeframeCandles?.h4, 14400);
  const m5Trend = inferTrendFromBars(m5Bars);
  const m15Trend = inferTrendFromBars(m15Bars);
  const m30Trend = inferTrendFromBars(m30Bars);
  const h1Trend = inferTrendFromBars(h1Bars);
  const h4Trend = inferTrendFromBars(h4Bars);

  const structure = analyzeMarketStructure(
    closedBars.map((c) => ({
      time: c.time,
      candleStartTimestamp: c.time,
      open: c.open,
      high: c.high,
      low: c.low,
      close: c.close,
      volume: null,
      period: input.periodSec,
      latestPrice: c.close,
      complete: true,
      sourceTimestamp: c.time * 1000,
      receivedAtTimestamp: nowMs,
      source: 'pyquotex' as const,
      marketType: 'OTC' as const,
    })),
    { swingSpan: 2 }
  );
  const bp = evaluateOtcBlueprintSnapshot({
    candles: closedBars,
    periodSec: input.periodSec,
    cutoffSec: nowSec,
    payoutPct: payoutValid ? (input.payoutPct as number) : 80,
    proposedDirection: 'WAIT',
    structure,
    trends: {
      '1m': m1Trend ?? 'RANGING',
      '5m': m5Trend ?? 'RANGING',
      '15m': m15Trend ?? 'RANGING',
      '30m': m30Trend ?? 'RANGING',
      '1h': h1Trend ?? 'RANGING',
      '4h': h4Trend ?? 'RANGING',
    },
    rsiValue: rsi14 ?? undefined,
  });

  const atr = bp.volatility.atr14;
  const sdZones = detectSupplyDemandZones(closedBars, atr);
  const divergence = detectDivergence(closedBars, rsi14Series, macdData.histSeries);
  const chartPatterns = detectChartPatterns(closedBars, atr);

  const last10 = closedBars.slice(-10);
  let flips10 = 0;
  for (let i = 1; i < last10.length; i++) {
    const prevUp = last10[i - 1].close >= last10[i - 1].open;
    const curUp = last10[i].close >= last10[i].open;
    if (prevUp !== curUp) flips10++;
  }

  const volatility = classifyVolatility(bp.volatility);
  const marketQuality = classifyMarketQuality(bp, volatility, flips10);
  const marketRegime = classifyMarketRegime(structure, adx.strength, volatility, bb.state);

  const supportZones: OtcEvaluationZone[] = bp.sr.zones
    .filter((z) => z.kind === 'SUPPORT')
    .slice(0, 4)
    .map((z) => ({
      type: 'SUPPORT',
      pattern: 'SWING_ZONE',
      low: roundNum(z.low, 6),
      high: roundNum(z.high, 6),
      center: roundNum(z.center, 6),
      touches: z.touches,
      fresh: z.fresh,
      strength: z.touches >= 3 ? 'HIGH' : z.touches === 2 ? 'MEDIUM' : 'LOW',
    }));

  const resistanceZones: OtcEvaluationZone[] = bp.sr.zones
    .filter((z) => z.kind === 'RESISTANCE')
    .slice(0, 4)
    .map((z) => ({
      type: 'RESISTANCE',
      pattern: 'SWING_ZONE',
      low: roundNum(z.low, 6),
      high: roundNum(z.high, 6),
      center: roundNum(z.center, 6),
      touches: z.touches,
      fresh: z.fresh,
      strength: z.touches >= 3 ? 'HIGH' : z.touches === 2 ? 'MEDIUM' : 'LOW',
    }));

  const indicatorSummary: OtcEvaluationIndicatorSummary = {
    ema: {
      ema9: ema9 !== null ? roundNum(ema9, 6) : null,
      ema21: ema21 !== null ? roundNum(ema21, 6) : null,
      ema50: ema50 !== null ? roundNum(ema50, 6) : null,
      ema100: ema100 !== null ? roundNum(ema100, 6) : null,
      ema200: ema200 !== null ? roundNum(ema200, 6) : null,
      alignment: emaAlign,
    },
    rsi: {
      rsi7: rsi7 !== null ? roundNum(rsi7, 2) : null,
      rsi14: rsi14 !== null ? roundNum(rsi14, 2) : null,
      state: rsiState,
    },
    macd: {
      macd: macdVal !== null ? roundNum(macdVal, 6) : null,
      signal: macdSig !== null ? roundNum(macdSig, 6) : null,
      histogram: macdHist !== null ? roundNum(macdHist, 6) : null,
      cross: macdCross,
    },
    stochastic: {
      k: stoch.k,
      d: stoch.d,
      state: stochState,
    },
    bollinger_bands: {
      upper: bb.upper,
      middle: bb.middle,
      lower: bb.lower,
      width_pct: bb.widthPct,
      state: bb.state,
    },
    adx: {
      adx14: adx.adx14,
      plus_di: adx.plusDi,
      minus_di: adx.minusDi,
      strength: adx.strength,
    },
    atr: {
      atr14: atr > 0 ? roundNum(atr, 6) : null,
      ratio_to_avg: roundNum(bp.volatility.relRange, 2),
      cci20,
    },
  };

  // Price action summary on last closed candle
  const lastClosed = closedBars[closedBars.length - 1];
  const prevClosed = closedBars[closedBars.length - 2];
  const lastRange = Math.max(lastClosed.high - lastClosed.low, EPS);
  const lastBody = Math.abs(lastClosed.close - lastClosed.open);
  const lastBodyRatio = lastBody / lastRange;
  const lastUpperWickRatio = Math.max(0, lastClosed.high - Math.max(lastClosed.open, lastClosed.close)) / lastRange;
  const lastLowerWickRatio = Math.max(0, Math.min(lastClosed.open, lastClosed.close) - lastClosed.low) / lastRange;
  const isBullBar = lastClosed.close > lastClosed.open;
  const isBearBar = lastClosed.close < lastClosed.open;

  const priceActionTag =
    lastBodyRatio >= 0.62
      ? isBullBar
        ? 'BULLISH_EXPANSION'
        : 'BEARISH_EXPANSION'
      : lastLowerWickRatio >= 0.45
      ? 'LOWER_WICK_REJECTION'
      : lastUpperWickRatio >= 0.45
      ? 'UPPER_WICK_REJECTION'
      : lastBodyRatio <= 0.16
      ? 'INDECISION_DOJI'
      : 'BALANCED_BAR';

  const momentumTag =
    macdHist !== null && macdHist > 0 && rsi14 !== null && rsi14 >= 54
      ? 'BULLISH_MOMENTUM'
      : macdHist !== null && macdHist < 0 && rsi14 !== null && rsi14 <= 46
      ? 'BEARISH_MOMENTUM'
      : 'NEUTRAL_MOMENTUM';

  // Section 20: Exact 100-Point Heuristic Evidence Scoring (evaluated separately for CALL & PUT, zero double-counting)
  const scoreSide = (side: 'CALL' | 'PUT'): { total: number; notes: string[] } => {
    const bull = side === 'CALL';
    const notes: string[] = [];
    let total = 0;

    // 1. Market structure (15)
    if (structure.trend === (bull ? 'BULLISH' : 'BEARISH')) {
      total += 11;
      notes.push(`Structure aligned (${structure.trend})`);
    } else if (structure.trend === 'RANGING') {
      total += 4;
    }
    if (
      structure.lastBreak === (bull ? 'BOS_UP' : 'BOS_DOWN') ||
      structure.lastBreak === (bull ? 'CHOCH_UP' : 'CHOCH_DOWN')
    ) {
      total += 4;
      notes.push(`Confirmed ${structure.lastBreak}`);
    }

    // 2. Multi-timeframe alignment across 1m, 5m, 15m, 30m, 1h, 4h (15 pts max)
    const targetTrend: TrendState = bull ? 'BULLISH' : 'BEARISH';
    const alignedHtfLabels: string[] = [];
    if (m1Trend === targetTrend) total += 3;
    if (m5Trend === targetTrend) {
      total += 4;
      alignedHtfLabels.push('M5');
    }
    if (m15Trend === targetTrend) {
      total += 3;
      alignedHtfLabels.push('M15');
    }
    if (m30Trend === targetTrend) {
      total += 2;
      alignedHtfLabels.push('M30');
    }
    if (h1Trend === targetTrend) {
      total += 2;
      alignedHtfLabels.push('H1');
    }
    if (h4Trend === targetTrend) {
      total += 1;
      alignedHtfLabels.push('H4');
    }
    if (alignedHtfLabels.length > 0) {
      notes.push(`MTF aligned (${alignedHtfLabels.join('+')} ${targetTrend})`);
    }

    // 3. Support and resistance (15)
    const obstructed = bull ? bp.sr.obstructionForCall : bp.sr.obstructionForPut;
    if (!obstructed && !bp.sr.inMidrange) {
      total += 10;
      const dist = bull ? bp.sr.supportDistanceAtr : bp.sr.resistanceDistanceAtr;
      if (dist !== null && dist <= 1.2) {
        total += 5;
        notes.push(`Clean ${bull ? 'support' : 'resistance'} zone anchor`);
      } else {
        total += 2;
      }
    } else if (!obstructed && bp.sr.inMidrange) {
      total += 4;
    }

    // 4. Price action (15)
    if (bull && isBullBar && lastBodyRatio >= 0.42 && lastUpperWickRatio < 0.25) {
      total += 11;
      notes.push('Solid bullish closed candle');
    } else if (!bull && isBearBar && lastBodyRatio >= 0.42 && lastLowerWickRatio < 0.25) {
      total += 11;
      notes.push('Solid bearish closed candle');
    } else if (
      (bull && lastLowerWickRatio >= 0.35 && isBullBar) ||
      (!bull && lastUpperWickRatio >= 0.35 && isBearBar)
    ) {
      total += 9;
      notes.push(`Wick rejection favoring ${side}`);
    }
    if (
      (bull && lastClosed.close > prevClosed.close) ||
      (!bull && lastClosed.close < prevClosed.close)
    ) {
      total += 4;
    }

    // 5. Momentum (10)
    if (bull && momentumTag === 'BULLISH_MOMENTUM') {
      total += 10;
      notes.push('Momentum aligned bullish');
    } else if (!bull && momentumTag === 'BEARISH_MOMENTUM') {
      total += 10;
      notes.push('Momentum aligned bearish');
    } else if (
      (bull && macdHist !== null && macdHist > 0) ||
      (!bull && macdHist !== null && macdHist < 0)
    ) {
      total += 5;
    }

    // 6. Grouped Technical Indicator Agreement (10) — correlated oscillators grouped, never double-counted
    if (emaAlign === (bull ? 'BULLISH' : 'BEARISH')) {
      total += 5;
      notes.push(`EMA alignment (${emaAlign})`);
    }
    const oscBull = (rsi14 !== null && rsi14 > 50 && rsi14 < 74) || (stoch.k !== null && stoch.k > (stoch.d ?? 50) && stoch.k < 82);
    const oscBear = (rsi14 !== null && rsi14 < 50 && rsi14 > 26) || (stoch.k !== null && stoch.k < (stoch.d ?? 50) && stoch.k > 18);
    if ((bull && oscBull) || (!bull && oscBear)) {
      total += 5;
    }

    // 7. Volatility quality (5)
    if (volatility === 'NORMAL') total += 5;
    else if (volatility === 'LOW') total += 3;

    // 8. Breakout / reversal confirmation (5)
    if (bp.smc.displacement === (bull ? 'BULLISH' : 'BEARISH')) {
      total += 5;
      notes.push(`Displacement ${bp.smc.displacement}`);
    } else if (bp.smc.liquiditySweep === (bull ? 'BULL_SWEEP_LOW' : 'BEAR_SWEEP_HIGH')) {
      total += 5;
      notes.push(`Sweep recovery (${bp.smc.liquiditySweep})`);
    } else if (
      bp.patterns.some((p) => p.stage === 'CONFIRMED' && p.bias === (bull ? 'BULLISH' : 'BEARISH'))
    ) {
      total += 4;
    }

    // 9. Entry timing (5)
    if (lastIsClosed && !bp.overextended) total += 5;
    else if (!bp.overextended) total += 3;

    // 10. Historical setup support (5) — only from real AI Knowledge sample
    const symProf = input.asset ? input.aiKnowledge?.symbolProfiles[input.asset] : undefined;
    if (symProf && symProf.wins + symProf.losses >= 5) {
      if (symProf.winRate >= 65) {
        total += 5;
        notes.push(`Historical pair edge (${symProf.winRate}%)`);
      } else if (symProf.winRate >= 55) {
        total += 3;
      }
    }

    return { total: Math.min(100, total), notes };
  };

  const callScore = scoreSide('CALL');
  const putScore = scoreSide('PUT');
  const winningSide: 'CALL' | 'PUT' = callScore.total >= putScore.total ? 'CALL' : 'PUT';
  const bestScore = Math.max(callScore.total, putScore.total);
  const scoreDiff = Math.abs(callScore.total - putScore.total);
  const signalQuality = classifySignalQuality(bestScore);

  // Statistical probability & EV honesty (Sections 21 & 22)
  const symProf = input.asset ? input.aiKnowledge?.symbolProfiles[input.asset] : undefined;
  const historicalSampleSize = symProf ? symProf.wins + symProf.losses : input.aiKnowledge?.totalVerified ?? null;
  const historicalWinRate =
    symProf && symProf.wins + symProf.losses > 0
      ? roundNum(symProf.winRate / 100, 4)
      : input.aiKnowledge && input.aiKnowledge.totalVerified > 0
      ? roundNum(input.aiKnowledge.winRate / 100, 4)
      : null;

  const hasValidCalibratedProb =
    typeof input.calibratedModelProbability === 'number' &&
    Number.isFinite(input.calibratedModelProbability) &&
    input.calibratedModelProbability > 0 &&
    input.calibratedModelProbability < 1 &&
    (input.calibratedSampleSize ?? 0) >= 100;

  const calibratedWinProb = hasValidCalibratedProb
    ? roundNum(input.calibratedModelProbability as number, 4)
    : null;

  let expectedValue: number | null = null;
  if (calibratedWinProb !== null && payoutRatio !== null && input.payoutPct !== null) {
    if (input.refundableTies) {
      const tieProb = 0.01;
      const lossProb = Math.max(0, 1 - calibratedWinProb - tieProb);
      expectedValue = roundNum(calibratedWinProb * payoutRatio - lossProb, 4);
    } else {
      expectedValue = computeExpectedValue(calibratedWinProb, input.payoutPct);
    }
  }

  // Contradictions & rejection audit
  const contradictions: string[] = [];
  const rejections: string[] = [...preRejections];
  const confirmations = (winningSide === 'CALL' ? callScore.notes : putScore.notes).slice(0, 8);

  if (m5Trend && m15Trend && m5Trend !== 'RANGING' && m15Trend !== 'RANGING' && m5Trend !== m15Trend) {
    contradictions.push(`M5 (${m5Trend}) contradicts M15 (${m15Trend})`);
  }
  const winMacroOpp: string[] = [];
  const winOppTrend: TrendState = winningSide === 'CALL' ? 'BEARISH' : 'BULLISH';
  if (m30Trend === winOppTrend) winMacroOpp.push('M30');
  if (h1Trend === winOppTrend) winMacroOpp.push('H1');
  if (h4Trend === winOppTrend) winMacroOpp.push('H4');
  if (winMacroOpp.length >= 2) {
    contradictions.push(`${winMacroOpp.join('/')} macro trend opposes ${winningSide}`);
  }
  if (winningSide === 'CALL' && bp.sr.obstructionForCall) {
    contradictions.push('Strong resistance directly overhead blocks CALL');
    rejections.push('RESISTANCE_OBSTRUCTION_FOR_CALL');
  }
  if (winningSide === 'PUT' && bp.sr.obstructionForPut) {
    contradictions.push('Strong support directly below blocks PUT');
    rejections.push('SUPPORT_OBSTRUCTION_FOR_PUT');
  }
  if (bp.overextended) {
    contradictions.push('Price overextended from EMA20 mean');
    rejections.push('PRICE_OVEREXTENDED');
  }
  if (volatility === 'EXTREME' || marketQuality === 'UNSTABLE' || marketQuality === 'NOISY') {
    rejections.push(`MARKET_QUALITY_${marketQuality}`);
  }
  if (bp.hardVetoes.length > 0) {
    rejections.push(...bp.hardVetoes.map((v) => `TRAP_VETO_${v}`));
  }
  if (scoreDiff < 10) {
    contradictions.push(`CALL (${callScore.total}) and PUT (${putScore.total}) evidence too close`);
    rejections.push('DIRECTIONAL_EDGE_TOO_NARROW');
  }
  if (bestScore < minEvidenceScore) {
    rejections.push(`EVIDENCE_SCORE_BELOW_${minEvidenceScore}`);
  }
  if (input.strictLiveMode && calibratedWinProb === null) {
    rejections.push('CALIBRATED_PROBABILITY_UNAVAILABLE');
  }
  if (expectedValue !== null && expectedValue < evMargin) {
    rejections.push('EXPECTED_VALUE_INSUFFICIENT');
  }

  const finalDecision: EvaluatorDecision =
    marketValid && dataValid && rejections.length === 0 ? winningSide : null;

  const selectedStrategy =
    finalDecision === null
      ? null
      : selectStrategy(finalDecision, marketRegime, bp, divergence);

  const nextEntrySec = Math.floor(nowSec / input.periodSec) * input.periodSec + input.periodSec;
  const expiryTimeSec = nextEntrySec + expirySec;
  const priceBand = atr > 0 ? atr * 0.2 : Math.max(latestBar.close * 0.0001, 1e-6);

  const invalidationConditions = [
    finalDecision === 'CALL'
      ? `Close below nearest support or strong bearish rejection wick`
      : finalDecision === 'PUT'
      ? `Close above nearest resistance or strong bullish rejection wick`
      : 'Await clean market structure & confirmed closed-candle setup',
    `Price moves beyond entry zone ±${roundNum(priceBand, 6)} before execution`,
    'Sudden spike candle or extreme volatility surge',
  ];

  const riskLevel: 'LOW' | 'MEDIUM' | 'HIGH' =
    finalDecision === null
      ? 'HIGH'
      : bestScore >= 90 && marketQuality === 'CLEAN'
      ? 'LOW'
      : 'MEDIUM';

  const summaryBn =
    finalDecision === null
      ? `${input.asset ?? 'মার্কেট'} (${tfLabel}): মার্কেট অবস্থা ${marketRegime} / ${marketQuality}, ভলাটিলিটি ${volatility}। CALL স্কোর ${callScore.total}/100 এবং PUT স্কোর ${putScore.total}/100 — উপযুক্ত সেটআপের জন্য অটো স্ক্যান চলছে।`
      : `${input.asset} (${tfLabel}): ${marketRegime} মার্কেটে ${finalDecision} সেটআপ শনাক্ত হয়েছে (${bestScore}/100 স্কোর, ${signalQuality})। M1=${m1Trend ?? 'N/A'}, M5=${m5Trend ?? 'N/A'}, M15=${m15Trend ?? 'N/A'}, M30=${m30Trend ?? 'N/A'}, H1=${h1Trend ?? 'N/A'}, H4=${h4Trend ?? 'N/A'}।`;

  const reasonBn =
    finalDecision === null
      ? rejections.includes('CALIBRATED_PROBABILITY_UNAVAILABLE')
        ? 'ভ্যালিডেটেড ক্যালিব্রেটেড উইন প্রোবাবিলিটি না থাকায় স্ট্রিক্ট মোডে সিগন্যাল স্থগিত রয়েছে।'
        : rejections.includes('RESISTANCE_OBSTRUCTION_FOR_CALL') || rejections.includes('SUPPORT_OBSTRUCTION_FOR_PUT')
        ? 'সাপোর্ট বা রেজিস্ট্যান্স লেভেল সরাসরি সামনে থাকায় ব্রেকআউট নিশ্চিত না হওয়া পর্যন্ত অপেক্ষা করা হচ্ছে।'
        : `নিরাপত্তা ফিল্টার সক্রিয় (${rejections.slice(0, 3).join(', ')}) — ভালো সেটআপ না পাওয়া পর্যন্ত অটো স্ক্যান চলছে।`
      : `${confirmations.slice(0, 3).join(' · ') || 'মাল্টি-টাইমফ্রেম ও প্রাইস অ্যাকশন সামঞ্জস্যপূর্ণ'}। (কোনো মার্টিঙ্গেল সুপারিশ করা হয় না।)`;

  return {
    asset: input.asset,
    market_type: 'OTC',
    market_valid: marketValid,
    data_valid: dataValid,
    signal: finalDecision,
    strategy: selectedStrategy,
    timeframe: tfLabel,
    expiry_seconds: expirySec,
    entry_time_utc: finalDecision === null ? null : new Date(nextEntrySec * 1000).toISOString(),
    expiry_time_utc: finalDecision === null ? null : new Date(expiryTimeSec * 1000).toISOString(),
    signal_valid_until_utc:
      finalDecision === null ? null : new Date((nextEntrySec - 1) * 1000).toISOString(),
    current_price: roundNum(latestBar.close, 6),
    entry_price_min: finalDecision === null ? null : roundNum(latestBar.close - priceBand, 6),
    entry_price_max: finalDecision === null ? null : roundNum(latestBar.close + priceBand, 6),
    market_regime: marketRegime,
    trend_m1: m1Trend,
    trend_m5: m5Trend,
    trend_m15: m15Trend,
    trend_m30: m30Trend,
    trend_h1: h1Trend,
    trend_h4: h4Trend,
    market_structure: `${structure.trend}${structure.lastBreak && structure.lastBreak !== 'NONE' ? ` · ${structure.lastBreak}` : ''}`,
    support_zones: supportZones,
    resistance_zones: resistanceZones,
    supply_zones: sdZones.supply,
    demand_zones: sdZones.demand,
    candlestick_patterns: bp.patterns.map((p) => `${p.name} (${p.bias})`).slice(0, 6),
    chart_patterns: chartPatterns,
    price_action: priceActionTag,
    momentum: momentumTag,
    volatility,
    market_quality: marketQuality,
    breakout_status:
      bp.smc.displacement !== 'NONE'
        ? `DISPLACEMENT_${bp.smc.displacement}`
        : bp.sr.inMidrange
        ? 'INSIDE_RANGE'
        : 'AT_KEY_ZONE',
    divergence,
    liquidity_sweep_pattern: bp.smc.liquiditySweep !== 'NONE' ? bp.smc.liquiditySweep : 'NONE',
    indicator_summary: indicatorSummary,
    call_evidence_score: callScore.total,
    put_evidence_score: putScore.total,
    signal_quality: signalQuality,
    calibrated_win_probability: calibratedWinProb,
    historical_sample_size: historicalSampleSize,
    historical_win_rate: historicalWinRate,
    payout_ratio: payoutRatio,
    break_even_probability: breakEvenProb,
    expected_value: expectedValue,
    risk_level: riskLevel,
    confirmations,
    contradictions,
    rejection_reasons: [...new Set(rejections)],
    invalidation_conditions: invalidationConditions,
    analysis_summary_bn: summaryBn,
    signal_reason_bn: reasonBn,
    execution_allowed: false,
  };
}
