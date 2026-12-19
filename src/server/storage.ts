import fs from 'fs';
import path from 'path';
import { createInitialStrategyStats } from '../engine/knowledgeEngine.ts';
import type {
  MarketMemory,
  SignalRecord,
  SniperConfig,
  SniperEngineStatus,
  StrategyStats,
} from '../engine/types.ts';

import type { AccountQuotaMap } from '../engine/otcFeedPool.ts';

export interface PersistedQuotaState {
  utcDayKey: string;
  freePlanLimitReached: boolean;
  unlockedSymbols: string[];
  accountQuotas?: AccountQuotaMap;
}

export interface PersistedSniperStore {
  selectedSymbols: string[];
  focusedSymbol: string;
  sniperStatus: SniperEngineStatus;
  config: SniperConfig;
  history: SignalRecord[];
  marketMemories: Record<string, MarketMemory>;
  strategyStats: Record<string, StrategyStats>;
  knowledgeNotes: {
    latestProfitDiscovery: string;
    latestLossDiagnosis: string;
    latestAdaptiveAdjustment: string;
  };
  quotaState?: PersistedQuotaState;
  biquoteSeeded?: boolean;
}

const DATA_DIR = path.resolve(process.cwd(), 'data');
const STORE_PATH = path.join(DATA_DIR, 'otc_sniper_state.json');

export function getUtcDayKey(nowMs = Date.now()): string {
  return new Date(nowMs).toISOString().slice(0, 10);
}

export function getDefaultStore(): PersistedSniperStore {
  return {
    selectedSymbols: [],
    focusedSymbol: 'AUDNZD_otc',
    sniperStatus: 'IDLE',
    config: {
      minConfidenceScore: 78,
      minPayoutPct: 65,
      mtgEnabled: true,
    },
    history: [],
    marketMemories: {},
    strategyStats: createInitialStrategyStats(),
    knowledgeNotes: {
      latestProfitDiscovery: 'No verified winning setup recorded yet.',
      latestLossDiagnosis: 'No loss diagnosis recorded yet.',
      latestAdaptiveAdjustment: 'Collecting baseline (requires 30 verified observations before weight shifts).',
    },
    quotaState: {
      utcDayKey: getUtcDayKey(),
      freePlanLimitReached: false,
      unlockedSymbols: [],
      accountQuotas: {},
    },
    biquoteSeeded: false,
  };
}

export function loadStore(): PersistedSniperStore {
  const defaults = getDefaultStore();
  try {
    if (!fs.existsSync(STORE_PATH)) {
      return defaults;
    }
    const raw = fs.readFileSync(STORE_PATH, 'utf-8');
    const parsed = JSON.parse(raw) as Partial<PersistedSniperStore>;
    const todayUtc = getUtcDayKey();
    const savedQuota = parsed.quotaState;
    const quotaValid = savedQuota && savedQuota.utcDayKey === todayUtc;
    const loadedScore = parsed.config?.minConfidenceScore;

    return {
      selectedSymbols: Array.isArray(parsed.selectedSymbols)
        ? parsed.selectedSymbols
        : defaults.selectedSymbols,
      focusedSymbol: typeof parsed.focusedSymbol === 'string' && parsed.focusedSymbol
        ? parsed.focusedSymbol
        : defaults.focusedSymbol,
      sniperStatus:
        parsed.sniperStatus === 'ACTIVE' || parsed.sniperStatus === 'PAUSED'
          ? parsed.sniperStatus
          : 'IDLE',
      config: {
        minConfidenceScore:
          typeof loadedScore === 'number' && loadedScore < 85
            ? loadedScore
            : defaults.config.minConfidenceScore,
        minPayoutPct: parsed.config?.minPayoutPct ?? defaults.config.minPayoutPct,
        mtgEnabled: parsed.config?.mtgEnabled ?? defaults.config.mtgEnabled,
      },
      history: Array.isArray(parsed.history) ? parsed.history : [],
      marketMemories: parsed.marketMemories && typeof parsed.marketMemories === 'object'
        ? parsed.marketMemories
        : {},
      strategyStats: {
        ...defaults.strategyStats,
        ...(parsed.strategyStats ?? {}),
      },
      knowledgeNotes: {
        latestProfitDiscovery:
          parsed.knowledgeNotes?.latestProfitDiscovery ?? defaults.knowledgeNotes.latestProfitDiscovery,
        latestLossDiagnosis:
          parsed.knowledgeNotes?.latestLossDiagnosis ?? defaults.knowledgeNotes.latestLossDiagnosis,
        latestAdaptiveAdjustment:
          parsed.knowledgeNotes?.latestAdaptiveAdjustment ?? defaults.knowledgeNotes.latestAdaptiveAdjustment,
      },
      quotaState: quotaValid
        ? {
            utcDayKey: savedQuota.utcDayKey,
            freePlanLimitReached: Boolean(savedQuota.freePlanLimitReached),
            unlockedSymbols: Array.isArray(savedQuota.unlockedSymbols)
              ? savedQuota.unlockedSymbols
              : [],
            accountQuotas:
              savedQuota.accountQuotas && typeof savedQuota.accountQuotas === 'object'
                ? savedQuota.accountQuotas
                : {},
          }
        : defaults.quotaState,
      biquoteSeeded: Boolean(parsed.biquoteSeeded),
    };
  } catch (err) {
    console.error('[Storage] Failed to load persisted store, using defaults:', err);
    return defaults;
  }
}

export function saveStore(store: PersistedSniperStore): void {
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    const tmpPath = `${STORE_PATH}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(store, null, 2), 'utf-8');
    fs.renameSync(tmpPath, STORE_PATH);
  } catch (err) {
    console.error('[Storage] Failed to save store:', err);
  }
}
