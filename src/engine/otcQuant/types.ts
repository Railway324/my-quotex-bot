export type OtcDirection = 'UP' | 'DOWN' | 'WAIT';

export type OtcMarketCondition = 'TRENDING' | 'RANGING' | 'VOLATILE' | 'UNSTABLE';

export type OtcTimeframeKey = '1m' | '5m' | '15m' | '30m' | '1h' | '4h';

export type OtcStrategyId =
  | 'EMA_TREND_PULLBACK'
  | 'SR_REJECTION'
  | 'BREAKOUT_RETEST'
  | 'LIQUIDITY_SWEEP'
  | 'RANGE_REVERSAL';

export type OtcQualityTier = 'HIGH' | 'GOOD' | 'MODERATE' | 'REJECT';

export interface OtcDataQualityReport {
  valid: boolean;
  totalCandles: number;
  missingCandleCount: number;
  duplicateCount: number;
  invalidTimestampCount: number;
  invalidOhlcCount: number;
  isStale: boolean;
  issues: string[];
}

export interface AnalyzedOtcCandle {
  time: number; // Unix seconds UTC
  open: number;
  high: number;
  low: number;
  close: number;
  bodySize: number;
  range: number;
  upperWick: number;
  lowerWick: number;
  bodyPct: number; // 0..100
  upperWickPct: number; // 0..100
  lowerWickPct: number; // 0..100
  direction: 'BULLISH' | 'BEARISH' | 'DOJI';
  strength: number; // 0..100
  consecutiveStreak: number; // +N bullish, -N bearish, 0 doji
  priceMove: number; // close - prevClose
  closePosition: number; // 0 (low) .. 1 (high)
  estimatedBuyerPressure: number; // 0..100 (derived strictly from OHLC structure)
  estimatedSellerPressure: number; // 0..100 (derived strictly from OHLC structure)
  isEngulfing: 'BULLISH' | 'BEARISH' | 'NONE';
  isPinBar: 'BULLISH' | 'BEARISH' | 'NONE';
  rejectionStrength: number; // 0..100
  momentumShift: 'BULLISH' | 'BEARISH' | 'NONE';
  volatilityRatio: number; // bar range / avgRange14
  historicalBehaviorNote: string;
}

export interface OtcTimeframeSummary {
  timeframe: OtcTimeframeKey;
  barCount: number;
  trend: 'BULLISH' | 'BEARISH' | 'SIDEWAYS';
  trendStrength: number; // 0..100
  majorHigh: number | null;
  majorLow: number | null;
  support: number | null;
  resistance: number | null;
  supplyZone: { low: number; high: number } | null;
  demandZone: { low: number; high: number } | null;
  structure: 'HH_HL' | 'LH_LL' | 'RANGING' | 'BREAKOUT_UP' | 'BREAKOUT_DOWN' | 'INSUFFICIENT';
  signalState:
    | 'CONTINUATION'
    | 'PULLBACK'
    | 'BREAKOUT'
    | 'RETEST'
    | 'REVERSAL'
    | 'RANGE'
    | 'NEUTRAL';
  confirmation: OtcDirection;
  note: string;
}

export interface OtcMultiTimeframeReport {
  byTimeframe: Record<OtcTimeframeKey, OtcTimeframeSummary>;
  dominantDirection: OtcDirection;
  alignmentScore: number; // 0..100
  conflicts: string[];
  summary: string;
}

export interface OtcMarketConditionReport {
  condition: OtcMarketCondition;
  confidence: number; // 0..100
  atrPct: number;
  avgVolatilityRatio: number;
  directionalEfficiency: number; // 0..1
  wickExpansionRatio: number;
  preferredStrategies: OtcStrategyId[];
  signalsPaused: boolean;
  reasons: string[];
}

export interface OtcStrategyResult {
  id: OtcStrategyId;
  name: string;
  shortName: string;
  direction: OtcDirection;
  qualityScore: number; // 0..100 (real rule score, never guaranteed probability)
  tier: OtcQualityTier;
  activeForCondition: boolean;
  /** Distinct evidence keys so overlapping indicators are never double-counted */
  evidenceGroup: string;
  confirmations: string[];
  rejections: string[];
  entryReason: string;
  metrics: Record<string, number | string | boolean | null>;
}

export interface OtcSignalDecision {
  symbol: string;
  marketType: 'OTC';
  direction: OtcDirection;
  signalTimeMs: number;
  candleTimeSec: number;
  entryTimeSec: number;
  selectedStrategy: OtcStrategyId | null;
  selectedStrategyName: string | null;
  supportingStrategies: OtcStrategyId[];
  opposingStrategies: OtcStrategyId[];
  strategyAgreementCount: number;
  independentConfirmationCount: number;
  marketCondition: OtcMarketCondition;
  qualityScore: number;
  tier: OtcQualityTier;
  mtfConfirmation: OtcDirection;
  mtfConflicts: string[];
  entryReason: string;
  rejectionReason: string | null;
  disclaimer: string;
}

export interface OtcStrategyPerfStats {
  total: number;
  upSignals: number;
  downSignals: number;
  wins: number;
  losses: number;
  draws: number;
  accuracyPct: number; // resolved wins / (wins + losses) * 100
  payoutAdjustedPnl: number; // $1 unit stake
  consecutiveWins: number;
  consecutiveLosses: number;
  byCondition: Record<OtcMarketCondition, { wins: number; losses: number; draws: number }>;
}

export interface OtcPairPerformanceRecord {
  symbol: string;
  marketType: 'OTC';
  updatedAtMs: number;
  overall: OtcStrategyPerfStats;
  byStrategy: Record<OtcStrategyId, OtcStrategyPerfStats>;
}

export interface OtcBacktestStrategyReport {
  strategyId: OtcStrategyId;
  strategyName: string;
  status: 'COMPLETED' | 'INSUFFICIENT_DATA';
  trainSetups: number;
  testSetups: number;
  requiredMinSetups: number;
  testStats: OtcStrategyPerfStats;
}

export interface OtcBacktestReport {
  symbol: string;
  marketType: 'OTC';
  status: 'COMPLETED' | 'INSUFFICIENT_DATA';
  totalEligibleSetups: number;
  requiredMinSetups: number;
  trainRatio: number;
  splitTimeSec: number | null;
  payoutAssumedPct: number;
  strategies: OtcBacktestStrategyReport[];
  overallTestStats: OtcStrategyPerfStats;
  note: string;
}

export interface OtcQuantAnalysisSnapshot {
  symbol: string;
  marketType: 'OTC';
  generatedAtMs: number;
  dataQuality: OtcDataQualityReport;
  latestCandle: AnalyzedOtcCandle | null;
  candleCount1m: number;
  mtf: OtcMultiTimeframeReport;
  marketCondition: OtcMarketConditionReport;
  strategies: OtcStrategyResult[];
  signal: OtcSignalDecision;
}

export function classifyQualityTier(score: number): OtcQualityTier {
  if (score >= 85) return 'HIGH';
  if (score >= 75) return 'GOOD';
  if (score >= 65) return 'MODERATE';
  return 'REJECT';
}
