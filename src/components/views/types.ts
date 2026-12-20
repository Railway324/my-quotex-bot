import type { User } from 'firebase/auth';
import type {
  AppLanguage,
  FirestoreSyncState,
  SavedOtcSignal,
  SignalFrequencyMode,
} from '../../services/firebaseClient';
import type {
  PyQuotexMarketItem,
  PyQuotexMarketType,
  PyQuotexNormalizedCandle,
} from '../../engine/pyquotex';
import type { MarketStructureAnalysis } from '../../engine/pyquotexStructure';
import type {
  AccountPerformanceSummary,
  MarketScanCandidate,
  WallClockTenMinWindow,
} from '../../engine/otcAnalysisScheduler';
import type {
  AiKnowledgeSyncStatus,
  PersistentAiKnowledgeState,
} from '../../engine/aiKnowledgeEngine';
import type {
  AiStakeDecision,
  BankrollConfig,
  BankrollSessionStatus,
} from '../../engine/bankrollManager';
import type { AppCopy } from '../../i18n/translations';

export type AppTab = 'dashboard' | 'signals' | 'history' | 'profile';

export interface StatusPayload {
  enabled: boolean;
  connected: boolean;
  status: string;
  dataAvailable: boolean;
  error?: string | null;
}

export interface SharedViewContext {
  user: User;
  copy: AppCopy;
  language: AppLanguage;
  onChangeLanguage: (lang: AppLanguage) => void;
  activeTab: AppTab;
  onChangeTab: (tab: AppTab) => void;
  onOpenConsole: () => void;
  status: StatusPayload | null;
  nowMs: number;
  marketType: PyQuotexMarketType;
  onChangeMarketType: (type: PyQuotexMarketType) => void;
  otcMarkets: PyQuotexMarketItem[];
  realMarkets: PyQuotexMarketItem[];
  selectedSymbols: string[];
  focusedSymbol: string;
  onSelectPairForChart: (symbol: string, jumpToSignals?: boolean) => void;
  onToggleMarketSelected: (symbol: string) => void;
  onSetSelectedSymbols: (symbols: string[]) => void;
  searchQuery: string;
  onChangeSearchQuery: (q: string) => void;
  period: number;
  onChangePeriod: (period: number) => void;
  candles: PyQuotexNormalizedCandle[];
  chartLoading: boolean;
  chartError: string | null;
  livePrice: number | null;
  priceTickDir: 'UP' | 'DOWN' | 'FLAT';
  chartStructure: MarketStructureAnalysis | null;
  onReloadChart: () => void;
  aiRunning: boolean;
  onToggleAiAuto: () => void;
  signalMode: SignalFrequencyMode;
  onChangeSignalMode: (mode: SignalFrequencyMode) => void;
  mtgEnabled: boolean;
  onToggleMtg: () => void;
  scanResults: Record<string, MarketScanCandidate>;
  scanNote: string;
  clockWindow: WallClockTenMinWindow | null;
  aiKnowledge: PersistentAiKnowledgeState;
  aiKnowledgeSync: AiKnowledgeSyncStatus | null;
  onSyncAiKnowledge: () => Promise<void>;
  onImportAiKnowledge: (imported: PersistentAiKnowledgeState) => Promise<void>;
  blockSignalCount: number;
  blockLabel: string;
  remainingMs: number;
  progressPct: number;
  signals: SavedOtcSignal[];
  perf: AccountPerformanceSummary;
  activeSpotlightSignal: SavedOtcSignal | null;
  activePendingSignal: SavedOtcSignal | null;
  recentSettledSignal: SavedOtcSignal | null;
  isAnalysisPaused: boolean;
  onDismissSpotlight: (id: string) => void;
  onDismissRecentResult: () => void;
  syncState: FirestoreSyncState;
  syncError: string | null;
  onRetrySync: () => void;
  onClearHistory: () => void;
  onRefreshSnapshots: () => void;
  bankroll: BankrollConfig;
  bankrollStatus: BankrollSessionStatus;
  nextAiStake: AiStakeDecision;
  onUpdateBankroll: (patch: { balance?: number; targetProfit?: number; stopLoss?: number }) => void;
  onAddBankrollFunds: (amount: number) => void;
  onResetBankrollSession: () => void;
}
