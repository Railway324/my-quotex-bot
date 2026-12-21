/**
 * Quotex AI OTC Market — Blueprint Analysis Engine (No-Lookahead, Evidence-Deduplicated)
 *
 * Implements the remaining quantitative blueprint layers cleanly as pure deterministic functions:
 * - Strict Completed vs Partial candle separation
 * - Confirmation-delayed swing structure (no lookahead)
 * - ATR-normalized merged S/R zones + opposite-zone obstruction guard (< 0.7 * ATR)
 * - Volatility state (ATR14, percentile, squeeze, spike cooldown)
 * - Observable SMC/Liquidity price patterns (EQH/EQL, displacement, FVG, premium/discount, sweep)
 * - Full candlestick pattern recognition matrix (strict ratios, zone vs midrange)
 * - Deterministic trap & false-signal veto engine (10+ trap types, late-move/overextension)
 * - 5-group deduplicated evidence voting & conflict resolution (no indicator double-counting)
 * - Wilson 95% CI, payout break-even probability (1 / (1 + r)), and honest calibratedProbability: null
 *
 * Guarantees:
 * - Zero fabricated volume, zero institutional order-flow claims, zero future-data lookahead.
 * - Initial thresholds are explicit tunable parameters, never hardcoded "guaranteed win" rules.
 */

import type { MarketStructureAnalysis, SwingPoint } from './pyquotexStructure.ts';
import type { Candle, Timeframe, TrendState } from './types.ts';

export type BlueprintDirection = 'CALL' | 'PUT' | 'NO_TRADE';
export type BlueprintVolState = 'LOW' | 'NORMAL' | 'HIGH' | 'EXTREME';
export type BlueprintVerificationTier =
  | 'UNVERIFIED'
  | 'RESEARCH_CANDIDATE'
  | 'LOW_RELIABILITY'
  | 'CONDITIONALLY_VERIFIED'
  | 'VERIFIED';

export interface BlueprintConfig {
  maxDataAgeMs: number;
  minWarmupBars: number;
  srZoneWidthAtr: number;
  srObstructionAtr: number;
  overextensionAtr: number;
  extremeVolPercentile: number;
  spikeRelRange: number;
  conflictVetoThreshold: number;
  swingSpan: number;
}

export const DEFAULT_BLUEPRINT_CONFIG: BlueprintConfig = {
  maxDataAgeMs: 4_500,
  minWarmupBars: 20,
  srZoneWidthAtr: 0.25,
  srObstructionAtr: 0.7,
  overextensionAtr: 2.2,
  extremeVolPercentile: 92,
  spikeRelRange: 3.0,
  conflictVetoThreshold: 0.45,
  swingSpan: 2,
};

export interface BlueprintPartialCandle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  elapsedSec: number;
  bodyRatio: number;
  upperWickRatio: number;
  lowerWickRatio: number;
  clv: number;
  partialRange: number;
}

export interface BlueprintVolatilityReport {
  state: BlueprintVolState;
  atr14: number;
  atrPct: number;
  relRange: number;
  volPercentile: number;
  squeeze: boolean;
  spikeDetected: boolean;
  spikeCooldownActive: boolean;
}

export interface BlueprintSrZone {
  kind: 'SUPPORT' | 'RESISTANCE';
  center: number;
  low: number;
  high: number;
  touches: number;
  createdAtSec: number;
  ageBars: number;
  fresh: boolean;
  roleReversed: boolean;
}

export interface BlueprintSrReport {
  zones: BlueprintSrZone[];
  nearestSupport: BlueprintSrZone | null;
  nearestResistance: BlueprintSrZone | null;
  supportDistanceAtr: number | null;
  resistanceDistanceAtr: number | null;
  inMidrange: boolean;
  obstructionForCall: boolean;
  obstructionForPut: boolean;
}

export interface BlueprintSmcReport {
  eqhLevel: number | null;
  eqlLevel: number | null;
  displacement: 'BULLISH' | 'BEARISH' | 'NONE';
  fvg: 'BULLISH' | 'BEARISH' | 'NONE';
  premiumDiscount: 'PREMIUM' | 'DISCOUNT' | 'EQUILIBRIUM';
  liquiditySweep: 'BULL_SWEEP_LOW' | 'BEAR_SWEEP_HIGH' | 'NONE';
  summary: string;
}

export interface BlueprintPatternHit {
  name: string;
  bias: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  stage: 'CONFIRMED' | 'EARLY' | 'VETO_FILTER';
  zoneAnchored: boolean;
  note: string;
}

export interface BlueprintTrapHit {
  code: string;
  severity: 'HARD' | 'SOFT';
  description: string;
}

export interface BlueprintEvidenceGroup {
  group:
    | 'STRUCTURE_TREND'
    | 'LOCATION_ZONE'
    | 'PRICE_ACTION_CANDLE'
    | 'MOMENTUM_VOL'
    | 'MTF_CONTEXT';
  score: number; // -1 (bearish) .. +1 (bullish)
  available: boolean;
  note: string;
}

export interface PayoutMetrics {
  payoutPct: number;
  breakEvenWinRatePct: number;
  expectedValuePerUnit: number | null;
}

export interface OtcBlueprintSnapshot {
  direction: BlueprintDirection;
  heuristicScore: number; // 0..100 rule alignment score, NOT a calibrated probability
  calibratedProbability: null; // Always null until OOS calibration model is fitted
  calibrationStatus: 'NOT_CALIBRATED';
  dataQualityStatus: 'VALID' | 'INSUFFICIENT' | 'INVALID';
  timingStatus: 'VALID' | 'NO_TRADE';
  partialCandleUsed: boolean;
  htfContextStatus: 'CONFIRMED' | 'PROVISIONAL' | 'MISSING';
  cutoffSec: number;
  completedBarCount: number;
  partialCandle: BlueprintPartialCandle | null;
  volatility: BlueprintVolatilityReport;
  sr: BlueprintSrReport;
  smc: BlueprintSmcReport;
  patterns: BlueprintPatternHit[];
  traps: BlueprintTrapHit[];
  hardVetoes: string[];
  reasonCodes: string[];
  evidenceGroups: BlueprintEvidenceGroup[];
  conflictScore: number; // 0..1+ (opposing / supporting)
  alignedGroupCount: number;
  ema20DistanceAtr: number;
  overextended: boolean;
  payoutMetrics: PayoutMetrics;
  filterResults: Record<string, 'PASS' | 'FAIL' | 'WARN'>;
  summaryNote: string;
}

const EPS = 1e-12;

export function computePayoutBreakEven(payoutPct: number): number {
  const r = Math.max(0.01, payoutPct / 100);
  return Number(((1 / (1 + r)) * 100).toFixed(2));
}

export function computeExpectedValue(winRate01: number, payoutPct: number): number {
  const r = Math.max(0.01, payoutPct / 100);
  const p = Math.max(0, Math.min(1, winRate01));
  return Number((p * r - (1 - p)).toFixed(4));
}

/**
 * Wilson Score 95% confidence interval for binomial win rate.
 * Returns [lower01, upper01] bounds in 0..1.
 */
export function wilsonConfidenceInterval(
  wins: number,
  total: number,
  z = 1.96
): { lower: number; upper: number } {
  if (total <= 0) return { lower: 0, upper: 0 };
  const p = Math.max(0, Math.min(1, wins / total));
  const z2 = z * z;
  const denom = 1 + z2 / total;
  const center = (p + z2 / (2 * total)) / denom;
  const halfWidth =
    (z * Math.sqrt((p * (1 - p)) / total + z2 / (4 * total * total))) / denom;
  return {
    lower: Number(Math.max(0, center - halfWidth).toFixed(4)),
    upper: Number(Math.min(1, center + halfWidth).toFixed(4)),
  };
}

export function classifyVerificationTier(input: {
  wins: number;
  losses: number;
  payoutPct: number;
  hasOosValidation?: boolean;
}): { tier: BlueprintVerificationTier; wilsonLower: number; wilsonUpper: number; breakEven01: number; ev: number | null } {
  const total = input.wins + input.losses;
  const breakEven01 = computePayoutBreakEven(input.payoutPct) / 100;
  if (total < 30) {
    const ci = wilsonConfidenceInterval(input.wins, total);
    return {
      tier: 'UNVERIFIED',
      wilsonLower: ci.lower,
      wilsonUpper: ci.upper,
      breakEven01,
      ev: total > 0 ? computeExpectedValue(input.wins / total, input.payoutPct) : null,
    };
  }
  const ci = wilsonConfidenceInterval(input.wins, total);
  const ev = computeExpectedValue(input.wins / total, input.payoutPct);
  if (ci.upper < breakEven01) {
    return { tier: 'LOW_RELIABILITY', wilsonLower: ci.lower, wilsonUpper: ci.upper, breakEven01, ev };
  }
  if (input.hasOosValidation && total >= 100 && ci.lower > breakEven01) {
    return { tier: 'VERIFIED', wilsonLower: ci.lower, wilsonUpper: ci.upper, breakEven01, ev };
  }
  if (ev > 0 && ci.lower >= breakEven01 * 0.92) {
    return { tier: 'CONDITIONALLY_VERIFIED', wilsonLower: ci.lower, wilsonUpper: ci.upper, breakEven01, ev };
  }
  return { tier: 'RESEARCH_CANDIDATE', wilsonLower: ci.lower, wilsonUpper: ci.upper, breakEven01, ev };
}

function candleMetrics(c: Candle) {
  const range = Math.max(c.high - c.low, 0);
  const body = Math.abs(c.close - c.open);
  const upperWick = Math.max(0, c.high - Math.max(c.open, c.close));
  const lowerWick = Math.max(0, Math.min(c.open, c.close) - c.low);
  if (range <= EPS) {
    return {
      range: 0,
      body: 0,
      upperWick: 0,
      lowerWick: 0,
      bodyRatio: 0,
      upperWickRatio: 0,
      lowerWickRatio: 0,
      clv: 0.5,
      dir: 0 as -1 | 0 | 1,
    };
  }
  return {
    range,
    body,
    upperWick,
    lowerWick,
    bodyRatio: body / range,
    upperWickRatio: upperWick / range,
    lowerWickRatio: lowerWick / range,
    clv: (c.close - c.low) / range,
    dir: (c.close > c.open ? 1 : c.close < c.open ? -1 : 0) as -1 | 0 | 1,
  };
}

/**
 * Strictly enforces no-lookahead separation between completed bars and the active partial snapshot.
 */
export function separateCompletedAndPartial(
  candles: ReadonlyArray<Candle>,
  periodSec: number,
  cutoffSec: number
): { completed: Candle[]; partial: BlueprintPartialCandle | null } {
  const completed: Candle[] = [];
  let partial: BlueprintPartialCandle | null = null;

  for (const c of candles) {
    if (!c || !Number.isFinite(c.time) || !Number.isFinite(c.close) || c.time >= cutoffSec) {
      continue;
    }
    const barEnd = c.time + periodSec;
    const isComplete = barEnd <= cutoffSec;
    if (isComplete) {
      completed.push(c);
    } else {
      const m = candleMetrics(c);
      partial = {
        time: c.time,
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
        elapsedSec: Math.max(0, Math.min(periodSec, cutoffSec - c.time)),
        bodyRatio: Number(m.bodyRatio.toFixed(3)),
        upperWickRatio: Number(m.upperWickRatio.toFixed(3)),
        lowerWickRatio: Number(m.lowerWickRatio.toFixed(3)),
        clv: Number(m.clv.toFixed(3)),
        partialRange: m.range,
      };
    }
  }

  return { completed, partial };
}

function calcAtrSeries(bars: ReadonlyArray<Candle>, period = 14): number[] {
  if (bars.length === 0) return [];
  const trs: number[] = [];
  for (let i = 0; i < bars.length; i++) {
    const cur = bars[i];
    if (i === 0) {
      trs.push(Math.max(cur.high - cur.low, EPS));
    } else {
      const prev = bars[i - 1];
      trs.push(
        Math.max(
          cur.high - cur.low,
          Math.abs(cur.high - prev.close),
          Math.abs(cur.low - prev.close),
          EPS
        )
      );
    }
  }
  const out: number[] = [];
  for (let i = 0; i < trs.length; i++) {
    const start = Math.max(0, i - period + 1);
    let sum = 0;
    for (let j = start; j <= i; j++) sum += trs[j];
    out.push(sum / (i - start + 1));
  }
  return out;
}

function calcEma(values: ReadonlyArray<number>, period: number): number | null {
  if (values.length < Math.min(period, 5)) return null;
  const k = 2 / (period + 1);
  let ema = values[0];
  for (let i = 1; i < values.length; i++) {
    ema = values[i] * k + ema * (1 - k);
  }
  return ema;
}

export function detectVolatilityState(
  completed: ReadonlyArray<Candle>,
  cfg: BlueprintConfig = DEFAULT_BLUEPRINT_CONFIG
): BlueprintVolatilityReport {
  if (completed.length < 5) {
    return {
      state: 'NORMAL',
      atr14: EPS,
      atrPct: 0,
      relRange: 1,
      volPercentile: 50,
      squeeze: false,
      spikeDetected: false,
      spikeCooldownActive: false,
    };
  }

  const atrSeries = calcAtrSeries(completed, 14);
  const atr14 = atrSeries[atrSeries.length - 1] || EPS;
  const last = completed[completed.length - 1];
  const lastRange = Math.max(last.high - last.low, 0);
  const relRange = lastRange / Math.max(atr14, EPS);
  const atrPct = last.close > 0 ? Number(((atr14 / last.close) * 100).toFixed(4)) : 0;

  const windowAtr = atrSeries.slice(-100);
  const belowCount = windowAtr.filter((v) => v <= atr14).length;
  const volPercentile = Math.round((belowCount / Math.max(1, windowAtr.length)) * 100);

  // Recent 2 bars spike cooldown check
  const recentRanges = completed.slice(-3).map((b) => Math.max(b.high - b.low, 0) / Math.max(atr14, EPS));
  const spikeDetected = relRange >= cfg.spikeRelRange;
  const spikeCooldownActive = recentRanges.some((r) => r >= cfg.spikeRelRange);

  // Squeeze: recent 5-bar avg range < 65% of median 30-bar range
  const ranges30 = completed.slice(-30).map((b) => Math.max(b.high - b.low, 0)).sort((a, b) => a - b);
  const medianRange = ranges30[Math.floor(ranges30.length / 2)] || atr14;
  const avgLast5 = completed.slice(-5).reduce((acc, b) => acc + Math.max(b.high - b.low, 0), 0) / 5;
  const squeeze = avgLast5 < medianRange * 0.65 && volPercentile <= 30;

  let state: BlueprintVolState = 'NORMAL';
  if (spikeDetected || volPercentile >= cfg.extremeVolPercentile) state = 'EXTREME';
  else if (volPercentile >= 75 || relRange >= 2.0) state = 'HIGH';
  else if (volPercentile <= 20) state = 'LOW';

  return {
    state,
    atr14,
    atrPct,
    relRange: Number(relRange.toFixed(2)),
    volPercentile,
    squeeze,
    spikeDetected,
    spikeCooldownActive,
  };
}

/**
 * Extracts strictly confirmed swings (confirmation delay enforced: idx + swingSpan <= lastIdx).
 */
export function extractConfirmedSwings(
  completed: ReadonlyArray<Candle>,
  swingSpan = 2
): SwingPoint[] {
  const n = completed.length;
  const span = Math.max(1, Math.min(swingSpan, 5));
  if (n < span * 2 + 1) return [];

  const raw: SwingPoint[] = [];
  let lastHighPrice: number | null = null;
  let lastLowPrice: number | null = null;

  for (let i = span; i <= n - 1 - span; i++) {
    const cur = completed[i];
    let isHigh = true;
    let isLow = true;
    for (let j = i - span; j <= i + span; j++) {
      if (j === i) continue;
      if (completed[j].high >= cur.high) isHigh = false;
      if (completed[j].low <= cur.low) isLow = false;
    }
    if (isHigh) {
      const tol = Math.max(cur.high - cur.low, EPS) * 0.15;
      const label =
        lastHighPrice === null
          ? 'HH'
          : Math.abs(cur.high - lastHighPrice) <= tol
          ? 'EQH'
          : cur.high > lastHighPrice
          ? 'HH'
          : 'LH';
      lastHighPrice = cur.high;
      raw.push({ index: i, time: cur.time, price: cur.high, kind: 'HIGH', label });
    }
    if (isLow) {
      const tol = Math.max(cur.high - cur.low, EPS) * 0.15;
      const label =
        lastLowPrice === null
          ? 'HL'
          : Math.abs(cur.low - lastLowPrice) <= tol
          ? 'EQL'
          : cur.low > lastLowPrice
          ? 'HL'
          : 'LL';
      lastLowPrice = cur.low;
      raw.push({ index: i, time: cur.time, price: cur.low, kind: 'LOW', label });
    }
  }
  return raw;
}

export function buildAtrSrZones(
  completed: ReadonlyArray<Candle>,
  swings: ReadonlyArray<SwingPoint>,
  atr14: number,
  currentPrice: number,
  cfg: BlueprintConfig = DEFAULT_BLUEPRINT_CONFIG
): BlueprintSrReport {
  const halfWidth = Math.max(atr14 * cfg.srZoneWidthAtr, EPS);
  const n = completed.length;
  const zones: BlueprintSrZone[] = [];

  for (const sw of swings.slice(-20)) {
    const existing = zones.find(
      (z) => Math.abs(z.center - sw.price) <= halfWidth * 1.6
    );
    if (existing) {
      existing.touches += 1;
      existing.center = (existing.center * (existing.touches - 1) + sw.price) / existing.touches;
      existing.low = existing.center - halfWidth;
      existing.high = existing.center + halfWidth;
      if ((existing.kind === 'SUPPORT' && sw.kind === 'HIGH') || (existing.kind === 'RESISTANCE' && sw.kind === 'LOW')) {
        existing.roleReversed = true;
      }
      existing.fresh = existing.touches <= 1;
    } else {
      zones.push({
        kind: sw.kind === 'LOW' ? 'SUPPORT' : 'RESISTANCE',
        center: sw.price,
        low: sw.price - halfWidth,
        high: sw.price + halfWidth,
        touches: 1,
        createdAtSec: sw.time,
        ageBars: Math.max(0, n - 1 - sw.index),
        fresh: true,
        roleReversed: false,
      });
    }
  }

  // Fallback outer window extremes if swing history is sparse
  if (zones.length === 0 && completed.length >= 10) {
    const win = completed.slice(-25);
    const minL = Math.min(...win.map((b) => b.low));
    const maxH = Math.max(...win.map((b) => b.high));
    zones.push(
      {
        kind: 'SUPPORT',
        center: minL,
        low: minL - halfWidth,
        high: minL + halfWidth,
        touches: 1,
        createdAtSec: win[0].time,
        ageBars: win.length,
        fresh: true,
        roleReversed: false,
      },
      {
        kind: 'RESISTANCE',
        center: maxH,
        low: maxH - halfWidth,
        high: maxH + halfWidth,
        touches: 1,
        createdAtSec: win[0].time,
        ageBars: win.length,
        fresh: true,
        roleReversed: false,
      }
    );
  }

  // Filter out heavily broken zones (last 2 bars closed strongly beyond zone)
  const validZones = zones.filter((z) => {
    const tail = completed.slice(-2);
    if (tail.length < 2) return true;
    const brokeUp = tail.every((b) => b.close > z.high + atr14 * 0.2);
    const brokeDown = tail.every((b) => b.close < z.low - atr14 * 0.2);
    return !(brokeUp && z.kind === 'RESISTANCE') && !(brokeDown && z.kind === 'SUPPORT');
  });

  const supportsBelow = validZones
    .filter((z) => z.center <= currentPrice + halfWidth * 0.25)
    .sort((a, b) => b.center - a.center);
  const resAbove = validZones
    .filter((z) => z.center >= currentPrice - halfWidth * 0.25)
    .sort((a, b) => a.center - b.center);

  const nearestSupport = supportsBelow[0] ?? null;
  const nearestResistance = resAbove[0] ?? null;
  const supportDistanceAtr = nearestSupport
    ? Number((Math.max(0, currentPrice - nearestSupport.high) / Math.max(atr14, EPS)).toFixed(2))
    : null;
  const resistanceDistanceAtr = nearestResistance
    ? Number((Math.max(0, nearestResistance.low - currentPrice) / Math.max(atr14, EPS)).toFixed(2))
    : null;

  let inMidrange = true;
  if (nearestSupport && nearestResistance && nearestResistance.center > nearestSupport.center) {
    const span = nearestResistance.center - nearestSupport.center;
    const rel = (currentPrice - nearestSupport.center) / span;
    inMidrange = rel >= 0.3 && rel <= 0.7;
  }

  return {
    zones: validZones.slice(0, 12),
    nearestSupport,
    nearestResistance,
    supportDistanceAtr,
    resistanceDistanceAtr,
    inMidrange,
    obstructionForCall:
      resistanceDistanceAtr !== null &&
      resistanceDistanceAtr > 0 &&
      resistanceDistanceAtr < cfg.srObstructionAtr,
    obstructionForPut:
      supportDistanceAtr !== null &&
      supportDistanceAtr > 0 &&
      supportDistanceAtr < cfg.srObstructionAtr,
  };
}

/**
 * Strictly observable price-based SMC/Liquidity features (no institutional order-flow claims).
 */
export function detectObservableSmcFeatures(
  completed: ReadonlyArray<Candle>,
  swings: ReadonlyArray<SwingPoint>,
  atr14: number
): BlueprintSmcReport {
  const safeAtr = Math.max(atr14, EPS);
  const highs = swings.filter((s) => s.kind === 'HIGH').slice(-4);
  const lows = swings.filter((s) => s.kind === 'LOW').slice(-4);

  let eqhLevel: number | null = null;
  if (highs.length >= 2) {
    const a = highs[highs.length - 2];
    const b = highs[highs.length - 1];
    if (Math.abs(a.price - b.price) <= safeAtr * 0.16) eqhLevel = (a.price + b.price) / 2;
  }

  let eqlLevel: number | null = null;
  if (lows.length >= 2) {
    const a = lows[lows.length - 2];
    const b = lows[lows.length - 1];
    if (Math.abs(a.price - b.price) <= safeAtr * 0.16) eqlLevel = (a.price + b.price) / 2;
  }

  let displacement: 'BULLISH' | 'BEARISH' | 'NONE' = 'NONE';
  if (completed.length >= 1) {
    const last = completed[completed.length - 1];
    const m = candleMetrics(last);
    if (m.range >= safeAtr * 1.6 && m.bodyRatio >= 0.65) {
      displacement = m.dir === 1 ? 'BULLISH' : m.dir === -1 ? 'BEARISH' : 'NONE';
    }
  }

  // 3-bar FVG requiring meaningful size (>= 0.30 * ATR to filter 1m micro-noise)
  let fvg: 'BULLISH' | 'BEARISH' | 'NONE' = 'NONE';
  if (completed.length >= 3) {
    const b1 = completed[completed.length - 3];
    const b3 = completed[completed.length - 1];
    if (b3.low - b1.high >= safeAtr * 0.3) fvg = 'BULLISH';
    else if (b1.low - b3.high >= safeAtr * 0.3) fvg = 'BEARISH';
  }

  // Premium / Discount relative to recent 25-bar swing range
  const win = completed.slice(-25);
  const winHigh = win.length ? Math.max(...win.map((b) => b.high)) : 0;
  const winLow = win.length ? Math.min(...win.map((b) => b.low)) : 0;
  const curClose = win.length ? win[win.length - 1].close : 0;
  const span = Math.max(winHigh - winLow, safeAtr);
  const rel = (curClose - winLow) / span;
  const premiumDiscount: BlueprintSmcReport['premiumDiscount'] =
    rel >= 0.65 ? 'PREMIUM' : rel <= 0.35 ? 'DISCOUNT' : 'EQUILIBRIUM';

  // Observable liquidity sweep: last completed bar pierces EQH/EQL or prior swing and closes back inside
  let liquiditySweep: BlueprintSmcReport['liquiditySweep'] = 'NONE';
  if (completed.length >= 2) {
    const last = completed[completed.length - 1];
    const refHigh = eqhLevel ?? highs[highs.length - 1]?.price ?? null;
    const refLow = eqlLevel ?? lows[lows.length - 1]?.price ?? null;
    if (refHigh !== null && last.high > refHigh && last.high - refHigh <= safeAtr * 0.65 && last.close < refHigh) {
      liquiditySweep = 'BEAR_SWEEP_HIGH';
    } else if (refLow !== null && last.low < refLow && refLow - last.low <= safeAtr * 0.65 && last.close > refLow) {
      liquiditySweep = 'BULL_SWEEP_LOW';
    }
  }

  const parts: string[] = [premiumDiscount];
  if (displacement !== 'NONE') parts.push(`${displacement} DISP`);
  if (fvg !== 'NONE') parts.push(`${fvg} FVG`);
  if (liquiditySweep !== 'NONE') parts.push(liquiditySweep.replace(/_/g, ' '));
  if (eqhLevel !== null) parts.push('EQH');
  if (eqlLevel !== null) parts.push('EQL');

  return {
    eqhLevel,
    eqlLevel,
    displacement,
    fvg,
    premiumDiscount,
    liquiditySweep,
    summary: parts.join(' · '),
  };
}

export function recognizeBlueprintPatterns(
  completed: ReadonlyArray<Candle>,
  sr: BlueprintSrReport,
  atr14: number,
  trendContext: 'BULLISH' | 'BEARISH' | 'RANGING'
): BlueprintPatternHit[] {
  const hits: BlueprintPatternHit[] = [];
  if (completed.length < 3) return hits;

  const safeAtr = Math.max(atr14, EPS);
  const c1 = completed[completed.length - 1];
  const c2 = completed[completed.length - 2];
  const c3 = completed[completed.length - 3];
  const m1 = candleMetrics(c1);
  const m2 = candleMetrics(c2);
  const m3 = candleMetrics(c3);
  const zoneAnchored = !sr.inMidrange;

  // Veto filters (indecision / neutral)
  if (m1.bodyRatio <= 0.1) {
    hits.push({
      name: 'Doji',
      bias: 'NEUTRAL',
      stage: 'VETO_FILTER',
      zoneAnchored,
      note: 'Tiny body indecision — acts as avoidance filter',
    });
  } else if (m1.bodyRatio <= 0.3 && m1.upperWickRatio >= 0.25 && m1.lowerWickRatio >= 0.25) {
    hits.push({
      name: 'Spinning Top',
      bias: 'NEUTRAL',
      stage: 'VETO_FILTER',
      zoneAnchored,
      note: 'Balanced two-sided wick chop',
    });
  }

  // Bullish / Bearish Marubozu
  if (m1.bodyRatio >= 0.8 && m1.upperWickRatio <= 0.1 && m1.lowerWickRatio <= 0.1 && m1.range / safeAtr < 2.8) {
    hits.push({
      name: m1.dir === 1 ? 'Bullish Marubozu' : 'Bearish Marubozu',
      bias: m1.dir === 1 ? 'BULLISH' : 'BEARISH',
      stage: 'CONFIRMED',
      zoneAnchored,
      note: 'Full-body directional commitment',
    });
  }

  // Strict Engulfing (2-bar)
  if (m2.dir === -1 && m1.dir === 1 && c1.open <= c2.close && c1.close >= c2.open && m1.body >= m2.body * 1.15 && m1.bodyRatio >= 0.55) {
    hits.push({
      name: 'Bullish Engulfing',
      bias: 'BULLISH',
      stage: zoneAnchored ? 'CONFIRMED' : 'EARLY',
      zoneAnchored,
      note: zoneAnchored ? 'Confirmed engulfing at S/R zone' : 'Midrange engulfing (lower reliability)',
    });
  } else if (m2.dir === 1 && m1.dir === -1 && c1.open >= c2.close && c1.close <= c2.open && m1.body >= m2.body * 1.15 && m1.bodyRatio >= 0.55) {
    hits.push({
      name: 'Bearish Engulfing',
      bias: 'BEARISH',
      stage: zoneAnchored ? 'CONFIRMED' : 'EARLY',
      zoneAnchored,
      note: zoneAnchored ? 'Confirmed engulfing at S/R zone' : 'Midrange engulfing (lower reliability)',
    });
  }

  // Piercing Pattern / Dark Cloud Cover (gap-tolerant for continuous OTC)
  const mid2 = (c2.open + c2.close) / 2;
  if (m2.dir === -1 && m1.dir === 1 && m2.bodyRatio >= 0.45 && m1.bodyRatio >= 0.5 && c1.open <= c2.close + safeAtr * 0.12 && c1.close > mid2 && c1.close < c2.open) {
    hits.push({
      name: 'Piercing Pattern',
      bias: 'BULLISH',
      stage: zoneAnchored ? 'CONFIRMED' : 'EARLY',
      zoneAnchored,
      note: 'Closes above prior bearish midpoint (OTC gap-tolerant)',
    });
  } else if (m2.dir === 1 && m1.dir === -1 && m2.bodyRatio >= 0.45 && m1.bodyRatio >= 0.5 && c1.open >= c2.close - safeAtr * 0.12 && c1.close < mid2 && c1.close > c2.open) {
    hits.push({
      name: 'Dark Cloud Cover',
      bias: 'BEARISH',
      stage: zoneAnchored ? 'CONFIRMED' : 'EARLY',
      zoneAnchored,
      note: 'Closes below prior bullish midpoint (OTC gap-tolerant)',
    });
  }

  // Tweezer Bottom / Top
  if (Math.abs(c1.low - c2.low) <= safeAtr * 0.12 && m1.lowerWickRatio >= 0.3 && m2.lowerWickRatio >= 0.3 && m1.dir === 1 && c1.close > mid2) {
    hits.push({
      name: 'Tweezer Bottom',
      bias: 'BULLISH',
      stage: zoneAnchored ? 'CONFIRMED' : 'EARLY',
      zoneAnchored,
      note: 'Repeated floor rejection within 0.12×ATR',
    });
  } else if (Math.abs(c1.high - c2.high) <= safeAtr * 0.12 && m1.upperWickRatio >= 0.3 && m2.upperWickRatio >= 0.3 && m1.dir === -1 && c1.close < mid2) {
    hits.push({
      name: 'Tweezer Top',
      bias: 'BEARISH',
      stage: zoneAnchored ? 'CONFIRMED' : 'EARLY',
      zoneAnchored,
      note: 'Repeated ceiling rejection within 0.12×ATR',
    });
  }

  // Morning Star / Evening Star (3-bar, gap-optional for continuous OTC)
  const mid3 = (c3.open + c3.close) / 2;
  if (m3.dir === -1 && m3.bodyRatio >= 0.5 && m2.bodyRatio <= 0.3 && m1.dir === 1 && m1.bodyRatio >= 0.5 && c1.close >= mid3) {
    hits.push({
      name: 'Morning Star',
      bias: 'BULLISH',
      stage: zoneAnchored ? 'CONFIRMED' : 'EARLY',
      zoneAnchored,
      note: '3-bar bullish reversal closing past bar-1 midpoint',
    });
  } else if (m3.dir === 1 && m3.bodyRatio >= 0.5 && m2.bodyRatio <= 0.3 && m1.dir === -1 && m1.bodyRatio >= 0.5 && c1.close <= mid3) {
    hits.push({
      name: 'Evening Star',
      bias: 'BEARISH',
      stage: zoneAnchored ? 'CONFIRMED' : 'EARLY',
      zoneAnchored,
      note: '3-bar bearish reversal closing past bar-1 midpoint',
    });
  }

  // Three White Soldiers / Three Black Crows
  if (m3.dir === 1 && m2.dir === 1 && m1.dir === 1 && m3.bodyRatio >= 0.55 && m2.bodyRatio >= 0.55 && m1.bodyRatio >= 0.55 && c1.close > c2.close && c2.close > c3.close && m1.upperWickRatio <= 0.25) {
    hits.push({
      name: 'Three White Soldiers',
      bias: 'BULLISH',
      stage: trendContext !== 'BEARISH' ? 'CONFIRMED' : 'EARLY',
      zoneAnchored,
      note: '3 consecutive strong bullish drives',
    });
  } else if (m3.dir === -1 && m2.dir === -1 && m1.dir === -1 && m3.bodyRatio >= 0.55 && m2.bodyRatio >= 0.55 && m1.bodyRatio >= 0.55 && c1.close < c2.close && c2.close < c3.close && m1.lowerWickRatio <= 0.25) {
    hits.push({
      name: 'Three Black Crows',
      bias: 'BEARISH',
      stage: trendContext !== 'BULLISH' ? 'CONFIRMED' : 'EARLY',
      zoneAnchored,
      note: '3 consecutive strong bearish drives',
    });
  }

  // Inside Bar / Outside Bar
  if (c1.high <= c2.high && c1.low >= c2.low) {
    hits.push({
      name: 'Inside Bar',
      bias: 'NEUTRAL',
      stage: 'EARLY',
      zoneAnchored,
      note: 'Volatility compression inside mother bar (await breakout close)',
    });
  } else if (c1.high > c2.high && c1.low < c2.low && (m1.clv >= 0.75 || m1.clv <= 0.25)) {
    hits.push({
      name: 'Outside Bar',
      bias: m1.clv >= 0.75 ? 'BULLISH' : 'BEARISH',
      stage: 'CONFIRMED',
      zoneAnchored,
      note: 'Engulfing full range with decisive close location',
    });
  }

  return hits;
}

export function detectDeterministicTraps(
  completed: ReadonlyArray<Candle>,
  sr: BlueprintSrReport,
  smc: BlueprintSmcReport,
  vol: BlueprintVolatilityReport,
  ema20DistAtr: number,
  proposedDir: 'CALL' | 'PUT' | 'WAIT',
  cfg: BlueprintConfig = DEFAULT_BLUEPRINT_CONFIG
): BlueprintTrapHit[] {
  const traps: BlueprintTrapHit[] = [];
  if (completed.length < 5) return traps;

  const safeAtr = Math.max(vol.atr14, EPS);
  const last = completed[completed.length - 1];
  const prev = completed[completed.length - 2];
  const ml = candleMetrics(last);
  const mp = candleMetrics(prev);

  // 1. Extreme volatility spike cooldown
  if (vol.spikeCooldownActive || vol.state === 'EXTREME') {
    traps.push({
      code: 'ABNORMAL_SPIKE',
      severity: 'HARD',
      description: `Extreme volatility/spike (${vol.relRange}× ATR, ${vol.volPercentile}th pct) — snap-back risk`,
    });
  }

  // 2. Whipsaw chop: 3+ alternating large-wick bars
  const tail3 = completed.slice(-3).map(candleMetrics);
  const whipsaw = tail3.every((m) => m.upperWickRatio + m.lowerWickRatio >= 0.62);
  if (whipsaw) {
    traps.push({
      code: 'WHIPSAW_CHOP',
      severity: 'HARD',
      description: '3 consecutive wide-wick whipsaw bars detected',
    });
  }

  // 3. Bull Trap / Bear Trap (pierced zone then closed back inside)
  if (sr.nearestResistance && prev.close > sr.nearestResistance.high && last.close < sr.nearestResistance.high) {
    traps.push({
      code: 'BULL_TRAP',
      severity: proposedDir === 'CALL' ? 'HARD' : 'SOFT',
      description: 'False breakout above resistance followed by close back inside',
    });
  }
  if (sr.nearestSupport && prev.close < sr.nearestSupport.low && last.close > sr.nearestSupport.low) {
    traps.push({
      code: 'BEAR_TRAP',
      severity: proposedDir === 'PUT' ? 'HARD' : 'SOFT',
      description: 'False breakdown below support followed by close back inside',
    });
  }

  // 4. Liquidity sweep warning
  if (smc.liquiditySweep === 'BEAR_SWEEP_HIGH' && proposedDir === 'CALL') {
    traps.push({
      code: 'SWEEP_HIGH_TRAP',
      severity: 'HARD',
      description: 'Bearish sweep above EQH/swing high rejects higher prices',
    });
  } else if (smc.liquiditySweep === 'BULL_SWEEP_LOW' && proposedDir === 'PUT') {
    traps.push({
      code: 'SWEEP_LOW_TRAP',
      severity: 'HARD',
      description: 'Bullish sweep below EQL/swing low rejects lower prices',
    });
  }

  // 5. Trapped buyer/seller climax bar into major S/R
  if (mp.bodyRatio >= 0.78 && mp.dir === 1 && ml.dir === -1 && ml.body >= mp.body * 0.65 && sr.nearestResistance && prev.high >= sr.nearestResistance.low) {
    traps.push({
      code: 'TRAPPED_BUYER_CLIMAX',
      severity: proposedDir === 'CALL' ? 'HARD' : 'SOFT',
      description: 'Bullish climax bar at resistance immediately reversed',
    });
  } else if (mp.bodyRatio >= 0.78 && mp.dir === -1 && ml.dir === 1 && ml.body >= mp.body * 0.65 && sr.nearestSupport && prev.low <= sr.nearestSupport.high) {
    traps.push({
      code: 'TRAPPED_SELLER_CLIMAX',
      severity: proposedDir === 'PUT' ? 'HARD' : 'SOFT',
      description: 'Bearish climax bar at support immediately reversed',
    });
  }

  // 6. Late-move / Overextension (chasing extended impulse)
  const last4 = completed.slice(-4).map(candleMetrics);
  const allSameBull = last4.every((m) => m.dir === 1);
  const allSameBear = last4.every((m) => m.dir === -1);
  if (
    (proposedDir === 'CALL' && (ema20DistAtr > cfg.overextensionAtr || (allSameBull && ema20DistAtr > 1.7))) ||
    (proposedDir === 'PUT' && (ema20DistAtr < -cfg.overextensionAtr || (allSameBear && ema20DistAtr < -1.7)))
  ) {
    traps.push({
      code: 'OVEREXTENDED_LATE_MOVE',
      severity: 'HARD',
      description: `Late entry extended ${Math.abs(ema20DistAtr).toFixed(2)}× ATR from EMA20`,
    });
  }

  // 7. Weak false breakout candle
  if (
    proposedDir === 'CALL' &&
    sr.nearestResistance &&
    last.close > sr.nearestResistance.high &&
    last.close - sr.nearestResistance.high < safeAtr * 0.2 &&
    ml.bodyRatio < 0.45
  ) {
    traps.push({
      code: 'FALSE_BREAKOUT_WEAK',
      severity: 'SOFT',
      description: 'Weak body close barely above resistance',
    });
  } else if (
    proposedDir === 'PUT' &&
    sr.nearestSupport &&
    last.close < sr.nearestSupport.low &&
    sr.nearestSupport.low - last.close < safeAtr * 0.2 &&
    ml.bodyRatio < 0.45
  ) {
    traps.push({
      code: 'FALSE_BREAKDOWN_WEAK',
      severity: 'SOFT',
      description: 'Weak body close barely below support',
    });
  }

  return traps;
}

/**
 * Full single-pair Blueprint evaluation combining strictly verified historical & optional partial data
 * with 5-group evidence deduplication & conflict resolution.
 */
export function evaluateOtcBlueprintSnapshot(input: {
  candles: ReadonlyArray<Candle>;
  periodSec?: number;
  cutoffSec?: number;
  payoutPct?: number;
  proposedDirection?: 'CALL' | 'PUT' | 'WAIT';
  structure?: MarketStructureAnalysis | null;
  trends?: Partial<Record<Timeframe, TrendState>>;
  rsiValue?: number | null;
  config?: Partial<BlueprintConfig>;
}): OtcBlueprintSnapshot {
  const cfg: BlueprintConfig = { ...DEFAULT_BLUEPRINT_CONFIG, ...(input.config ?? {}) };
  const periodSec = input.periodSec ?? 60;
  const lastCandleTime = input.candles.length ? input.candles[input.candles.length - 1].time : 0;
  const cutoffSec = input.cutoffSec ?? lastCandleTime + periodSec;
  const payoutPct = typeof input.payoutPct === 'number' && input.payoutPct > 0 ? input.payoutPct : 80;

  const { completed, partial } = separateCompletedAndPartial(input.candles, periodSec, cutoffSec);
  const vol = detectVolatilityState(completed, cfg);
  const latestPrice = partial?.close ?? (completed.length ? completed[completed.length - 1].close : 0);

  const payoutMetrics: PayoutMetrics = {
    payoutPct,
    breakEvenWinRatePct: computePayoutBreakEven(payoutPct),
    expectedValuePerUnit: null,
  };

  if (completed.length < Math.min(cfg.minWarmupBars, 8)) {
    return {
      direction: 'NO_TRADE',
      heuristicScore: 0,
      calibratedProbability: null,
      calibrationStatus: 'NOT_CALIBRATED',
      dataQualityStatus: completed.length === 0 ? 'INVALID' : 'INSUFFICIENT',
      timingStatus: 'NO_TRADE',
      partialCandleUsed: Boolean(partial),
      htfContextStatus: 'MISSING',
      cutoffSec,
      completedBarCount: completed.length,
      partialCandle: partial,
      volatility: vol,
      sr: {
        zones: [],
        nearestSupport: null,
        nearestResistance: null,
        supportDistanceAtr: null,
        resistanceDistanceAtr: null,
        inMidrange: true,
        obstructionForCall: false,
        obstructionForPut: false,
      },
      smc: {
        eqhLevel: null,
        eqlLevel: null,
        displacement: 'NONE',
        fvg: 'NONE',
        premiumDiscount: 'EQUILIBRIUM',
        liquiditySweep: 'NONE',
        summary: 'INSUFFICIENT DATA',
      },
      patterns: [],
      traps: [],
      hardVetoes: ['INSUFFICIENT_WARMUP'],
      reasonCodes: ['INSUFFICIENT_WARMUP'],
      evidenceGroups: [],
      conflictScore: 0,
      alignedGroupCount: 0,
      ema20DistanceAtr: 0,
      overextended: false,
      payoutMetrics,
      filterResults: { data_quality: 'FAIL' },
      summaryNote: `Need ≥${cfg.minWarmupBars} completed candles (have ${completed.length})`,
    };
  }

  const confirmedSwings = extractConfirmedSwings(completed, cfg.swingSpan);
  const sr = buildAtrSrZones(completed, confirmedSwings, vol.atr14, latestPrice, cfg);
  const smc = detectObservableSmcFeatures(completed, confirmedSwings, vol.atr14);

  const closes = completed.map((b) => b.close);
  const ema20 = calcEma(closes, 20);
  const ema50 = calcEma(closes, 50);
  const ema20DistAtr =
    ema20 !== null ? Number(((latestPrice - ema20) / Math.max(vol.atr14, EPS)).toFixed(2)) : 0;

  const trendCtx: 'BULLISH' | 'BEARISH' | 'RANGING' = input.structure?.trend ?? (
    ema20 !== null && ema50 !== null
      ? ema20 > ema50
        ? 'BULLISH'
        : ema20 < ema50
        ? 'BEARISH'
        : 'RANGING'
      : 'RANGING'
  );

  const patterns = recognizeBlueprintPatterns(completed, sr, vol.atr14, trendCtx);

  // Deduplicated 5-group evidence assessment (no correlated indicator double-counting!)
  let structScore = 0;
  if (trendCtx === 'BULLISH') structScore += 0.55;
  else if (trendCtx === 'BEARISH') structScore -= 0.55;
  if (input.structure?.lastBreak === 'BOS_UP' || input.structure?.lastBreak === 'CHOCH_UP') structScore += 0.35;
  else if (input.structure?.lastBreak === 'BOS_DOWN' || input.structure?.lastBreak === 'CHOCH_DOWN') structScore -= 0.35;
  if (ema20 !== null && ema50 !== null) {
    structScore += ema20 > ema50 ? 0.15 : ema20 < ema50 ? -0.15 : 0;
  }
  structScore = Math.max(-1, Math.min(1, structScore));

  let zoneScore = 0;
  if (sr.nearestSupport && sr.supportDistanceAtr !== null && sr.supportDistanceAtr <= 0.45) zoneScore += 0.6;
  if (sr.nearestResistance && sr.resistanceDistanceAtr !== null && sr.resistanceDistanceAtr <= 0.45) zoneScore -= 0.6;
  if (smc.premiumDiscount === 'DISCOUNT') zoneScore += 0.25;
  else if (smc.premiumDiscount === 'PREMIUM') zoneScore -= 0.25;
  zoneScore = Math.max(-1, Math.min(1, zoneScore));

  let paScore = 0;
  const lastM = candleMetrics(completed[completed.length - 1]);
  paScore += (lastM.clv - 0.5) * 0.6;
  for (const p of patterns) {
    if (p.stage === 'CONFIRMED') {
      paScore += p.bias === 'BULLISH' ? 0.5 : p.bias === 'BEARISH' ? -0.5 : 0;
    } else if (p.stage === 'EARLY') {
      paScore += p.bias === 'BULLISH' ? 0.2 : p.bias === 'BEARISH' ? -0.2 : 0;
    }
  }
  if (smc.liquiditySweep === 'BULL_SWEEP_LOW') paScore += 0.45;
  else if (smc.liquiditySweep === 'BEAR_SWEEP_HIGH') paScore -= 0.45;
  paScore = Math.max(-1, Math.min(1, paScore));

  let momScore = 0;
  if (typeof input.rsiValue === 'number' && Number.isFinite(input.rsiValue)) {
    if (input.rsiValue >= 55 && input.rsiValue <= 72) momScore = 0.55;
    else if (input.rsiValue <= 45 && input.rsiValue >= 28) momScore = -0.55;
    else if (input.rsiValue > 78) momScore = -0.25; // stretched
    else if (input.rsiValue < 22) momScore = 0.25; // stretched
  } else if (completed.length >= 6) {
    const roc = completed[completed.length - 1].close - completed[completed.length - 6].close;
    momScore = Math.max(-0.6, Math.min(0.6, roc / Math.max(vol.atr14 * 3, EPS)));
  }

  let mtfScore = 0;
  const t5 = input.trends?.['5m'];
  const t15 = input.trends?.['15m'];
  const t30 = input.trends?.['30m'];
  const t1h = input.trends?.['1h'];
  const t4h = input.trends?.['4h'];
  const htfWeights: Array<{ trend: TrendState | undefined; weight: number }> = [
    { trend: t5, weight: 0.35 },
    { trend: t15, weight: 0.25 },
    { trend: t30, weight: 0.18 },
    { trend: t1h, weight: 0.12 },
    { trend: t4h, weight: 0.10 },
  ];
  for (const item of htfWeights) {
    if (item.trend === 'BULLISH') mtfScore += item.weight;
    else if (item.trend === 'BEARISH') mtfScore -= item.weight;
  }
  mtfScore = Math.max(-1, Math.min(1, mtfScore));

  const shortTrend = (t?: TrendState) =>
    t === 'BULLISH' ? 'UP' : t === 'BEARISH' ? 'DN' : t === 'RANGING' ? 'RNG' : '—';
  const availableHtfCount = [t5, t15, t30, t1h, t4h].filter(Boolean).length;
  const htfContextStatus: OtcBlueprintSnapshot['htfContextStatus'] =
    t5 && t15 && t30 && t1h && t4h
      ? 'CONFIRMED'
      : availableHtfCount > 0
      ? 'PROVISIONAL'
      : 'MISSING';

  const evidenceGroups: BlueprintEvidenceGroup[] = [
    { group: 'STRUCTURE_TREND', score: Number(structScore.toFixed(2)), available: true, note: `Trend: ${trendCtx}` },
    { group: 'LOCATION_ZONE', score: Number(zoneScore.toFixed(2)), available: sr.zones.length > 0, note: smc.premiumDiscount },
    { group: 'PRICE_ACTION_CANDLE', score: Number(paScore.toFixed(2)), available: true, note: patterns[0]?.name ?? 'Candle flow' },
    { group: 'MOMENTUM_VOL', score: Number(momScore.toFixed(2)), available: true, note: `Vol: ${vol.state} (${vol.volPercentile}p)` },
    {
      group: 'MTF_CONTEXT',
      score: Number(mtfScore.toFixed(2)),
      available: availableHtfCount > 0,
      note: `5m:${shortTrend(t5)} 15m:${shortTrend(t15)} 30m:${shortTrend(t30)} 1h:${shortTrend(t1h)} 4h:${shortTrend(t4h)}`,
    },
  ];

  let bullWeight = 0;
  let bearWeight = 0;
  for (const g of evidenceGroups) {
    if (!g.available) continue;
    if (g.score > 0.1) bullWeight += g.score;
    else if (g.score < -0.1) bearWeight += Math.abs(g.score);
  }

  const inferredDir: 'CALL' | 'PUT' | 'WAIT' =
    input.proposedDirection && input.proposedDirection !== 'WAIT'
      ? input.proposedDirection
      : bullWeight >= 0.8 && bullWeight > bearWeight * 1.35
      ? 'CALL'
      : bearWeight >= 0.8 && bearWeight > bullWeight * 1.35
      ? 'PUT'
      : 'WAIT';

  const supportWeight = inferredDir === 'CALL' ? bullWeight : inferredDir === 'PUT' ? bearWeight : Math.max(bullWeight, bearWeight);
  const opposeWeight = inferredDir === 'CALL' ? bearWeight : inferredDir === 'PUT' ? bullWeight : Math.min(bullWeight, bearWeight);
  const conflictScore =
    supportWeight > EPS ? Number((opposeWeight / supportWeight).toFixed(2)) : opposeWeight > 0 ? 1 : 0;

  const alignedGroupCount = evidenceGroups.filter((g) =>
    inferredDir === 'CALL' ? g.score >= 0.2 : inferredDir === 'PUT' ? g.score <= -0.2 : false
  ).length;

  const traps = detectDeterministicTraps(completed, sr, smc, vol, ema20DistAtr, inferredDir, cfg);
  const overextended = traps.some((t) => t.code === 'OVEREXTENDED_LATE_MOVE');

  const hardVetoes: string[] = [];
  const reasonCodes: string[] = [];
  const filterResults: Record<string, 'PASS' | 'FAIL' | 'WARN'> = {
    data_quality: 'PASS',
    timing_validity: 'PASS',
    volatility: vol.state === 'EXTREME' ? 'FAIL' : vol.state === 'HIGH' ? 'WARN' : 'PASS',
    trap_detection: traps.some((t) => t.severity === 'HARD') ? 'FAIL' : traps.length > 0 ? 'WARN' : 'PASS',
    sr_obstruction:
      (inferredDir === 'CALL' && sr.obstructionForCall) ||
      (inferredDir === 'PUT' && sr.obstructionForPut)
        ? 'FAIL'
        : 'PASS',
    overextension: overextended ? 'FAIL' : 'PASS',
    conflict_resolution: conflictScore >= cfg.conflictVetoThreshold ? 'FAIL' : conflictScore >= 0.3 ? 'WARN' : 'PASS',
    candle_veto: patterns.some((p) => p.stage === 'VETO_FILTER') ? 'WARN' : 'PASS',
  };

  for (const t of traps) {
    if (t.severity === 'HARD') {
      hardVetoes.push(t.code);
      reasonCodes.push(t.code);
    } else {
      reasonCodes.push(t.code);
    }
  }
  if (inferredDir === 'CALL' && sr.obstructionForCall) {
    hardVetoes.push('SR_OBSTRUCTION');
    reasonCodes.push('SR_OBSTRUCTION_RESISTANCE');
  }
  if (inferredDir === 'PUT' && sr.obstructionForPut) {
    hardVetoes.push('SR_OBSTRUCTION');
    reasonCodes.push('SR_OBSTRUCTION_SUPPORT');
  }
  if (conflictScore >= cfg.conflictVetoThreshold && inferredDir !== 'WAIT') {
    hardVetoes.push('HIGH_EVIDENCE_CONFLICT');
    reasonCodes.push('HIGH_EVIDENCE_CONFLICT');
  }
  if (vol.state === 'EXTREME' && !hardVetoes.includes('ABNORMAL_SPIKE')) {
    hardVetoes.push('EXTREME_VOLATILITY');
    reasonCodes.push('EXTREME_VOLATILITY');
  }

  const netEvidence = Math.max(0, supportWeight - opposeWeight * 0.65);
  let heuristicScore = Math.round(Math.max(15, Math.min(95, 42 + netEvidence * 18 + alignedGroupCount * 4)));
  if (hardVetoes.length > 0) heuristicScore = Math.min(heuristicScore, 48);
  if (vol.state === 'HIGH') heuristicScore = Math.max(15, heuristicScore - 6);
  if (sr.inMidrange) heuristicScore = Math.max(15, heuristicScore - 4);

  const direction: BlueprintDirection =
    inferredDir === 'WAIT' || hardVetoes.length > 0 ? 'NO_TRADE' : inferredDir;

  const summaryNote =
    hardVetoes.length > 0
      ? `Blocked (${hardVetoes.slice(0, 2).join(', ')})`
      : direction === 'NO_TRADE'
      ? `Mixed evidence (conflict ${Math.round(conflictScore * 100)}%)`
      : `${alignedGroupCount}/5 evidence groups aligned · ${vol.state} vol · ${smc.premiumDiscount}`;

  return {
    direction,
    heuristicScore,
    calibratedProbability: null,
    calibrationStatus: 'NOT_CALIBRATED',
    dataQualityStatus: 'VALID',
    timingStatus: 'VALID',
    partialCandleUsed: Boolean(partial),
    htfContextStatus,
    cutoffSec,
    completedBarCount: completed.length,
    partialCandle: partial,
    volatility: vol,
    sr,
    smc,
    patterns,
    traps,
    hardVetoes: Array.from(new Set(hardVetoes)),
    reasonCodes: Array.from(new Set(reasonCodes)),
    evidenceGroups,
    conflictScore,
    alignedGroupCount,
    ema20DistanceAtr: ema20DistAtr,
    overextended,
    payoutMetrics,
    filterResults,
    summaryNote,
  };
}
