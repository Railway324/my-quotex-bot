export type MarketCategory = 'Currency' | 'Cryptocurrency' | 'Commodity';

export type Timeframe = '1m' | '5m' | '15m' | '30m' | '1h' | '4h';

export type ChartTimeframe = '1M' | '5M' | '15M' | '30M' | '1H';

export type BiasDirection = 'UP' | 'DOWN' | 'NEUTRAL';

export type TradeDirection = 'UP' | 'DOWN';

export type TrendState = 'BULLISH' | 'BEARISH' | 'RANGING';

export type SniperEngineStatus = 'IDLE' | 'ACTIVE' | 'PAUSED';

export type SignalPhase =
  | 'SCANNING'
  | 'CANDIDATE_LOCKED'
  | 'PUBLISHED_PRE_ENTRY'
  | 'ACTIVE_TRADE'
  | 'MTG_RECOVERY'
  | 'SKIPPED_CYCLE';

export type DirectOutcome = 'PENDING' | 'WIN' | 'LOSS' | 'DRAW' | 'UNVERIFIED';

export type MtgOutcome = 'NOT_NEEDED' | 'PENDING' | 'WIN' | 'LOSS' | 'DRAW' | 'UNVERIFIED' | 'SKIPPED';

export type FinalCycleOutcome = 'PENDING' | 'DIRECT_WIN' | 'MTG_WIN' | 'LOSS' | 'DRAW' | 'UNVERIFIED';

export interface Candle {
  time: number; // Unix seconds (UTC)
  open: number;
  high: number;
  low: number;
  close: number;
  complete: boolean;
}

export interface QxSymbolInfo {
  symbol: string; // Exact OTCFeed or Biquote symbol e.g. USDBDT_otc or EURUSD
  name: string; // Display name e.g. USD/BDT (OTC) or EUR/USD
  category: MarketCategory;
  live: boolean;
  payout: number; // Percentage e.g. 88
  payoutActive: boolean;
  payoutUpdatedAt: number | null;
  bars1m: number;
  firstTime: number | null;
  lastTime: number | null;
  sourceProvider?: 'otcfeed' | 'biquote';
  bid?: number | null;
  ask?: number | null;
  spread?: number | null;
  quoteAgeSeconds?: number | null;
  marketState?: string | null;
  stale?: boolean;
  lastTickAt?: number | null;
}

export interface CandleAnatomy {
  bodyRatio: number; // 0..1
  upperWickRatio: number; // 0..1
  lowerWickRatio: number; // 0..1
  closePosition: number; // 0..1 (0 = low, 1 = high)
  range: number;
  isBullish: boolean;
  isDoji: boolean;
  bullishStreak: number;
  bearishStreak: number;
  buyerPowerPct: number; // 0..100 estimated from body + wick + close position
  sellerPowerPct: number; // 0..100
}

export type BreakoutState =
  | 'CONFIRMED_BREAKOUT_HOLD'
  | 'CONFIRMED_BREAKDOWN_HOLD'
  | 'CONFIRMED_FAKE_BREAKOUT_REV'
  | 'CONFIRMED_FAKE_BREAKDOWN_REV'
  | 'UNCONFIRMED_BREAKOUT'
  | 'UNCONFIRMED_BREAKDOWN'
  | 'NONE';

export type RepeatedLevelState =
  | 'NONE'
  | 'RETESTED_SUPPORT_WAIT'
  | 'RETESTED_RESISTANCE_WAIT'
  | 'LEVEL_BREAK_CONFIRMED_UP'
  | 'LEVEL_BREAK_CONFIRMED_DOWN';

export type FvgState =
  | 'BULLISH_FVG_MAGNET'
  | 'BEARISH_FVG_MAGNET'
  | 'BOTH_SIDED_FVG'
  | 'NONE';

export type OtcMarketRegime =
  | 'TRENDING_CLEAN'
  | 'REVERSAL_SWING'
  | 'MEAN_REVERTING'
  | 'CHOPPY_TRAP';

export type SignalSetupType = 'REVERSAL' | 'CONTINUATION' | 'NEUTRAL';

export type CandlePatternCode =
  | 'BULLISH_ENGULFING'
  | 'BEARISH_ENGULFING'
  | 'HAMMER_PINBAR'
  | 'SHOOTING_STAR_PINBAR'
  | 'MORNING_STAR_SHIFT'
  | 'EVENING_STAR_SHIFT'
  | 'TWEEZER_BOTTOM'
  | 'TWEEZER_TOP'
  | 'PIERCING_RECLAIM'
  | 'DARK_CLOUD_REJECTION'
  | 'INSIDE_BAR_BREAK_UP'
  | 'INSIDE_BAR_BREAK_DOWN'
  | 'CONTROLLED_MARUBOZU_UP'
  | 'CONTROLLED_MARUBOZU_DOWN'
  | 'EXHAUSTION_CLIMAX'
  | 'TRAP_WICK_REJECTION'
  | 'DOJI_INDECISION'
  | 'NEUTRAL_FLOW';

export interface CandlePatternInfo {
  code: CandlePatternCode;
  name: string;
  bias: BiasDirection;
  setupType: SignalSetupType;
  reliability: number; // 0..100
  psychology: string;
}

export interface IndicatorSnapshot {
  price: number;
  ema6: number;
  ema9: number;
  ema18: number;
  ema21: number;
  rsi9: number;
  macdLine: number;
  macdSignal: number;
  macdHistogram: number;
  atr14: number;
  atrRatio: number; // current range / atr14
  bbUpper: number;
  bbMiddle: number;
  bbLower: number;
  bbWidthPct: number;
  momentum5: number; // % rate of change over 5 bars
  supportLevel: number;
  resistanceLevel: number;
  priorSwingHigh: number;
  priorSwingLow: number;
  breakoutState: BreakoutState;
  repeatedLevelState: RepeatedLevelState;
  repeatedLevelPrice: number | null;
  levelTestsLast6m: number;
  fvgState: FvgState;
  fvgZone: [number, number] | null;
  dojiCount10: number;
  colorFlips10: number;
  efficiencyRatio12: number;
  continuationRate25: number;
  demandZone: [number, number];
  supplyZone: [number, number];
  anatomy: CandleAnatomy;
  candlePattern: CandlePatternInfo;
}

export const STRATEGY_IDS = [
  'ema_trend_continuation',
  'ema_pullback',
  'support_reversal',
  'resistance_reversal',
  'supply_demand_reaction',
  'engulfing_reversal',
  'double_candle_reversal',
  'candle_streak_continuation',
  'liquidity_sweep_reversal',
  'false_breakout_reversal',
  'breakout_retest',
  'market_structure_bos_mss',
  'midrange_avoidance',
  'buyer_seller_power_shift',
  'multi_timeframe_confirmation',
  'momentum_reversal',
  'round_number_reaction',
  'trend_exhaustion',
  'range_reversal',
  'fvg_liquidity_magnet',
] as const;

export type StrategyId = (typeof STRATEGY_IDS)[number];

export interface StrategyEvaluation {
  id: StrategyId;
  name: string;
  direction: BiasDirection;
  strength: number; // 0..100
  confidence: number; // 0..100
  weight: number; // Adaptive weight (default 1.0)
  conditions: string[];
  contradictions: string[];
  marketSuitability: string;
  historicalWinRate: number | null;
  historicalSamples: number;
}

export interface MarketAnalysisCard {
  symbol: string;
  name: string;
  category: MarketCategory;
  price: number;
  payout: number;
  live: boolean;
  dataQuality: 'LIVE' | 'DELAYED_PREVIEW' | 'INCOMPLETE' | 'OFFLINE' | 'SUBSCRIPTION_LIMITED';
  delayedMinutes: number;
  subscriptionBlocked?: boolean;
  subscriptionError?: string | null;
  overviewChange1h?: number | null;
  streamConnected?: boolean;
  bias: BiasDirection;
  confidenceScore: number; // 0..100
  marketQualityScore?: number; // 0..100 OTC cleanliness & behavior score
  marketRegime?: OtcMarketRegime;
  setupType?: SignalSetupType;
  candlePsychology?: string;
  fvgCondition?: string;
  bullishEvidenceScore: number; // 0..100
  bearishEvidenceScore: number; // 0..100
  candleStrength: number; // 0..100
  trends: {
    m1: TrendState;
    m5: TrendState;
    m15: TrendState;
    m30: TrendState;
    h1: TrendState;
    h4: TrendState;
  };
  supportResistanceCondition: string;
  supplyDemandCondition: string;
  liquidityReaction: string;
  strategyConfirmation: string;
  confirmingStrategies: string[];
  contradictions: string[];
  validForSignal: boolean;
  rejectionReason: string | null;
  aiKnowledgeStatus: string;
  ranking: number; // 1..N
  indicators: IndicatorSnapshot;
  strategies: StrategyEvaluation[];
  analyzedAt: number; // Unix ms
  lastCandleTime: number; // Unix sec
}

export interface SignalRecord {
  id: string;
  cycleKey: string; // e.g. `${targetCandleTime}`
  symbol: string;
  marketName: string;
  direction: TradeDirection;
  action: 'BUY' | 'SELL';
  timeframe: '1 MINUTE';
  publishedAt: number; // Unix ms (at :52-:53s before target candle)
  entryTime: number; // Unix sec (target 1m candle open)
  expiryTime: number; // Unix sec (entryTime + 60)
  entryPrice: number;
  exitPrice: number | null;
  confidence: number;
  payout: number; // Snapshot payout %
  strategies: string[];
  setupType?: SignalSetupType;
  candlePatternName?: string;
  candlePsychology?: string;
  candleStructure: string;
  trendContext: string;
  indicatorSummary: {
    ema6: number;
    ema18: number;
    rsi9: number;
    macdHistogram: number;
    atr14: number;
    bbPosition: string;
  };
  directOutcome: DirectOutcome;
  mtgEnabled: boolean;
  mtgEntryTime: number | null;
  mtgExpiryTime: number | null;
  mtgEntryPrice: number | null;
  mtgExitPrice: number | null;
  mtgOutcome: MtgOutcome;
  finalOutcome: FinalCycleOutcome;
  simulatedPnlUnits: number; // Initial stake 1 unit ($1); MTG 2.2 units ($2.20)
  stakeUsd?: number;
  expectedWinProfitUsd?: number;
  expectedPayoutReturnUsd?: number;
  actualReturnUsd?: number;
  aiRationale: string;
  failureDiagnosis: string | null;
  winningPatternNote: string | null;
  verifiedAt: number | null;
  isDelayedReference: boolean;
}

export interface MarketMemory {
  symbol: string;
  marketName: string;
  marketState: string;
  bestHistoricalSetup: string;
  observedCycles: number;
  verifiedCycles: number;
  directWins: number;
  directLosses: number;
  mtgWins: number;
  mtgLosses: number;
  draws: number;
  netPnlUnits: number;
  bestTimeHoursUtc6: number[];
  recentPatterns: string[];
  recentDiagnoses: string[];
  lastUpdatedAt: number | null;
}

export interface StrategyStats {
  id: StrategyId;
  name: string;
  weight: number;
  observations: number;
  directWins: number;
  directLosses: number;
  mtgWins: number;
  mtgLosses: number;
  winRate: number;
  lastAdjustedAt: number | null;
  adjustmentNote: string | null;
}

export interface PerformanceSummary {
  totalCycles: number;
  directWins: number;
  directLosses: number;
  mtgWins: number;
  mtgLosses: number;
  totalWins: number;
  totalLosses: number;
  draws: number;
  unverified: number;
  netSimulatedPnl: number;
  overallCycleWinRate: number;
  directWinRate: number;
  mtgWinRate: number;
  highestWinStreak: number;
  highestLossStreak: number;
  currentWinStreak: number;
  currentLossStreak: number;
}

export interface AiKnowledgeSummary {
  knowledgeScore: number; // 0..100 derived from verified observations & accuracy
  status: string;
  totalMarketsObserved: number;
  totalSignalsTracked: number;
  verifiedResults: number;
  directWinPct: number;
  mtgWinPct: number;
  bestPerformingMarket: string;
  bestPerformingStrategy: string;
  weakestStrategy: string;
  recentProfitDiscovery: string;
  recentLossDiagnosis: string;
  latestAdaptiveAdjustment: string;
  observationsUntilNextWeightUpdate: number;
}

export interface SniperConfig {
  minConfidenceScore: number; // Default 75
  minPayoutPct: number; // Default 65
  mtgEnabled: boolean; // Optional 1-step MTG (2.2x)
}

export interface ApiFeedStatus {
  otcFeedConnected: boolean;
  tier: 'live' | 'free' | 'pro' | 'preview' | 'offline';
  delayedMinutes: number;
  healthLagSeconds: number | null;
  streamActive: boolean;
  streamedSymbols: string[];
  streamError: string | null;
  subscriptionLimitNotice: string | null;
  freePlanLimitReached?: boolean;
  unlockedSymbols?: string[];
  accountCount?: number;
  dailyChartCapacity?: number;
  geminiConfigured: boolean;
  geminiStatus: 'READY' | 'ACTIVE' | 'UNCONFIGURED' | 'ERROR';
  geminiLastError: string | null;
  lastSyncedAt: number | null;
  biquoteConnected?: boolean;
  biquoteStatus?: 'CONNECTED' | 'CONNECTING' | 'RECONNECTING' | 'OFFLINE';
  biquoteSubscribedSymbols?: string[];
  biquoteLastTickAt?: number | null;
  biquoteTickCount?: number;
  biquoteSupportedCount?: number;
  biquoteError?: string | null;
}

export interface SniperStateSnapshot {
  serverTimeUtcMs: number;
  dhakaTimeFormatted: string;
  sniperStatus: SniperEngineStatus;
  phase: SignalPhase;
  phaseMessage: string;
  nextTargetCandleTime: number; // Unix sec
  nextSignalWindowStart: number; // Unix sec (:52)
  nextSignalWindowEnd: number; // Unix sec (:53)
  secondsToEntry: number;
  secondsToSignalWindow: number;
  availableMarkets: QxSymbolInfo[];
  selectedSymbols: string[];
  focusedSymbol: string;
  analyses: MarketAnalysisCard[];
  lockedCandidateSymbol: string | null;
  activeSignal: SignalRecord | null;
  history: SignalRecord[];
  performanceAllTime: PerformanceSummary;
  performanceToday: PerformanceSummary;
  knowledge: AiKnowledgeSummary;
  marketMemories: Record<string, MarketMemory>;
  strategyStats: Record<string, StrategyStats>;
  config: SniperConfig;
  feedStatus: ApiFeedStatus;
}
