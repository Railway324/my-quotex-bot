import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { User } from 'firebase/auth';
import {
  computeInstantMtfFromCandles,
  formatUtc6,
  mergePreferFresherMtfStatus,
  type MtfTimeframeStatus,
  type PyQuotexMarketItem,
  type PyQuotexMarketType,
  type PyQuotexNormalizedCandle,
} from '../engine/pyquotex';
import {
  applyLivePriceTick,
  mergePyQuotexCandles,
  type EngineAnalysisSummary,
  type MarketStructureAnalysis,
} from '../engine/pyquotexStructure';
import type { OtcPatternSignalResult } from '../engine/otcCandlePatterns';
import type { OtcBlueprintSnapshot } from '../engine/otcBlueprintEngine';
import {
  createInitialAiKnowledgeState,
  diagnoseLossCauseDetailed,
  learnFromSettledSignal,
  mergeAiKnowledgeStates,
  normalizeAiKnowledgeState,
  reconcileKnowledgeWithSignals,
  type AiKnowledgeSyncStatus,
  type PersistentAiKnowledgeState,
} from '../engine/aiKnowledgeEngine';
import { evaluateAssistCandidate } from '../engine/selfLearningCore';
import type { SelfLearningAssistProfile } from '../engine/selfLearningTypes';
import {
  AUTO_SCAN_START_MIN_PAYOUT,
  MIN_PAYOUT_THRESHOLD,
  MIN_WARMUP_CANDLES,
  POST_SIGNAL_PAUSE_MS,
  TEN_MIN_WINDOW_MS,
  computeWallClockTenMinWindow,
  createOtcSignalRecord,
  evaluateWallClockScheduler,
  filterMarketsByMinPayout,
  formatCountdown,
  hasPendingResultTimedOut,
  hasSignalSettledStateChanged,
  isSignalCyclePaused,
  partitionWarmupMarkets,
  pickAllMarketsAbovePayout,
  pruneActiveScanMarkets,
  resolveUnverifiablePendingSignal,
  selectNextScanCycleMarkets,
  settleOtcSignal,
  summarizeAccountPerformance,
  type MarketScanCandidate,
} from '../engine/otcAnalysisScheduler';
import {
  clearUserSignalsInCloud,
  loadAiKnowledgeWithStatus,
  loadUserPreferences,
  readLocalAiKnowledge,
  readLocalPreferences,
  readLocalSignalCache,
  saveAiKnowledgeToCloud,
  saveUserPreferences,
  saveUserSignalToCloud,
  subscribeUserSignals,
  writeLocalSignalCache,
  type AppLanguage,
  type FirestoreSyncState,
  type SavedOtcSignal,
  type SignalFrequencyMode,
} from '../services/firebaseClient';
import { getAppCopy } from '../i18n/translations';
import { BottomNav } from './views/BottomNav';
import { DashboardView } from './views/DashboardView';
import { SignalsView } from './views/SignalsView';
import { HistoryView } from './views/HistoryView';
import { ProfileView } from './views/ProfileView';
import { SelfLearningPage } from './views/SelfLearningPage';
import type { AppTab, SharedViewContext, StatusPayload } from './views/types';

interface OtcAnalysisPageProps {
  user: User;
  isVisible?: boolean;
  onOpenConsole: () => void;
}

interface PreviewResponse {
  ok: boolean;
  candleCount?: number;
  historyAttempted?: boolean;
  historyPlateaued?: boolean;
  currentPrice?: number | null;
  latestCandleOpen?: number | null;
  previousCandleClose?: number | null;
  analysis?: EngineAnalysisSummary;
  structure?: MarketStructureAnalysis;
  patternSignal?: OtcPatternSignalResult;
  blueprint?: OtcBlueprintSnapshot;
  mtfStatus?: MtfTimeframeStatus[];
  error?: string;
}

export function OtcAnalysisPage({ user, isVisible = true, onOpenConsole }: OtcAnalysisPageProps) {
  const initialPrefs = useMemo(() => readLocalPreferences(user.uid), [user.uid]);

  const [activeTab, setActiveTab] = useState<AppTab>('dashboard');
  const [language, setLanguage] = useState<AppLanguage>(
    initialPrefs?.language === 'bn' ? 'bn' : 'en'
  );
  const signalMode: SignalFrequencyMode = 'auto_ai';
  const [status, setStatus] = useState<StatusPayload | null>(null);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [marketType, setMarketType] = useState<PyQuotexMarketType>(
    initialPrefs?.marketType === 'REAL' ? 'REAL' : 'OTC'
  );
  const [otcMarkets, setOtcMarkets] = useState<PyQuotexMarketItem[]>([]);
  const [realMarkets, setRealMarkets] = useState<PyQuotexMarketItem[]>([]);
  // ZERO pre-selected markets on boot: user explicitly chooses markets
  const [selectedSymbols, setSelectedSymbols] = useState<string[]>([]);
  const [focusedSymbol, setFocusedSymbol] = useState<string>('');
  const [searchQuery, setSearchQuery] = useState('');
  const [period, setPeriod] = useState<number>(() =>
    typeof initialPrefs?.period === 'number' && initialPrefs.period >= 60 ? initialPrefs.period : 60
  );

  // Focused chart live data + ephemeral session cache (zero flash on pair switch)
  const [candles, setCandles] = useState<PyQuotexNormalizedCandle[]>([]);
  const [chartLoading, setChartLoading] = useState(false);
  const [chartError, setChartError] = useState<string | null>(null);
  const [livePrice, setLivePrice] = useState<number | null>(null);
  const [priceTickDir, setPriceTickDir] = useState<'UP' | 'DOWN' | 'FLAT'>('FLAT');
  const [chartStructure, setChartStructure] = useState<MarketStructureAnalysis | null>(null);
  const prevPriceRef = useRef<number | null>(null);
  const priceInFlightRef = useRef(false);
  const activeChartKeyRef = useRef<string>('');
  const clientCandleCacheRef = useRef<
    Map<
      string,
      {
        candles: PyQuotexNormalizedCandle[];
        structure: MarketStructureAnalysis | null;
        fetchedAtMs: number;
      }
    >
  >(new Map());

  // Auto AI Signal state
  const [aiRunning, setAiRunning] = useState(false);
  const [sessionStartMs, setSessionStartMs] = useState<number | null>(null);
  const [mtgEnabled, setMtgEnabled] = useState(() =>
    typeof initialPrefs?.mtgEnabled === 'boolean' ? initialPrefs.mtgEnabled : true
  );
  const [scanResults, setScanResults] = useState<Record<string, MarketScanCandidate>>({});
  const [mtfBySymbol, setMtfBySymbol] = useState<Record<string, MtfTimeframeStatus[]>>({});
  const [scanNote, setScanNote] = useState<string>(
    'Tap Start Ai auto Signal to scan all ≥84% payout markets.'
  );
  const [dismissedSignalIds, setDismissedSignalIds] = useState<Record<string, boolean>>({});
  const [recentSettledSignal, setRecentSettledSignal] = useState<SavedOtcSignal | null>(null);
  const [resultResumeAtMs, setResultResumeAtMs] = useState<number | null>(null);
  const aiRunTokenRef = useRef(0);
  const sessionStartRef = useRef<number | null>(null);
  const lastBlockIdRef = useRef<number>(-1);
  const scanResultsRef = useRef<Record<string, MarketScanCandidate>>({});
  const mtfBySymbolRef = useRef<Record<string, MtfTimeframeStatus[]>>({});
  const scanTimestampBySymbolRef = useRef<Map<string, number>>(new Map());
  const warmedCandleCountRef = useRef<Record<string, number | undefined>>({});
  const warmupSettledSetRef = useRef<Set<string>>(new Set());
  const warmupProgressRef = useRef<{ ready: number; total: number } | null>(null);

  const updateMtfForSymbol = useCallback((sym: string, incoming?: MtfTimeframeStatus[]) => {
    if (!sym || !Array.isArray(incoming) || incoming.length === 0) return;
    setMtfBySymbol((prev) => {
      const merged = mergePreferFresherMtfStatus(incoming, prev[sym]);
      if (!merged) return prev;
      const next = { ...prev, [sym]: merged };
      mtfBySymbolRef.current = next;
      return next;
    });
  }, []);
  const signalsRef = useRef<SavedOtcSignal[]>([]);
  const selectedSymbolsRef = useRef<string[]>([]);
  const focusedSymbolRef = useRef<string>('');
  const candlesRef = useRef<PyQuotexNormalizedCandle[]>([]);
  const mtgEnabledRef = useRef<boolean>(true);
  const languageRef = useRef<AppLanguage>(language);
  const livePriceRef = useRef<number | null>(null);
  const marketBySymbolRef = useRef<Map<string, PyQuotexMarketItem>>(new Map());
  const prefsLoadedRef = useRef(false);
  const settleInFlightRef = useRef(false);
  const publishLockRef = useRef(false);
  const bgSnapshotInFlightRef = useRef(false);
  const resultResumeAtMsRef = useRef<number | null>(null);
  const recentResultTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const otcMarketsRef = useRef<PyQuotexMarketItem[]>([]);
  const realMarketsRef = useRef<PyQuotexMarketItem[]>([]);
  const marketTypeRef = useRef<PyQuotexMarketType>(marketType);
  const aiRunningRef = useRef<boolean>(aiRunning);
  const preloadInFlightRef = useRef<boolean>(false);
  const lastAutoFocusedSignalIdRef = useRef<string | null>(null);

  // Persistent Self-Learning AI Knowledge (3-layer protected: Firestore + Server disk backup + localStorage)
  const [aiKnowledge, setAiKnowledge] = useState<PersistentAiKnowledgeState>(
    () => readLocalAiKnowledge(user.uid) ?? createInitialAiKnowledgeState()
  );
  const [aiKnowledgeSync, setAiKnowledgeSync] = useState<AiKnowledgeSyncStatus | null>(null);
  const aiKnowledgeRef = useRef<PersistentAiKnowledgeState>(aiKnowledge);
  const selfLearningProfileRef = useRef<SelfLearningAssistProfile | null>(null);
  const lastSlSyncSignatureRef = useRef<string>('');

  // Firebase account-synced signal history
  const [signals, setSignals] = useState<SavedOtcSignal[]>(() => readLocalSignalCache(user.uid));
  const [syncState, setSyncState] = useState<FirestoreSyncState>('IDLE');
  const [syncError, setSyncError] = useState<string | null>(null);
  const [syncRetryKey, setSyncRetryKey] = useState(0);

  useEffect(() => {
    signalsRef.current = signals;
  }, [signals]);

  useEffect(() => {
    aiKnowledgeRef.current = aiKnowledge;
  }, [aiKnowledge]);

  useEffect(() => {
    scanResultsRef.current = scanResults;
  }, [scanResults]);

  useEffect(() => {
    selectedSymbolsRef.current = selectedSymbols;
  }, [selectedSymbols]);

  useEffect(() => {
    focusedSymbolRef.current = focusedSymbol;
  }, [focusedSymbol]);

  useEffect(() => {
    mtgEnabledRef.current = mtgEnabled;
  }, [mtgEnabled]);

  useEffect(() => {
    languageRef.current = language;
  }, [language]);

  useEffect(() => {
    candlesRef.current = candles;
  }, [candles]);

  useEffect(() => {
    livePriceRef.current = livePrice;
  }, [livePrice]);

  useEffect(() => {
    otcMarketsRef.current = otcMarkets;
  }, [otcMarkets]);

  useEffect(() => {
    realMarketsRef.current = realMarkets;
  }, [realMarkets]);

  useEffect(() => {
    marketTypeRef.current = marketType;
  }, [marketType]);

  useEffect(() => {
    aiRunningRef.current = aiRunning;
  }, [aiRunning]);

  useEffect(() => {
    return () => {
      if (recentResultTimerRef.current) clearTimeout(recentResultTimerRef.current);
    };
  }, []);

  // 1-second live clock
  useEffect(() => {
    const id = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  // Clear only this tab's local in-memory cache on exit; never wipe shared server/Render live candle streams
  useEffect(() => {
    const clearLocalTabCache = () => {
      clientCandleCacheRef.current.clear();
    };
    window.addEventListener('pagehide', clearLocalTabCache);
    return () => {
      window.removeEventListener('pagehide', clearLocalTabCache);
    };
  }, []);

  // Real-time Firebase Firestore subscription scoped to user.uid
  useEffect(() => {
    setSignals(readLocalSignalCache(user.uid));
    const unsub = subscribeUserSignals(
      user.uid,
      (cloudSignals) => setSignals(cloudSignals),
      (state, err) => {
        setSyncState(state);
        setSyncError(err ?? null);
      }
    );
    return () => unsub();
  }, [user.uid, syncRetryKey]);

  // Load & reconcile permanent AI Knowledge across Firestore + Server backup + localStorage on login
  const syncAiKnowledgeAllLayers = useCallback(async () => {
    const { state: loaded, status: kStatus } = await loadAiKnowledgeWithStatus(user.uid);
    let base = loaded ? mergeAiKnowledgeStates(aiKnowledgeRef.current, loaded) : normalizeAiKnowledgeState(aiKnowledgeRef.current);
    const { nextState, addedCount } = reconcileKnowledgeWithSignals(base, signalsRef.current);
    base = nextState;
    aiKnowledgeRef.current = base;
    setAiKnowledge(base);
    setAiKnowledgeSync(kStatus);
    if (addedCount > 0 || (loaded && base.totalVerified > loaded.totalVerified)) {
      const saved = await saveAiKnowledgeToCloud(user.uid, base);
      aiKnowledgeRef.current = saved.state;
      setAiKnowledge(saved.state);
      setAiKnowledgeSync({
        localOk: saved.localOk,
        serverOk: saved.serverOk,
        cloudOk: saved.cloudOk,
        lastSyncedAtMs: saved.lastSyncedAtMs,
        sourceLabel: saved.sourceLabel,
        error: saved.error,
      });
    }
  }, [user.uid]);

  const handleImportAiKnowledge = useCallback(
    async (imported: PersistentAiKnowledgeState) => {
      const merged = mergeAiKnowledgeStates(aiKnowledgeRef.current, imported);
      aiKnowledgeRef.current = merged;
      setAiKnowledge(merged);
      const saved = await saveAiKnowledgeToCloud(user.uid, merged);
      aiKnowledgeRef.current = saved.state;
      setAiKnowledge(saved.state);
      setAiKnowledgeSync({
        localOk: saved.localOk,
        serverOk: saved.serverOk,
        cloudOk: saved.cloudOk,
        lastSyncedAtMs: saved.lastSyncedAtMs,
        sourceLabel: saved.sourceLabel,
        error: saved.error,
      });
    },
    [user.uid]
  );

  useEffect(() => {
    void syncAiKnowledgeAllLayers();
  }, [syncAiKnowledgeAllLayers]);

  const refreshSelfLearningProfile = useCallback(async () => {
    try {
      const res = await fetch('/api/self-learning/assist-profile', { cache: 'no-store' });
      if (!res.ok) return;
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        profile?: SelfLearningAssistProfile;
      } | null;
      if (json?.ok && json.profile) {
        selfLearningProfileRef.current = json.profile;
      }
    } catch {
      // Non-blocking background refresh
    }
  }, []);

  useEffect(() => {
    void refreshSelfLearningProfile();
    const id = setInterval(() => void refreshSelfLearningProfile(), 60_000);
    return () => clearInterval(id);
  }, [refreshSelfLearningProfile]);

  // Automatically sync ALL real settled History signals into Self-Learning Trade Memory (idempotent)
  useEffect(() => {
    const settledSignals = signals.filter(
      (s) => s.finalOutcome !== 'PENDING' && !s.resultUnverified
    );
    if (settledSignals.length === 0) return;
    const signature = `${settledSignals.length}:${settledSignals[0]?.id ?? ''}:${settledSignals[0]?.finalOutcome ?? ''}:${settledSignals[settledSignals.length - 1]?.id ?? ''}`;
    if (signature === lastSlSyncSignatureRef.current) return;
    lastSlSyncSignatureRef.current = signature;
    void fetch('/api/self-learning/sync-existing', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        actor: user.email ?? user.uid,
        signals: settledSignals.slice(0, 200),
      }),
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((json: { ok?: boolean; profile?: SelfLearningAssistProfile } | null) => {
        if (json?.ok && json.profile) {
          selfLearningProfileRef.current = json.profile;
        }
      })
      .catch(() => {
        // Non-blocking: allow retry on next change
        lastSlSyncSignatureRef.current = '';
      });
  }, [signals, user.email, user.uid]);

  // Automatically catch up any settled signal that hasn't been learned into AI Knowledge yet
  useEffect(() => {
    if (signals.length === 0) return;
    const { nextState, addedCount } = reconcileKnowledgeWithSignals(aiKnowledgeRef.current, signals);
    if (addedCount > 0) {
      aiKnowledgeRef.current = nextState;
      setAiKnowledge(nextState);
      void saveAiKnowledgeToCloud(user.uid, nextState).then((saved) => {
        setAiKnowledgeSync({
          localOk: saved.localOk,
          serverOk: saved.serverOk,
          cloudOk: saved.cloudOk,
          lastSyncedAtMs: saved.lastSyncedAtMs,
          sourceLabel: saved.sourceLabel,
          error: saved.error,
        });
      });
    }
  }, [signals, user.uid]);

  useEffect(() => {
    if (syncState !== 'PERMISSION_DENIED' && syncState !== 'ERROR') return;
    const retry = () => setSyncRetryKey((k) => k + 1);
    const id = setInterval(retry, 15_000);
    window.addEventListener('focus', retry);
    return () => {
      clearInterval(id);
      window.removeEventListener('focus', retry);
    };
  }, [syncState]);

  // Load saved user preferences (never restores auto-selected symbols)
  useEffect(() => {
    void loadUserPreferences(user.uid).then((prefs) => {
      if (prefs) {
        if (prefs.marketType === 'OTC' || prefs.marketType === 'REAL') {
          setMarketType(prefs.marketType);
        }
        if (typeof prefs.mtgEnabled === 'boolean') {
          setMtgEnabled(prefs.mtgEnabled);
        }
        if (prefs.language === 'en' || prefs.language === 'bn') {
          setLanguage(prefs.language);
        }
        if (typeof prefs.period === 'number' && prefs.period >= 60) {
          setPeriod(prefs.period);
        }
      }
      prefsLoadedRef.current = true;
    });
  }, [user.uid]);

  // Persist user preferences cleanly (excluding selectedSymbols so every launch starts with 0 selected)
  useEffect(() => {
    if (!prefsLoadedRef.current) return;
    const id = setTimeout(() => {
      void saveUserPreferences(user.uid, {
        focusedSymbol: focusedSymbol || undefined,
        period,
        marketType,
        mtgEnabled,
        signalMode: 'auto_ai',
        language,
      });
    }, 300);
    return () => clearTimeout(id);
  }, [user.uid, focusedSymbol, period, marketType, mtgEnabled, language]);

  // Legacy 15m single-loss pair cooldowns are retired so AI Labs exclusively governs adaptive scoring & rules
  const getCooldownUntilMap = useCallback((): Record<string, number | undefined> => ({}), []);

  // Poll PyQuotex status and live markets catalogue + enforce auto-deselect < 77% payout
  const fetchStatusAndMarkets = useCallback(async () => {
    try {
      const [sRes, mRes] = await Promise.all([
        fetch('/api/pyquotex/status', { cache: 'no-store' }),
        fetch('/api/pyquotex/markets', { cache: 'no-store' }),
      ]);
      if (sRes.ok) {
        const sJson = (await sRes.json()) as StatusPayload;
        setStatus(sJson);
      }
      if (mRes.ok) {
        const mJson = (await mRes.json()) as {
          realMarkets?: PyQuotexMarketItem[];
          otcMarkets?: PyQuotexMarketItem[];
        };
        const nextOtc = Array.isArray(mJson.otcMarkets) ? mJson.otcMarkets : [];
        const nextReal = Array.isArray(mJson.realMarkets) ? mJson.realMarkets : [];
        setOtcMarkets(nextOtc);
        setRealMarkets(nextReal);

        const combinedPool = [...nextOtc, ...nextReal];
        if (combinedPool.length > 0) {
          const activePool = marketTypeRef.current === 'OTC' ? nextOtc : nextReal;
          if (aiRunningRef.current) {
            const { next, droppedNames } = pruneActiveScanMarkets(
              activePool.length > 0 ? activePool : combinedPool,
              selectedSymbolsRef.current,
              MIN_PAYOUT_THRESHOLD
            );
            const cur = selectedSymbolsRef.current;
            const changed = next.length !== cur.length || next.some((s, i) => s !== cur[i]);
            if (changed) {
              setSelectedSymbols(next);
              selectedSymbolsRef.current = next;
              if (droppedNames.length > 0) {
                setScanNote(`Excluded (≤77% / Closed): ${droppedNames.slice(0, 3).join(', ')}`);
              }
            }
          } else if (selectedSymbolsRef.current.length > 0) {
            const { kept, dropped } = filterMarketsByMinPayout(
              selectedSymbolsRef.current,
              combinedPool,
              MIN_PAYOUT_THRESHOLD
            );
            if (dropped.length > 0) {
              setSelectedSymbols(kept);
              selectedSymbolsRef.current = kept;
              const droppedNames = dropped.map((d) => d.name).slice(0, 3).join(', ');
              setScanNote(`Auto-deselected (≤77% / Closed): ${droppedNames}`);
            }
          }
        }
      }
    } catch {
      // Keep last known market list on transient blip
    }
  }, [getCooldownUntilMap]);

  useEffect(() => {
    void fetchStatusAndMarkets();
    const id = setInterval(() => void fetchStatusAndMarkets(), 20_000);
    return () => clearInterval(id);
  }, [fetchStatusAndMarkets]);

  const marketBySymbol = useMemo(() => {
    const map = new Map<string, PyQuotexMarketItem>();
    for (const m of [...otcMarkets, ...realMarkets]) map.set(m.symbol, m);
    return map;
  }, [otcMarkets, realMarkets]);

  useEffect(() => {
    marketBySymbolRef.current = marketBySymbol;
  }, [marketBySymbol]);

  const scanSingleMarket = useCallback(
    async (
      sym: string,
      options?: { warmup?: boolean }
    ): Promise<{
      cand: MarketScanCandidate | null;
      candleCount: number;
      historyAttempted?: boolean;
      historyPlateaued?: boolean;
      error?: string;
    }> => {
      const mInfo = marketBySymbolRef.current.get(sym);
      const inferredType: PyQuotexMarketType = sym.endsWith('_otc') ? 'OTC' : 'REAL';
      const mName = mInfo?.name ?? sym;
      const payout = mInfo?.payout1m && mInfo.payout1m > 0 ? mInfo.payout1m : 80;
      const isWarmup = Boolean(options?.warmup);

      if (mInfo && (!mInfo.isOpen || (mInfo.payout1m !== null && mInfo.payout1m < MIN_PAYOUT_THRESHOLD))) {
        return { cand: null, candleCount: warmedCandleCountRef.current[sym] ?? 0, error: `${mName} below ${MIN_PAYOUT_THRESHOLD}% or closed` };
      }

      try {
        const previewCtrl = new AbortController();
        const previewTimer = setTimeout(() => previewCtrl.abort(), isWarmup ? 18_000 : 28_000);
        const previewRes = await fetch(
          `/api/pyquotex/analyze-preview?symbol=${encodeURIComponent(sym)}&marketType=${inferredType}&period=60&minConfidence=64&payout=${encodeURIComponent(String(payout))}${isWarmup ? '&warmup=1' : ''}`,
          { cache: 'no-store', signal: previewCtrl.signal }
        ).finally(() => clearTimeout(previewTimer));
        const data = (await previewRes.json().catch(() => null)) as PreviewResponse | null;
        if (Array.isArray(data?.mtfStatus) && data.mtfStatus.length > 0) {
          updateMtfForSymbol(sym, data.mtfStatus);
        }
        if (typeof data?.candleCount === 'number' && data.candleCount > 0) {
          warmedCandleCountRef.current[sym] = Math.max(
            warmedCandleCountRef.current[sym] ?? 0,
            data.candleCount
          );
        }
        const reportedCount = warmedCandleCountRef.current[sym] ?? data?.candleCount ?? 0;
        if (!previewRes.ok || !data?.ok || !data.analysis || !data.structure) {
          if (aiRunningRef.current) {
            return {
              cand: null,
              candleCount: reportedCount,
              historyAttempted: data?.historyAttempted,
              historyPlateaued: data?.historyPlateaued,
              error: data?.error ?? 'Warming candle history',
            };
          }
          const fbCtrl = new AbortController();
          const fbTimer = setTimeout(() => fbCtrl.abort(), 4_000);
          const cRes = await fetch(
            `/api/pyquotex/candles?symbol=${encodeURIComponent(sym)}&marketType=${inferredType}&period=60&limit=30&backfill=0&fast=1`,
            { cache: 'no-store', signal: fbCtrl.signal }
          )
            .catch(() => null)
            .finally(() => clearTimeout(fbTimer));
          const cJson = cRes
            ? ((await cRes.json().catch(() => null)) as {
                candles?: PyQuotexNormalizedCandle[];
                currentPrice?: number | null;
              } | null)
            : null;
          const bars = Array.isArray(cJson?.candles) ? cJson.candles : [];
          if (bars.length > 0) {
            const lastBar = bars[bars.length - 1];
            const prevBar = bars.length >= 2 ? bars[bars.length - 2] : undefined;
            return {
              cand: {
                symbol: sym,
                marketName: mName,
                marketType: inferredType,
                direction: lastBar.close >= lastBar.open ? 'CALL' : 'PUT',
                rawConfidence: 60,
                payout,
                validForSignal: false,
                structureTrend: 'RANGING',
                trendLabel: 'LIVE STREAM',
                structureBreak: null,
                confirmations: [],
                contradictions: [],
                rejectionReason: data?.error ?? 'Limited candle history',
                price:
                  typeof cJson?.currentPrice === 'number' && cJson.currentPrice > 0
                    ? cJson.currentPrice
                    : lastBar.close,
                latestOpen: lastBar.open,
                prevClose: prevBar?.close ?? null,
                candleCount: bars.length,
                lastCandleTimeSec: lastBar.time,
              },
              candleCount: bars.length,
            };
          }
          return { cand: null, candleCount: reportedCount, error: data?.error ?? 'Candle feed busy' };
        }

        let latestPrice =
          typeof data.currentPrice === 'number' && data.currentPrice > 0
            ? data.currentPrice
            : data.structure.lastHigh?.price ??
              (sym === focusedSymbolRef.current ? livePriceRef.current : null) ??
              0;

        if (latestPrice <= 0) {
          const priceCtrl = new AbortController();
          const priceTimer = setTimeout(() => priceCtrl.abort(), 3_500);
          const priceRes = await fetch(
            `/api/pyquotex/price?symbol=${encodeURIComponent(sym)}&marketType=${inferredType}&period=60`,
            { cache: 'no-store', signal: priceCtrl.signal }
          )
            .catch(() => null)
            .finally(() => clearTimeout(priceTimer));
          if (priceRes && priceRes.ok) {
            const pJson = (await priceRes.json().catch(() => null)) as {
              ok?: boolean;
              price?: number | null;
              currentPrice?: number | null;
            } | null;
            const liveP =
              pJson && typeof pJson.price === 'number' && pJson.price > 0
                ? pJson.price
                : pJson && typeof pJson.currentPrice === 'number' && pJson.currentPrice > 0
                ? pJson.currentPrice
                : null;
            if (pJson?.ok && liveP !== null) {
              latestPrice = liveP;
            }
          }
        }

        // Combine legacy strategy analysis with enhanced 4-candle pattern + strict Hammer/Doji + S/R + trap checks
        const pat = data.patternSignal;
        const legacyDir: 'CALL' | 'PUT' | 'WAIT' =
          data.analysis.bias === 'UP'
            ? 'CALL'
            : data.analysis.bias === 'DOWN'
            ? 'PUT'
            : 'WAIT';
        const patDir: 'CALL' | 'PUT' | 'WAIT' =
          pat && pat.direction === 'UP'
            ? 'CALL'
            : pat && pat.direction === 'DOWN'
            ? 'PUT'
            : 'WAIT';

        const resolvedDirection: 'CALL' | 'PUT' | 'WAIT' =
          pat && !pat.blockedByTrap && pat.sequenceMatched && patDir !== 'WAIT'
            ? patDir
            : legacyDir !== 'WAIT'
            ? legacyDir
            : pat && !pat.blockedByTrap && patDir !== 'WAIT'
            ? patDir
            : 'WAIT';

        const baseConf =
          pat && !pat.blockedByTrap && patDir !== 'WAIT'
            ? Math.max(data.analysis.confidenceScore, pat.confidence)
            : data.analysis.confidenceScore;

        const mergedConfirmations = Array.from(
          new Set([
            ...(pat?.reasons ?? []),
            ...(data.analysis.confirmingStrategies ?? []),
          ])
        ).slice(0, 6);

        const setupType = pat?.setupType && pat.setupType !== 'NEUTRAL'
          ? pat.setupType
          : data.analysis.setupType ?? 'OTC_QUANT';
        const snrZone = pat?.snrZone ?? 'MID_RANGE';
        const trendContext = pat?.trendContext ?? data.structure.trend;
        const volatilityRegime = pat?.volatilityRegime ?? 'HEALTHY';

        const bp = data.blueprint;
        const slAssist = evaluateAssistCandidate(selfLearningProfileRef.current, {
          symbol: sym,
          marketType: inferredType,
          direction: resolvedDirection,
          setupType,
          snrZone,
          trendContext,
          payoutPct: payout,
        });

        const bpConfirmations: string[] = [];
        if (bp) {
          if (bp.alignedGroupCount >= 3 && bp.hardVetoes.length === 0) {
            bpConfirmations.push(`${bp.alignedGroupCount}/5 evidence groups aligned`);
          }
          if (bp.smc.summary && bp.smc.summary !== 'INSUFFICIENT DATA') {
            bpConfirmations.push(bp.smc.summary);
          }
          const topConfirmedPat = bp.patterns.find((p) => p.stage === 'CONFIRMED');
          if (topConfirmedPat) bpConfirmations.push(topConfirmedPat.name);
        }

        const mtfList = Array.isArray(data.mtfStatus) ? data.mtfStatus : [];
        const targetMtfTrend = resolvedDirection === 'CALL' ? 'BULLISH' : resolvedDirection === 'PUT' ? 'BEARISH' : null;
        const oppMtfTrend = resolvedDirection === 'CALL' ? 'BEARISH' : resolvedDirection === 'PUT' ? 'BULLISH' : null;
        const alignedTfs = targetMtfTrend
          ? mtfList.filter((tf) => tf.sufficientForTrend && tf.trend === targetMtfTrend).map((tf) => tf.label)
          : [];
        const opposedHtfLabels = oppMtfTrend
          ? mtfList.filter((tf) => tf.period > 60 && tf.sufficientForTrend && tf.trend === oppMtfTrend).map((tf) => tf.label)
          : [];
        if (alignedTfs.length >= 2) {
          bpConfirmations.push(`MTF ${alignedTfs.length}/6 (${alignedTfs.join('·')})`);
        }

        const mergedWithBpConfirmations = Array.from(
          new Set([...mergedConfirmations, ...bpConfirmations])
        ).slice(0, 6);

        const mergedContradictions = Array.from(
          new Set([
            ...(data.analysis.contradictions ?? []),
            ...(opposedHtfLabels.length >= 2 ? [`HTF opposing (${opposedHtfLabels.join('/')})`] : []),
          ])
        );

        const mergedTrapWarnings = Array.from(
          new Set([
            ...(pat?.trapWarnings ?? []),
            ...(bp?.traps.map((t) => t.description) ?? []),
            ...slAssist.warnings,
          ])
        );

        const srObstruction = Boolean(
          bp &&
            ((resolvedDirection === 'CALL' && bp.sr.obstructionForCall) ||
              (resolvedDirection === 'PUT' && bp.sr.obstructionForPut))
        );

        const validSignalRelaxed =
          data.analysis.validForSignal ||
          Boolean(pat && !pat.blockedByTrap && patDir !== 'WAIT' && pat.confidence >= 74);

        const combinedScoreDelta = slAssist.scoreDelta;
        const combinedAvoid = slAssist.avoid;
        const combinedAvoidReason = slAssist.avoidReason;
        const combinedPlan = slAssist.summary ?? `${setupType} · ${snrZone.replace(/_/g, ' ')} (${trendContext})`;
        if (typeof data.candleCount === 'number' && data.candleCount > 0) {
          warmedCandleCountRef.current[sym] = Math.max(
            warmedCandleCountRef.current[sym] ?? 0,
            data.candleCount
          );
        }

        return {
          cand: {
            symbol: sym,
            marketName: mName,
            marketType: inferredType,
            direction: resolvedDirection,
            rawConfidence: baseConf,
            payout,
            validForSignal: validSignalRelaxed,
            structureTrend: data.structure.trend,
            trendLabel: data.structure.trendLabel,
            structureBreak:
              data.structure.lastBreak && data.structure.lastBreak !== 'NONE'
                ? data.structure.lastBreak
                : null,
            confirmations: mergedWithBpConfirmations,
            contradictions: mergedContradictions,
            rejectionReason: pat?.blockedByTrap
              ? pat.trapWarnings[0] ?? 'OTC Trap avoided'
              : bp?.hardVetoes.length
              ? bp.summaryNote
              : data.analysis.rejectionReason ?? null,
            price: latestPrice,
            latestOpen: data.latestCandleOpen ?? null,
            prevClose: data.previousCandleClose ?? null,
            candleCount: data.candleCount ?? 0,
            lastCandleTimeSec: data.analysis.lastCandleTime,
            setupType,
            snrZone,
            candlePattern: pat?.candlePattern ?? data.analysis.indicators?.candlePatternName,
            trendContext,
            volatilityRegime,
            sequenceMatched: pat?.sequenceMatched ?? false,
            blockedByTrap: pat?.blockedByTrap ?? false,
            trapWarnings: mergedTrapWarnings,
            knowledgeScoreDelta: combinedScoreDelta,
            knowledgeAvoid: combinedAvoid,
            knowledgeAvoidReason: combinedAvoidReason,
            knowledgePlan: combinedPlan,
            blueprintDirection: bp?.direction,
            mtfStatus: Array.isArray(data.mtfStatus) ? data.mtfStatus : undefined,
            marketQuality:
              pat?.blockedByTrap || (bp?.hardVetoes.length ?? 0) > 0 || bp?.volatility.state === 'EXTREME'
                ? 'NOISY'
                : bp?.dataQualityStatus === 'VALID' &&
                  bp.conflictScore < 0.35 &&
                  volatilityRegime !== 'HIGH' &&
                  data.analysis.validForSignal
                ? 'CLEAN'
                : 'ACCEPTABLE',
            momentumLabel:
              typeof data.analysis.indicators?.macdHistogram === 'number'
                ? data.analysis.indicators.macdHistogram > 0
                  ? 'BULLISH'
                  : data.analysis.indicators.macdHistogram < 0
                  ? 'BEARISH'
                  : 'NEUTRAL'
                : data.structure.trend,
            blueprintScore: bp?.heuristicScore,
            blueprintConflictScore: bp?.conflictScore,
            blueprintAlignedGroups: bp?.alignedGroupCount,
            blueprintHardVetoes: bp?.hardVetoes,
            blueprintReasonCodes: bp?.reasonCodes,
            blueprintVolState: bp?.volatility.state,
            blueprintSrObstruction: srObstruction,
            blueprintOverextended: bp?.overextended,
            blueprintSmcSummary: bp?.smc.summary,
            blueprintPatternNames: bp?.patterns.map((p) => p.name),
            blueprintSummary: bp?.summaryNote,
          },
          candleCount: warmedCandleCountRef.current[sym] ?? data.candleCount ?? 0,
          historyAttempted: data.historyAttempted,
          historyPlateaued: data.historyPlateaued,
        };
      } catch {
        return { cand: null, candleCount: warmedCandleCountRef.current[sym] ?? 0, error: 'Network hiccup' };
      }
    },
    [updateMtfForSymbol]
  );

  // Real live prices & candle directions ONLY for user-selected markets (focused market first)
  const refreshLiveSnapshots = useCallback(async () => {
    if (bgSnapshotInFlightRef.current || aiRunningRef.current) return;
    const focused = focusedSymbolRef.current;
    const ordered = focused
      ? [focused, ...selectedSymbolsRef.current.filter((s) => s !== focused)]
      : selectedSymbolsRef.current;
    const targets = ordered.slice(0, 8);
    if (targets.length === 0) return;

    bgSnapshotInFlightRef.current = true;
    try {
      const updates: Record<string, MarketScanCandidate> = {};
      for (const cur of targets) {
        if (aiRunningRef.current) break;
        const res = await scanSingleMarket(cur);
        if (aiRunningRef.current) break;
        if (res.cand) {
          updates[cur] = res.cand;
          // Push focused market's live result right away without waiting for all 8
          if (cur === focusedSymbolRef.current) {
            setScanResults((prev) => {
              const next = { ...prev, [cur]: res.cand! };
              scanResultsRef.current = next;
              return next;
            });
          }
        }
      }
      if (Object.keys(updates).length > 0) {
        setScanResults((prev) => {
          const next = { ...prev, ...updates };
          scanResultsRef.current = next;
          return next;
        });
      }
    } finally {
      bgSnapshotInFlightRef.current = false;
    }
  }, [scanSingleMarket]);

  useEffect(() => {
    if (aiRunning || selectedSymbols.length === 0) return;
    void refreshLiveSnapshots();
    const id = setInterval(() => void refreshLiveSnapshots(), 25_000);
    return () => clearInterval(id);
  }, [aiRunning, selectedSymbols.length, refreshLiveSnapshots]);

  // Evict stale client chart caches not in selectedSymbols or focusedSymbol
  useEffect(() => {
    const keepSet = new Set(selectedSymbols);
    if (focusedSymbol) keepSet.add(focusedSymbol);
    for (const key of clientCandleCacheRef.current.keys()) {
      const sym = key.split(':')[0];
      if (!keepSet.has(sym)) {
        clientCandleCacheRef.current.delete(key);
      }
    }
  }, [selectedSymbols, focusedSymbol]);

  // Background preloader: 1 calm sequential worker keeps candle charts warm for top selected markets
  // without starving the focused chart or choking PyQuotex's single socket
  useEffect(() => {
    if (!status?.connected || selectedSymbols.length === 0) return;
    let cancelled = false;
    const targets = selectedSymbols.slice(0, 6);

    const preloadBatch = async () => {
      if (preloadInFlightRef.current || cancelled || aiRunningRef.current) return;
      const now = Date.now();
      const pendingTargets = targets.filter((sym) => {
        if (sym === focusedSymbolRef.current) return false;
        const cached = clientCandleCacheRef.current.get(`${sym}:${period}`);
        return !cached || cached.candles.length < 180 || now - cached.fetchedAtMs > 25_000;
      });
      if (pendingTargets.length === 0) return;

      preloadInFlightRef.current = true;
      try {
        for (const sym of pendingTargets) {
          if (cancelled || aiRunningRef.current || sym === focusedSymbolRef.current) continue;
          const inferredType: PyQuotexMarketType = sym.endsWith('_otc') ? 'OTC' : 'REAL';
          const cacheKey = `${sym}:${period}`;
          const existing = clientCandleCacheRef.current.get(cacheKey);
          const needsDeep = !existing || existing.candles.length < 180;
          try {
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), 16000);
            const res = await fetch(
              `/api/pyquotex/candles?symbol=${encodeURIComponent(sym)}&marketType=${inferredType}&period=${period}&limit=180&fast=1${
                needsDeep ? '&backfill=1' : ''
              }`,
              { cache: 'no-store', signal: controller.signal }
            );
            clearTimeout(timer);
            if (!res.ok || cancelled) continue;
            const data = (await res.json()) as {
              candles?: PyQuotexNormalizedCandle[];
              structure?: MarketStructureAnalysis;
            };
            const incoming = Array.isArray(data.candles) ? data.candles : [];
            if (incoming.length === 0 || cancelled) continue;
            const nextBars =
              existing && existing.candles.length > 0
                ? mergePyQuotexCandles(existing.candles, incoming, period, {
                    nowSec: Math.floor(Date.now() / 1000),
                    limit: 260,
                  })
                : incoming;
            clientCandleCacheRef.current.set(cacheKey, {
              candles: nextBars,
              structure: data.structure ?? existing?.structure ?? null,
              fetchedAtMs: Date.now(),
            });
            if (period === 60) {
              warmedCandleCountRef.current[sym] = Math.max(
                warmedCandleCountRef.current[sym] ?? 0,
                nextBars.length
              );
            }
          } catch {
            // Ignore transient preload failure; next cycle retries cleanly
          }
        }
      } finally {
        preloadInFlightRef.current = false;
      }
    };

    void preloadBatch();
    const id = setInterval(() => void preloadBatch(), 25_000);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [selectedSymbols, period, status?.connected]);

  // Fetch focused market candles cleanly without wiping existing cached bars (instant smooth switching)
  const loadFocusedCandles = useCallback(
    async (silent = false) => {
      if (!focusedSymbol) {
        setChartLoading(false);
        return;
      }
      const chartKey = `${focusedSymbol}:${period}`;
      const inferredType: PyQuotexMarketType = focusedSymbol.endsWith('_otc') ? 'OTC' : 'REAL';
      const cachedEntry = clientCandleCacheRef.current.get(chartKey);
      const hasCached = Boolean(cachedEntry && cachedEntry.candles.length > 0);
      const needsDeepHistory = !cachedEntry || cachedEntry.candles.length < 180;
      if (!silent && !hasCached) setChartLoading(true);
      try {
        const res = await fetch(
          `/api/pyquotex/candles?symbol=${encodeURIComponent(focusedSymbol)}&marketType=${inferredType}&period=${period}&limit=180&priority=high${
            needsDeepHistory ? '&backfill=1' : ''
          }${!hasCached && !silent && aiRunningRef.current ? '&fast=1' : ''}`,
          { cache: 'no-store' }
        );
        const data = (await res.json()) as {
          ok?: boolean;
          candles?: PyQuotexNormalizedCandle[];
          structure?: MarketStructureAnalysis;
          currentPrice?: number | null;
          mtfStatus?: MtfTimeframeStatus[];
          error?: string;
        };
        if (activeChartKeyRef.current !== chartKey) return;
        if (Array.isArray(data.mtfStatus) && data.mtfStatus.length > 0) {
          updateMtfForSymbol(focusedSymbol, data.mtfStatus);
        }
        const incomingCandles = Array.isArray(data.candles) ? data.candles : [];
        if (!res.ok || incomingCandles.length === 0) {
          if (!silent && !hasCached) {
            setCandles([]);
            setChartStructure(null);
            setChartError(data.error ?? 'Live candle data unavailable.');
          }
          return;
        }
        setCandles((prev) => {
          const next =
            prev.length === 0
              ? incomingCandles
              : mergePyQuotexCandles(prev, incomingCandles, period, {
                  nowSec: Math.floor(Date.now() / 1000),
                  limit: 420,
                });
          clientCandleCacheRef.current.set(chartKey, {
            candles: next,
            structure: data.structure ?? null,
            fetchedAtMs: Date.now(),
          });
          if (period === 60) {
            warmedCandleCountRef.current[focusedSymbol] = Math.max(
              warmedCandleCountRef.current[focusedSymbol] ?? 0,
              next.length
            );
          }
          return next;
        });
        setChartStructure(data.structure ?? null);
        setChartError(data.ok ? null : data.error ?? null);
        const fallbackPrice =
          typeof data.currentPrice === 'number' && Number.isFinite(data.currentPrice)
            ? data.currentPrice
            : incomingCandles[incomingCandles.length - 1]?.close ?? null;
        if (typeof fallbackPrice === 'number' && Number.isFinite(fallbackPrice)) {
          if (prevPriceRef.current !== null && fallbackPrice !== prevPriceRef.current) {
            setPriceTickDir(fallbackPrice > prevPriceRef.current ? 'UP' : 'DOWN');
          }
          prevPriceRef.current = fallbackPrice;
          setLivePrice(fallbackPrice);
        }
      } catch {
        if (!silent && !hasCached) setChartError('Unable to reach PyQuotex candle feed.');
      } finally {
        if (!silent) setChartLoading(false);
      }
    },
    [focusedSymbol, period, updateMtfForSymbol]
  );

  useEffect(() => {
    const chartKey = focusedSymbol ? `${focusedSymbol}:${period}` : '';
    activeChartKeyRef.current = chartKey;
    prevPriceRef.current = null;
    setPriceTickDir('FLAT');

    if (!focusedSymbol) {
      setCandles([]);
      setLivePrice(null);
      setChartStructure(null);
      setChartError(null);
      setChartLoading(false);
      return;
    }

    const cached = clientCandleCacheRef.current.get(chartKey);
    if (cached && cached.candles.length > 0) {
      // Serve immediately with zero flash/lag while silently refreshing live updates
      setCandles(cached.candles);
      setChartStructure(cached.structure);
      const lastClose = cached.candles[cached.candles.length - 1]?.close ?? null;
      setLivePrice(lastClose);
      prevPriceRef.current = lastClose;
      setChartError(null);
      setChartLoading(false);
    } else {
      setLivePrice(null);
      setCandles([]);
    }

    let cancelled = false;
    let pollTimer: ReturnType<typeof setTimeout> | null = null;
    const scheduleNextPoll = () => {
      if (cancelled) return;
      const latestCached = clientCandleCacheRef.current.get(chartKey);
      const liveMtfCount = (mtfBySymbolRef.current[focusedSymbol] ?? []).filter(
        (tf) => tf.source === 'PYQUOTEX_LIVE'
      ).length;
      const delay = !latestCached || latestCached.candles.length < 180 || liveMtfCount < 5 ? 3_500 : 10_000;
      pollTimer = setTimeout(async () => {
        await loadFocusedCandles(true);
        scheduleNextPoll();
      }, delay);
    };

    void loadFocusedCandles(Boolean(cached)).then(() => {
      scheduleNextPoll();
    });
    return () => {
      cancelled = true;
      if (pollTimer) clearTimeout(pollTimer);
    };
  }, [focusedSymbol, period, loadFocusedCandles]);

  // Apply real live 1s tick cleanly & keep session chart cache fresh
  const applyTickToChart = useCallback(
    (priceVal: number, rawTimestamp?: number | null) => {
      if (!Number.isFinite(priceVal) || priceVal <= 0) return;
      const rawTs = typeof rawTimestamp === 'number' && Number.isFinite(rawTimestamp) ? rawTimestamp : Date.now();
      const tsMs = rawTs < 1e12 ? rawTs * 1000 : rawTs;
      if (prevPriceRef.current !== null && priceVal !== prevPriceRef.current) {
        setPriceTickDir(priceVal > prevPriceRef.current ? 'UP' : 'DOWN');
      }
      prevPriceRef.current = priceVal;
      setLivePrice(priceVal);
      const chartKey = activeChartKeyRef.current;
      setCandles((prev) => {
        if (prev.length === 0) return prev;
        const next = applyLivePriceTick(prev, priceVal, tsMs, period);
        if (chartKey) {
          const cached = clientCandleCacheRef.current.get(chartKey);
          clientCandleCacheRef.current.set(chartKey, {
            candles: next,
            structure: cached?.structure ?? null,
            fetchedAtMs: cached?.fetchedAtMs ?? Date.now(),
          });
        }
        return next;
      });
    },
    [period]
  );

  // 1-second live price ticker (only while a market is focused)
  useEffect(() => {
    if (!focusedSymbol || !status?.connected) return;
    const chartKey = `${focusedSymbol}:${period}`;
    const inferredType: PyQuotexMarketType = focusedSymbol.endsWith('_otc') ? 'OTC' : 'REAL';
    let cancelled = false;

    const tick = async () => {
      if (priceInFlightRef.current || cancelled) return;
      priceInFlightRef.current = true;
      try {
        const res = await fetch(
          `/api/pyquotex/price?symbol=${encodeURIComponent(focusedSymbol)}&marketType=${inferredType}&period=${period}`,
          { cache: 'no-store' }
        );
        if (!res.ok || cancelled || activeChartKeyRef.current !== chartKey) return;
        const data = (await res.json()) as {
          ok?: boolean;
          price?: number | null;
          currentPrice?: number | null;
          receivedAtTimestamp?: number;
        };
        const p =
          typeof data.price === 'number' && Number.isFinite(data.price)
            ? data.price
            : typeof data.currentPrice === 'number' && Number.isFinite(data.currentPrice)
            ? data.currentPrice
            : null;
        if (!data.ok || p === null || cancelled || activeChartKeyRef.current !== chartKey) return;
        applyTickToChart(p, data.receivedAtTimestamp ?? Date.now());
      } catch {
        // Ignore transient 1s tick miss
      } finally {
        priceInFlightRef.current = false;
      }
    };

    void tick();
    const id = setInterval(() => void tick(), 1000);
    return () => {
      cancelled = true;
      priceInFlightRef.current = false;
      clearInterval(id);
    };
  }, [focusedSymbol, period, status?.connected, applyTickToChart]);

  // Real-time WebSocket stream for 1-second live candle movement
  useEffect(() => {
    if (!focusedSymbol || !status?.connected) return;
    const chartKey = `${focusedSymbol}:${period}`;
    const inferredType: PyQuotexMarketType = focusedSymbol.endsWith('_otc') ? 'OTC' : 'REAL';
    let cancelled = false;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let ws: WebSocket | null = null;
    let delayMs = 2000;

    const connect = () => {
      if (cancelled) return;
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const url = `${proto}//${window.location.host}/ws/pyquotex/market?symbol=${encodeURIComponent(
        focusedSymbol
      )}&marketType=${inferredType}&period=${period}`;
      ws = new WebSocket(url);

      ws.onopen = () => {
        if (!cancelled) delayMs = 2000;
      };
      ws.onmessage = (ev) => {
        if (cancelled || activeChartKeyRef.current !== chartKey) return;
        try {
          const msg = JSON.parse(String(ev.data)) as {
            type?: string;
            currentPrice?: number | null;
            price?: number | null;
            latestCandle?: PyQuotexNormalizedCandle | null;
            receivedAtTimestamp?: number;
          };
          if (msg.type !== 'market_update') return;
          const tsMs = msg.receivedAtTimestamp ?? Date.now();
          const p =
            typeof msg.currentPrice === 'number' && Number.isFinite(msg.currentPrice)
              ? msg.currentPrice
              : typeof msg.price === 'number' && Number.isFinite(msg.price)
              ? msg.price
              : null;
          if (msg.latestCandle) {
            const brokerCandle: PyQuotexNormalizedCandle = {
              ...msg.latestCandle,
              openSource: msg.latestCandle.openSource ?? 'BROKER',
            };
            if (p !== null) {
              if (prevPriceRef.current !== null && p !== prevPriceRef.current) {
                setPriceTickDir(p > prevPriceRef.current ? 'UP' : 'DOWN');
              }
              prevPriceRef.current = p;
              setLivePrice(p);
            }
            setCandles((prev) => {
              const merged = mergePyQuotexCandles(prev, [brokerCandle], period, {
                nowSec: Math.floor((tsMs < 1e12 ? tsMs * 1000 : tsMs) / 1000),
                limit: 260,
              });
              const next =
                p !== null && p !== brokerCandle.close
                  ? applyLivePriceTick(merged, p, tsMs, period)
                  : merged;
              const cached = clientCandleCacheRef.current.get(chartKey);
              clientCandleCacheRef.current.set(chartKey, {
                candles: next,
                structure: cached?.structure ?? null,
                fetchedAtMs: cached?.fetchedAtMs ?? Date.now(),
              });
              return next;
            });
          } else if (p !== null) {
            applyTickToChart(p, tsMs);
          }
        } catch {
          // Ignore malformed frame
        }
      };
      ws.onclose = (ev) => {
        if (cancelled || ev.code === 1008 || ev.code === 1003) return;
        retryTimer = setTimeout(connect, delayMs);
        delayMs = Math.min(Math.floor(delayMs * 1.5), 20_000);
      };
    };

    connect();
    return () => {
      cancelled = true;
      if (retryTimer) clearTimeout(retryTimer);
      if (ws) ws.close();
    };
  }, [focusedSymbol, period, status?.connected, applyTickToChart]);

  // Persist a signal locally + into Firebase Firestore account + update bankroll + trigger self-learning AI Knowledge on settlement
  const persistSignal = useCallback(
    async (sig: SavedOtcSignal) => {
      let enrichedSig = sig;
      if (sig.finalOutcome === 'LOSS' && !sig.resultUnverified && !sig.lossBreakdown) {
        const det = diagnoseLossCauseDetailed(sig);
        enrichedSig = {
          ...sig,
          lossBreakdown: {
            whyLost: det.diagnosis,
            whatWouldPrevent: det.whatWouldPrevent,
            whatToFix: det.correctiveAction,
          },
        };
      }

      const nextSignals = [
        enrichedSig,
        ...signalsRef.current.filter((item) => item.id !== enrichedSig.id),
      ].slice(0, 200);
      signalsRef.current = nextSignals;
      setSignals(nextSignals);
      writeLocalSignalCache(user.uid, nextSignals);

      // Save immutable pre-trade snapshot (with real candles when focused!) on signal publish
      if (enrichedSig.finalOutcome === 'PENDING' && enrichedSig.entryPrice > 0) {
        const recentCandles =
          focusedSymbolRef.current === enrichedSig.symbol
            ? candlesRef.current.slice(-25).map((c) => ({
                time: Math.floor(c.time),
                open: c.open,
                high: c.high,
                low: c.low,
                close: c.close,
                complete: true,
              }))
            : [];
        void fetch('/api/self-learning/snapshot', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            signalId: enrichedSig.id,
            userId: user.uid,
            symbol: enrichedSig.symbol,
            marketName: enrichedSig.marketName,
            marketType: enrichedSig.marketType,
            timeframeSec: 60,
            expirySec: Math.max(60, enrichedSig.expiryTimeSec - enrichedSig.entryTimeSec),
            entryTimeSec: enrichedSig.entryTimeSec,
            entryPrice: enrichedSig.entryPrice,
            payoutPct: enrichedSig.payout,
            direction: enrichedSig.direction,
            originalConfidence: enrichedSig.accuracyScore,
            strategyName: enrichedSig.setupType ?? enrichedSig.mode,
            snrZone: enrichedSig.snrZone,
            hintTrend: enrichedSig.trendContext ?? enrichedSig.trendLabel,
            hintVolatility: enrichedSig.volatilityRegime,
            candles: recentCandles,
            dataOrigin: 'SIMULATED',
          }),
        })
          .then(() =>
            fetch('/api/self-learning/evaluate', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                signalId: enrichedSig.id,
                symbol: enrichedSig.symbol,
                marketName: enrichedSig.marketName,
                marketType: enrichedSig.marketType,
                timeframeSec: 60,
                expirySec: Math.max(60, enrichedSig.expiryTimeSec - enrichedSig.entryTimeSec),
                payoutPct: enrichedSig.payout,
                direction: enrichedSig.direction,
                originalConfidence: enrichedSig.accuracyScore,
                strategyName: enrichedSig.setupType ?? enrichedSig.mode,
                snrZone: enrichedSig.snrZone,
                hintTrend: enrichedSig.trendContext ?? enrichedSig.trendLabel,
                hintVolatility: enrichedSig.volatilityRegime,
                confirmations: enrichedSig.confirmations ?? [],
                candles: recentCandles,
              }),
            })
          )
          .catch(() => {
            // Non-blocking snapshot & shadow evaluation capture
          });
      }

      if (enrichedSig.finalOutcome !== 'PENDING' && !enrichedSig.resultUnverified) {
        const updatedKnowledge = learnFromSettledSignal(aiKnowledgeRef.current, enrichedSig);
        aiKnowledgeRef.current = updatedKnowledge;
        setAiKnowledge(updatedKnowledge);
        // Non-blocking mirror of settled signal into Self-Learning Trade Memory
        void fetch('/api/self-learning/verify-result', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            signalId: enrichedSig.id,
            userId: user.uid,
            symbol: enrichedSig.symbol,
            marketName: enrichedSig.marketName,
            marketType: enrichedSig.marketType,
            direction: enrichedSig.direction,
            entryTimeSec: enrichedSig.entryTimeSec,
            entryPrice: enrichedSig.entryPrice,
            settlementPrice: enrichedSig.exitPrice,
            settlementTimestampSec: enrichedSig.expiryTimeSec,
            payoutPct: enrichedSig.payout,
            originalConfidence: enrichedSig.accuracyScore,
            strategyName: enrichedSig.setupType ?? enrichedSig.mode,
            snrZone: enrichedSig.snrZone,
            hintTrend: enrichedSig.trendContext ?? enrichedSig.trendLabel,
            hintVolatility: enrichedSig.volatilityRegime,
            status:
              enrichedSig.finalOutcome === 'DIRECT_WIN' || enrichedSig.finalOutcome === 'MTG_WIN'
                ? 'WIN'
                : enrichedSig.finalOutcome === 'LOSS'
                ? 'LOSS'
                : 'DRAW',
            rawOutcomeLabel: enrichedSig.finalOutcome,
            outcomeType: 'SIMULATED',
            dataSource: 'pyquotex_live_settlement',
          }),
        })
          .then(() => void refreshSelfLearningProfile())
          .catch(() => {
            // Non-blocking: never interferes with primary signal flow
          });
        void saveAiKnowledgeToCloud(user.uid, updatedKnowledge).then(async (saved) => {
          const mergedAfterSave = mergeAiKnowledgeStates(saved.state, aiKnowledgeRef.current);
          aiKnowledgeRef.current = mergedAfterSave;
          setAiKnowledge(mergedAfterSave);
          setAiKnowledgeSync({
            localOk: saved.localOk,
            serverOk: saved.serverOk,
            cloudOk: saved.cloudOk,
            lastSyncedAtMs: saved.lastSyncedAtMs,
            sourceLabel: saved.sourceLabel,
            error: saved.error,
          });

          try {
            const dCtrl = new AbortController();
            const dTimer = setTimeout(() => dCtrl.abort(), 3200);
            const dRes = await fetch(`/api/ai-knowledge/${encodeURIComponent(user.uid)}/diagnose`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ signal: enrichedSig }),
              signal: dCtrl.signal,
            }).finally(() => clearTimeout(dTimer));
            if (!dRes.ok) return;
            const dJson = (await dRes.json().catch(() => null)) as {
              ok?: boolean;
              note?: string | null;
              whyLost?: string | null;
              whatWouldPrevent?: string | null;
              whatToFix?: string | null;
            } | null;
            const noteText = dJson?.note?.trim();
            if (dJson?.ok && noteText && aiKnowledgeRef.current.totalVerified === mergedAfterSave.totalVerified) {
              const enrichedLossLessons =
                enrichedSig.finalOutcome === 'LOSS'
                  ? aiKnowledgeRef.current.recentLossLessons.map((lesson) =>
                      lesson.id === enrichedSig.id
                        ? {
                            ...lesson,
                            diagnosis: dJson.whyLost?.trim() || lesson.diagnosis,
                            whatWouldPrevent: dJson.whatWouldPrevent?.trim() || lesson.whatWouldPrevent,
                            correctiveAction: dJson.whatToFix?.trim() || lesson.correctiveAction,
                          }
                        : lesson
                    )
                  : aiKnowledgeRef.current.recentLossLessons;

              const enriched: PersistentAiKnowledgeState = {
                ...aiKnowledgeRef.current,
                updatedAtMs: Math.max(aiKnowledgeRef.current.updatedAtMs, Date.now()),
                latestPlanNote: `[Gemini 4 Flash] ${noteText}`,
                recentLossLessons: enrichedLossLessons,
              };
              aiKnowledgeRef.current = enriched;
              setAiKnowledge(enriched);
              void saveAiKnowledgeToCloud(user.uid, enriched);

              if (enrichedSig.finalOutcome === 'LOSS' && (dJson.whyLost || dJson.whatWouldPrevent || dJson.whatToFix)) {
                const updatedLossSignal: SavedOtcSignal = {
                  ...enrichedSig,
                  lossBreakdown: {
                    whyLost: dJson.whyLost?.trim() || enrichedSig.lossBreakdown?.whyLost || '',
                    whatWouldPrevent:
                      dJson.whatWouldPrevent?.trim() || enrichedSig.lossBreakdown?.whatWouldPrevent || '',
                    whatToFix: dJson.whatToFix?.trim() || enrichedSig.lossBreakdown?.whatToFix || '',
                  },
                };
                const patchedList = signalsRef.current.map((item) =>
                  item.id === enrichedSig.id ? updatedLossSignal : item
                );
                signalsRef.current = patchedList;
                setSignals(patchedList);
                writeLocalSignalCache(user.uid, patchedList);
                setRecentSettledSignal((cur) => (cur?.id === enrichedSig.id ? updatedLossSignal : cur));
                void saveUserSignalToCloud(user.uid, updatedLossSignal);
              }
            }
          } catch {
            // Non-blocking Gemini 4 Flash diagnosis fallback already recorded locally
          }
        });
      }
      const res = await saveUserSignalToCloud(user.uid, enrichedSig);
      setSyncState(res.syncState);
      if (res.error) setSyncError(res.error);
    },
    [user.uid]
  );

  // Fast 1-second settlement check: fetches fresh closed candle right after expiry (+1s..+3s)
  useEffect(() => {
    if (!status?.connected) return;
    let cancelled = false;

    const triggerResultBanner = (settled: SavedOtcSignal) => {
      if (recentResultTimerRef.current) clearTimeout(recentResultTimerRef.current);
      setRecentSettledSignal(settled);
      const isUnverified = Boolean(settled.resultUnverified);
      const nowTriggerMs = Date.now();
      const postSignalHold = Math.max(
        resultResumeAtMsRef.current ?? 0,
        settled.createdAtMs + POST_SIGNAL_PAUSE_MS,
        nowTriggerMs + (isUnverified ? 1200 : 2500)
      );
      resultResumeAtMsRef.current = postSignalHold;
      setResultResumeAtMs(postSignalHold);

      // Prune only <=77% or closed pairs during post-signal pause; new >=84% markets join on next scan start
      const activePool = marketTypeRef.current === 'OTC' ? otcMarketsRef.current : realMarketsRef.current;
      const { next: refreshedPool } = pruneActiveScanMarkets(
        activePool,
        selectedSymbolsRef.current,
        MIN_PAYOUT_THRESHOLD
      );
      if (refreshedPool.length !== selectedSymbolsRef.current.length) {
        selectedSymbolsRef.current = refreshedPool;
        setSelectedSymbols(refreshedPool);
      }

      lastBlockIdRef.current = 0;

      if (aiRunningRef.current) {
        const leftStr = formatCountdown(Math.max(0, postSignalHold - nowTriggerMs));
        setScanNote(
          isUnverified
            ? languageRef.current === 'bn'
              ? `রেজাল্ট শনাক্ত হয়নি (${settled.marketName}) · ৫মি বিরতি চলছে (${leftStr} পর অটো স্ক্যান)`
              : `Result unverifiable (${settled.marketName}) · 5m pause active (auto-resumes in ${leftStr})`
            : languageRef.current === 'bn'
            ? `রেজাল্ট এসেছে · ৫মি বিরতি (${leftStr} পর ${refreshedPool.length || selectedSymbolsRef.current.length}টি ৮৪%+ মার্কেটে অটো স্ক্যান)`
            : `Result settled · 5m pause (auto-resuming ${refreshedPool.length || selectedSymbolsRef.current.length} ≥84% markets in ${leftStr})`
        );
      } else {
        sessionStartRef.current = null;
        setSessionStartMs(null);
      }

      recentResultTimerRef.current = setTimeout(() => {
        setRecentSettledSignal((cur) => (cur?.id === settled.id ? null : cur));
      }, isUnverified ? 4500 : 9000);
    };

    const checkPending = async () => {
      if (settleInFlightRef.current || cancelled) return;
      const nowSec = Math.floor(Date.now() / 1000);
      const pending = signalsRef.current.filter(
        (s) => s.finalOutcome === 'PENDING' && nowSec >= s.expiryTimeSec + 1
      );
      if (pending.length === 0) return;

      settleInFlightRef.current = true;
      try {
        const bySym = new Map<string, SavedOtcSignal[]>();
        for (const sig of pending) {
          const list = bySym.get(sig.symbol) ?? [];
          list.push(sig);
          bySym.set(sig.symbol, list);
        }

        for (const [sym, list] of bySym) {
          if (cancelled) break;
          const mType = list[0].marketType;
          try {
            let fetchedCandles: PyQuotexNormalizedCandle[] = [];
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), 4500);
            const res = await fetch(
              `/api/pyquotex/candles?symbol=${encodeURIComponent(sym)}&marketType=${mType}&period=60&limit=20&fresh=1`,
              { cache: 'no-store', signal: controller.signal }
            )
              .catch(() => null)
              .finally(() => clearTimeout(timer));
            if (res && res.ok) {
              const data = (await res.json()) as { ok?: boolean; candles?: PyQuotexNormalizedCandle[] };
              if (data.ok && Array.isArray(data.candles)) {
                fetchedCandles = data.candles;
              }
            }

            const postCandleSec = Math.floor(Date.now() / 1000);
            let mergedBars =
              sym === focusedSymbolRef.current && candlesRef.current.length > 0
                ? mergePyQuotexCandles(candlesRef.current, fetchedCandles, 60, { nowSec: postCandleSec, limit: 120 })
                : fetchedCandles;

            // If upstream candle fetch timed out/returned empty OR lagged >=3s after expiry, fetch real live price from /api/pyquotex/price
            const needsPriceFallback = list.some((sig) => {
              const waitingForMtg =
                sig.directOutcome === 'LOSS' && sig.mtgEnabled && sig.mtgOutcome === 'PENDING';
              const targetEntry = waitingForMtg ? sig.mtgTimeSec : sig.entryTimeSec;
              const targetClose = targetEntry + 60;
              const hasEntryBar = mergedBars.some((b) => Math.floor(b.time / 60) * 60 === Math.floor(targetEntry / 60) * 60);
              return (!hasEntryBar || fetchedCandles.length === 0) && postCandleSec >= targetClose + 3;
            });

            if (needsPriceFallback) {
              const pController = new AbortController();
              const pTimer = setTimeout(() => pController.abort(), 4000);
              const pRes = await fetch(
                `/api/pyquotex/price?symbol=${encodeURIComponent(sym)}&marketType=${mType}&period=60`,
                { cache: 'no-store', signal: pController.signal }
              )
                .catch(() => null)
                .finally(() => clearTimeout(pTimer));
              if (pRes && pRes.ok) {
                const pJson = (await pRes.json().catch(() => null)) as {
                  ok?: boolean;
                  price?: number | null;
                  currentPrice?: number | null;
                } | null;
                const liveP =
                  pJson && typeof pJson.price === 'number' && pJson.price > 0
                    ? pJson.price
                    : pJson && typeof pJson.currentPrice === 'number' && pJson.currentPrice > 0
                    ? pJson.currentPrice
                    : null;
                if (pJson?.ok && liveP !== null) {
                  const postPriceSec = Math.floor(Date.now() / 1000);
                  const synthBars: PyQuotexNormalizedCandle[] = [];
                  for (const sig of list) {
                    const waitingForMtg =
                      sig.directOutcome === 'LOSS' && sig.mtgEnabled && sig.mtgOutcome === 'PENDING';
                    const barTime = waitingForMtg ? sig.mtgTimeSec : sig.entryTimeSec;
                    const openP = waitingForMtg ? (sig.exitPrice ?? sig.entryPrice) : sig.entryPrice;
                    if (
                      postPriceSec >= barTime + 63 &&
                      !mergedBars.some((b) => Math.floor(b.time / 60) * 60 === Math.floor(barTime / 60) * 60)
                    ) {
                      synthBars.push({
                        time: barTime,
                        candleStartTimestamp: barTime,
                        period: 60,
                        open: openP,
                        high: Math.max(openP, liveP),
                        low: Math.min(openP, liveP),
                        close: liveP,
                        latestPrice: liveP,
                        volume: null,
                        complete: true,
                        sourceTimestamp: postPriceSec,
                        receivedAtTimestamp: postPriceSec * 1000,
                      });
                    }
                  }
                  if (synthBars.length > 0) {
                    mergedBars = mergePyQuotexCandles(mergedBars, synthBars, 60, { nowSec: postPriceSec, limit: 120 });
                  }
                }
              }
            }

            const evalNowSec = Math.floor(Date.now() / 1000);
            for (const sig of list) {
              // Ensure direct or MTG candle has genuinely closed (either newer minute opened OR +3s grace elapsed)
              const waitingForMtg =
                sig.directOutcome === 'LOSS' && sig.mtgEnabled && sig.mtgOutcome === 'PENDING';
              const targetCloseSec = waitingForMtg ? sig.mtgTimeSec + 60 : sig.expiryTimeSec;

              let settled = sig;
              if (mergedBars.length > 0) {
                const hasPostCloseBar = mergedBars.some((b) => Math.floor(b.time) >= targetCloseSec);
                if (hasPostCloseBar || evalNowSec >= targetCloseSec + 3) {
                  settled = settleOtcSignal(sig, mergedBars, evalNowSec);
                }
              }

              // If the market's result still cannot be verified after the grace window (even with empty bars/gaps),
              // release the pause cleanly and continue scanning for the next signal without polluting AI Knowledge.
              if (settled.finalOutcome === 'PENDING' && hasPendingResultTimedOut(settled, evalNowSec)) {
                settled = resolveUnverifiablePendingSignal(settled, evalNowSec);
              }

              if (hasSignalSettledStateChanged(sig, settled)) {
                if (settled.finalOutcome === 'LOSS' && !settled.resultUnverified && !settled.lossBreakdown) {
                  const det = diagnoseLossCauseDetailed(settled);
                  settled = {
                    ...settled,
                    lossBreakdown: {
                      whyLost: det.diagnosis,
                      whatWouldPrevent: det.whatWouldPrevent,
                      whatToFix: det.correctiveAction,
                    },
                  };
                }
                await persistSignal(settled);
                if (settled.finalOutcome !== 'PENDING') {
                  triggerResultBanner(settled);
                }
              }
            }
          } catch {
            // Even when network/feed throws, release pause once the unverifiable grace window expires
            const errNowSec = Math.floor(Date.now() / 1000);
            for (const sig of list) {
              if (hasPendingResultTimedOut(sig, errNowSec)) {
                const released = resolveUnverifiablePendingSignal(sig, errNowSec);
                await persistSignal(released);
                triggerResultBanner(released);
              }
            }
          }
        }
      } finally {
        settleInFlightRef.current = false;
      }
    };

    void checkPending();
    const id = setInterval(() => void checkPending(), 1000);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [status?.connected, persistSignal, getCooldownUntilMap]);

  // Auto AI parallel scanner + fault-tolerant scheduler (pauses completely during active signal/MTG)
  useEffect(() => {
    if (!aiRunning) {
      return;
    }

    const token = ++aiRunTokenRef.current;
    const MAX_PARALLEL_SCANS = 2;
    const STALE_SCAN_AGE_MS = 180_000;
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
    let lastBatchReady = 0;
    let lastBatchError: string | null = null;

    const transitionToNextScanCycle = (nowMs: number): string[] => {
      resultResumeAtMsRef.current = null;
      setResultResumeAtMs(null);
      sessionStartRef.current = nowMs;
      setSessionStartMs(nowMs);
      const activePoolNow =
        marketTypeRef.current === 'OTC' ? otcMarketsRef.current : realMarketsRef.current;
      const nextPool =
        activePoolNow.length > 0
          ? selectNextScanCycleMarkets(
              activePoolNow,
              selectedSymbolsRef.current,
              MIN_PAYOUT_THRESHOLD,
              AUTO_SCAN_START_MIN_PAYOUT
            )
          : selectedSymbolsRef.current;
      selectedSymbolsRef.current = nextPool;
      setSelectedSymbols(nextPool);
      warmupSettledSetRef.current.clear();
      const part = partitionWarmupMarkets(
        nextPool,
        warmedCandleCountRef.current,
        warmupSettledSetRef.current,
        MIN_WARMUP_CANDLES
      );
      warmupProgressRef.current = part.allWarmed
        ? null
        : { ready: part.readyCount, total: part.totalCount };
      return nextPool;
    };

    const evaluateAndMaybePublish = async (targets: string[]) => {
      if (aiRunTokenRef.current !== token || publishLockRef.current) return;
      try {
        const now = Date.now();
        if (typeof resultResumeAtMsRef.current === 'number' && now >= resultResumeAtMsRef.current) {
          targets = transitionToNextScanCycle(now);
        }

        if (targets.length === 0) return;

        const activeStart = sessionStartRef.current ?? now;
        const win = computeWallClockTenMinWindow(now, activeStart);

        if (win.blockId !== lastBlockIdRef.current) {
          lastBlockIdRef.current = win.blockId;
        }

        const signalsInCurrentBlock = signalsRef.current.filter(
          (s) => s.createdAtMs >= win.blockStartMs && s.createdAtMs < win.blockEndMs
        ).length;
        const activePendingCandidate = signalsRef.current.find((s) => s.finalOutcome === 'PENDING') ?? null;
        const nowSecForPending = Math.floor(now / 1000);
        if (activePendingCandidate && hasPendingResultTimedOut(activePendingCandidate, nowSecForPending)) {
          const released = resolveUnverifiablePendingSignal(activePendingCandidate, nowSecForPending);
          void persistSignal(released);
        }
        const activePendingObj =
          activePendingCandidate && !hasPendingResultTimedOut(activePendingCandidate, nowSecForPending)
            ? activePendingCandidate
            : null;
        const hasActivePendingSignal = Boolean(activePendingObj);
        const resultCooldownActive =
          !hasActivePendingSignal &&
          typeof resultResumeAtMsRef.current === 'number' &&
          now < resultResumeAtMsRef.current;
        const warmupPending = warmupProgressRef.current;
        const hasSignalForTargetMinute = signalsRef.current.some(
          (s) => s.entryTimeSec === win.targetEntryTimeSec && s.createdAtMs >= activeStart
        );
        const existingSignalKeys = new Set(signalsRef.current.map((s) => `${s.symbol}:${s.entryTimeSec}`));

        const poolCandidates = targets
          .map((s) => {
            const ts = scanTimestampBySymbolRef.current.get(s) ?? now;
            if (now - ts > STALE_SCAN_AGE_MS) return undefined;
            return scanResultsRef.current[s];
          })
          .filter((x): x is MarketScanCandidate => Boolean(x));

        const decision = evaluateWallClockScheduler({
          nowMs: now,
          selectedSymbols: targets,
          candidates: poolCandidates,
          signalsInCurrentBlock,
          hasActivePendingSignal,
          resultCooldownActive,
          warmupPending,
          hasSignalForTargetMinute,
          existingSignalKeys,
          sessionStartMs: activeStart,
          signalMode: 'auto_ai',
        });

        if (
          !hasActivePendingSignal &&
          !resultCooldownActive &&
          !warmupPending &&
          decision.action === 'PUBLISH_AUTO_AI' &&
          decision.candidate
        ) {
          publishLockRef.current = true;
          try {
            const newSignal = createOtcSignalRecord(
              decision.candidate,
              'AUTO_AI',
              decision.entryTimeSec,
              mtgEnabledRef.current,
              now
            );
            const pauseUntilMs = now + POST_SIGNAL_PAUSE_MS;
            setRecentSettledSignal(null);
            resultResumeAtMsRef.current = pauseUntilMs;
            setResultResumeAtMs(pauseUntilMs);
            lastAutoFocusedSignalIdRef.current = newSignal.id;
            focusedSymbolRef.current = newSignal.symbol;
            setFocusedSymbol(newSignal.symbol);
            setScanNote(
              languageRef.current === 'bn'
                ? `${newSignal.marketName} সিগন্যাল এসেছে · ৫ মিনিটের জন্য স্ক্যান বন্ধ (05:00 পর অটো শুরু)`
                : `Signal issued (${newSignal.marketName}) · Scan paused for 5m (auto-resumes in 05:00)`
            );
            signalsRef.current = [newSignal, ...signalsRef.current.filter((item) => item.id !== newSignal.id)];
            await persistSignal(newSignal);
          } finally {
            publishLockRef.current = false;
          }
        } else if (hasActivePendingSignal && activePendingObj) {
          const leftMs =
            typeof resultResumeAtMsRef.current === 'number'
              ? Math.max(0, resultResumeAtMsRef.current - now)
              : POST_SIGNAL_PAUSE_MS;
          const leftStr = formatCountdown(leftMs);
          setScanNote(
            languageRef.current === 'bn'
              ? `${activePendingObj.marketName} সিগন্যাল চলমান · ৫মি বিরতি (${leftStr} পর অটো স্ক্যান)`
              : `Signal active (${activePendingObj.marketName}) · 5m pause (${leftStr} left)`
          );
        } else if (resultCooldownActive && typeof resultResumeAtMsRef.current === 'number') {
          const leftStr = formatCountdown(Math.max(0, resultResumeAtMsRef.current - now));
          setScanNote(
            languageRef.current === 'bn'
              ? `৫ মিনিট বিরতি চলছে · ${leftStr} পর স্বয়ংক্রিয়ভাবে স্ক্যান আবার শুরু হবে`
              : `5m post-signal pause · Auto-resuming scan in ${leftStr}`
          );
        } else if (warmupPending && warmupPending.ready < warmupPending.total) {
          setScanNote(
            languageRef.current === 'bn'
              ? `৮৪%+ মার্কেট ওয়ার্ম-আপ হচ্ছে (${warmupPending.ready}/${warmupPending.total}) · ক্যান্ডেল লোড হলেই অ্যানালাইসিস শুরু হবে`
              : `Warming up ≥84% markets (${warmupPending.ready}/${warmupPending.total}) · Analysis starts once ready`
          );
        } else if (poolCandidates.length === 0) {
          setScanNote(
            lastBatchError
              ? `Waiting for live candle feed (${lastBatchError})`
              : `Analyzing ${targets.length} selected markets together...`
          );
        } else {
          setScanNote(
            lastBatchReady > 0
              ? `${decision.reason} (${lastBatchReady}/${targets.length})`
              : decision.reason
          );
        }
      } catch {
        publishLockRef.current = false;
      }
    };

    const preEntryTimer = setInterval(() => {
      void evaluateAndMaybePublish(selectedSymbolsRef.current);
    }, 600);

    const warmupSingleMarket = async (
      sym: string
    ): Promise<{ candleCount: number; settledAfterPass1: boolean }> => {
      const res = await scanSingleMarket(sym, { warmup: true });
      if (res.cand && aiRunTokenRef.current === token) {
        scanTimestampBySymbolRef.current.set(sym, Date.now());
        const mergedSingle = { ...scanResultsRef.current, [sym]: res.cand };
        scanResultsRef.current = mergedSingle;
        setScanResults(mergedSingle);
      }
      const settledAfterPass1 =
        res.candleCount >= MIN_WARMUP_CANDLES ||
        Boolean(res.candleCount >= 6 && (res.historyPlateaued || res.historyAttempted));
      return { candleCount: res.candleCount, settledAfterPass1 };
    };

    const runLoop = async () => {
      while (aiRunTokenRef.current === token) {
        try {
          const loopNow = Date.now();
          let targets =
            typeof resultResumeAtMsRef.current === 'number' && loopNow >= resultResumeAtMsRef.current
              ? transitionToNextScanCycle(loopNow)
              : selectedSymbolsRef.current.slice();

          // During an active scan cycle, ONLY drop closed or <=77% markets; NEVER add newly rising >=84% pairs mid-scan
          const activePool =
            marketTypeRef.current === 'OTC' ? otcMarketsRef.current : realMarketsRef.current;
          if (activePool.length > 0 && targets.length > 0) {
            const { next: prunedTargets } = pruneActiveScanMarkets(
              activePool,
              targets,
              MIN_PAYOUT_THRESHOLD
            );
            const poolChanged =
              prunedTargets.length !== targets.length ||
              prunedTargets.some((s, i) => s !== targets[i]);
            if (poolChanged) {
              selectedSymbolsRef.current = prunedTargets;
              setSelectedSymbols(prunedTargets);
              targets = prunedTargets;
            }
          }

          if (targets.length === 0) {
            warmupProgressRef.current = null;
            setScanNote(
              languageRef.current === 'bn'
                ? 'নির্বাচিত সব মার্কেট ≤৭৭% বা বন্ধ হয়েছে — নতুন সাইকেল বা রিস্টার্টের অপেক্ষায়।'
                : 'Selected markets fell ≤77% or closed — waiting for next cycle or restart.'
            );
            await sleep(1200);
            continue;
          }

          // Strict 5-minute pause while active signal, MTG step, or post-signal cooldown is active
          if (isSignalCyclePaused(signalsRef.current, Date.now(), resultResumeAtMsRef.current)) {
            warmupProgressRef.current = null;
            await evaluateAndMaybePublish(targets);
            await sleep(800);
            continue;
          }

          // Phase 1: Warm up ALL selected >=84% markets in parallel (simultaneously populating 120-300 bar history + candidates)
          const seedCounts: Record<string, number | undefined> = { ...warmedCandleCountRef.current };
          for (const sym of targets) {
            const cached1m = clientCandleCacheRef.current.get(`${sym}:60`);
            if (cached1m && cached1m.candles.length > (seedCounts[sym] ?? 0)) {
              seedCounts[sym] = cached1m.candles.length;
              warmedCandleCountRef.current[sym] = cached1m.candles.length;
            }
          }
          const initialWarmup = partitionWarmupMarkets(
            targets,
            seedCounts,
            warmupSettledSetRef.current,
            MIN_WARMUP_CANDLES
          );
          let justWarmedThisPass = false;
          if (!initialWarmup.allWarmed) {
            let readyNow = initialWarmup.readyCount;
            const totalNow = initialWarmup.totalCount;
            warmupProgressRef.current = { ready: readyNow, total: totalNow };
            setScanNote(
              languageRef.current === 'bn'
                ? `সিলেক্টেড মার্কেট ওয়ার্ম-আপ হচ্ছে (${readyNow}/${totalNow}) · ক্যান্ডেল লোড হলেই অ্যানালাইসিস শুরু হবে`
                : `Warming up selected markets (${readyNow}/${totalNow}) · Analysis starts once ready`
            );

            for (let pass = 1; pass <= 2; pass++) {
              const curPartition = partitionWarmupMarkets(
                targets,
                warmedCandleCountRef.current,
                warmupSettledSetRef.current,
                MIN_WARMUP_CANDLES
              );
              if (curPartition.allWarmed || aiRunTokenRef.current !== token) break;
              if (pass === 2) {
                await sleep(1000);
              }
              let wCursor = 0;
              // On Pass 2, only retry truly empty/failed pairs (<6 bars), capped at 6 so flaky broker feeds cannot stall warm-up
              const passList =
                pass === 1
                  ? curPartition.coldSymbols
                  : curPartition.coldSymbols
                      .filter((sym) => (warmedCandleCountRef.current[sym] ?? 0) < 6)
                      .slice(0, 6);
              if (passList.length === 0) break;
              // Remote Python holds one single-flight lock; 1 sequential warm-up worker avoids duplicate queue timeouts
              const warmWorkerCount = 1;
              await Promise.allSettled(
                Array.from({ length: warmWorkerCount }, async () => {
                  while (
                    aiRunTokenRef.current === token &&
                    !isSignalCyclePaused(signalsRef.current, Date.now(), resultResumeAtMsRef.current)
                  ) {
                    const i = wCursor;
                    wCursor += 1;
                    if (i >= passList.length) break;
                    const sym = passList[i];
                    const { candleCount: loadedCount, settledAfterPass1 } = await warmupSingleMarket(sym);
                    if ((pass === 1 && settledAfterPass1) || (pass === 2 && loadedCount < MIN_WARMUP_CANDLES)) {
                      warmupSettledSetRef.current.add(sym);
                    }
                    const nextPart = partitionWarmupMarkets(
                      targets,
                      warmedCandleCountRef.current,
                      warmupSettledSetRef.current,
                      MIN_WARMUP_CANDLES
                    );
                    readyNow = nextPart.readyCount;
                    warmupProgressRef.current = nextPart.allWarmed
                      ? null
                      : { ready: nextPart.readyCount, total: nextPart.totalCount };
                    if (!nextPart.allWarmed && aiRunTokenRef.current === token) {
                      setScanNote(
                        languageRef.current === 'bn'
                          ? `সিলেক্টেড মার্কেট ওয়ার্ম-আপ হচ্ছে (${nextPart.readyCount}/${nextPart.totalCount}) · ক্যান্ডেল লোড হলেই অ্যানালাইসিস শুরু হবে`
                          : `Warming up selected markets (${nextPart.readyCount}/${nextPart.totalCount}) · Analysis starts once ready`
                      );
                    }
                  }
                })
              );
            }

            warmupProgressRef.current = null;
            if (aiRunTokenRef.current !== token) break;
            if (isSignalCyclePaused(signalsRef.current, Date.now(), resultResumeAtMsRef.current)) {
              await evaluateAndMaybePublish(targets);
              await sleep(800);
              continue;
            }
            justWarmedThisPass = true;
            const startAnalysisNow = Date.now();
            sessionStartRef.current = startAnalysisNow;
            setSessionStartMs(startAnalysisNow);
            lastBatchReady = targets.filter((s) => Boolean(scanResultsRef.current[s])).length;
            setScanNote(
              languageRef.current === 'bn'
                ? `${targets.length}টি মার্কেট ওয়ার্ম-আপ সম্পন্ন · এখন অ্যানালাইসিস শুরু হচ্ছে...`
                : `All ${targets.length} selected markets warmed up · Starting live analysis...`
            );
            await evaluateAndMaybePublish(targets);
          }

          // Phase 2: Live Multi-Market Analysis across all warmed locked targets (reusing freshly warmed candidates)
          const scanTargets = targets;
          const batchResults: Record<string, MarketScanCandidate> = {};
          let batchErr: string | null = null;
          let cursor = 0;
          const workerCount = Math.min(MAX_PARALLEL_SCANS, Math.max(1, scanTargets.length));
          const workers = Array.from({ length: workerCount }, async () => {
            while (
              aiRunTokenRef.current === token &&
              !isSignalCyclePaused(signalsRef.current, Date.now(), resultResumeAtMsRef.current)
            ) {
              const idx = cursor;
              cursor += 1;
              if (idx >= scanTargets.length) break;
              const sym = scanTargets[idx];
              const freshTs = scanTimestampBySymbolRef.current.get(sym) ?? 0;
              if (
                justWarmedThisPass &&
                Date.now() - freshTs < 18_000 &&
                scanResultsRef.current[sym]
              ) {
                batchResults[sym] = scanResultsRef.current[sym];
                lastBatchReady = Object.keys(batchResults).length;
                continue;
              }
              const res = await scanSingleMarket(sym);
              if (
                aiRunTokenRef.current !== token ||
                isSignalCyclePaused(signalsRef.current, Date.now(), resultResumeAtMsRef.current)
              ) {
                break;
              }
              if (res.cand) {
                batchResults[sym] = res.cand;
                scanTimestampBySymbolRef.current.set(sym, Date.now());
                const mergedSingle = { ...scanResultsRef.current, [sym]: res.cand };
                scanResultsRef.current = mergedSingle;
                setScanResults(mergedSingle);
                lastBatchReady = Object.keys(batchResults).length;
                lastBatchError = null;
                if (new Date().getSeconds() >= 50) {
                  await evaluateAndMaybePublish(targets);
                }
              } else if (res.error && !batchErr) {
                batchErr = res.error;
              }
            }
          });

          await Promise.allSettled(workers);
          if (aiRunTokenRef.current !== token) break;

          if (isSignalCyclePaused(signalsRef.current, Date.now(), resultResumeAtMsRef.current)) {
            await evaluateAndMaybePublish(targets);
            await sleep(800);
            continue;
          }

          lastBatchReady = Object.keys(batchResults).length;
          lastBatchError = lastBatchReady === 0 ? batchErr : null;

          await evaluateAndMaybePublish(targets);

          const secNow = new Date().getSeconds();
          await sleep(secNow >= 48 && secNow <= 58 ? 700 : 2000);
        } catch {
          await sleep(1500);
        }
      }
    };

    void runLoop();
    return () => {
      aiRunTokenRef.current += 1;
      clearInterval(preEntryTimer);
    };
  }, [aiRunning, persistSignal, scanSingleMarket, getCooldownUntilMap]);

  const toggleMarketSelected = (symbol: string) => {
    const info = marketBySymbol.get(symbol);
    if (info && (!info.isOpen || (info.payout1m !== null && info.payout1m < MIN_PAYOUT_THRESHOLD))) {
      return;
    }
    setSelectedSymbols((prev) => {
      const next = prev.includes(symbol) ? prev.filter((s) => s !== symbol) : [...prev, symbol];
      if (next.length > 0 && !focusedSymbol) {
        setFocusedSymbol(next[0]);
      }
      return next;
    });
  };

  const handleSetSelectedSymbols = (syms: string[]) => {
    const pool = [...otcMarkets, ...realMarkets];
    const { kept } =
      pool.length > 0 ? filterMarketsByMinPayout(syms, pool, MIN_PAYOUT_THRESHOLD) : { kept: syms };
    setSelectedSymbols(kept);
    if (kept.length > 0 && !focusedSymbol) {
      setFocusedSymbol(kept[0]);
    }
  };

  const selectPairForChart = (symbol: string, jumpToSignals = false) => {
    setFocusedSymbol(symbol);
    if (jumpToSignals) {
      setActiveTab('signals');
    }
  };

  const handleToggleAiAuto = () => {
    if (!aiRunning) {
      const activePool =
        marketTypeRef.current === 'OTC' ? otcMarketsRef.current : realMarketsRef.current;
      const highPayoutTargets = pickAllMarketsAbovePayout(activePool, AUTO_SCAN_START_MIN_PAYOUT);
      const fallbackManual =
        activePool.length > 0
          ? filterMarketsByMinPayout(selectedSymbolsRef.current, activePool, MIN_PAYOUT_THRESHOLD).kept
          : selectedSymbolsRef.current;
      const nextTargets = highPayoutTargets.length > 0 ? highPayoutTargets : fallbackManual;

      if (nextTargets.length === 0) {
        setScanNote(
          languageRef.current === 'bn'
            ? '৮৪%+ পেআউটের কোনো ওপেন মার্কেট নেই অথবা কমপক্ষে ১টি >৭৭% মার্কেট নির্বাচন করুন।'
            : 'No open ≥84% payout markets available right now (or select ≥1 market >77%).'
        );
        return;
      }

      selectedSymbolsRef.current = nextTargets;
      setSelectedSymbols(nextTargets);
      const start = Date.now();
      resultResumeAtMsRef.current = null;
      setResultResumeAtMs(null);
      warmupSettledSetRef.current.clear();
      warmupProgressRef.current = null;
      sessionStartRef.current = start;
      lastBlockIdRef.current = 0;
      setSessionStartMs(start);
      setNowMs(start);
      setScanNote(
        languageRef.current === 'bn'
          ? `${nextTargets.length}টি ৮৪%+ মার্কেট আগে ওয়ার্ম-আপ হচ্ছে, এরপর অ্যানালাইসিস শুরু হবে...`
          : `Warming up all ${nextTargets.length} open ≥84% markets before analysis...`
      );
      setAiRunning(true);
    } else {
      aiRunTokenRef.current += 1;
      sessionStartRef.current = null;
      lastBlockIdRef.current = -1;
      resultResumeAtMsRef.current = null;
      warmupSettledSetRef.current.clear();
      warmupProgressRef.current = null;
      setResultResumeAtMs(null);
      setSessionStartMs(null);
      setAiRunning(false);
      setScanNote(
        languageRef.current === 'bn'
          ? 'বন্ধ আছে · পুনরায় শুরু করতে Start Ai auto Signal চাপুন।'
          : 'Stopped · Tap Start Ai auto Signal to scan all ≥84% markets.'
      );
    }
  };

  const handleClearHistory = async () => {
    const ids = signals.map((s) => s.id);
    setSignals([]);
    writeLocalSignalCache(user.uid, []);
    await clearUserSignalsInCloud(user.uid, ids);
  };

  const perf = useMemo(() => summarizeAccountPerformance(signals), [signals]);
  const activePendingSignal = useMemo(
    () => signals.find((s) => s.finalOutcome === 'PENDING') ?? null,
    [signals]
  );

  // Also auto-focus the chart whenever a new live PENDING signal arrives (even via cloud sync)
  useEffect(() => {
    if (!activePendingSignal) {
      lastAutoFocusedSignalIdRef.current = null;
      return;
    }
    if (lastAutoFocusedSignalIdRef.current !== activePendingSignal.id) {
      lastAutoFocusedSignalIdRef.current = activePendingSignal.id;
      focusedSymbolRef.current = activePendingSignal.symbol;
      setFocusedSymbol(activePendingSignal.symbol);
    }
  }, [activePendingSignal]);
  const activeSpotlightSignal = useMemo(
    () => (activePendingSignal && !dismissedSignalIds[activePendingSignal.id] ? activePendingSignal : null),
    [activePendingSignal, dismissedSignalIds]
  );
  const isAnalysisPaused = useMemo(
    () => isSignalCyclePaused(signals, nowMs, resultResumeAtMs),
    [signals, nowMs, resultResumeAtMs]
  );

  const isTimerActive = aiRunning && sessionStartMs !== null;
  const clockWindow = useMemo(
    () =>
      isTimerActive
        ? computeWallClockTenMinWindow(nowMs, sessionStartMs)
        : null,
    [isTimerActive, nowMs, sessionStartMs]
  );
  const blockSignalCount = useMemo(
    () =>
      clockWindow
        ? signals.filter(
            (s) => s.createdAtMs >= clockWindow.blockStartMs && s.createdAtMs < clockWindow.blockEndMs
          ).length
        : 0,
    [signals, clockWindow]
  );
  const blockLabel = clockWindow
    ? `${formatUtc6(Math.floor(clockWindow.blockStartMs / 1000)).slice(11, 16)}–${formatUtc6(
        Math.floor(clockWindow.blockEndMs / 1000)
      ).slice(11, 16)}`
    : '00:00–10:00';
  const remainingMs = clockWindow ? clockWindow.remainingMs : TEN_MIN_WINDOW_MS;
  const progressPct = clockWindow
    ? Math.min(100, ((Math.floor(clockWindow.elapsedMs / 1000) % 60) / 60) * 100)
    : 0;

  const copy = useMemo(() => getAppCopy(language), [language]);

  const focusedMtfStatus = useMemo(() => {
    if (!focusedSymbol) return undefined;
    const merged = mergePreferFresherMtfStatus(
      mtfBySymbol[focusedSymbol],
      scanResults[focusedSymbol]?.mtfStatus
    );
    if (merged && merged.length > 0) return merged;
    if (candles.length > 0) {
      return computeInstantMtfFromCandles(candles, period);
    }
    return undefined;
  }, [focusedSymbol, mtfBySymbol, scanResults, candles, period]);

  const sharedCtx: SharedViewContext = {
    user,
    copy,
    language,
    onChangeLanguage: setLanguage,
    activeTab,
    onChangeTab: setActiveTab,
    onOpenConsole,
    status,
    nowMs,
    marketType,
    onChangeMarketType: setMarketType,
    otcMarkets,
    realMarkets,
    selectedSymbols,
    focusedSymbol,
    onSelectPairForChart: selectPairForChart,
    onToggleMarketSelected: toggleMarketSelected,
    onSetSelectedSymbols: handleSetSelectedSymbols,
    searchQuery,
    onChangeSearchQuery: setSearchQuery,
    period,
    onChangePeriod: setPeriod,
    candles,
    chartLoading,
    chartError,
    livePrice,
    priceTickDir,
    chartStructure,
    onReloadChart: () => void loadFocusedCandles(false),
    aiRunning,
    onToggleAiAuto: handleToggleAiAuto,
    signalMode,
    mtgEnabled,
    onToggleMtg: () => setMtgEnabled((v) => !v),
    scanResults,
    focusedMtfStatus,
    scanNote,
    clockWindow,
    aiKnowledge,
    aiKnowledgeSync,
    onSyncAiKnowledge: syncAiKnowledgeAllLayers,
    onImportAiKnowledge: handleImportAiKnowledge,
    blockSignalCount,
    blockLabel,
    remainingMs,
    progressPct,
    signals,
    perf,
    activeSpotlightSignal,
    activePendingSignal,
    recentSettledSignal,
    isAnalysisPaused,
    resultResumeAtMs,
    onDismissSpotlight: (id) => setDismissedSignalIds((prev) => ({ ...prev, [id]: true })),
    onDismissRecentResult: () => setRecentSettledSignal(null),
    syncState,
    syncError,
    onRetrySync: () => setSyncRetryKey((k) => k + 1),
    onClearHistory: () => void handleClearHistory(),
    onRefreshSnapshots: () => void refreshLiveSnapshots(),
  };

  return (
    <div className="min-h-screen bg-[#050912] bg-[radial-gradient(ellipse_at_top,_rgba(22,199,132,0.08),_transparent_48%)] text-slate-100 pb-20">
      <main className="max-w-6xl mx-auto px-3 sm:px-6 pb-6">
        {activeTab === 'dashboard' && <DashboardView ctx={sharedCtx} />}
        {activeTab === 'signals' && (
          <SignalsView ctx={sharedCtx} isVisible={isVisible && activeTab === 'signals'} />
        )}
        {activeTab === 'ai' && (
          <SelfLearningPage
            language={language}
            userEmail={user.email}
            signals={signals}
            aiKnowledge={aiKnowledge}
            onAssistChanged={() => void refreshSelfLearningProfile()}
          />
        )}
        {activeTab === 'history' && <HistoryView ctx={sharedCtx} />}
        {activeTab === 'profile' && <ProfileView ctx={sharedCtx} />}
      </main>

      <BottomNav
        activeTab={activeTab}
        onChangeTab={setActiveTab}
        copy={copy}
        hasActiveSignal={Boolean(activeSpotlightSignal)}
      />
    </div>
  );
}
