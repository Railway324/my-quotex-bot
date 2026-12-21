/**
 * Self-Learning AI Knowledge & Adaptive Signal Intelligence — Domain Types
 *
 * Maps 1-to-1 to the 18 persistent collections:
 * ai_signal_snapshots, ai_signal_results, ai_market_contexts, ai_trade_analysis,
 * ai_pattern_statistics, ai_knowledge_base, ai_knowledge_versions,
 * ai_strategy_performance, ai_model_versions, ai_model_metrics,
 * ai_training_jobs, ai_validation_runs, ai_shadow_predictions,
 * ai_counterfactual_results, ai_drift_events, ai_learning_logs,
 * ai_settings, ai_audit_logs
 */

export type AiOperatingMode =
  | 'OFF'
  | 'LEARNING_ONLY'
  | 'SHADOW'
  | 'ASSISTED'
  | 'VALIDATED_ADAPTIVE';

export type AiDecision = 'BUY' | 'SELL' | 'NO_TRADE';
export type SignalDirection = 'CALL' | 'PUT';

export type AiResultStatus =
  | 'PENDING'
  | 'WIN'
  | 'LOSS'
  | 'DRAW'
  | 'INVALID'
  | 'UNKNOWN'
  | 'CANCELLED'
  | 'DATA_ERROR';

export type DataOrigin = 'SIMULATED' | 'EXECUTED' | 'BACKTESTED' | 'SHADOW' | 'IMPORTED_HISTORY';

export type MarketKind = 'OTC' | 'REAL';

export type TrendRegimeLabel =
  | 'STRONG_BULLISH'
  | 'WEAK_BULLISH'
  | 'STRONG_BEARISH'
  | 'WEAK_BEARISH'
  | 'SIDEWAYS'
  | 'RANGING'
  | 'UNCERTAIN';

export type VolatilityRegimeLabel = 'LOW_VOLATILITY' | 'NORMAL_VOLATILITY' | 'HIGH_VOLATILITY';

export type StructureRegimeLabel =
  | 'BREAKOUT'
  | 'POSSIBLE_FALSE_BREAKOUT'
  | 'REVERSAL_CANDIDATE'
  | 'RANGING'
  | 'TREND_CONTINUATION'
  | 'UNCERTAIN';

export type KnowledgeCategory =
  | 'SUCCESSFUL_PATTERN'
  | 'FAILED_PATTERN'
  | 'HIGH_RISK_CONDITION'
  | 'INDICATOR_RELIABILITY'
  | 'ENTRY_TIMING'
  | 'EXPIRY_TIMING'
  | 'MARKET_SPECIFIC'
  | 'TREND_SPECIFIC'
  | 'REPEATED_MISTAKE'
  | 'AVOIDED_CONDITION'
  | 'CONFIDENCE_CALIBRATION'
  | 'STRATEGY_PERFORMANCE'
  | 'DATA_QUALITY_FAILURE';

export type KnowledgeStatus =
  | 'OBSERVED'
  | 'CANDIDATE'
  | 'TESTING'
  | 'VALIDATED'
  | 'APPROVED'
  | 'ACTIVE'
  | 'SUSPENDED'
  | 'EXPIRED'
  | 'REJECTED'
  | 'ROLLED_BACK';

export type EvidenceStrength = 'INSUFFICIENT' | 'WEAK' | 'MODERATE' | 'STRONG';

export type AnalysisReasonCode =
  | 'TREND_ALIGNED'
  | 'ENTRY_TIMING_OPTIMAL'
  | 'EXPIRY_SUITABLE'
  | 'MOMENTUM_SUPPORTIVE'
  | 'SR_HELD_AS_EXPECTED'
  | 'THESIS_CONSISTENT'
  | 'CONFIDENCE_JUSTIFIED'
  | 'POSSIBLY_ACCIDENTAL_WIN'
  | 'WRONG_TREND_DETECTION'
  | 'WEAK_CONFIRMATION'
  | 'FALSE_BREAKOUT'
  | 'SR_FAILURE'
  | 'MOMENTUM_MISINTERPRETATION'
  | 'EXCESSIVE_VOLATILITY'
  | 'LOW_VOLATILITY'
  | 'LATE_ENTRY'
  | 'EARLY_ENTRY'
  | 'INCORRECT_EXPIRY'
  | 'MARKET_REGIME_TRANSITION'
  | 'INDICATOR_CONFLICT'
  | 'CANDLE_FORMATION_ERROR'
  | 'PRICE_FEED_DELAY'
  | 'INCOMPLETE_CANDLE_USAGE'
  | 'DATA_QUALITY_PROBLEM'
  | 'MODEL_OVERCONFIDENCE'
  | 'NORMAL_STATISTICAL_VARIANCE'
  | 'UNKNOWN_CAUSE'
  | 'INSUFFICIENT_EVIDENCE';

export interface CandleWindowItem {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  complete: boolean;
}

export interface MarketContextRecord {
  id: string;
  signalId: string;
  symbol: string;
  marketType: MarketKind;
  timeframeSec: number;
  trendRegime: TrendRegimeLabel;
  volatilityRegime: VolatilityRegimeLabel;
  structureRegime: StructureRegimeLabel;
  compositeRegime: string;
  trendSlope: number | null;
  atrPct: number | null;
  rsi14: number | null;
  emaFast: number | null;
  emaSlow: number | null;
  emaSpreadPct: number | null;
  macdHistogram: number | null;
  adx14: number | null;
  srDistancePct: number | null;
  momentumScore: number | null;
  wickToBodyRatio: number | null;
  bodyToRangeRatio: number | null;
  snrZone: string;
  candlePatterns: string[];
  volumeAvailable: false; // Strictly honest: OTC feed provides no exchange volume
  featureVector: number[]; // Normalized dimensionless features (no raw price level!)
  recordedAtUtc: string;
}

/** 1. ai_signal_snapshots — immutable record captured BEFORE publication */
export interface AiSignalSnapshot {
  signalId: string;
  userId: string;
  strategyScope: string;
  symbol: string;
  marketName: string;
  marketType: MarketKind;
  timeframeSec: number;
  expirySec: number;
  generatedAtUtc: string;
  generatedAtMs: number;
  entryTimestampUtc: string;
  entryTimeSec: number;
  expectedExpiryUtc: string;
  expectedExpirySec: number;
  entryPrice: number;
  payoutPct: number | null;
  publishedDirection: SignalDirection | null;
  originalStrategyDirection: SignalDirection;
  aiAdjustedDirection: SignalDirection | null;
  finalDecision: AiDecision;
  originalConfidence: number;
  calibratedConfidence: number | null;
  buyProbability: number | null;
  sellProbability: number | null;
  drawProbability: number | null;
  expectedValue: number | null;
  breakEvenWinRate: number | null;
  marketTrend: string;
  marketStructure: string;
  marketRegime: string;
  volatility: number | null;
  momentum: number | null;
  candlePatterns: string[];
  supportLevel: number | null;
  resistanceLevel: number | null;
  indicatorValues: Record<string, number | string | null>;
  candleWindow: CandleWindowItem[];
  candleComplete: boolean;
  priceFeedFreshnessMs: number | null;
  dataQualityScore: number;
  strategyName: string;
  strategyVersion: string;
  modelVersion: string;
  knowledgeVersion: number;
  appliedKnowledgeIds: string[];
  decisionReasonCodes: string[];
  rejectionReasonCodes: string[];
  dataOrigin: DataOrigin;
  operatingModeAtDecision: AiOperatingMode;
  immutable: true;
  createdAtUtc: string;
}

/** 2. ai_signal_results — stored SEPARATELY from immutable snapshot */
export interface AiSignalResult {
  resultId: string;
  signalId: string;
  status: AiResultStatus;
  outcomeType: DataOrigin;
  entryPriceVerified: number | null;
  settlementPrice: number | null;
  entryTimestampVerifiedUtc: string | null;
  expiryTimestampVerifiedUtc: string | null;
  dataSource: string;
  priceIntegrityOk: boolean;
  feedFreshAtSettlement: boolean;
  excludedFromTraining: boolean;
  exclusionReason: string | null;
  netPnlUnit: number | null; // Unit stake PnL: +payoutRatio on WIN, -1 on LOSS, 0 on DRAW
  rawOutcomeLabel: string | null; // e.g. DIRECT_WIN, MTG_WIN, LOSS, DRAW
  settledAtUtc: string;
  settledAtMs: number;
  attemptCount: number;
}

export interface AnalysisFinding {
  reasonCode: AnalysisReasonCode;
  observedFact: string;
  inferredExplanation: string;
  supportingEvidence: string[];
  evidenceStrength: EvidenceStrength;
  indicatorObservations: Record<string, number | string | null>;
  alternativeExplanation: string;
  suggestedResearchAction: string;
  uncertaintyStatus: 'DEFINITE_DATA_FACT' | 'UNCERTAIN_INFERENCE' | 'INSUFFICIENT_EVIDENCE';
}

/** 4. ai_trade_analysis */
export interface AiTradeAnalysis {
  analysisId: string;
  signalId: string;
  outcome: AiResultStatus;
  direction: SignalDirection | null;
  symbol: string;
  marketType: MarketKind;
  setupType: string;
  findings: AnalysisFinding[];
  primaryReasonCode: AnalysisReasonCode;
  summaryEn: string;
  summaryBn: string;
  wasPotentiallyAccidentalWin: boolean;
  confidenceJustified: boolean | null;
  llmNarrative: string | null; // Informational only — never used as verified label
  analyzedAtUtc: string;
  analyzedAtMs: number;
}

/** 5. ai_pattern_statistics */
export interface AiPatternStatistic {
  patternKey: string;
  marketType: MarketKind;
  timeframeSec: number;
  expirySec: number;
  regime: string;
  setupType: string;
  snrZone: string;
  sampleCount: number;
  independentSampleCount: number;
  buyWins: number;
  buyLosses: number;
  sellWins: number;
  sellLosses: number;
  draws: number;
  buyWinRate: number | null;
  sellWinRate: number | null;
  drawRate: number | null;
  expectedValue: number | null;
  uncertaintyHalfWidth: number | null;
  patternStability: number; // 0..1
  recentWinRate: number | null;
  failureReasons: Record<string, number>;
  lastUpdatedUtc: string;
}

/** 6. ai_knowledge_base */
export interface AiKnowledgeRecord {
  knowledgeId: string;
  title: string;
  description: string;
  category: KnowledgeCategory;
  marketScope: string; // e.g., 'ALL_OTC' or 'EURUSD_otc'
  marketType: MarketKind;
  timeframeSec: number;
  expirySec: number;
  marketRegime: string;
  applicableConditions: string[];
  requiredConfirmations: string[];
  directionBias: 'AVOID_BUY' | 'AVOID_SELL' | 'AVOID_ALL' | 'SUPPORT_BUY' | 'SUPPORT_SELL' | 'CALIBRATION' | 'WEIGHT_ADJUST';
  supportingSampleCount: number;
  independentSampleCount: number;
  winCount: number;
  lossCount: number;
  drawCount: number;
  estimatedWinProb: number | null;
  estimatedLossProb: number | null;
  expectedValue: number | null;
  uncertaintyHalfWidth: number | null;
  historicalValidationWinRate: number | null;
  forwardTestWinRate: number | null;
  recentPerformanceWinRate: number | null;
  evidenceStrength: EvidenceStrength;
  status: KnowledgeStatus;
  version: number;
  parentVersion: number | null;
  createdAtUtc: string;
  lastValidatedAtUtc: string | null;
  reviewAfterUtc: string;
  expiresAtUtc: string | null;
  lastTransitionReason: string;
  sourceSignalIds: string[];
}

/** 7. ai_knowledge_versions */
export interface AiKnowledgeVersionEntry {
  versionId: string;
  knowledgeId: string;
  version: number;
  parentVersion: number | null;
  fromStatus: KnowledgeStatus | null;
  toStatus: KnowledgeStatus;
  actor: string;
  reason: string;
  snapshotWinRate: number | null;
  snapshotSampleCount: number;
  createdAtUtc: string;
}

/** 8. ai_strategy_performance */
export interface AiStrategyPerformance {
  strategyKey: string;
  strategyName: string;
  marketType: MarketKind;
  regime: string;
  wins: number;
  losses: number;
  draws: number;
  sampleCount: number;
  winRate: number | null;
  recentWinRate: number | null;
  expectedValue: number | null;
  baselineWeight: number;
  adaptiveWeight: number; // Bounded 0.50 .. 1.35
  weightChangeReason: string;
  status: 'BASELINE' | 'ACTIVE_ADAPTIVE' | 'DOWNWEIGHTED' | 'INSUFFICIENT_DATA';
  lastUpdatedUtc: string;
}

export interface CalibrationBin {
  bucketLabel: string;
  minProb: number;
  maxProb: number;
  count: number;
  meanPredicted: number;
  observedFrequency: number;
  gap: number;
}

export interface ModelValidationMetrics {
  sampleCount: number;
  trainCount: number;
  calibrationCount: number;
  testCount: number;
  winRate: number | null;
  baselineWinRate: number | null;
  expectedValue: number | null;
  baselineExpectedValue: number | null;
  signalCoveragePct: number | null;
  skippedSignals: number;
  brierScore: number | null;
  logLoss: number | null;
  calibrationError: number | null;
  maxDrawdownUnits: number | null;
  maxLosingStreak: number;
  worstRegime: string | null;
  worstRegimeWinRate: number | null;
  reliabilityCurve: CalibrationBin[];
  overconfidenceDetected: boolean;
  stabilityScore: number | null;
  byMarketType: Record<string, { wins: number; losses: number; winRate: number | null }>;
  byTimeframe: Record<string, { wins: number; losses: number; winRate: number | null }>;
}

/** 9. ai_model_versions */
export interface AiModelVersion {
  modelId: string;
  version: string;
  algorithm: 'LOGISTIC_REGRESSION_L2_PLATT';
  role: 'CHAMPION' | 'CHALLENGER' | 'ARCHIVED' | 'REJECTED' | 'ROLLED_BACK';
  deploymentStatus: 'ACTIVE' | 'CANDIDATE' | 'VALIDATED' | 'REJECTED' | 'SUSPENDED' | 'ROLLED_BACK';
  featureSchema: string[];
  trainingPeriodStartUtc: string | null;
  trainingPeriodEndUtc: string | null;
  dataVersion: number;
  config: {
    learningRate: number;
    l2Penalty: number;
    epochs: number;
    trainRatio: number;
    calibrationRatio: number;
    embargoCount: number;
  };
  artifact: {
    means: number[];
    stds: number[];
    weights: number[];
    bias: number;
    plattA: number;
    plattB: number;
    trainedOnCount: number;
  };
  validationMetrics: ModelValidationMetrics;
  promotionDecision: 'PROMOTE_RECOMMENDED' | 'REJECTED_WORSE_THAN_BASELINE' | 'INSUFFICIENT_DATA' | 'ACTIVE';
  promotionReason: string;
  parentModelId: string | null;
  createdAtUtc: string;
  deployedAtUtc: string | null;
  rolledBackAtUtc: string | null;
  rollbackReason: string | null;
}

/** 10. ai_model_metrics */
export interface AiModelMetricPoint {
  id: string;
  modelVersion: string;
  recordedAtUtc: string;
  windowSize: number;
  winRate: number | null;
  expectedValue: number | null;
  brierScore: number | null;
  calibrationError: number | null;
  coveragePct: number | null;
  drawdownUnits: number;
  origin: DataOrigin;
}

/** 11. ai_training_jobs */
export interface AiTrainingJob {
  jobId: string;
  jobType: 'BATCH_TRAINING' | 'WALK_FORWARD_VALIDATION' | 'DRIFT_RECHECK';
  status: 'QUEUED' | 'RUNNING' | 'COMPLETED' | 'FAILED';
  triggeredBy: string;
  startedAtUtc: string;
  completedAtUtc: string | null;
  resultModelId: string | null;
  summary: string;
  error: string | null;
}

/** 12. ai_validation_runs */
export interface AiValidationRun {
  runId: string;
  modelId: string;
  knowledgeIdsEvaluated: string[];
  method: 'CHRONOLOGICAL_WALK_FORWARD_PURGED';
  embargoBars: number;
  metrics: ModelValidationMetrics;
  passedCriteria: boolean;
  reasons: string[];
  executedAtUtc: string;
}

/** 13. ai_shadow_predictions */
export interface AiShadowPrediction {
  shadowId: string;
  signalId: string;
  symbol: string;
  marketType: MarketKind;
  baselineDirection: SignalDirection | null;
  aiDecision: AiDecision;
  aiDirection: SignalDirection | null;
  calibratedProb: number | null;
  expectedValue: number | null;
  agreedWithBaseline: boolean;
  actualOutcome: AiResultStatus;
  baselineWouldWin: boolean | null;
  aiWouldWin: boolean | null;
  recordedAtUtc: string;
}

/** 14. ai_counterfactual_results */
export interface AiCounterfactualResult {
  counterfactualId: string;
  signalId: string;
  symbol: string;
  marketType: MarketKind;
  originalDirection: SignalDirection;
  originalOutcome: AiResultStatus;
  oppositeDirection: SignalDirection;
  oppositeHypotheticalOutcome: AiResultStatus;
  delayedEntryNote: string;
  alternateExpiryNote: string;
  noTradeAvoidedNegEv: boolean | null;
  multipleTestingWarning: string;
  researchOnly: true;
  evaluatedAtUtc: string;
}

/** 15. ai_drift_events */
export interface AiDriftEvent {
  driftId: string;
  severity: 'INFO' | 'WARNING' | 'CRITICAL';
  driftType:
    | 'WIN_RATE_DETERIORATION'
    | 'EV_DETERIORATION'
    | 'CALIBRATION_DETERIORATION'
    | 'VOLATILITY_SHIFT'
    | 'FEATURE_SHIFT'
    | 'DATA_QUALITY_DROP';
  metricName: string;
  baselineValue: number;
  recentValue: number;
  delta: number;
  recommendedAction: string;
  autoActionTaken: string | null;
  acknowledged: boolean;
  detectedAtUtc: string;
}

/** 16. ai_learning_logs */
export interface AiLearningLogEntry {
  logId: string;
  level: 'INFO' | 'WARN' | 'ERROR';
  phase: 'SNAPSHOT' | 'VERIFY' | 'ANALYSIS' | 'PATTERN' | 'KNOWLEDGE' | 'TRAINING' | 'VALIDATION' | 'DRIFT' | 'ROLLBACK' | 'WORKER' | 'SETTINGS';
  message: string;
  metadata?: Record<string, unknown>;
  createdAtUtc: string;
}

/** 17. ai_settings — all 18 independent toggles + 5 Operating Modes */
export interface AiSelfLearningSettings {
  operatingMode: AiOperatingMode;
  enableSelfLearning: boolean;
  enableTradeMemory: boolean;
  enableWinAnalysis: boolean;
  enableLossAnalysis: boolean;
  enableHistoricalPatternMatching: boolean;
  enableAiKnowledgeUsage: boolean;
  enableAdaptiveStrategyWeighting: boolean;
  enableMistakePrevention: boolean;
  enableMarketRegimeDetection: boolean;
  enableConfidenceCalibration: boolean;
  enableCounterfactualAnalysis: boolean;
  enableShadowTesting: boolean;
  enableAutomaticCandidateTraining: boolean;
  enableManualModelApproval: boolean;
  enableDriftDetection: boolean;
  enableAutomaticSafetyRollback: boolean;
  enableAiExplanation: boolean;
  enableNoTradeDecisions: boolean;
  // Configurable bounded thresholds
  minIndependentSamplesForCandidate: number;
  minIndependentSamplesForValidation: number;
  minEvThreshold: number;
  maxStrategyWeightStep: number;
  inferenceTimeoutMs: number;
  retentionDays: number;
  updatedAtUtc: string;
  updatedBy: string;
}

/** 18. ai_audit_logs */
export interface AiAuditLogEntry {
  auditId: string;
  actor: string;
  action: string;
  targetType: 'SETTINGS' | 'KNOWLEDGE' | 'MODEL' | 'TRAINING_JOB' | 'SYNC' | 'ROLLBACK';
  targetId: string;
  details: string;
  createdAtUtc: string;
}

export interface WhyAiSelectedExplanation {
  signalId: string | null;
  originalStrategySignal: SignalDirection | 'WAIT';
  finalAiDecision: AiDecision;
  operatingMode: AiOperatingMode;
  marketRegime: string;
  relevantPatternCount: number;
  independentSampleSize: number;
  historicalBuyWinRate: number | null;
  historicalSellWinRate: number | null;
  historicalExpectedValue: number | null;
  similarityScore: number | null;
  currentConfirmations: string[];
  appliedKnowledgeRules: Array<{ knowledgeId: string; title: string; status: KnowledgeStatus }>;
  previousSimilarMistakes: string[];
  riskWarnings: string[];
  calibratedProbability: number | null;
  calibrationStatus: 'CALIBRATED' | 'INSUFFICIENT_VALIDATED_DATA';
  expectedValue: number | null;
  breakEvenWinRate: number | null;
  changeOrRejectReasons: string[];
  summaryEn: string;
  summaryBn: string;
  neverAutoReversed: true;
  generatedAtUtc: string;
}

export interface PatternSimilarityResult {
  status: 'MATCHED' | 'INSUFFICIENT_HISTORY';
  matchingSampleCount: number;
  independentSampleCount: number;
  similarityScore: number | null;
  historicalBuyWinRate: number | null;
  historicalSellWinRate: number | null;
  drawRate: number | null;
  historicalExpectedValue: number | null;
  recentPerformanceWinRate: number | null;
  uncertaintyHalfWidth: number | null;
  patternStability: number | null;
  relevantKnowledgeIds: string[];
  historicalFailureReasons: string[];
}

export interface SelfLearningDatabaseState {
  schemaVersion: number;
  dataVersion: number;
  updatedAtUtc: string;
  ai_settings: AiSelfLearningSettings;
  ai_signal_snapshots: AiSignalSnapshot[];
  ai_signal_results: AiSignalResult[];
  ai_market_contexts: MarketContextRecord[];
  ai_trade_analysis: AiTradeAnalysis[];
  ai_pattern_statistics: AiPatternStatistic[];
  ai_knowledge_base: AiKnowledgeRecord[];
  ai_knowledge_versions: AiKnowledgeVersionEntry[];
  ai_strategy_performance: AiStrategyPerformance[];
  ai_model_versions: AiModelVersion[];
  ai_model_metrics: AiModelMetricPoint[];
  ai_training_jobs: AiTrainingJob[];
  ai_validation_runs: AiValidationRun[];
  ai_shadow_predictions: AiShadowPrediction[];
  ai_counterfactual_results: AiCounterfactualResult[];
  ai_drift_events: AiDriftEvent[];
  ai_learning_logs: AiLearningLogEntry[];
  ai_audit_logs: AiAuditLogEntry[];
  workerHealth: {
    status: 'HEALTHY' | 'DEGRADED' | 'IDLE';
    lastTickUtc: string | null;
    lastBatchLearningUtc: string | null;
    lastValidationUtc: string | null;
    lastDriftCheckUtc: string | null;
    pendingVerificationCount: number;
    lastError: string | null;
  };
}

export interface SelfLearningDashboardSummary {
  operatingMode: AiOperatingMode;
  learningEnabled: boolean;
  knowledgeUsageEnabled: boolean;
  aiHealthStatus: 'HEALTHY' | 'DEGRADED' | 'IDLE';
  totalRecordedSignals: number;
  totalVerifiedOutcomes: number;
  wins: number;
  losses: number;
  draws: number;
  invalidCount: number;
  skippedSignals: number;
  pendingCount: number;
  historicalWinRate: number | null;
  recentWinRate: number | null;
  expectedValue: number | null;
  breakEvenWinRate: number | null;
  activeKnowledgeCount: number;
  candidateKnowledgeCount: number;
  validatedKnowledgeCount: number;
  rejectedKnowledgeCount: number;
  suspendedKnowledgeCount: number;
  currentModelVersion: string | null;
  championBrierScore: number | null;
  championCalibrationError: number | null;
  lastTrainingTimeUtc: string | null;
  lastValidationTimeUtc: string | null;
  currentDriftStatus: 'NOMINAL' | 'WARNING' | 'CRITICAL';
  openDriftEvents: number;
  dataQualityStatus: 'GOOD' | 'DEGRADED' | 'LIMITED';
  simulatedCount: number;
  executedCount: number;
  importedHistoryCount: number;
  shadowCount: number;
}

export interface SelfLearningAssistRuleSummary {
  knowledgeId: string;
  title: string;
  marketType: MarketKind;
  marketScope: string;
  marketRegime: string;
  applicableConditions: string[];
  directionBias: AiKnowledgeRecord['directionBias'];
  winCount: number;
  lossCount: number;
  status: KnowledgeStatus;
}

export interface SelfLearningAssistPatternEdge {
  patternKey: string;
  marketType: MarketKind;
  regime: string;
  setupType: string;
  snrZone: string;
  independentSampleCount: number;
  buyWinRate: number | null;
  sellWinRate: number | null;
  expectedValue: number | null;
  patternStability: number;
}

export interface SelfLearningAssistMarketEdge {
  symbol: string;
  marketType: MarketKind;
  wins: number;
  losses: number;
  winRate: number;
}

export interface SelfLearningAssistProfile {
  operatingMode: AiOperatingMode;
  knowledgeUsageEnabled: boolean;
  adaptiveWeightingEnabled: boolean;
  mistakePreventionEnabled: boolean;
  totalRecordedSignals: number;
  totalVerifiedOutcomes: number;
  wins: number;
  losses: number;
  draws: number;
  historicalWinRate: number | null;
  activeRules: SelfLearningAssistRuleSummary[];
  candidateTraps: SelfLearningAssistRuleSummary[];
  patternEdges: SelfLearningAssistPatternEdge[];
  marketEdges: SelfLearningAssistMarketEdge[];
  strategyWeights: Array<{
    strategyName: string;
    marketType: MarketKind;
    regime: string;
    adaptiveWeight: number;
    winRate: number | null;
    totalTrades: number;
  }>;
  updatedAtUtc: string;
}

export interface AssistCandidateEvaluation {
  scoreDelta: number;
  avoid: boolean;
  avoidReason: string | null;
  warnings: string[];
  appliedRuleIds: string[];
  matchedPatternKey: string | null;
  reversalStatus: 'BLIND_REVERSAL_DISABLED' | 'INSUFFICIENT_EVIDENCE';
  summary: string | null;
}


