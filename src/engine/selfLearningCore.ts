/**
 * Self-Learning AI Knowledge & Adaptive Signal Intelligence — Pure Quantitative Core
 *
 * Strict guarantees:
 * - Zero lookahead bias; zero random shuffling of financial time series.
 * - Never fabricates missing prices, volume, probabilities, or accuracy.
 * - Never converts missing settlement data into LOSS.
 * - Never implements blind signal reversal or martingale/loss-recovery sizing.
 * - Strictly isolates OTC and REAL market knowledge.
 * - Default operating mode: LEARNING_ONLY (never alters live signals automatically).
 */

import type {
  AiCounterfactualResult,
  AiDecision,
  AiDriftEvent,
  AiKnowledgeRecord,
  AiKnowledgeVersionEntry,
  AiModelVersion,
  AiOperatingMode,
  AiPatternStatistic,
  AiResultStatus,
  AiSelfLearningSettings,
  AiSignalResult,
  AiSignalSnapshot,
  AiStrategyPerformance,
  AiTradeAnalysis,
  AnalysisFinding,
  AnalysisReasonCode,
  AssistCandidateEvaluation,
  CalibrationBin,
  CandleWindowItem,
  DataOrigin,
  EvidenceStrength,
  KnowledgeStatus,
  MarketContextRecord,
  MarketKind,
  ModelValidationMetrics,
  PatternSimilarityResult,
  SelfLearningAssistProfile,
  SelfLearningAssistRuleSummary,
  SelfLearningDashboardSummary,
  SelfLearningDatabaseState,
  SignalDirection,
  StructureRegimeLabel,
  TrendRegimeLabel,
  VolatilityRegimeLabel,
  WhyAiSelectedExplanation,
} from './selfLearningTypes.ts';

export const SELF_LEARNING_SCHEMA_VERSION = 1;
export const FEATURE_SCHEMA_NAMES = [
  'dir_sign',
  'trend_slope_norm',
  'atr_pct_norm',
  'rsi14_centered',
  'ema_spread_norm',
  'macd_hist_norm',
  'adx14_norm',
  'sr_dist_norm',
  'momentum_norm',
  'wick_to_body_norm',
  'body_to_range',
  'data_quality_norm',
] as const;

export const ALLOWED_KNOWLEDGE_TRANSITIONS: Record<KnowledgeStatus, KnowledgeStatus[]> = {
  OBSERVED: ['CANDIDATE', 'SUSPENDED', 'REJECTED', 'EXPIRED'],
  CANDIDATE: ['TESTING', 'SUSPENDED', 'REJECTED', 'EXPIRED', 'ROLLED_BACK'],
  TESTING: ['VALIDATED', 'SUSPENDED', 'REJECTED', 'EXPIRED', 'ROLLED_BACK'],
  VALIDATED: ['APPROVED', 'SUSPENDED', 'REJECTED', 'EXPIRED', 'ROLLED_BACK'],
  APPROVED: ['ACTIVE', 'SUSPENDED', 'REJECTED', 'ROLLED_BACK'],
  ACTIVE: ['SUSPENDED', 'EXPIRED', 'ROLLED_BACK'],
  SUSPENDED: ['TESTING', 'VALIDATED', 'APPROVED', 'ACTIVE', 'REJECTED', 'EXPIRED', 'ROLLED_BACK'],
  EXPIRED: ['OBSERVED', 'CANDIDATE', 'REJECTED'],
  REJECTED: ['OBSERVED', 'CANDIDATE'],
  ROLLED_BACK: ['CANDIDATE', 'TESTING', 'SUSPENDED', 'REJECTED'],
};

const EPS = 1e-9;

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function round(v: number, digits = 4): number {
  const f = 10 ** digits;
  return Math.round(v * f) / f;
}

function safeFinite(v: unknown, fallback = 0): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function nowIso(ms = Date.now()): string {
  return new Date(ms).toISOString();
}

function uid(prefix: string, seed?: string): string {
  if (seed) return `${prefix}_${seed}`;
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

export function createDefaultSelfLearningSettings(updatedAtUtc = nowIso()): AiSelfLearningSettings {
  return {
    operatingMode: 'LEARNING_ONLY',
    enableSelfLearning: true,
    enableTradeMemory: true,
    enableWinAnalysis: true,
    enableLossAnalysis: true,
    enableHistoricalPatternMatching: true,
    enableAiKnowledgeUsage: false, // Independent from learning; defaults OFF for safety
    enableAdaptiveStrategyWeighting: false,
    enableMistakePrevention: true,
    enableMarketRegimeDetection: true,
    enableConfidenceCalibration: true,
    enableCounterfactualAnalysis: true,
    enableShadowTesting: true,
    enableAutomaticCandidateTraining: false,
    enableManualModelApproval: true,
    enableDriftDetection: true,
    enableAutomaticSafetyRollback: true,
    enableAiExplanation: true,
    enableNoTradeDecisions: true,
    minIndependentSamplesForCandidate: 4,
    minIndependentSamplesForValidation: 12,
    minEvThreshold: 0.01,
    maxStrategyWeightStep: 0.15,
    inferenceTimeoutMs: 1200,
    retentionDays: 180,
    updatedAtUtc,
    updatedBy: 'system_default',
  };
}

export function createEmptySelfLearningState(nowMs = Date.now()): SelfLearningDatabaseState {
  const ts = nowIso(nowMs);
  return {
    schemaVersion: SELF_LEARNING_SCHEMA_VERSION,
    dataVersion: 1,
    updatedAtUtc: ts,
    ai_settings: createDefaultSelfLearningSettings(ts),
    ai_signal_snapshots: [],
    ai_signal_results: [],
    ai_market_contexts: [],
    ai_trade_analysis: [],
    ai_pattern_statistics: [],
    ai_knowledge_base: [],
    ai_knowledge_versions: [],
    ai_strategy_performance: [],
    ai_model_versions: [],
    ai_model_metrics: [],
    ai_training_jobs: [],
    ai_validation_runs: [],
    ai_shadow_predictions: [],
    ai_counterfactual_results: [],
    ai_drift_events: [],
    ai_learning_logs: [],
    ai_audit_logs: [],
    workerHealth: {
      status: 'IDLE',
      lastTickUtc: null,
      lastBatchLearningUtc: null,
      lastValidationUtc: null,
      lastDriftCheckUtc: null,
      pendingVerificationCount: 0,
      lastError: null,
    },
  };
}

// =========================================================================
// 1. Payout & Expected Value Engine
// =========================================================================

export function calculateBreakEvenWinRate(payoutPct: number | null): number | null {
  if (payoutPct === null || !Number.isFinite(payoutPct) || payoutPct <= 0) return null;
  const ratio = payoutPct / 100;
  return round(1 / (1 + ratio), 4);
}

export function calculateExpectedValue(params: {
  winProbability: number | null;
  lossProbability?: number | null;
  payoutPct: number | null;
}): { ev: number | null; breakEven: number | null; status: 'VALID' | 'UNKNOWN_PAYOUT' | 'UNKNOWN_PROB' } {
  const breakEven = calculateBreakEvenWinRate(params.payoutPct);
  if (breakEven === null || params.payoutPct === null) {
    return { ev: null, breakEven: null, status: 'UNKNOWN_PAYOUT' };
  }
  if (
    params.winProbability === null ||
    !Number.isFinite(params.winProbability) ||
    params.winProbability < 0 ||
    params.winProbability > 1
  ) {
    return { ev: null, breakEven, status: 'UNKNOWN_PROB' };
  }
  const pWin = clamp(params.winProbability, 0, 1);
  const pLoss =
    params.lossProbability !== undefined &&
    params.lossProbability !== null &&
    Number.isFinite(params.lossProbability)
      ? clamp(params.lossProbability, 0, 1 - pWin)
      : clamp(1 - pWin, 0, 1);
  const netPayoutRatio = params.payoutPct / 100;
  return {
    ev: round(pWin * netPayoutRatio - pLoss, 4),
    breakEven,
    status: 'VALID',
  };
}

export function wilsonHalfWidth(wins: number, total: number, z = 1.96): number | null {
  if (total <= 0) return null;
  const p = clamp(wins / total, 0, 1);
  const denom = 1 + (z * z) / total;
  const half = (z * Math.sqrt((p * (1 - p)) / total + (z * z) / (4 * total * total))) / denom;
  return round(half, 4);
}

export function classifyEvidenceStrength(independentSamples: number): EvidenceStrength {
  if (independentSamples >= 30) return 'STRONG';
  if (independentSamples >= 12) return 'MODERATE';
  if (independentSamples >= 4) return 'WEAK';
  return 'INSUFFICIENT';
}

// =========================================================================
// 2. Technical Indicators & Market Regime Detection (Zero Volume Fabrication)
// =========================================================================

function calcEma(values: number[], period: number): number | null {
  if (values.length < period || period <= 0) return null;
  const k = 2 / (period + 1);
  let ema = values.slice(0, period).reduce((a, b) => a + b, 0) / period;
  for (let i = period; i < values.length; i++) {
    ema = values[i] * k + ema * (1 - k);
  }
  return ema;
}

function calcRsi(closes: number[], period = 14): number | null {
  if (closes.length < period + 1) return null;
  let gains = 0;
  let losses = 0;
  for (let i = 1; i <= period; i++) {
    const diff = closes[i] - closes[i - 1];
    if (diff >= 0) gains += diff;
    else losses -= diff;
  }
  let avgGain = gains / period;
  let avgLoss = losses / period;
  for (let i = period + 1; i < closes.length; i++) {
    const diff = closes[i] - closes[i - 1];
    avgGain = (avgGain * (period - 1) + (diff > 0 ? diff : 0)) / period;
    avgLoss = (avgLoss * (period - 1) + (diff < 0 ? -diff : 0)) / period;
  }
  if (avgLoss < EPS) return 100;
  const rs = avgGain / avgLoss;
  return round(100 - 100 / (1 + rs), 2);
}

function calcAtrPct(candles: CandleWindowItem[], period = 14): number | null {
  if (candles.length < period + 1) return null;
  const trs: number[] = [];
  for (let i = 1; i < candles.length; i++) {
    const c = candles[i];
    const p = candles[i - 1];
    const tr = Math.max(c.high - c.low, Math.abs(c.high - p.close), Math.abs(c.low - p.close));
    trs.push(tr);
  }
  const recent = trs.slice(-period);
  const atr = recent.reduce((a, b) => a + b, 0) / recent.length;
  const lastClose = candles[candles.length - 1].close;
  if (lastClose <= EPS) return null;
  return round((atr / lastClose) * 100, 4);
}

function calcAdx14(candles: CandleWindowItem[]): number | null {
  if (candles.length < 29) return null;
  const trList: number[] = [];
  const plusDm: number[] = [];
  const minusDm: number[] = [];
  for (let i = 1; i < candles.length; i++) {
    const c = candles[i];
    const p = candles[i - 1];
    trList.push(Math.max(c.high - c.low, Math.abs(c.high - p.close), Math.abs(c.low - p.close)));
    const up = c.high - p.high;
    const dn = p.low - c.low;
    plusDm.push(up > dn && up > 0 ? up : 0);
    minusDm.push(dn > up && dn > 0 ? dn : 0);
  }
  const period = 14;
  let trS = trList.slice(0, period).reduce((a, b) => a + b, 0);
  let pS = plusDm.slice(0, period).reduce((a, b) => a + b, 0);
  let mS = minusDm.slice(0, period).reduce((a, b) => a + b, 0);
  const dxList: number[] = [];
  for (let i = period; i < trList.length; i++) {
    trS = trS - trS / period + trList[i];
    pS = pS - pS / period + plusDm[i];
    mS = mS - mS / period + minusDm[i];
    const pDi = trS > EPS ? (pS / trS) * 100 : 0;
    const mDi = trS > EPS ? (mS / trS) * 100 : 0;
    const sum = pDi + mDi;
    dxList.push(sum > EPS ? (Math.abs(pDi - mDi) / sum) * 100 : 0);
  }
  if (dxList.length < period) return null;
  const adx = dxList.slice(-period).reduce((a, b) => a + b, 0) / period;
  return round(adx, 2);
}

export function detectMarketRegime(input: {
  signalId: string;
  symbol: string;
  marketType: MarketKind;
  timeframeSec: number;
  candles: CandleWindowItem[];
  direction?: SignalDirection | null;
  snrZone?: string;
  candlePatterns?: string[];
  dataQualityScore?: number;
  hintTrend?: string;
  hintVolatility?: string;
  recordedAtUtc?: string;
}): MarketContextRecord {
  const closed = input.candles.filter(
    (c) =>
      c.complete &&
      Number.isFinite(c.open) &&
      Number.isFinite(c.high) &&
      Number.isFinite(c.low) &&
      Number.isFinite(c.close) &&
      c.high >= c.low
  );
  const closes = closed.map((c) => c.close);
  const emaFast = calcEma(closes, 9);
  const emaSlow = calcEma(closes, 21);
  const emaSpreadPct =
    emaFast !== null && emaSlow !== null && Math.abs(emaSlow) > EPS
      ? round(((emaFast - emaSlow) / emaSlow) * 100, 4)
      : null;
  const rsi14 = calcRsi(closes, 14);
  const ema12 = calcEma(closes, 12);
  const ema26 = calcEma(closes, 26);
  const macdLine = ema12 !== null && ema26 !== null ? ema12 - ema26 : null;
  const macdHistogram =
    macdLine !== null && closes.length > 0 && Math.abs(closes[closes.length - 1]) > EPS
      ? round((macdLine / closes[closes.length - 1]) * 100, 4)
      : null;
  const atrPct = calcAtrPct(closed, 14);
  const adx14 = calcAdx14(closed);

  let trendSlope: number | null = null;
  if (closes.length >= 10 && Math.abs(closes[closes.length - 10]) > EPS) {
    trendSlope = round(((closes[closes.length - 1] - closes[closes.length - 10]) / closes[closes.length - 10]) * 100, 4);
  }

  let srDistancePct: number | null = null;
  if (closed.length >= 10) {
    const recent = closed.slice(-20);
    const hi = Math.max(...recent.map((c) => c.high));
    const lo = Math.min(...recent.map((c) => c.low));
    const last = closed[closed.length - 1].close;
    const range = hi - lo;
    if (range > EPS) {
      const distTop = (hi - last) / range;
      const distBot = (last - lo) / range;
      srDistancePct = round(Math.min(distTop, distBot) * 100, 2);
    }
  }

  let bodyToRangeRatio: number | null = null;
  let wickToBodyRatio: number | null = null;
  let momentumScore: number | null = null;
  if (closed.length >= 3) {
    const tail = closed.slice(-3);
    const btr = tail.map((c) => {
      const r = Math.max(c.high - c.low, EPS);
      return Math.abs(c.close - c.open) / r;
    });
    const wtb = tail.map((c) => {
      const b = Math.max(Math.abs(c.close - c.open), EPS);
      const w = c.high - c.low - Math.abs(c.close - c.open);
      return Math.min(8, Math.max(0, w) / b);
    });
    bodyToRangeRatio = round(btr.reduce((a, b) => a + b, 0) / btr.length, 3);
    wickToBodyRatio = round(wtb.reduce((a, b) => a + b, 0) / wtb.length, 3);
    const ret = closed[closed.length - 1].close - closed[closed.length - 3].open;
    const avgRange = tail.reduce((a, c) => a + (c.high - c.low), 0) / tail.length;
    momentumScore = avgRange > EPS ? round(clamp(ret / (avgRange * 3), -1, 1), 3) : 0;
  }

  // Classify Trend independently
  let trendRegime: TrendRegimeLabel = 'UNCERTAIN';
  if (emaSpreadPct !== null && trendSlope !== null) {
    const strong = Math.abs(emaSpreadPct) >= 0.04 || (adx14 !== null && adx14 >= 25);
    if (emaSpreadPct > 0.008 && trendSlope > 0) trendRegime = strong ? 'STRONG_BULLISH' : 'WEAK_BULLISH';
    else if (emaSpreadPct < -0.008 && trendSlope < 0) trendRegime = strong ? 'STRONG_BEARISH' : 'WEAK_BEARISH';
    else if (Math.abs(trendSlope) <= 0.025) trendRegime = 'RANGING';
    else trendRegime = 'SIDEWAYS';
  } else if (input.hintTrend) {
    const ht = input.hintTrend.toUpperCase();
    if (ht.includes('STRONG') && ht.includes('BULL')) trendRegime = 'STRONG_BULLISH';
    else if (ht.includes('BULL')) trendRegime = 'WEAK_BULLISH';
    else if (ht.includes('STRONG') && ht.includes('BEAR')) trendRegime = 'STRONG_BEARISH';
    else if (ht.includes('BEAR')) trendRegime = 'WEAK_BEARISH';
    else if (ht.includes('RANG')) trendRegime = 'RANGING';
    else if (ht.includes('SIDE')) trendRegime = 'SIDEWAYS';
  }

  // Classify Volatility independently
  let volatilityRegime: VolatilityRegimeLabel = 'NORMAL_VOLATILITY';
  if (atrPct !== null) {
    if (atrPct >= 0.14) volatilityRegime = 'HIGH_VOLATILITY';
    else if (atrPct <= 0.025) volatilityRegime = 'LOW_VOLATILITY';
  } else if (input.hintVolatility) {
    const hv = input.hintVolatility.toUpperCase();
    if (hv.includes('HIGH') || hv.includes('EXTREME')) volatilityRegime = 'HIGH_VOLATILITY';
    else if (hv.includes('LOW')) volatilityRegime = 'LOW_VOLATILITY';
  }

  // Classify Structure independently
  let structureRegime: StructureRegimeLabel = 'UNCERTAIN';
  if (closed.length >= 10) {
    const last = closed[closed.length - 1];
    const prior = closed.slice(-11, -1);
    const priorHigh = Math.max(...prior.map((c) => c.high));
    const priorLow = Math.min(...prior.map((c) => c.low));
    const range = Math.max(last.high - last.low, EPS);
    const upperWick = last.high - Math.max(last.open, last.close);
    const lowerWick = Math.min(last.open, last.close) - last.low;
    if ((last.high > priorHigh && last.close < priorHigh && upperWick / range > 0.45) ||
        (last.low < priorLow && last.close > priorLow && lowerWick / range > 0.45)) {
      structureRegime = 'POSSIBLE_FALSE_BREAKOUT';
    } else if (last.close > priorHigh || last.close < priorLow) {
      structureRegime = 'BREAKOUT';
    } else if (trendRegime === 'RANGING' || trendRegime === 'SIDEWAYS') {
      structureRegime = 'RANGING';
    } else if (rsi14 !== null && ((trendRegime.includes('BULLISH') && rsi14 >= 72) || (trendRegime.includes('BEARISH') && rsi14 <= 28))) {
      structureRegime = 'REVERSAL_CANDIDATE';
    } else {
      structureRegime = 'TREND_CONTINUATION';
    }
  } else if (input.snrZone === 'AT_SUPPORT' || input.snrZone === 'AT_RESISTANCE') {
    structureRegime = 'REVERSAL_CANDIDATE';
  } else if (trendRegime === 'RANGING' || trendRegime === 'SIDEWAYS') {
    structureRegime = 'RANGING';
  }

  const dirSign = input.direction === 'CALL' ? 1 : input.direction === 'PUT' ? -1 : 0;
  const dq = clamp((input.dataQualityScore ?? 75) / 100, 0, 1);

  const featureVector = [
    dirSign,
    clamp((trendSlope ?? 0) / 0.2, -3, 3),
    clamp((atrPct ?? 0.06) / 0.1, 0, 4),
    clamp(((rsi14 ?? 50) - 50) / 25, -2, 2),
    clamp((emaSpreadPct ?? 0) / 0.1, -3, 3),
    clamp((macdHistogram ?? 0) / 0.05, -3, 3),
    clamp((adx14 ?? 20) / 50, 0, 2),
    clamp((srDistancePct ?? 25) / 50, 0, 1),
    clamp(momentumScore ?? 0, -1, 1),
    clamp((wickToBodyRatio ?? 1) / 3, 0, 3),
    clamp(bodyToRangeRatio ?? 0.5, 0, 1),
    dq,
  ].map((v) => round(v, 4));

  return {
    id: uid('ctx', input.signalId),
    signalId: input.signalId,
    symbol: input.symbol,
    marketType: input.marketType,
    timeframeSec: input.timeframeSec,
    trendRegime,
    volatilityRegime,
    structureRegime,
    compositeRegime: `${trendRegime}|${volatilityRegime}|${structureRegime}`,
    trendSlope,
    atrPct,
    rsi14,
    emaFast: emaFast !== null ? round(emaFast, 6) : null,
    emaSlow: emaSlow !== null ? round(emaSlow, 6) : null,
    emaSpreadPct,
    macdHistogram,
    adx14,
    srDistancePct,
    momentumScore,
    wickToBodyRatio,
    bodyToRangeRatio,
    snrZone: input.snrZone ?? 'MID_RANGE',
    candlePatterns: input.candlePatterns ?? [],
    volumeAvailable: false,
    featureVector,
    recordedAtUtc: input.recordedAtUtc ?? nowIso(),
  };
}

// =========================================================================
// 3. Immutable Snapshot & Automatic Result Verification Engine
// =========================================================================

export function createSignalSnapshot(params: {
  signalId: string;
  userId: string;
  strategyScope?: string;
  symbol: string;
  marketName: string;
  marketType: MarketKind;
  timeframeSec: number;
  expirySec: number;
  entryTimeSec: number;
  entryPrice: number;
  payoutPct: number | null;
  originalStrategyDirection: SignalDirection;
  publishedDirection: SignalDirection | null;
  aiAdjustedDirection?: SignalDirection | null;
  finalDecision: AiDecision;
  originalConfidence: number;
  calibratedConfidence?: number | null;
  buyProbability?: number | null;
  sellProbability?: number | null;
  drawProbability?: number | null;
  marketTrend: string;
  marketStructure: string;
  marketRegime: string;
  volatility?: number | null;
  momentum?: number | null;
  candlePatterns?: string[];
  supportLevel?: number | null;
  resistanceLevel?: number | null;
  indicatorValues?: Record<string, number | string | null>;
  candleWindow?: CandleWindowItem[];
  candleComplete: boolean;
  priceFeedFreshnessMs?: number | null;
  dataQualityScore: number;
  strategyName: string;
  strategyVersion?: string;
  modelVersion?: string;
  knowledgeVersion?: number;
  appliedKnowledgeIds?: string[];
  decisionReasonCodes?: string[];
  rejectionReasonCodes?: string[];
  dataOrigin?: DataOrigin;
  operatingModeAtDecision: AiOperatingMode;
  generatedAtMs?: number;
}): AiSignalSnapshot {
  const genMs = params.generatedAtMs ?? Date.now();
  const entryUtc = nowIso(params.entryTimeSec * 1000);
  const expirySec = params.entryTimeSec + Math.max(1, params.expirySec);
  const expiryUtc = nowIso(expirySec * 1000);
  const pForEv = params.calibratedConfidence ?? null;
  const evCalc = calculateExpectedValue({
    winProbability: pForEv !== null ? clamp(pForEv, 0, 1) : null,
    payoutPct: params.payoutPct,
  });

  return {
    signalId: params.signalId,
    userId: params.userId,
    strategyScope: params.strategyScope ?? 'GLOBAL',
    symbol: params.symbol,
    marketName: params.marketName,
    marketType: params.marketType,
    timeframeSec: params.timeframeSec,
    expirySec: params.expirySec,
    generatedAtUtc: nowIso(genMs),
    generatedAtMs: genMs,
    entryTimestampUtc: entryUtc,
    entryTimeSec: params.entryTimeSec,
    expectedExpiryUtc: expiryUtc,
    expectedExpirySec: expirySec,
    entryPrice: params.entryPrice,
    payoutPct: params.payoutPct,
    publishedDirection: params.publishedDirection,
    originalStrategyDirection: params.originalStrategyDirection,
    aiAdjustedDirection: params.aiAdjustedDirection ?? params.publishedDirection,
    finalDecision: params.finalDecision,
    originalConfidence: round(clamp(params.originalConfidence, 0, 100), 2),
    calibratedConfidence:
      params.calibratedConfidence !== undefined && params.calibratedConfidence !== null
        ? round(clamp(params.calibratedConfidence, 0, 1), 4)
        : null,
    buyProbability: params.buyProbability ?? null,
    sellProbability: params.sellProbability ?? null,
    drawProbability: params.drawProbability ?? null,
    expectedValue: evCalc.ev,
    breakEvenWinRate: evCalc.breakEven,
    marketTrend: params.marketTrend,
    marketStructure: params.marketStructure,
    marketRegime: params.marketRegime,
    volatility: params.volatility ?? null,
    momentum: params.momentum ?? null,
    candlePatterns: params.candlePatterns ?? [],
    supportLevel: params.supportLevel ?? null,
    resistanceLevel: params.resistanceLevel ?? null,
    indicatorValues: params.indicatorValues ?? {},
    candleWindow: (params.candleWindow ?? []).slice(-30),
    candleComplete: params.candleComplete,
    priceFeedFreshnessMs: params.priceFeedFreshnessMs ?? null,
    dataQualityScore: round(clamp(params.dataQualityScore, 0, 100), 1),
    strategyName: params.strategyName,
    strategyVersion: params.strategyVersion ?? '1.0.0',
    modelVersion: params.modelVersion ?? 'baseline-v1',
    knowledgeVersion: params.knowledgeVersion ?? 1,
    appliedKnowledgeIds: params.appliedKnowledgeIds ?? [],
    decisionReasonCodes: params.decisionReasonCodes ?? [],
    rejectionReasonCodes: params.rejectionReasonCodes ?? [],
    dataOrigin: params.dataOrigin ?? 'SIMULATED',
    operatingModeAtDecision: params.operatingModeAtDecision,
    immutable: true,
    createdAtUtc: nowIso(genMs),
  };
}

/**
 * Automatic idempotent settlement verification.
 * NEVER converts missing expiry price into LOSS.
 * NEVER substitutes current live price for missing historical expiry price.
 */
export function verifySignalSettlement(params: {
  snapshot: AiSignalSnapshot;
  verifiedSettlementPrice: number | null;
  settlementTimestampSec: number | null;
  instrumentVerified: boolean;
  marketTypeVerified: boolean;
  feedFreshAtSettlement: boolean;
  dataSource: string;
  outcomeType?: DataOrigin;
  explicitOutcome?: AiResultStatus;
  rawOutcomeLabel?: string | null;
  nowMs?: number;
  existingAttemptCount?: number;
}): AiSignalResult {
  const { snapshot } = params;
  const nowMs = params.nowMs ?? Date.now();
  const attemptCount = (params.existingAttemptCount ?? 0) + 1;

  const makeResult = (
    status: AiResultStatus,
    opts: {
      excluded: boolean;
      exclusionReason: string | null;
      netPnlUnit: number | null;
      integrityOk: boolean;
    }
  ): AiSignalResult => ({
    resultId: `res_${snapshot.signalId}`,
    signalId: snapshot.signalId,
    status,
    outcomeType: params.outcomeType ?? snapshot.dataOrigin,
    entryPriceVerified: Number.isFinite(snapshot.entryPrice) && snapshot.entryPrice > 0 ? snapshot.entryPrice : null,
    settlementPrice:
      params.verifiedSettlementPrice !== null && Number.isFinite(params.verifiedSettlementPrice)
        ? params.verifiedSettlementPrice
        : null,
    entryTimestampVerifiedUtc: snapshot.entryTimestampUtc,
    expiryTimestampVerifiedUtc:
      params.settlementTimestampSec !== null ? nowIso(params.settlementTimestampSec * 1000) : null,
    dataSource: params.dataSource,
    priceIntegrityOk: opts.integrityOk,
    feedFreshAtSettlement: params.feedFreshAtSettlement,
    excludedFromTraining: opts.excluded,
    exclusionReason: opts.exclusionReason,
    netPnlUnit: opts.netPnlUnit,
    rawOutcomeLabel: params.rawOutcomeLabel ?? status,
    settledAtUtc: nowIso(nowMs),
    settledAtMs: nowMs,
    attemptCount,
  });

  if (params.explicitOutcome === 'CANCELLED') {
    return makeResult('CANCELLED', {
      excluded: true,
      exclusionReason: 'Signal cancelled before settlement',
      netPnlUnit: null,
      integrityOk: true,
    });
  }

  if (!params.instrumentVerified || !params.marketTypeVerified) {
    return makeResult('INVALID', {
      excluded: true,
      exclusionReason: 'Instrument or market type verification failed',
      netPnlUnit: null,
      integrityOk: false,
    });
  }

  if (params.explicitOutcome && ['WIN', 'LOSS', 'DRAW', 'INVALID', 'UNKNOWN', 'DATA_ERROR'].includes(params.explicitOutcome)) {
    const payoutRatio = snapshot.payoutPct !== null && snapshot.payoutPct > 0 ? snapshot.payoutPct / 100 : 0.8;
    const isResolved = params.explicitOutcome === 'WIN' || params.explicitOutcome === 'LOSS' || params.explicitOutcome === 'DRAW';
    const pnl =
      params.explicitOutcome === 'WIN'
        ? round(payoutRatio, 4)
        : params.explicitOutcome === 'LOSS'
        ? -1
        : params.explicitOutcome === 'DRAW'
        ? 0
        : null;
    return makeResult(params.explicitOutcome, {
      excluded: !isResolved,
      exclusionReason: isResolved ? null : `Unreliable outcome status: ${params.explicitOutcome}`,
      netPnlUnit: pnl,
      integrityOk: isResolved,
    });
  }

  // Missing price check — strictly returns DATA_ERROR / UNKNOWN, NEVER LOSS
  if (
    params.verifiedSettlementPrice === null ||
    !Number.isFinite(params.verifiedSettlementPrice) ||
    params.verifiedSettlementPrice <= 0
  ) {
    return makeResult('DATA_ERROR', {
      excluded: true,
      exclusionReason: 'Missing verified settlement price at expiry timestamp',
      netPnlUnit: null,
      integrityOk: false,
    });
  }

  if (params.settlementTimestampSec === null || params.settlementTimestampSec < snapshot.expectedExpirySec - 2) {
    return makeResult('PENDING', {
      excluded: true,
      exclusionReason: 'Expiry timestamp not yet reached or unconfirmed',
      netPnlUnit: null,
      integrityOk: false,
    });
  }

  if (Math.abs(params.settlementTimestampSec - snapshot.expectedExpirySec) > Math.max(90, snapshot.expirySec * 1.5)) {
    return makeResult('UNKNOWN', {
      excluded: true,
      exclusionReason: 'Settlement timestamp drifted outside allowed expiry window (stale substitute blocked)',
      netPnlUnit: null,
      integrityOk: false,
    });
  }

  const direction = snapshot.publishedDirection ?? snapshot.originalStrategyDirection;
  const entry = snapshot.entryPrice;
  const exit = params.verifiedSettlementPrice;
  const payoutRatio = snapshot.payoutPct !== null && snapshot.payoutPct > 0 ? snapshot.payoutPct / 100 : 0.8;

  if (Math.abs(exit - entry) < EPS) {
    return makeResult('DRAW', {
      excluded: false,
      exclusionReason: null,
      netPnlUnit: 0,
      integrityOk: true,
    });
  }

  const won = direction === 'CALL' ? exit > entry : exit < entry;
  return makeResult(won ? 'WIN' : 'LOSS', {
    excluded: false,
    exclusionReason: null,
    netPnlUnit: won ? round(payoutRatio, 4) : -1,
    integrityOk: true,
  });
}

// =========================================================================
// 4. Structured Post-Trade Analysis Engine (WIN & LOSS Investigation)
// =========================================================================

export function analyzeSettledTrade(params: {
  snapshot: AiSignalSnapshot;
  result: AiSignalResult;
  context: MarketContextRecord | null;
  nowMs?: number;
}): AiTradeAnalysis {
  const { snapshot, result, context } = params;
  const nowMs = params.nowMs ?? Date.now();
  const findings: AnalysisFinding[] = [];
  const dir = snapshot.publishedDirection ?? snapshot.originalStrategyDirection;
  const trendUpper = (context?.trendRegime ?? snapshot.marketTrend ?? 'UNCERTAIN').toUpperCase();
  const volUpper = context?.volatilityRegime ?? 'NORMAL_VOLATILITY';
  const structUpper = context?.structureRegime ?? 'UNCERTAIN';
  const snrUpper = (context?.snrZone ?? 'MID_RANGE').toUpperCase();
  const rsi = context?.rsi14 ?? null;

  const isCounterTrend =
    (dir === 'CALL' && trendUpper.includes('BEAR')) ||
    (dir === 'PUT' && trendUpper.includes('BULL'));

  const indicatorObs: Record<string, number | string | null> = {
    trend: trendUpper,
    volatility: volUpper,
    structure: structUpper,
    snrZone: snrUpper,
    rsi14: rsi,
    adx14: context?.adx14 ?? null,
    emaSpreadPct: context?.emaSpreadPct ?? null,
    dataQualityScore: snapshot.dataQualityScore,
    originalConfidence: snapshot.originalConfidence,
  };

  if (result.status === 'WIN') {
    if (!isCounterTrend && !trendUpper.includes('UNCERTAIN') && !trendUpper.includes('RANG')) {
      findings.push({
        reasonCode: 'TREND_ALIGNED',
        observedFact: `Direction ${dir} aligned with observed regime ${trendUpper}.`,
        inferredExplanation: 'Trend direction likely supported directional follow-through.',
        supportingEvidence: [`Trend: ${trendUpper}`, `Structure: ${structUpper}`],
        evidenceStrength: 'MODERATE',
        indicatorObservations: indicatorObs,
        alternativeExplanation: 'Single win may still reflect short-term random noise.',
        suggestedResearchAction: 'Track alignment rate across ≥12 independent samples.',
        uncertaintyStatus: 'UNCERTAIN_INFERENCE',
      });
    }
    if (snrUpper === 'AT_SUPPORT' && dir === 'CALL' || snrUpper === 'AT_RESISTANCE' && dir === 'PUT') {
      findings.push({
        reasonCode: 'SR_HELD_AS_EXPECTED',
        observedFact: `${dir} entry occurred near ${snrUpper} and settled WIN.`,
        inferredExplanation: 'Key level appeared to hold over the selected expiry.',
        supportingEvidence: [`Zone: ${snrUpper}`, `Expiry: ${snapshot.expirySec}s`],
        evidenceStrength: 'WEAK',
        indicatorObservations: indicatorObs,
        alternativeExplanation: 'Price could have bounced purely from variance.',
        suggestedResearchAction: 'Log independent S/R rejection counts before boosting weight.',
        uncertaintyStatus: 'UNCERTAIN_INFERENCE',
      });
    }
    const potentiallyAccidental =
      isCounterTrend || volUpper === 'HIGH_VOLATILITY' || snapshot.dataQualityScore < 65 || !snapshot.candleComplete;
    if (potentiallyAccidental) {
      findings.push({
        reasonCode: 'POSSIBLY_ACCIDENTAL_WIN',
        observedFact: `WIN occurred despite risk factors (${[
          isCounterTrend ? 'counter-trend' : '',
          volUpper === 'HIGH_VOLATILITY' ? 'high volatility' : '',
          !snapshot.candleComplete ? 'incomplete candle' : '',
          snapshot.dataQualityScore < 65 ? `low quality ${snapshot.dataQualityScore}` : '',
        ].filter(Boolean).join(', ')}).`,
        inferredExplanation: 'Winning outcome does NOT validate entering under elevated risk conditions.',
        supportingEvidence: [`Confidence: ${snapshot.originalConfidence}%`, `DataQ: ${snapshot.dataQualityScore}`],
        evidenceStrength: 'MODERATE',
        indicatorObservations: indicatorObs,
        alternativeExplanation: 'Variance favored direction on this single bar.',
        suggestedResearchAction: 'Do NOT raise strategy weight based on this win.',
        uncertaintyStatus: 'UNCERTAIN_INFERENCE',
      });
    }
    if (findings.length === 0) {
      findings.push({
        reasonCode: 'THESIS_CONSISTENT',
        observedFact: `Trade settled WIN at ${result.settlementPrice ?? 'verified price'} (${result.outcomeType}).`,
        inferredExplanation: 'Result matched the entry thesis within normal market behavior.',
        supportingEvidence: [`Entry: ${snapshot.entryPrice}`, `Exit: ${result.settlementPrice}`],
        evidenceStrength: 'WEAK',
        indicatorObservations: indicatorObs,
        alternativeExplanation: 'Single sample is insufficient to prove causal edge.',
        suggestedResearchAction: 'Continue collecting independent out-of-sample evidence.',
        uncertaintyStatus: 'INSUFFICIENT_EVIDENCE',
      });
    }
  } else if (result.status === 'LOSS') {
    if (!snapshot.candleComplete) {
      findings.push({
        reasonCode: 'INCOMPLETE_CANDLE_USAGE',
        observedFact: 'Snapshot indicates decision used an unclosed/incomplete candle.',
        inferredExplanation: 'Forming candle wicks can reverse before bar close.',
        supportingEvidence: ['candleComplete=false'],
        evidenceStrength: 'STRONG',
        indicatorObservations: indicatorObs,
        alternativeExplanation: 'Price could still have reversed after bar close.',
        suggestedResearchAction: 'Enforce closed-candle entry confirmation.',
        uncertaintyStatus: 'DEFINITE_DATA_FACT',
      });
    }
    if (snapshot.priceFeedFreshnessMs !== null && snapshot.priceFeedFreshnessMs > 4000) {
      findings.push({
        reasonCode: 'PRICE_FEED_DELAY',
        observedFact: `Feed latency at decision was ${snapshot.priceFeedFreshnessMs}ms.`,
        inferredExplanation: 'Stale entry quote reduces timing precision on short expiries.',
        supportingEvidence: [`latency=${snapshot.priceFeedFreshnessMs}ms`],
        evidenceStrength: 'MODERATE',
        indicatorObservations: indicatorObs,
        alternativeExplanation: 'Market may have moved independently of quote lag.',
        suggestedResearchAction: 'Reject entries when feed freshness exceeds 2500ms.',
        uncertaintyStatus: 'DEFINITE_DATA_FACT',
      });
    }
    if (isCounterTrend) {
      findings.push({
        reasonCode: 'WRONG_TREND_DETECTION',
        observedFact: `Signal ${dir} opposed detected trend ${trendUpper}.`,
        inferredExplanation: 'Fading an active directional move lowers win probability without strong rejection.',
        supportingEvidence: [`Dir: ${dir}`, `Trend: ${trendUpper}`],
        evidenceStrength: 'MODERATE',
        indicatorObservations: indicatorObs,
        alternativeExplanation: 'Could be normal variance near a turning point.',
        suggestedResearchAction: 'Test additional MTF confirmation filter in candidate rule.',
        uncertaintyStatus: 'UNCERTAIN_INFERENCE',
      });
    }
    if (volUpper === 'HIGH_VOLATILITY') {
      findings.push({
        reasonCode: 'EXCESSIVE_VOLATILITY',
        observedFact: `ATR regime classified HIGH_VOLATILITY (${context?.atrPct ?? 'elevated'}%).`,
        inferredExplanation: 'Wide erratic candles increase random expiry reversals.',
        supportingEvidence: [`Volatility: ${volUpper}`, `Wick/Body: ${context?.wickToBodyRatio ?? 'n/a'}`],
        evidenceStrength: 'MODERATE',
        indicatorObservations: indicatorObs,
        alternativeExplanation: 'Normal statistical variance inside volatile session.',
        suggestedResearchAction: 'Evaluate volatility ceiling across ≥12 samples.',
        uncertaintyStatus: 'UNCERTAIN_INFERENCE',
      });
    }
    if (structUpper === 'POSSIBLE_FALSE_BREAKOUT') {
      findings.push({
        reasonCode: 'FALSE_BREAKOUT',
        observedFact: 'Candle wick swept prior extreme and closed back inside range.',
        inferredExplanation: 'Breakout lacked sustained follow-through.',
        supportingEvidence: [`Structure: ${structUpper}`],
        evidenceStrength: 'MODERATE',
        indicatorObservations: indicatorObs,
        alternativeExplanation: 'Liquidity sweep prior to delayed move.',
        suggestedResearchAction: 'Wait for retest confirmation before breakout entries.',
        uncertaintyStatus: 'UNCERTAIN_INFERENCE',
      });
    }
    if (snrUpper === 'AT_SUPPORT' || snrUpper === 'AT_RESISTANCE') {
      findings.push({
        reasonCode: 'SR_FAILURE',
        observedFact: `Price closed against ${dir} at ${snrUpper}.`,
        inferredExplanation: 'Support/Resistance level broke through instead of rejecting.',
        supportingEvidence: [`Zone: ${snrUpper}`],
        evidenceStrength: 'WEAK',
        indicatorObservations: indicatorObs,
        alternativeExplanation: 'Short expiry caught temporary excursion past zone.',
        suggestedResearchAction: 'Require closed rejection candle away from zone.',
        uncertaintyStatus: 'UNCERTAIN_INFERENCE',
      });
    }
    if (snapshot.originalConfidence >= 78 && snapshot.calibratedConfidence !== null && snapshot.calibratedConfidence < 0.6) {
      findings.push({
        reasonCode: 'MODEL_OVERCONFIDENCE',
        observedFact: `Raw confidence ${snapshot.originalConfidence}% exceeded calibrated probability ${round(snapshot.calibratedConfidence * 100, 1)}%.`,
        inferredExplanation: 'Unscaled heuristic score overstated edge.',
        supportingEvidence: [`Raw: ${snapshot.originalConfidence}%`, `Calibrated: ${round(snapshot.calibratedConfidence * 100, 1)}%`],
        evidenceStrength: 'STRONG',
        indicatorObservations: indicatorObs,
        alternativeExplanation: 'Calibration sample may reflect different regime.',
        suggestedResearchAction: 'Rely on Platt-calibrated probability instead of raw score.',
        uncertaintyStatus: 'DEFINITE_DATA_FACT',
      });
    }
    if (findings.length === 0) {
      // Honest uncertainty: NEVER fabricate a definite loss explanation without evidence
      findings.push({
        reasonCode: context ? 'NORMAL_STATISTICAL_VARIANCE' : 'INSUFFICIENT_EVIDENCE',
        observedFact: `Trade settled LOSS (${snapshot.entryPrice} → ${result.settlementPrice ?? 'verified'}). No clear rule violation observed.`,
        inferredExplanation: context
          ? 'Even positive-expectancy strategies lose 25%–45% of trades due to ordinary statistical variance.'
          : 'Historical indicator window was unavailable at analysis time; cannot establish cause.',
        supportingEvidence: [`Origin: ${result.outcomeType}`, `Confidence: ${snapshot.originalConfidence}%`],
        evidenceStrength: 'INSUFFICIENT',
        indicatorObservations: indicatorObs,
        alternativeExplanation: 'Unobserved micro-structure shift or random OTC movement.',
        suggestedResearchAction: 'Do NOT change rules from this isolated loss. Accumulate more samples.',
        uncertaintyStatus: 'INSUFFICIENT_EVIDENCE',
      });
    }
  } else {
    findings.push({
      reasonCode: result.status === 'DRAW' ? 'NORMAL_STATISTICAL_VARIANCE' : 'UNKNOWN_CAUSE',
      observedFact: `Result recorded as ${result.status}.`,
      inferredExplanation:
        result.status === 'DRAW'
          ? 'Entry and settlement prices matched within tolerance; stake refunded.'
          : 'Outcome excluded from model training to protect statistical integrity.',
      supportingEvidence: [result.exclusionReason ?? `status=${result.status}`],
      evidenceStrength: 'INSUFFICIENT',
      indicatorObservations: indicatorObs,
      alternativeExplanation: 'No directional conclusion drawn.',
      suggestedResearchAction: 'Keep invalid/unknown outcomes excluded from training.',
      uncertaintyStatus: 'INSUFFICIENT_EVIDENCE',
    });
  }

  const primary: AnalysisReasonCode = findings[0]?.reasonCode ?? 'UNKNOWN_CAUSE';
  const isWin = result.status === 'WIN';
  const summaryEn = `${snapshot.marketName} ${dir} (${result.status}): ${primary.replace(/_/g, ' ')}. ${findings[0]?.inferredExplanation ?? ''}`.trim();
  const summaryBn = isWin
    ? `${snapshot.marketName} ${dir} জিতেছে (${primary.replace(/_/g, ' ')}) — একক জয়ে কৌশল স্থায়ীভাবে বাড়ানো হবে না।`
    : result.status === 'LOSS'
    ? `${snapshot.marketName} ${dir} হেরেছে (${primary.replace(/_/g, ' ')}) — এটি শুধু পর্যবেক্ষণে যোগ হয়েছে; একক লসে অন্ধ রিভার্সাল বা নিয়ম পরিবর্তন করা হবে না।`
    : `${snapshot.marketName} ${dir} ফলাফল: ${result.status}।`;

  return {
    analysisId: `anl_${snapshot.signalId}`,
    signalId: snapshot.signalId,
    outcome: result.status,
    direction: dir,
    symbol: snapshot.symbol,
    marketType: snapshot.marketType,
    setupType: snapshot.strategyName,
    findings,
    primaryReasonCode: primary,
    summaryEn,
    summaryBn,
    wasPotentiallyAccidentalWin: findings.some((f) => f.reasonCode === 'POSSIBLY_ACCIDENTAL_WIN'),
    confidenceJustified:
      snapshot.calibratedConfidence !== null
        ? isWin
          ? snapshot.calibratedConfidence >= 0.55
          : snapshot.calibratedConfidence < 0.72
        : null,
    llmNarrative: null,
    analyzedAtUtc: nowIso(nowMs),
    analyzedAtMs: nowMs,
  };
}

// =========================================================================
// 5. Historical Pattern Similarity Engine (OTC/REAL Isolated, Deduped Windows)
// =========================================================================

function euclideanDistance(a: number[], b: number[]): number {
  const len = Math.min(a.length, b.length);
  if (len === 0) return Infinity;
  let sum = 0;
  for (let i = 0; i < len; i++) {
    const d = a[i] - b[i];
    sum += d * d;
  }
  return Math.sqrt(sum / len);
}

/**
 * Deduplicates overlapping signal windows so close timestamps don't inflate sample counts.
 */
export function countIndependentSamples(
  items: Array<{ entryTimeSec: number; expirySec: number }>
): number {
  if (items.length === 0) return 0;
  const sorted = [...items].sort((a, b) => a.entryTimeSec - b.entryTimeSec);
  let count = 1;
  let lastEnd = sorted[0].entryTimeSec + Math.max(60, sorted[0].expirySec);
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i].entryTimeSec >= lastEnd) {
      count += 1;
      lastEnd = sorted[i].entryTimeSec + Math.max(60, sorted[i].expirySec);
    }
  }
  return count;
}

export function findSimilarHistoricalPatterns(params: {
  queryContext: MarketContextRecord;
  timeframeSec: number;
  expirySec: number;
  payoutPct: number | null;
  snapshots: AiSignalSnapshot[];
  results: AiSignalResult[];
  contexts: MarketContextRecord[];
  analyses: AiTradeAnalysis[];
  knowledge: AiKnowledgeRecord[];
  maxTimeCutoffSec?: number; // Enforces zero look-ahead when backtesting
  minIndependentSamples?: number;
}): PatternSimilarityResult {
  const resultBySignal = new Map(params.results.map((r) => [r.signalId, r]));
  const contextBySignal = new Map(params.contexts.map((c) => [c.signalId, c]));
  const analysisBySignal = new Map(params.analyses.map((a) => [a.signalId, a]));

  const minSamples = params.minIndependentSamples ?? 4;

  // Strictly isolate marketType (OTC vs REAL), timeframe, and non-excluded verified results
  const candidates: Array<{
    snap: AiSignalSnapshot;
    res: AiSignalResult;
    dist: number;
    sim: number;
  }> = [];

  for (const snap of params.snapshots) {
    if (snap.marketType !== params.queryContext.marketType) continue; // Strict OTC/REAL isolation
    if (snap.timeframeSec !== params.timeframeSec) continue;
    if (params.maxTimeCutoffSec !== undefined && snap.expectedExpirySec > params.maxTimeCutoffSec) continue;
    const res = resultBySignal.get(snap.signalId);
    if (!res || res.excludedFromTraining) continue;
    if (res.status !== 'WIN' && res.status !== 'LOSS' && res.status !== 'DRAW') continue;
    const ctx = contextBySignal.get(snap.signalId);
    if (!ctx) continue;

    // Exclude raw direction index 0 so we can compute independent BUY and SELL rates
    const qVec = params.queryContext.featureVector.slice(1);
    const hVec = ctx.featureVector.slice(1);
    const dist = euclideanDistance(qVec, hVec);
    if (!Number.isFinite(dist)) continue;
    const sim = round(1 / (1 + dist), 4);
    if (sim >= 0.42) {
      candidates.push({ snap, res, dist, sim });
    }
  }

  candidates.sort((a, b) => a.dist - b.dist);
  const top = candidates.slice(0, 40);
  const indep = countIndependentSamples(top.map((t) => t.snap));

  if (indep < minSamples) {
    return {
      status: 'INSUFFICIENT_HISTORY',
      matchingSampleCount: top.length,
      independentSampleCount: indep,
      similarityScore: top.length > 0 ? round(top.reduce((s, x) => s + x.sim, 0) / top.length, 3) : null,
      historicalBuyWinRate: null,
      historicalSellWinRate: null,
      drawRate: null,
      historicalExpectedValue: null,
      recentPerformanceWinRate: null,
      uncertaintyHalfWidth: null,
      patternStability: null,
      relevantKnowledgeIds: [],
      historicalFailureReasons: [],
    };
  }

  let buyW = 0, buyL = 0, sellW = 0, sellL = 0, draws = 0;
  const reasonMap: Record<string, number> = {};
  for (const item of top) {
    const d = item.snap.publishedDirection ?? item.snap.originalStrategyDirection;
    if (item.res.status === 'DRAW') {
      draws++;
      continue;
    }
    if (d === 'CALL') {
      if (item.res.status === 'WIN') buyW++;
      else buyL++;
    } else {
      if (item.res.status === 'WIN') sellW++;
      else sellL++;
    }
    if (item.res.status === 'LOSS') {
      const anl = analysisBySignal.get(item.snap.signalId);
      if (anl) reasonMap[anl.primaryReasonCode] = (reasonMap[anl.primaryReasonCode] ?? 0) + 1;
    }
  }

  const buyTotal = buyW + buyL;
  const sellTotal = sellW + sellL;
  const allTotal = buyTotal + sellTotal;
  const recentSlice = [...top].sort((a, b) => b.snap.entryTimeSec - a.snap.entryTimeSec).slice(0, 10);
  const recentWins = recentSlice.filter((x) => x.res.status === 'WIN').length;
  const recentResolved = recentSlice.filter((x) => x.res.status === 'WIN' || x.res.status === 'LOSS').length;
  const overallWinRate = allTotal > 0 ? (buyW + sellW) / allTotal : null;
  const ev = calculateExpectedValue({
    winProbability: overallWinRate,
    payoutPct: params.payoutPct,
  });

  const relevantK = params.knowledge
    .filter(
      (k) =>
        k.marketType === params.queryContext.marketType &&
        (k.marketRegime === 'ALL' || k.marketRegime === params.queryContext.trendRegime) &&
        (k.status === 'ACTIVE' || k.status === 'APPROVED' || k.status === 'VALIDATED')
    )
    .map((k) => k.knowledgeId)
    .slice(0, 8);

  const halfW = wilsonHalfWidth(buyW + sellW, indep);
  const stability =
    recentResolved >= 4 && overallWinRate !== null
      ? round(1 - Math.abs(recentWins / recentResolved - overallWinRate), 3)
      : 0.5;

  return {
    status: 'MATCHED',
    matchingSampleCount: top.length,
    independentSampleCount: indep,
    similarityScore: round(top.reduce((s, x) => s + x.sim, 0) / top.length, 3),
    historicalBuyWinRate: buyTotal > 0 ? round(buyW / buyTotal, 4) : null,
    historicalSellWinRate: sellTotal > 0 ? round(sellW / sellTotal, 4) : null,
    drawRate: top.length > 0 ? round(draws / top.length, 4) : null,
    historicalExpectedValue: ev.ev,
    recentPerformanceWinRate: recentResolved > 0 ? round(recentWins / recentResolved, 4) : null,
    uncertaintyHalfWidth: halfW,
    patternStability: stability,
    relevantKnowledgeIds: relevantK,
    historicalFailureReasons: Object.entries(reasonMap)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 4)
      .map(([k, v]) => `${k} (${v}x)`),
  };
}

// =========================================================================
// 6. Counterfactual Research Engine (Hypothetical Only — Never Auto-Reverses)
// =========================================================================

export function evaluateCounterfactualResearch(
  snapshot: AiSignalSnapshot,
  result: AiSignalResult
): AiCounterfactualResult | null {
  if (result.status !== 'WIN' && result.status !== 'LOSS' && result.status !== 'DRAW') return null;
  const origDir = snapshot.publishedDirection ?? snapshot.originalStrategyDirection;
  const oppDir: SignalDirection = origDir === 'CALL' ? 'PUT' : 'CALL';
  const oppOutcome: AiResultStatus =
    result.status === 'WIN' ? 'LOSS' : result.status === 'LOSS' ? 'WIN' : 'DRAW';
  const avoidNegEv =
    snapshot.expectedValue !== null ? snapshot.expectedValue < 0 && result.status === 'LOSS' : null;

  return {
    counterfactualId: `cf_${snapshot.signalId}`,
    signalId: snapshot.signalId,
    symbol: snapshot.symbol,
    marketType: snapshot.marketType,
    originalDirection: origDir,
    originalOutcome: result.status,
    oppositeDirection: oppDir,
    oppositeHypotheticalOutcome: oppOutcome,
    delayedEntryNote:
      snapshot.candleWindow.length >= 2
        ? 'Requires next-bar historical tick feed to verify +1 bar entry.'
        : 'Insufficient candle history for delayed-entry simulation.',
    alternateExpiryNote:
      'Requires verified settlement prices for predefined alternate expiries (2m/3m/5m).',
    noTradeAvoidedNegEv: avoidNegEv,
    multipleTestingWarning:
      'Hypothetical research only. Selecting best past alternative without unseen forward validation risks severe selection bias.',
    researchOnly: true,
    evaluatedAtUtc: nowIso(),
  };
}

// =========================================================================
// 7. Knowledge Lifecycle & Transition State Machine
// =========================================================================

export function transitionKnowledgeStatus(params: {
  record: AiKnowledgeRecord;
  toStatus: KnowledgeStatus;
  actor: string;
  reason: string;
  nowMs?: number;
  allowBypassValidation?: boolean;
}): { ok: true; record: AiKnowledgeRecord; versionEntry: AiKnowledgeVersionEntry } | { ok: false; error: string } {
  const { record, toStatus } = params;
  const allowed = ALLOWED_KNOWLEDGE_TRANSITIONS[record.status] ?? [];
  if (!allowed.includes(toStatus)) {
    return {
      ok: false,
      error: `Invalid lifecycle transition: ${record.status} → ${toStatus}. Allowed: ${allowed.join(', ')}`,
    };
  }
  // Never allow activating an unvalidated rule straight from OBSERVED/CANDIDATE/TESTING
  if (toStatus === 'ACTIVE' && !params.allowBypassValidation && record.status !== 'APPROVED' && record.status !== 'SUSPENDED') {
    return {
      ok: false,
      error: 'Rule must reach APPROVED before becoming ACTIVE.',
    };
  }

  const ts = nowIso(params.nowMs ?? Date.now());
  const nextVersion = record.version + 1;
  const updated: AiKnowledgeRecord = {
    ...record,
    status: toStatus,
    version: nextVersion,
    parentVersion: record.version,
    lastValidatedAtUtc:
      toStatus === 'VALIDATED' || toStatus === 'APPROVED' || toStatus === 'ACTIVE' ? ts : record.lastValidatedAtUtc,
    lastTransitionReason: params.reason,
  };
  const versionEntry: AiKnowledgeVersionEntry = {
    versionId: uid('kv'),
    knowledgeId: record.knowledgeId,
    version: nextVersion,
    parentVersion: record.version,
    fromStatus: record.status,
    toStatus,
    actor: params.actor,
    reason: params.reason,
    snapshotWinRate:
      record.winCount + record.lossCount > 0
        ? round(record.winCount / (record.winCount + record.lossCount), 4)
        : null,
    snapshotSampleCount: record.independentSampleCount,
    createdAtUtc: ts,
  };
  return { ok: true, record: updated, versionEntry };
}

// =========================================================================
// 8. Reproducible ML Baseline (L2 Logistic Regression + Platt Scaling)
// =========================================================================

function sigmoid(z: number): number {
  const cz = clamp(z, -20, 20);
  return 1 / (1 + Math.exp(-cz));
}

function brierScore(preds: number[], labels: number[]): number | null {
  if (preds.length === 0 || preds.length !== labels.length) return null;
  let sum = 0;
  for (let i = 0; i < preds.length; i++) {
    const d = preds[i] - labels[i];
    sum += d * d;
  }
  return round(sum / preds.length, 4);
}

function logLoss(preds: number[], labels: number[]): number | null {
  if (preds.length === 0 || preds.length !== labels.length) return null;
  let sum = 0;
  for (let i = 0; i < preds.length; i++) {
    const p = clamp(preds[i], 1e-6, 1 - 1e-6);
    sum += -(labels[i] * Math.log(p) + (1 - labels[i]) * Math.log(1 - p));
  }
  return round(sum / preds.length, 4);
}

function buildReliabilityCurve(preds: number[], labels: number[], bins = 5): {
  curve: CalibrationBin[];
  ece: number | null;
} {
  if (preds.length === 0) return { curve: [], ece: null };
  const curve: CalibrationBin[] = [];
  let ece = 0;
  for (let b = 0; b < bins; b++) {
    const lo = b / bins;
    const hi = (b + 1) / bins;
    const idxs: number[] = [];
    for (let i = 0; i < preds.length; i++) {
      if (preds[i] >= lo && (b === bins - 1 ? preds[i] <= hi : preds[i] < hi)) idxs.push(i);
    }
    if (idxs.length === 0) continue;
    const meanP = idxs.reduce((s, i) => s + preds[i], 0) / idxs.length;
    const obsF = idxs.reduce((s, i) => s + labels[i], 0) / idxs.length;
    const gap = Math.abs(meanP - obsF);
    ece += (idxs.length / preds.length) * gap;
    curve.push({
      bucketLabel: `${Math.round(lo * 100)}–${Math.round(hi * 100)}%`,
      minProb: round(lo, 2),
      maxProb: round(hi, 2),
      count: idxs.length,
      meanPredicted: round(meanP, 4),
      observedFrequency: round(obsF, 4),
      gap: round(gap, 4),
    });
  }
  return { curve, ece: round(ece, 4) };
}

export function predictWithModel(model: AiModelVersion, rawFeatures: number[]): number {
  const { means, stds, weights, bias, plattA, plattB } = model.artifact;
  let logit = bias;
  for (let j = 0; j < weights.length; j++) {
    const x = rawFeatures[j] ?? 0;
    const norm = (x - (means[j] ?? 0)) / Math.max(stds[j] ?? 1, 1e-4);
    logit += weights[j] * clamp(norm, -5, 5);
  }
  const rawProb = sigmoid(logit);
  const rawLogit = Math.log(clamp(rawProb, 1e-5, 1 - 1e-5) / (1 - clamp(rawProb, 1e-5, 1 - 1e-5)));
  return round(sigmoid(plattA * rawLogit + plattB), 4);
}

/**
 * Chronological train / calibration / test split with embargo purging.
 * NEVER randomly shuffles financial time-series data.
 */
export function trainAndValidateCandidateModel(params: {
  snapshots: AiSignalSnapshot[];
  results: AiSignalResult[];
  contexts: MarketContextRecord[];
  dataVersion: number;
  parentModelId?: string | null;
  championModel?: AiModelVersion | null;
  versionTag?: string;
}): AiModelVersion {
  const resById = new Map(params.results.map((r) => [r.signalId, r]));
  const ctxById = new Map(params.contexts.map((c) => [c.signalId, c]));

  // Strictly chronological ascending order, excluding invalid/unverified results
  const dataset = params.snapshots
    .map((snap) => ({ snap, res: resById.get(snap.signalId), ctx: ctxById.get(snap.signalId) }))
    .filter(
      (item): item is { snap: AiSignalSnapshot; res: AiSignalResult; ctx: MarketContextRecord } =>
        Boolean(
          item.res &&
            !item.res.excludedFromTraining &&
            (item.res.status === 'WIN' || item.res.status === 'LOSS') &&
            item.ctx &&
            item.ctx.featureVector.length === FEATURE_SCHEMA_NAMES.length
        )
    )
    .sort((a, b) => a.snap.entryTimeSec - b.snap.entryTimeSec);

  const n = dataset.length;
  const createdAtUtc = nowIso();
  const dim = FEATURE_SCHEMA_NAMES.length;
  const version = params.versionTag ?? `logreg-v${params.dataVersion}.${Date.now().toString(36).slice(-4)}`;

  if (n < 18) {
    const emptyMetrics: ModelValidationMetrics = {
      sampleCount: n,
      trainCount: 0,
      calibrationCount: 0,
      testCount: 0,
      winRate: n > 0 ? round(dataset.filter((d) => d.res.status === 'WIN').length / n, 4) : null,
      baselineWinRate: n > 0 ? round(dataset.filter((d) => d.res.status === 'WIN').length / n, 4) : null,
      expectedValue: null,
      baselineExpectedValue: null,
      signalCoveragePct: null,
      skippedSignals: 0,
      brierScore: null,
      logLoss: null,
      calibrationError: null,
      maxDrawdownUnits: null,
      maxLosingStreak: 0,
      worstRegime: null,
      worstRegimeWinRate: null,
      reliabilityCurve: [],
      overconfidenceDetected: false,
      stabilityScore: null,
      byMarketType: {},
      byTimeframe: {},
    };
    return {
      modelId: uid('mdl'),
      version,
      algorithm: 'LOGISTIC_REGRESSION_L2_PLATT',
      role: 'CHALLENGER',
      deploymentStatus: 'CANDIDATE',
      featureSchema: [...FEATURE_SCHEMA_NAMES],
      trainingPeriodStartUtc: dataset[0]?.snap.entryTimestampUtc ?? null,
      trainingPeriodEndUtc: dataset[n - 1]?.snap.expectedExpiryUtc ?? null,
      dataVersion: params.dataVersion,
      config: {
        learningRate: 0.08,
        l2Penalty: 0.05,
        epochs: 180,
        trainRatio: 0.6,
        calibrationRatio: 0.2,
        embargoCount: 1,
      },
      artifact: {
        means: new Array(dim).fill(0),
        stds: new Array(dim).fill(1),
        weights: new Array(dim).fill(0),
        bias: 0,
        plattA: 1,
        plattB: 0,
        trainedOnCount: n,
      },
      validationMetrics: emptyMetrics,
      promotionDecision: 'INSUFFICIENT_DATA',
      promotionReason: `Requires at least 18 verified independent records with market context; currently have ${n}.`,
      parentModelId: params.parentModelId ?? null,
      createdAtUtc,
      deployedAtUtc: null,
      rolledBackAtUtc: null,
      rollbackReason: null,
    };
  }

  const embargo = Math.min(2, Math.floor(n * 0.03));
  const trainEnd = Math.floor(n * 0.58);
  const calStart = Math.min(n - 4, trainEnd + embargo);
  const calEnd = Math.min(n - 3, Math.floor(n * 0.78));
  const testStart = Math.min(n - 2, calEnd + embargo);

  const trainSet = dataset.slice(0, trainEnd);
  const calSet = dataset.slice(calStart, Math.max(calStart + 2, calEnd));
  const testSet = dataset.slice(testStart);

  // Fit normalization strictly on TRAINING slice only (zero leakage!)
  const means = new Array(dim).fill(0);
  const stds = new Array(dim).fill(0);
  for (const row of trainSet) {
    for (let j = 0; j < dim; j++) means[j] += row.ctx.featureVector[j];
  }
  for (let j = 0; j < dim; j++) means[j] /= Math.max(1, trainSet.length);
  for (const row of trainSet) {
    for (let j = 0; j < dim; j++) {
      const d = row.ctx.featureVector[j] - means[j];
      stds[j] += d * d;
    }
  }
  for (let j = 0; j < dim; j++) stds[j] = Math.sqrt(stds[j] / Math.max(1, trainSet.length)) || 1;

  const normX = (v: number[]) => v.map((x, j) => clamp((x - means[j]) / stds[j], -5, 5));
  const Xtr = trainSet.map((r) => normX(r.ctx.featureVector));
  const ytr = trainSet.map((r) => (r.res.status === 'WIN' ? 1 : 0));

  // L2-regularized Logistic Regression (deterministic batch gradient descent)
  const weights = new Array(dim).fill(0);
  let bias = 0;
  const lr = 0.08;
  const l2 = 0.08;
  const epochs = 200;
  const invN = 1 / Math.max(1, Xtr.length);

  for (let ep = 0; ep < epochs; ep++) {
    const gradW = new Array(dim).fill(0);
    let gradB = 0;
    for (let i = 0; i < Xtr.length; i++) {
      let z = bias;
      for (let j = 0; j < dim; j++) z += weights[j] * Xtr[i][j];
      const err = sigmoid(z) - ytr[i];
      gradB += err;
      for (let j = 0; j < dim; j++) gradW[j] += err * Xtr[i][j];
    }
    bias -= lr * gradB * invN;
    for (let j = 0; j < dim; j++) {
      weights[j] -= lr * (gradW[j] * invN + l2 * weights[j]);
    }
  }

  // Platt Scaling on SEPARATE chronological calibration slice
  let plattA = 1;
  let plattB = 0;
  if (calSet.length >= 4) {
    const calLogits = calSet.map((r) => {
      const xn = normX(r.ctx.featureVector);
      let z = bias;
      for (let j = 0; j < dim; j++) z += weights[j] * xn[j];
      const p = clamp(sigmoid(z), 1e-4, 1 - 1e-4);
      return Math.log(p / (1 - p));
    });
    const yCal = calSet.map((r) => (r.res.status === 'WIN' ? 1 : 0));
    for (let ep = 0; ep < 120; ep++) {
      let gA = 0, gB = 0;
      for (let i = 0; i < calLogits.length; i++) {
        const err = sigmoid(plattA * calLogits[i] + plattB) - yCal[i];
        gA += err * calLogits[i];
        gB += err;
      }
      plattA = clamp(plattA - (0.05 * gA) / calLogits.length, 0.25, 2.5);
      plattB = clamp(plattB - (0.05 * gB) / calLogits.length, -2, 2);
    }
  }

  const draftModel: AiModelVersion = {
    modelId: uid('mdl'),
    version,
    algorithm: 'LOGISTIC_REGRESSION_L2_PLATT',
    role: 'CHALLENGER',
    deploymentStatus: 'CANDIDATE',
    featureSchema: [...FEATURE_SCHEMA_NAMES],
    trainingPeriodStartUtc: trainSet[0]?.snap.entryTimestampUtc ?? null,
    trainingPeriodEndUtc: trainSet[trainSet.length - 1]?.snap.expectedExpiryUtc ?? null,
    dataVersion: params.dataVersion,
    config: { learningRate: lr, l2Penalty: l2, epochs, trainRatio: 0.58, calibrationRatio: 0.2, embargoCount: embargo },
    artifact: {
      means: means.map((v) => round(v, 5)),
      stds: stds.map((v) => round(v, 5)),
      weights: weights.map((v) => round(v, 5)),
      bias: round(bias, 5),
      plattA: round(plattA, 4),
      plattB: round(plattB, 4),
      trainedOnCount: trainSet.length,
    },
    validationMetrics: {} as ModelValidationMetrics,
    promotionDecision: 'INSUFFICIENT_DATA',
    promotionReason: '',
    parentModelId: params.parentModelId ?? null,
    createdAtUtc,
    deployedAtUtc: null,
    rolledBackAtUtc: null,
    rollbackReason: null,
  };

  // Evaluate out-of-sample on unseen chronological TEST slice
  const testPreds = testSet.map((r) => predictWithModel(draftModel, r.ctx.featureVector));
  const testLabels = testSet.map((r) => (r.res.status === 'WIN' ? 1 : 0));

  const baselineWins = testSet.filter((r) => r.res.status === 'WIN').length;
  const baselineWr = testSet.length > 0 ? round(baselineWins / testSet.length, 4) : null;
  const avgPayout =
    testSet.reduce((s, r) => s + (r.snap.payoutPct ?? 80), 0) / Math.max(1, testSet.length);
  const baselineEv = calculateExpectedValue({ winProbability: baselineWr, payoutPct: avgPayout }).ev;

  const breakEven = calculateBreakEvenWinRate(avgPayout) ?? 0.5556;
  const accepted = testSet.filter((_, i) => testPreds[i] >= Math.max(0.5, breakEven - 0.03));
  const acceptedWins = accepted.filter((r) => r.res.status === 'WIN').length;
  const acceptedWr = accepted.length > 0 ? round(acceptedWins / accepted.length, 4) : null;
  const acceptedEv =
    accepted.length > 0 ? calculateExpectedValue({ winProbability: acceptedWr, payoutPct: avgPayout }).ev : null;

  let peak = 0, equity = 0, maxDd = 0, curLossStreak = 0, maxLossStreak = 0;
  for (const r of testSet) {
    const unit = r.res.netPnlUnit ?? (r.res.status === 'WIN' ? avgPayout / 100 : -1);
    equity += unit;
    if (equity > peak) peak = equity;
    const dd = peak - equity;
    if (dd > maxDd) maxDd = dd;
    if (r.res.status === 'LOSS') {
      curLossStreak++;
      if (curLossStreak > maxLossStreak) maxLossStreak = curLossStreak;
    } else curLossStreak = 0;
  }

  const regimeMap: Record<string, { w: number; l: number }> = {};
  const mTypeMap: Record<string, { wins: number; losses: number; winRate: number | null }> = {};
  const tfMap: Record<string, { wins: number; losses: number; winRate: number | null }> = {};
  for (const r of dataset) {
    const rk = r.ctx.trendRegime;
    regimeMap[rk] = regimeMap[rk] ?? { w: 0, l: 0 };
    if (r.res.status === 'WIN') regimeMap[rk].w++;
    else regimeMap[rk].l++;

    const mk = r.snap.marketType;
    mTypeMap[mk] = mTypeMap[mk] ?? { wins: 0, losses: 0, winRate: null };
    if (r.res.status === 'WIN') mTypeMap[mk].wins++;
    else mTypeMap[mk].losses++;

    const tk = `${Math.round(r.snap.timeframeSec / 60)}m`;
    tfMap[tk] = tfMap[tk] ?? { wins: 0, losses: 0, winRate: null };
    if (r.res.status === 'WIN') tfMap[tk].wins++;
    else tfMap[tk].losses++;
  }
  for (const v of Object.values(mTypeMap)) v.winRate = v.wins + v.losses > 0 ? round(v.wins / (v.wins + v.losses), 4) : null;
  for (const v of Object.values(tfMap)) v.winRate = v.wins + v.losses > 0 ? round(v.wins / (v.wins + v.losses), 4) : null;

  let worstRegime: string | null = null;
  let worstRegimeWr: number | null = null;
  for (const [k, v] of Object.entries(regimeMap)) {
    const tot = v.w + v.l;
    if (tot < 2) continue;
    const wr = round(v.w / tot, 4);
    if (worstRegimeWr === null || wr < worstRegimeWr) {
      worstRegimeWr = wr;
      worstRegime = k;
    }
  }

  const { curve, ece } = buildReliabilityCurve(testPreds, testLabels, 5);
  const meanPred = testPreds.reduce((a, b) => a + b, 0) / Math.max(1, testPreds.length);
  const overconf = baselineWr !== null && meanPred - baselineWr >= 0.12;
  const coveragePct = testSet.length > 0 ? round((accepted.length / testSet.length) * 100, 1) : null;

  draftModel.validationMetrics = {
    sampleCount: n,
    trainCount: trainSet.length,
    calibrationCount: calSet.length,
    testCount: testSet.length,
    winRate: acceptedWr ?? baselineWr,
    baselineWinRate: baselineWr,
    expectedValue: acceptedEv ?? baselineEv,
    baselineExpectedValue: baselineEv,
    signalCoveragePct: coveragePct,
    skippedSignals: Math.max(0, testSet.length - accepted.length),
    brierScore: brierScore(testPreds, testLabels),
    logLoss: logLoss(testPreds, testLabels),
    calibrationError: ece,
    maxDrawdownUnits: round(maxDd, 2),
    maxLosingStreak: maxLossStreak,
    worstRegime,
    worstRegimeWinRate: worstRegimeWr,
    reliabilityCurve: curve,
    overconfidenceDetected: overconf,
    stabilityScore: ece !== null ? round(clamp(1 - ece, 0, 1), 3) : null,
    byMarketType: mTypeMap,
    byTimeframe: tfMap,
  };

  // Champion vs Challenger promotion check (auto-promotion stays disabled by default!)
  const meetsCoverage = (coveragePct ?? 0) >= 25;
  const beatsEv =
    acceptedEv !== null && baselineEv !== null
      ? acceptedEv >= baselineEv - 0.005
      : true;
  const champBrier = params.championModel?.validationMetrics.brierScore ?? null;
  const beatsChampBrier =
    champBrier === null || (draftModel.validationMetrics.brierScore ?? 1) <= champBrier + 0.015;

  if (testSet.length < 5) {
    draftModel.promotionDecision = 'INSUFFICIENT_DATA';
    draftModel.promotionReason = `Out-of-sample test slice too small (${testSet.length}). Need ≥5 unseen samples.`;
    draftModel.deploymentStatus = 'CANDIDATE';
  } else if (meetsCoverage && beatsEv && beatsChampBrier && !overconf) {
    draftModel.promotionDecision = 'PROMOTE_RECOMMENDED';
    draftModel.promotionReason = `Passed chronological OOS check (${testSet.length} test trades, coverage ${coveragePct}%, Brier ${draftModel.validationMetrics.brierScore}). Manual approval required.`;
    draftModel.deploymentStatus = 'VALIDATED';
  } else {
    draftModel.promotionDecision = 'REJECTED_WORSE_THAN_BASELINE';
    draftModel.deploymentStatus = 'REJECTED';
    draftModel.role = 'REJECTED';
    draftModel.promotionReason = `Rejected: ${[
      !meetsCoverage ? `coverage too low (${coveragePct}%)` : '',
      !beatsEv ? `EV (${acceptedEv}) below baseline (${baselineEv})` : '',
      !beatsChampBrier ? `Brier worsened vs champion (${champBrier})` : '',
      overconf ? 'overconfidence detected in reliability curve' : '',
    ].filter(Boolean).join('; ')}.`;
  }

  return draftModel;
}

// =========================================================================
// 9. Concept Drift Detection
// =========================================================================

export function detectConceptDrift(params: {
  snapshots: AiSignalSnapshot[];
  results: AiSignalResult[];
  contexts: MarketContextRecord[];
  champion: AiModelVersion | null;
}): AiDriftEvent[] {
  const resById = new Map(params.results.map((r) => [r.signalId, r]));
  const ctxById = new Map(params.contexts.map((c) => [c.signalId, c]));
  const valid = params.snapshots
    .map((snap) => ({ snap, res: resById.get(snap.signalId), ctx: ctxById.get(snap.signalId) }))
    .filter(
      (x): x is { snap: AiSignalSnapshot; res: AiSignalResult; ctx: MarketContextRecord | undefined } =>
        Boolean(x.res && !x.res.excludedFromTraining && (x.res.status === 'WIN' || x.res.status === 'LOSS'))
    )
    .sort((a, b) => a.snap.entryTimeSec - b.snap.entryTimeSec);

  if (valid.length < 16) return [];
  const events: AiDriftEvent[] = [];
  const split = Math.max(8, valid.length - 12);
  const older = valid.slice(0, split);
  const recent = valid.slice(split);

  const oldWr = older.filter((x) => x.res.status === 'WIN').length / older.length;
  const recWr = recent.filter((x) => x.res.status === 'WIN').length / recent.length;
  const wrDrop = round(oldWr - recWr, 4);

  if (wrDrop >= 0.16) {
    events.push({
      driftId: uid('drf'),
      severity: wrDrop >= 0.25 ? 'CRITICAL' : 'WARNING',
      driftType: 'WIN_RATE_DETERIORATION',
      metricName: 'Win Rate',
      baselineValue: round(oldWr, 4),
      recentValue: round(recWr, 4),
      delta: -wrDrop,
      recommendedAction: 'Suspend underperforming knowledge rules and trigger candidate retraining.',
      autoActionTaken: null,
      acknowledged: false,
      detectedAtUtc: nowIso(),
    });
  }

  const avgPayout = recent.reduce((s, x) => s + (x.snap.payoutPct ?? 80), 0) / recent.length;
  const oldEv = calculateExpectedValue({ winProbability: oldWr, payoutPct: avgPayout }).ev ?? 0;
  const recEv = calculateExpectedValue({ winProbability: recWr, payoutPct: avgPayout }).ev ?? 0;
  if (oldEv - recEv >= 0.25 && recEv < 0) {
    events.push({
      driftId: uid('drf'),
      severity: 'CRITICAL',
      driftType: 'EV_DETERIORATION',
      metricName: 'Expected Value (units)',
      baselineValue: round(oldEv, 4),
      recentValue: round(recEv, 4),
      delta: round(recEv - oldEv, 4),
      recommendedAction: 'Switch to LEARNING_ONLY or fall back to validated baseline until EV recovers.',
      autoActionTaken: null,
      acknowledged: false,
      detectedAtUtc: nowIso(),
    });
  }

  const oldAtr = older.map((x) => x.ctx?.atrPct).filter((v): v is number => typeof v === 'number');
  const recAtr = recent.map((x) => x.ctx?.atrPct).filter((v): v is number => typeof v === 'number');
  if (oldAtr.length >= 4 && recAtr.length >= 4) {
    const oMean = oldAtr.reduce((a, b) => a + b, 0) / oldAtr.length;
    const rMean = recAtr.reduce((a, b) => a + b, 0) / recAtr.length;
    if (oMean > EPS && Math.abs(rMean - oMean) / oMean >= 0.5) {
      events.push({
        driftId: uid('drf'),
        severity: 'WARNING',
        driftType: 'VOLATILITY_SHIFT',
        metricName: 'ATR %',
        baselineValue: round(oMean, 4),
        recentValue: round(rMean, 4),
        delta: round(rMean - oMean, 4),
        recommendedAction: 'Volatility regime shifted markedly; re-evaluate volatility-sensitive rules.',
        autoActionTaken: null,
        acknowledged: false,
        detectedAtUtc: nowIso(),
      });
    }
  }

  if (params.champion && recent.length >= 6) {
    const rPreds: number[] = [];
    const rLabels: number[] = [];
    for (const item of recent) {
      if (!item.ctx) continue;
      rPreds.push(predictWithModel(params.champion, item.ctx.featureVector));
      rLabels.push(item.res.status === 'WIN' ? 1 : 0);
    }
    const recBrier = brierScore(rPreds, rLabels);
    const baseBrier = params.champion.validationMetrics.brierScore;
    if (recBrier !== null && baseBrier !== null && recBrier - baseBrier >= 0.08) {
      events.push({
        driftId: uid('drf'),
        severity: 'WARNING',
        driftType: 'CALIBRATION_DETERIORATION',
        metricName: 'Brier Score',
        baselineValue: baseBrier,
        recentValue: recBrier,
        delta: round(recBrier - baseBrier, 4),
        recommendedAction: 'Model calibration degraded on recent trades; retrain & recalibrate Platt scaling.',
        autoActionTaken: null,
        acknowledged: false,
        detectedAtUtc: nowIso(),
      });
    }
  }

  return events;
}

// =========================================================================
// 10. Pattern Statistics & Strategy Performance Recompute
// =========================================================================

export function recomputePatternAndStrategyStats(state: SelfLearningDatabaseState): {
  patterns: AiPatternStatistic[];
  strategies: AiStrategyPerformance[];
} {
  const resById = new Map(state.ai_signal_results.map((r) => [r.signalId, r]));
  const ctxById = new Map(state.ai_market_contexts.map((c) => [c.signalId, c]));
  const anlById = new Map(state.ai_trade_analysis.map((a) => [a.signalId, a]));

  const patBuckets = new Map<
    string,
    {
      meta: Pick<AiPatternStatistic, 'marketType' | 'timeframeSec' | 'expirySec' | 'regime' | 'setupType' | 'snrZone'>;
      snaps: AiSignalSnapshot[];
      buyW: number; buyL: number; sellW: number; sellL: number; draws: number;
      failures: Record<string, number>;
      payouts: number[];
      outcomes: Array<{ ts: number; won: boolean }>;
    }
  >();

  const stratBuckets = new Map<
    string,
    {
      strategyName: string;
      marketType: MarketKind;
      regime: string;
      w: number; l: number; d: number;
      payouts: number[];
      outcomes: Array<{ ts: number; won: boolean }>;
    }
  >();

  for (const snap of state.ai_signal_snapshots) {
    const res = resById.get(snap.signalId);
    if (!res || res.excludedFromTraining) continue;
    if (res.status !== 'WIN' && res.status !== 'LOSS' && res.status !== 'DRAW') continue;
    const ctx = ctxById.get(snap.signalId);
    const regime = ctx?.trendRegime ?? snap.marketTrend ?? 'UNCERTAIN';
    const snrZone = ctx?.snrZone ?? 'MID_RANGE';
    const dir = snap.publishedDirection ?? snap.originalStrategyDirection;

    const pKey = `${snap.marketType}::${snap.timeframeSec}::${snap.expirySec}::${snap.strategyName}::${snrZone}::${regime}`;
    const pb = patBuckets.get(pKey) ?? {
      meta: {
        marketType: snap.marketType,
        timeframeSec: snap.timeframeSec,
        expirySec: snap.expirySec,
        regime,
        setupType: snap.strategyName,
        snrZone,
      },
      snaps: [],
      buyW: 0, buyL: 0, sellW: 0, sellL: 0, draws: 0,
      failures: {},
      payouts: [],
      outcomes: [],
    };
    pb.snaps.push(snap);
    if (snap.payoutPct) pb.payouts.push(snap.payoutPct);
    if (res.status === 'DRAW') pb.draws++;
    else if (dir === 'CALL') {
      if (res.status === 'WIN') pb.buyW++;
      else pb.buyL++;
    } else {
      if (res.status === 'WIN') pb.sellW++;
      else pb.sellL++;
    }
    if (res.status === 'WIN' || res.status === 'LOSS') {
      pb.outcomes.push({ ts: snap.entryTimeSec, won: res.status === 'WIN' });
    }
    if (res.status === 'LOSS') {
      const anl = anlById.get(snap.signalId);
      if (anl) pb.failures[anl.primaryReasonCode] = (pb.failures[anl.primaryReasonCode] ?? 0) + 1;
    }
    patBuckets.set(pKey, pb);

    const sKey = `${snap.marketType}::${snap.strategyName}::${regime}`;
    const sb = stratBuckets.get(sKey) ?? {
      strategyName: snap.strategyName,
      marketType: snap.marketType,
      regime,
      w: 0, l: 0, d: 0,
      payouts: [],
      outcomes: [],
    };
    if (snap.payoutPct) sb.payouts.push(snap.payoutPct);
    if (res.status === 'WIN') { sb.w++; sb.outcomes.push({ ts: snap.entryTimeSec, won: true }); }
    else if (res.status === 'LOSS') { sb.l++; sb.outcomes.push({ ts: snap.entryTimeSec, won: false }); }
    else sb.d++;
    stratBuckets.set(sKey, sb);
  }

  const ts = nowIso();
  const patterns: AiPatternStatistic[] = [];
  for (const [patternKey, b] of patBuckets.entries()) {
    const buyTot = b.buyW + b.buyL;
    const sellTot = b.sellW + b.sellL;
    const allTot = buyTot + sellTot;
    const indep = countIndependentSamples(b.snaps);
    const avgPay = b.payouts.length > 0 ? b.payouts.reduce((x, y) => x + y, 0) / b.payouts.length : 80;
    const wr = allTot > 0 ? (b.buyW + b.sellW) / allTot : null;
    const recent = [...b.outcomes].sort((x, y) => y.ts - x.ts).slice(0, 8);
    const recentWr = recent.length > 0 ? round(recent.filter((x) => x.won).length / recent.length, 4) : null;
    patterns.push({
      patternKey,
      ...b.meta,
      sampleCount: b.snaps.length,
      independentSampleCount: indep,
      buyWins: b.buyW,
      buyLosses: b.buyL,
      sellWins: b.sellW,
      sellLosses: b.sellL,
      draws: b.draws,
      buyWinRate: buyTot > 0 ? round(b.buyW / buyTot, 4) : null,
      sellWinRate: sellTot > 0 ? round(b.sellW / sellTot, 4) : null,
      drawRate: b.snaps.length > 0 ? round(b.draws / b.snaps.length, 4) : null,
      expectedValue: calculateExpectedValue({ winProbability: wr, payoutPct: avgPay }).ev,
      uncertaintyHalfWidth: wilsonHalfWidth(b.buyW + b.sellW, indep),
      patternStability:
        recentWr !== null && wr !== null ? round(clamp(1 - Math.abs(recentWr - wr), 0, 1), 3) : 0.5,
      recentWinRate: recentWr,
      failureReasons: b.failures,
      lastUpdatedUtc: ts,
    });
  }
  patterns.sort((a, b) => b.independentSampleCount - a.independentSampleCount);

  const maxStep = state.ai_settings.maxStrategyWeightStep || 0.15;
  const strategies: AiStrategyPerformance[] = [];
  for (const [strategyKey, b] of stratBuckets.entries()) {
    const tot = b.w + b.l;
    const wr = tot > 0 ? round(b.w / tot, 4) : null;
    const recent = [...b.outcomes].sort((x, y) => y.ts - x.ts).slice(0, 10);
    const recentWr = recent.length > 0 ? round(recent.filter((x) => x.won).length / recent.length, 4) : null;
    const avgPay = b.payouts.length > 0 ? b.payouts.reduce((x, y) => x + y, 0) / b.payouts.length : 80;
    const ev = calculateExpectedValue({ winProbability: wr, payoutPct: avgPay }).ev;

    let adaptiveWeight = 1.0;
    let status: AiStrategyPerformance['status'] = 'INSUFFICIENT_DATA';
    let reason = 'Fewer than 8 verified samples; held at baseline weight 1.00.';
    if (tot >= 8 && wr !== null && ev !== null) {
      if (ev >= 0.08 && wr >= 0.6) {
        adaptiveWeight = round(Math.min(1.35, 1 + maxStep), 2);
        status = 'ACTIVE_ADAPTIVE';
        reason = `Validated edge across ${tot} trades (${round(wr * 100, 1)}% WR, EV ${ev}).`;
      } else if (ev <= -0.05 || wr < 0.48) {
        adaptiveWeight = round(Math.max(0.5, 1 - maxStep * 1.5), 2);
        status = 'DOWNWEIGHTED';
        reason = `Underperformed across ${tot} trades (${round(wr * 100, 1)}% WR, EV ${ev}); bounded down-weight.`;
      } else {
        adaptiveWeight = 1.0;
        status = 'BASELINE';
        reason = `Neutral edge across ${tot} trades; maintained near baseline weight.`;
      }
    }

    strategies.push({
      strategyKey,
      strategyName: b.strategyName,
      marketType: b.marketType,
      regime: b.regime,
      wins: b.w,
      losses: b.l,
      draws: b.d,
      sampleCount: tot,
      winRate: wr,
      recentWinRate: recentWr,
      expectedValue: ev,
      baselineWeight: 1.0,
      adaptiveWeight,
      weightChangeReason: reason,
      status,
      lastUpdatedUtc: ts,
    });
  }
  strategies.sort((a, b) => b.sampleCount - a.sampleCount);

  return { patterns, strategies };
}

// =========================================================================
// 11. Adaptive Decision Intelligence & "Why AI Selected This Signal"
// =========================================================================

export function evaluateAdaptiveSignalDecision(params: {
  state: SelfLearningDatabaseState;
  symbol: string;
  marketName: string;
  marketType: MarketKind;
  timeframeSec: number;
  expirySec: number;
  payoutPct: number | null;
  originalDirection: SignalDirection | 'WAIT';
  originalConfidence: number;
  strategyName: string;
  context: MarketContextRecord;
  confirmations: string[];
  dataQualityScore: number;
  candleComplete: boolean;
  priceFeedFreshnessMs?: number | null;
  signalId?: string | null;
}): {
  finalDecision: AiDecision;
  explanation: WhyAiSelectedExplanation;
  calibratedProbability: number | null;
  expectedValue: number | null;
  appliedKnowledgeIds: string[];
  similarity: PatternSimilarityResult;
} {
  const { state } = params;
  const settings = state.ai_settings;
  const mode = settings.operatingMode;
  const allowUse =
    settings.enableAiKnowledgeUsage &&
    mode !== 'OFF' &&
    mode !== 'LEARNING_ONLY';

  const champion =
    state.ai_model_versions.find((m) => m.role === 'CHAMPION' && m.deploymentStatus === 'ACTIVE') ?? null;

  const sim = settings.enableHistoricalPatternMatching
    ? findSimilarHistoricalPatterns({
        queryContext: params.context,
        timeframeSec: params.timeframeSec,
        expirySec: params.expirySec,
        payoutPct: params.payoutPct,
        snapshots: state.ai_signal_snapshots,
        results: state.ai_signal_results,
        contexts: state.ai_market_contexts,
        analyses: state.ai_trade_analysis,
        knowledge: state.ai_knowledge_base,
      })
    : {
        status: 'INSUFFICIENT_HISTORY' as const,
        matchingSampleCount: 0,
        independentSampleCount: 0,
        similarityScore: null,
        historicalBuyWinRate: null,
        historicalSellWinRate: null,
        drawRate: null,
        historicalExpectedValue: null,
        recentPerformanceWinRate: null,
        uncertaintyHalfWidth: null,
        patternStability: null,
        relevantKnowledgeIds: [],
        historicalFailureReasons: [],
      };

  const calibratedProb =
    settings.enableConfidenceCalibration && champion && champion.validationMetrics.sampleCount >= 18
      ? predictWithModel(champion, params.context.featureVector)
      : null;

  const evCalc = calculateExpectedValue({
    winProbability: calibratedProb,
    payoutPct: params.payoutPct,
  });

  // Strictly only ACTIVE approved knowledge can ever influence live decisions (NEVER candidate rules!)
  const activeRules = state.ai_knowledge_base.filter(
    (k) =>
      k.status === 'ACTIVE' &&
      k.marketType === params.marketType &&
      (k.marketScope === `ALL_${params.marketType}` || k.marketScope === 'ALL' || k.marketScope === params.symbol) &&
      (k.marketRegime === 'ALL' || k.marketRegime === params.context.trendRegime)
  );

  const riskWarnings: string[] = [];
  const changeOrRejectReasons: string[] = [];
  const appliedRules: Array<{ knowledgeId: string; title: string; status: KnowledgeStatus }> = [];

  if (!params.candleComplete) riskWarnings.push('Incomplete candle detected at evaluation time.');
  if (params.priceFeedFreshnessMs !== undefined && params.priceFeedFreshnessMs !== null && params.priceFeedFreshnessMs > 4000) {
    riskWarnings.push(`Delayed feed (${params.priceFeedFreshnessMs}ms).`);
  }
  if (params.dataQualityScore < 65) riskWarnings.push(`Low data quality score (${params.dataQualityScore}/100).`);
  if (params.context.volatilityRegime === 'HIGH_VOLATILITY') {
    riskWarnings.push('High volatility regime increases random expiry swings.');
  }
  if (calibratedProb === null) {
    riskWarnings.push('Insufficient validated data for calibrated probability.');
  }

  let finalDecision: AiDecision =
    params.originalDirection === 'CALL'
      ? 'BUY'
      : params.originalDirection === 'PUT'
      ? 'SELL'
      : 'NO_TRADE';

  // Only VALIDATED_ADAPTIVE mode actually modifies published decisions; SHADOW/ASSISTED/LEARNING_ONLY preserve original
  if (allowUse && params.originalDirection !== 'WAIT') {
    const dirUpper = params.originalDirection === 'CALL' ? 'BUY' : 'SELL';
    const isBlockedByActiveRule = activeRules.find(
      (r) =>
        r.directionBias === 'AVOID_ALL' ||
        (dirUpper === 'BUY' && r.directionBias === 'AVOID_BUY') ||
        (dirUpper === 'SELL' && r.directionBias === 'AVOID_SELL')
    );

    if (isBlockedByActiveRule) {
      appliedRules.push({
        knowledgeId: isBlockedByActiveRule.knowledgeId,
        title: isBlockedByActiveRule.title,
        status: isBlockedByActiveRule.status,
      });
      if (mode === 'VALIDATED_ADAPTIVE' && settings.enableMistakePrevention && settings.enableNoTradeDecisions) {
        finalDecision = 'NO_TRADE';
        changeOrRejectReasons.push(`Active validated rule blocked ${dirUpper}: ${isBlockedByActiveRule.title}`);
      } else {
        riskWarnings.push(`Assisted warning from active rule: ${isBlockedByActiveRule.title}`);
      }
    }

    if (finalDecision !== 'NO_TRADE' && settings.enableMistakePrevention && (!params.candleComplete || params.dataQualityScore < 55)) {
      if (mode === 'VALIDATED_ADAPTIVE' && settings.enableNoTradeDecisions) {
        finalDecision = 'NO_TRADE';
        changeOrRejectReasons.push('Unreliable/incomplete candle data rejected in Validated Adaptive mode.');
      }
    }

    if (finalDecision !== 'NO_TRADE' && evCalc.ev !== null && evCalc.ev < settings.minEvThreshold) {
      if (mode === 'VALIDATED_ADAPTIVE' && settings.enableNoTradeDecisions) {
        finalDecision = 'NO_TRADE';
        changeOrRejectReasons.push(`Expected Value (${evCalc.ev}) below minimum threshold (${settings.minEvThreshold}).`);
      } else {
        riskWarnings.push(`Negative/low EV (${evCalc.ev}) against break-even ${(evCalc.breakEven ?? 0.55) * 100}%`);
      }
    }
  }

  const origLabel = params.originalDirection === 'CALL' ? 'BUY' : params.originalDirection === 'PUT' ? 'SELL' : 'WAIT';
  const summaryEn =
    finalDecision === 'NO_TRADE'
      ? `Original: ${origLabel} → AI: NO TRADE. ${changeOrRejectReasons.join(' ') || riskWarnings[0] || 'Waiting for validated edge.'}`
      : `Original: ${origLabel} → AI: ${finalDecision} (${mode}). ${sim.status === 'MATCHED' ? `${sim.independentSampleCount} independent similar samples matched.` : 'Insufficient historical pattern evidence; relying on baseline.'}`;

  const summaryBn =
    finalDecision === 'NO_TRADE'
      ? `মূল সিগন্যাল: ${origLabel} → AI সিদ্ধান্ত: NO TRADE। ${changeOrRejectReasons[0] ?? 'পর্যাপ্ত প্রমাণ বা পজিটিভ EV পাওয়া যায়নি।'}`
      : `মূল সিগন্যাল: ${origLabel} → AI সিদ্ধান্ত: ${finalDecision} (${mode})। ${sim.status === 'MATCHED' ? `${sim.independentSampleCount}টি স্বাধীন অনুরূপ ট্রেড পাওয়া গেছে।` : 'পর্যাপ্ত ইতিহাস নেই, তাই বেসলাইন ব্যবহৃত হয়েছে।'}`;

  return {
    finalDecision,
    calibratedProbability: calibratedProb,
    expectedValue: evCalc.ev,
    appliedKnowledgeIds: appliedRules.map((r) => r.knowledgeId),
    similarity: sim,
    explanation: {
      signalId: params.signalId ?? null,
      originalStrategySignal: params.originalDirection,
      finalAiDecision: finalDecision,
      operatingMode: mode,
      marketRegime: params.context.compositeRegime,
      relevantPatternCount: sim.matchingSampleCount,
      independentSampleSize: sim.independentSampleCount,
      historicalBuyWinRate: sim.historicalBuyWinRate,
      historicalSellWinRate: sim.historicalSellWinRate,
      historicalExpectedValue: sim.historicalExpectedValue,
      similarityScore: sim.similarityScore,
      currentConfirmations: params.confirmations,
      appliedKnowledgeRules: appliedRules,
      previousSimilarMistakes: sim.historicalFailureReasons,
      riskWarnings,
      calibratedProbability: calibratedProb,
      calibrationStatus: calibratedProb !== null ? 'CALIBRATED' : 'INSUFFICIENT_VALIDATED_DATA',
      expectedValue: evCalc.ev,
      breakEvenWinRate: evCalc.breakEven,
      changeOrRejectReasons,
      summaryEn,
      summaryBn,
      neverAutoReversed: true,
      generatedAtUtc: nowIso(),
    },
  };
}

// =========================================================================
// 12. Dashboard Summary Calculator (100% Real Stored Data — Zero Fake Metrics)
// =========================================================================

export function buildDashboardSummary(state: SelfLearningDatabaseState): SelfLearningDashboardSummary {
  const resById = new Map(state.ai_signal_results.map((r) => [r.signalId, r]));
  let wins = 0, losses = 0, draws = 0, invalidCount = 0, pendingCount = 0;
  let simulatedCount = 0, executedCount = 0, importedHistoryCount = 0;
  const payouts: number[] = [];
  const chronological: Array<{ ts: number; won: boolean }> = [];

  for (const snap of state.ai_signal_snapshots) {
    if (snap.dataOrigin === 'EXECUTED') executedCount++;
    else if (snap.dataOrigin === 'IMPORTED_HISTORY') importedHistoryCount++;
    else simulatedCount++;
    if (snap.payoutPct && snap.payoutPct > 0) payouts.push(snap.payoutPct);
    const res = resById.get(snap.signalId);
    if (!res || res.status === 'PENDING') {
      pendingCount++;
      continue;
    }
    if (res.status === 'WIN') {
      wins++;
      chronological.push({ ts: snap.entryTimeSec, won: true });
    } else if (res.status === 'LOSS') {
      losses++;
      chronological.push({ ts: snap.entryTimeSec, won: false });
    } else if (res.status === 'DRAW') {
      draws++;
    } else {
      invalidCount++;
    }
  }

  chronological.sort((a, b) => a.ts - b.ts);
  const resolved = wins + losses;
  const historicalWinRate = resolved > 0 ? round(wins / resolved, 4) : null;
  const recentSlice = chronological.slice(-15);
  const recentWinRate =
    recentSlice.length > 0 ? round(recentSlice.filter((x) => x.won).length / recentSlice.length, 4) : null;
  const avgPayout = payouts.length > 0 ? payouts.reduce((a, b) => a + b, 0) / payouts.length : 80;
  const evRes = calculateExpectedValue({ winProbability: historicalWinRate, payoutPct: avgPayout });

  const skippedSignals = state.ai_signal_snapshots.filter((s) => s.finalDecision === 'NO_TRADE').length;
  const champion = state.ai_model_versions.find((m) => m.role === 'CHAMPION' && m.deploymentStatus === 'ACTIVE') ?? null;
  const openDrifts = state.ai_drift_events.filter((d) => !d.acknowledged);
  const hasCritical = openDrifts.some((d) => d.severity === 'CRITICAL');
  const hasWarn = openDrifts.some((d) => d.severity === 'WARNING');

  const kCounts = state.ai_knowledge_base.reduce(
    (acc, k) => {
      if (k.status === 'ACTIVE') acc.active++;
      else if (k.status === 'CANDIDATE' || k.status === 'OBSERVED' || k.status === 'TESTING') acc.candidate++;
      else if (k.status === 'VALIDATED' || k.status === 'APPROVED') acc.validated++;
      else if (k.status === 'REJECTED') acc.rejected++;
      else if (k.status === 'SUSPENDED' || k.status === 'ROLLED_BACK') acc.suspended++;
      return acc;
    },
    { active: 0, candidate: 0, validated: 0, rejected: 0, suspended: 0 }
  );

  const validRatio =
    state.ai_signal_results.length > 0
      ? (resolved + draws) / state.ai_signal_results.length
      : 1;

  return {
    operatingMode: state.ai_settings.operatingMode,
    learningEnabled: state.ai_settings.enableSelfLearning,
    knowledgeUsageEnabled: state.ai_settings.enableAiKnowledgeUsage,
    aiHealthStatus: state.workerHealth.status,
    totalRecordedSignals: state.ai_signal_snapshots.length,
    totalVerifiedOutcomes: resolved + draws,
    wins,
    losses,
    draws,
    invalidCount,
    skippedSignals,
    pendingCount,
    historicalWinRate,
    recentWinRate,
    expectedValue: evRes.ev,
    breakEvenWinRate: evRes.breakEven,
    activeKnowledgeCount: kCounts.active,
    candidateKnowledgeCount: kCounts.candidate,
    validatedKnowledgeCount: kCounts.validated,
    rejectedKnowledgeCount: kCounts.rejected,
    suspendedKnowledgeCount: kCounts.suspended,
    currentModelVersion: champion?.version ?? null,
    championBrierScore: champion?.validationMetrics.brierScore ?? null,
    championCalibrationError: champion?.validationMetrics.calibrationError ?? null,
    lastTrainingTimeUtc: state.workerHealth.lastBatchLearningUtc,
    lastValidationTimeUtc: state.workerHealth.lastValidationUtc,
    currentDriftStatus: hasCritical ? 'CRITICAL' : hasWarn ? 'WARNING' : 'NOMINAL',
    openDriftEvents: openDrifts.length,
    dataQualityStatus:
      state.ai_signal_snapshots.length < 5 ? 'LIMITED' : validRatio >= 0.85 ? 'GOOD' : 'DEGRADED',
    simulatedCount,
    executedCount,
    importedHistoryCount,
    shadowCount: state.ai_shadow_predictions.length,
  };
}

// =========================================================================
// 13. Lightweight Live Assist Profile & Candidate Scorer (Pure & Fast)
// =========================================================================

function toAssistRuleSummary(r: AiKnowledgeRecord): SelfLearningAssistRuleSummary {
  return {
    knowledgeId: r.knowledgeId,
    title: r.title,
    marketType: r.marketType,
    marketScope: r.marketScope,
    marketRegime: r.marketRegime,
    applicableConditions: [...r.applicableConditions],
    directionBias: r.directionBias,
    winCount: r.winCount,
    lossCount: r.lossCount,
    status: r.status,
  };
}

function normalizeRegimeBucket(raw?: string | null): string {
  const s = (raw ?? '').toUpperCase();
  if (s.includes('BULL') || s.includes('UP')) return 'BULLISH';
  if (s.includes('BEAR') || s.includes('DOWN')) return 'BEARISH';
  if (s.includes('RANG') || s.includes('CHOP') || s.includes('SIDE')) return 'RANGING';
  return 'UNCERTAIN';
}

export function buildAssistProfile(state: SelfLearningDatabaseState): SelfLearningAssistProfile {
  const summary = buildDashboardSummary(state);
  const settings = state.ai_settings;

  const activeRules = state.ai_knowledge_base
    .filter((k) => k.status === 'ACTIVE')
    .map(toAssistRuleSummary);

  const candidateTraps = state.ai_knowledge_base
    .filter(
      (k) =>
        (k.status === 'CANDIDATE' || k.status === 'TESTING' || k.status === 'VALIDATED' || k.status === 'APPROVED') &&
        k.lossCount >= 3
    )
    .map(toAssistRuleSummary);

  const patternEdges = state.ai_pattern_statistics
    .filter((p) => p.independentSampleCount >= 3)
    .slice(0, 60)
    .map((p) => ({
      patternKey: p.patternKey,
      marketType: p.marketType,
      regime: p.regime,
      setupType: p.setupType,
      snrZone: p.snrZone,
      independentSampleCount: p.independentSampleCount,
      buyWinRate: p.buyWinRate,
      sellWinRate: p.sellWinRate,
      expectedValue: p.expectedValue,
      patternStability: p.patternStability,
    }));

  const strategyWeights = state.ai_strategy_performance
    .filter((s) => s.wins + s.losses >= 3)
    .map((s) => ({
      strategyName: s.strategyName,
      marketType: s.marketType,
      regime: s.regime,
      adaptiveWeight: s.adaptiveWeight,
      winRate: s.winRate,
      totalTrades: s.wins + s.losses,
    }));

  // Market-specific performance (strictly isolated by symbol + OTC/REAL)
  const resById = new Map(state.ai_signal_results.map((r) => [r.signalId, r]));
  const marketAgg = new Map<string, { symbol: string; marketType: MarketKind; wins: number; losses: number }>();
  for (const snap of state.ai_signal_snapshots) {
    const res = resById.get(snap.signalId);
    if (!res || res.excludedFromTraining || (res.status !== 'WIN' && res.status !== 'LOSS')) continue;
    const key = `${snap.marketType}::${snap.symbol}`;
    const cur = marketAgg.get(key) ?? { symbol: snap.symbol, marketType: snap.marketType, wins: 0, losses: 0 };
    if (res.status === 'WIN') cur.wins++;
    else cur.losses++;
    marketAgg.set(key, cur);
  }
  const marketEdges = [...marketAgg.values()]
    .filter((m) => m.wins + m.losses >= 3)
    .map((m) => ({
      ...m,
      winRate: round(m.wins / (m.wins + m.losses), 4),
    }))
    .sort((a, b) => b.wins + b.losses - (a.wins + a.losses))
    .slice(0, 60);

  return {
    operatingMode: settings.operatingMode,
    knowledgeUsageEnabled: settings.enableAiKnowledgeUsage,
    adaptiveWeightingEnabled: settings.enableAdaptiveStrategyWeighting,
    mistakePreventionEnabled: settings.enableMistakePrevention,
    totalRecordedSignals: summary.totalRecordedSignals,
    totalVerifiedOutcomes: summary.totalVerifiedOutcomes,
    wins: summary.wins,
    losses: summary.losses,
    draws: summary.draws,
    historicalWinRate: summary.historicalWinRate,
    activeRules,
    candidateTraps,
    patternEdges,
    marketEdges,
    strategyWeights,
    updatedAtUtc: state.updatedAtUtc,
  };
}

/**
 * Applies verified Self-Learning knowledge to a live scan candidate.
 * Strictly zero effect in OFF, LEARNING_ONLY, or SHADOW modes.
 */
export function evaluateAssistCandidate(
  profile: SelfLearningAssistProfile | null | undefined,
  input: {
    symbol: string;
    marketType: MarketKind;
    direction: SignalDirection | 'WAIT';
    setupType?: string;
    snrZone?: string;
    trendContext?: string;
    payoutPct?: number | null;
  }
): AssistCandidateEvaluation {
  if (!profile || input.direction === 'WAIT') {
    return {
      scoreDelta: 0,
      avoid: false,
      avoidReason: null,
      warnings: [],
      appliedRuleIds: [],
      matchedPatternKey: null,
      reversalStatus: 'BLIND_REVERSAL_DISABLED',
      summary: null,
    };
  }

  const mode = profile.operatingMode;
  if (mode === 'OFF' || mode === 'LEARNING_ONLY' || mode === 'SHADOW') {
    return {
      scoreDelta: 0,
      avoid: false,
      avoidReason: null,
      warnings: [],
      appliedRuleIds: [],
      matchedPatternKey: null,
      reversalStatus: 'BLIND_REVERSAL_DISABLED',
      summary: null,
    };
  }

  const canUseRules = profile.knowledgeUsageEnabled || mode === 'ASSISTED' || mode === 'VALIDATED_ADAPTIVE';
  if (!canUseRules) {
    return {
      scoreDelta: 0,
      avoid: false,
      avoidReason: null,
      warnings: [],
      appliedRuleIds: [],
      matchedPatternKey: null,
      reversalStatus: 'BLIND_REVERSAL_DISABLED',
      summary: null,
    };
  }

  const normZone = (input.snrZone ?? 'MID_RANGE').toUpperCase();
  const normSetup = (input.setupType ?? 'AUTO_AI').toUpperCase();
  const normRegime = normalizeRegimeBucket(input.trendContext);
  const dirUpper = input.direction === 'CALL' ? 'BUY' : 'SELL';
  const breakEven = calculateBreakEvenWinRate(input.payoutPct ?? 80) ?? 0.5556;

  let scoreDelta = 0;
  let avoid = false;
  let avoidReason: string | null = null;
  const warnings: string[] = [];
  const appliedRuleIds: string[] = [];
  const notes: string[] = [];

  const matchesRule = (rule: SelfLearningAssistRuleSummary): boolean => {
    if (rule.marketType !== input.marketType) return false;
    const scopeOk =
      rule.marketScope === 'ALL' ||
      rule.marketScope === `ALL_${input.marketType}` ||
      rule.marketScope === input.symbol;
    if (!scopeOk) return false;
    const regimeBucket = normalizeRegimeBucket(rule.marketRegime);
    const regimeOk = rule.marketRegime === 'ALL' || !rule.marketRegime || regimeBucket === normRegime;
    if (!regimeOk) return false;
    const zoneCond = rule.applicableConditions.find((c) => c.startsWith('zone:'));
    if (zoneCond) {
      return zoneCond.slice(5).toUpperCase() === normZone;
    }
    return true;
  };

  // 1. Apply ACTIVE approved rules (strongest evidence)
  for (const rule of profile.activeRules) {
    if (!matchesRule(rule)) continue;
    const dirBlocked =
      rule.directionBias === 'AVOID_ALL' ||
      (dirUpper === 'BUY' && rule.directionBias === 'AVOID_BUY') ||
      (dirUpper === 'SELL' && rule.directionBias === 'AVOID_SELL');
    if (!dirBlocked) continue;
    appliedRuleIds.push(rule.knowledgeId);
    if (mode === 'VALIDATED_ADAPTIVE' && profile.mistakePreventionEnabled) {
      avoid = true;
      avoidReason = `Self-Learning active rule: ${rule.title}`;
      scoreDelta -= 18;
      warnings.push(avoidReason);
      notes.push(`Blocked by active rule (${rule.lossCount}L)`);
    } else {
      scoreDelta -= 7;
      warnings.push(`Self-Learning warning: ${rule.title} (${rule.winCount}W/${rule.lossCount}L)`);
      notes.push(`Warned by active rule (${rule.lossCount}L)`);
    }
    break;
  }

  // 2. Soft warning in ASSISTED mode from reviewed high-loss candidate traps (never hard-blocks!)
  if (appliedRuleIds.length === 0 && mode === 'ASSISTED' && profile.mistakePreventionEnabled) {
    const trap = profile.candidateTraps.find((r) => {
      const hasZone = r.applicableConditions.some((c) => c.startsWith('zone:'));
      const hasSpecificRegime = Boolean(r.marketRegime && r.marketRegime !== 'ALL');
      if (!hasZone && !hasSpecificRegime) return false;
      return matchesRule(r);
    });
    if (trap) {
      scoreDelta -= 4;
      warnings.push(`Self-Learning trap watch: ${trap.title} (${trap.lossCount} past losses)`);
      notes.push(`Trap watch (${trap.lossCount}L)`);
    }
  }

  // 3. Pattern edge matching from real verified Trade Memory
  let matchedPatternKey: string | null = null;
  const patMatch = profile.patternEdges.find((p) => {
    if (p.marketType !== input.marketType) return false;
    if (p.setupType.toUpperCase() !== normSetup) return false;
    if (p.snrZone.toUpperCase() !== normZone) return false;
    return normalizeRegimeBucket(p.regime) === normRegime;
  });
  if (patMatch) {
    const dirWr = input.direction === 'CALL' ? patMatch.buyWinRate : patMatch.sellWinRate;
    if (typeof dirWr === 'number' && Number.isFinite(dirWr) && patMatch.independentSampleCount >= 4) {
      matchedPatternKey = patMatch.patternKey;
      const pctLabel = Math.round(dirWr * 100);
      if (dirWr >= Math.max(0.65, breakEven + 0.08)) {
        const boost = patMatch.independentSampleCount >= 8 ? 6 : 4;
        scoreDelta += boost;
        notes.push(`Pattern edge ${pctLabel}% (n=${patMatch.independentSampleCount})`);
      } else if (dirWr <= 0.42) {
        const pen = patMatch.independentSampleCount >= 6 ? -7 : -4;
        scoreDelta += pen;
        warnings.push(`Weak historical ${input.direction} win rate ${pctLabel}% (n=${patMatch.independentSampleCount})`);
        notes.push(`Weak pattern ${pctLabel}% (n=${patMatch.independentSampleCount})`);
      }
    }
  }

  // 4. Adaptive strategy weighting (when enabled)
  if (profile.adaptiveWeightingEnabled) {
    const sw = profile.strategyWeights.find(
      (s) =>
        s.marketType === input.marketType &&
        s.strategyName.toUpperCase() === normSetup &&
        normalizeRegimeBucket(s.regime) === normRegime
    );
    if (sw && sw.totalTrades >= 4) {
      const weightDelta = Math.round((sw.adaptiveWeight - 1) * 28);
      if (weightDelta !== 0) {
        scoreDelta += clamp(weightDelta, -4, 4);
        notes.push(`Strategy weight ${sw.adaptiveWeight.toFixed(2)}x`);
      }
    }
  }

  // 5. Market-specific historical edge (strictly same symbol & OTC/REAL market type)
  const mEdge = profile.marketEdges?.find(
    (m) => m.marketType === input.marketType && m.symbol === input.symbol
  );
  if (mEdge && mEdge.wins + mEdge.losses >= 4) {
    const pctLabel = Math.round(mEdge.winRate * 100);
    if (mEdge.winRate >= 0.68) {
      scoreDelta += 4;
      notes.push(`${input.symbol} strong (${pctLabel}% · ${mEdge.wins}W/${mEdge.losses}L)`);
    } else if (mEdge.winRate <= 0.4) {
      scoreDelta -= 4;
      warnings.push(`${input.symbol} weak history (${pctLabel}% · ${mEdge.wins}W/${mEdge.losses}L)`);
      notes.push(`${input.symbol} weak (${pctLabel}%)`);
    }
  }

  const boundedDelta = clamp(scoreDelta, -22, 12);
  return {
    scoreDelta: boundedDelta,
    avoid,
    avoidReason,
    warnings,
    appliedRuleIds,
    matchedPatternKey,
    reversalStatus: 'BLIND_REVERSAL_DISABLED',
    summary:
      notes.length > 0
        ? notes.join(' · ')
        : `Self-Learning ASSISTED active (${profile.totalVerifiedOutcomes} trades checked)`,
  };
}

