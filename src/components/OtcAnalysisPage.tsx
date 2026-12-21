import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { User } from 'firebase/auth';
import {
  formatUtc6,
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
  evaluateAiKnowledgePlan,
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
  AUTO_RESELECT_MARKET_COUNT,
  MIN_PAYOUT_THRESHOLD,
  TEN_MIN_WINDOW_MS,
  computeWallClockTenMinWindow,
  createOtcSignalRecord,
  evaluateWallClockScheduler,
  filterMarketsByMinPayout,
  hasPendingResultTimedOut,
  hasSignalSettledStateChanged,
  isSignalCyclePaused,
  resolveUnverifiablePendingSignal,
  selectReplenishmentMarkets,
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
  const [scanNote, setScanNote] = useState<string>(
    'Select ≥77% markets in Signals and tap Start Ai auto Signal.'
  );
  const [dismissedSignalIds, setDismissedSignalIds] = useState<Record<string, boolean>>({});
  const [recentSettledSignal, setRecentSettledSignal] = useState<SavedOtcSignal | null>(null);
  const [resultResumeAtMs, setResultResumeAtMs] = useState<number | null>(null);
  const aiRunTokenRef = useRef(0);
  const sessionStartRef = useRef<number | null>(null);
  const lastBlockIdRef = useRef<number>(-1);
  const scanResultsRef = useRef<Record<string, MarketScanCandidate>>({});
  const scanTimestampBySymbolRef = useRef<Map<string, number>>(new Map());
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

  // Wipe ephemeral candle caches & stop background PyQuotex streams when exiting app (never deletes Firestore AI Knowledge!)
  useEffect(() => {
    const cleanupSessionCandles = () => {
      clientCandleCacheRef.current.clear();
      if (typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
        navigator.sendBeacon('/api/pyquotex/session-cleanup');
      } else {
        void fetch('/api/pyquotex/session-cleanup', { method: 'POST', keepalive: true }).catch(() => {});
      }
    };
    window.addEventListener('pagehide', cleanupSessionCandles);
    window.addEventListener('beforeunload', cleanupSessionCandles);
    return () => {
      window.removeEventListener('pagehide', cleanupSessionCandles);
      window.removeEventListener('beforeunload', cleanupSessionCandles);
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

  const getCooldownUntilMap = useCallback((): Record<string, number | undefined> => {
    const out: Record<string, number | undefined> = {};
    for (const [sym, prof] of Object.entries(aiKnowledgeRef.current.symbolProfiles)) {
      if (typeof prof.marketCooldownUntilMs === 'number' && prof.marketCooldownUntilMs > 0) {
        out[sym] = prof.marketCooldownUntilMs;
      }
    }
    return out;
  }, []);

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
        if (combinedPool.length > 0 && selectedSymbolsRef.current.length > 0) {
          const { kept, dropped } = filterMarketsByMinPayout(
            selectedSymbolsRef.current,
            combinedPool,
            MIN_PAYOUT_THRESHOLD
          );
          if (dropped.length > 0) {
            const activePool = marketTypeRef.current === 'OTC' ? nextOtc : nextReal;
            const nextSelected = aiRunningRef.current
              ? selectReplenishmentMarkets(
                  activePool.length > 0 ? activePool : combinedPool,
                  kept,
                  getCooldownUntilMap(),
                  Date.now(),
                  Math.max(AUTO_RESELECT_MARKET_COUNT, kept.length),
                  MIN_PAYOUT_THRESHOLD
                )
              : kept;
            setSelectedSymbols(nextSelected);
            selectedSymbolsRef.current = nextSelected;
            const droppedNames = dropped.map((d) => d.name).slice(0, 3).join(', ');
            setScanNote(
              aiRunningRef.current
                ? `Auto-swapped (<77% / Closed): ${droppedNames}`
                : `Auto-deselected (<77% / Closed): ${droppedNames}`
            );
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
    async (sym: string): Promise<{ cand: MarketScanCandidate | null; error?: string }> => {
      const mInfo = marketBySymbolRef.current.get(sym);
      const inferredType: PyQuotexMarketType = sym.endsWith('_otc') ? 'OTC' : 'REAL';
      const mName = mInfo?.name ?? sym;
      const payout = mInfo?.payout1m && mInfo.payout1m > 0 ? mInfo.payout1m : 80;

      if (mInfo && (!mInfo.isOpen || (mInfo.payout1m !== null && mInfo.payout1m < MIN_PAYOUT_THRESHOLD))) {
        return { cand: null, error: `${mName} below ${MIN_PAYOUT_THRESHOLD}% or closed` };
      }

      try {
        const previewCtrl = new AbortController();
        const previewTimer = setTimeout(() => previewCtrl.abort(), 15_000);
        const previewRes = await fetch(
          `/api/pyquotex/analyze-preview?symbol=${encodeURIComponent(sym)}&marketType=${inferredType}&period=60&minConfidence=64&payout=${encodeURIComponent(String(payout))}`,
          { cache: 'no-store', signal: previewCtrl.signal }
        ).finally(() => clearTimeout(previewTimer));
        const data = (await previewRes.json().catch(() => null)) as PreviewResponse | null;
        if (!previewRes.ok || !data?.ok || !data.analysis || !data.structure) {
          if (aiRunningRef.current) {
            return { cand: null, error: data?.error ?? 'Warming candle history' };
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
            };
          }
          return { cand: null, error: data?.error ?? 'Candle feed busy' };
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

        const nowMsForPlan = Date.now();
        const nowSec = Math.floor(nowMsForPlan / 1000);
        const targetEntrySec = Math.floor(nowSec / 60) * 60 + 60;
        const bp = data.blueprint;
        const aiPlan = evaluateAiKnowledgePlan(aiKnowledgeRef.current, {
          symbol: sym,
          setupType,
          snrZone,
          trendContext,
          volatilityRegime,
          mode: 'AUTO_AI',
          entryTimeSec: targetEntrySec,
          payoutPct: payout,
          nowMs: nowMsForPlan,
        });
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

        const mergedWithBpConfirmations = Array.from(
          new Set([...mergedConfirmations, ...bpConfirmations])
        ).slice(0, 6);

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

        const combinedScoreDelta = Math.max(-28, Math.min(18, aiPlan.scoreDelta + slAssist.scoreDelta));
        const combinedAvoid = aiPlan.avoid || slAssist.avoid;
        const combinedAvoidReason = slAssist.avoidReason ?? aiPlan.avoidReason;
        const combinedPlan = [aiPlan.planSummary, slAssist.summary].filter(Boolean).join(' · ') || undefined;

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
            contradictions: data.analysis.contradictions ?? [],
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
        };
      } catch {
        return { cand: null, error: 'Network hiccup' };
      }
    },
    []
  );

  // Real live prices & candle directions ONLY for user-selected markets
  const refreshLiveSnapshots = useCallback(async () => {
    if (bgSnapshotInFlightRef.current) return;
    const targets = selectedSymbolsRef.current.slice(0, 8);
    if (targets.length === 0) return;

    bgSnapshotInFlightRef.current = true;
    try {
      const updates: Record<string, MarketScanCandidate> = {};
      for (const cur of targets) {
        const res = await scanSingleMarket(cur);
        if (res.cand) updates[cur] = res.cand;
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

  // Background preloader: 1 calm sequential worker keeps candle charts warm for all 8 selected markets
  // without starving the focused chart or choking Render's single PyQuotex socket
  useEffect(() => {
    if (!status?.connected || selectedSymbols.length === 0) return;
    let cancelled = false;
    const targets = selectedSymbols.slice(0, AUTO_RESELECT_MARKET_COUNT);

    const preloadBatch = async () => {
      if (preloadInFlightRef.current || cancelled || aiRunningRef.current) return;
      const now = Date.now();
      const pendingTargets = targets.filter((sym) => {
        if (sym === focusedSymbolRef.current) return false;
        const cached = clientCandleCacheRef.current.get(`${sym}:${period}`);
        return !cached || cached.candles.length < 300 || now - cached.fetchedAtMs > 25_000;
      });
      if (pendingTargets.length === 0) return;

      preloadInFlightRef.current = true;
      try {
        for (const sym of pendingTargets) {
          if (cancelled || aiRunningRef.current || sym === focusedSymbolRef.current) continue;
          const inferredType: PyQuotexMarketType = sym.endsWith('_otc') ? 'OTC' : 'REAL';
          const cacheKey = `${sym}:${period}`;
          const existing = clientCandleCacheRef.current.get(cacheKey);
          const needsDeep = !existing || existing.candles.length < 300;
          try {
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), 14000);
            const res = await fetch(
              `/api/pyquotex/candles?symbol=${encodeURIComponent(sym)}&marketType=${inferredType}&period=${period}&limit=300&fast=1${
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
                    limit: 420,
                  })
                : incoming;
            clientCandleCacheRef.current.set(cacheKey, {
              candles: nextBars,
              structure: data.structure ?? existing?.structure ?? null,
              fetchedAtMs: Date.now(),
            });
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
      const needsDeepHistory = !cachedEntry || cachedEntry.candles.length < 300;
      if (!silent && !hasCached) setChartLoading(true);
      try {
        const res = await fetch(
          `/api/pyquotex/candles?symbol=${encodeURIComponent(focusedSymbol)}&marketType=${inferredType}&period=${period}&limit=300&priority=high${
            needsDeepHistory ? '&backfill=1' : ''
          }${!hasCached ? '&fast=1' : ''}`,
          { cache: 'no-store' }
        );
        const data = (await res.json()) as {
          ok?: boolean;
          candles?: PyQuotexNormalizedCandle[];
          structure?: MarketStructureAnalysis;
          currentPrice?: number | null;
          error?: string;
        };
        if (activeChartKeyRef.current !== chartKey) return;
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
    [focusedSymbol, period]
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

    void loadFocusedCandles(Boolean(cached));
    const pollMs = !cached || cached.candles.length < 120 ? 6_000 : 10_000;
    const id = setInterval(() => void loadFocusedCandles(true), pollMs);
    return () => clearInterval(id);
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
                limit: 420,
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
      const holdUntil = nowTriggerMs + (isUnverified ? 1200 : 2500);
      resultResumeAtMsRef.current = holdUntil;
      setResultResumeAtMs(holdUntil);

      // Select top eligible non-cooldown markets (automatically excludes any market on 15m loss cooldown)
      const activePool = marketTypeRef.current === 'OTC' ? otcMarketsRef.current : realMarketsRef.current;
      const top8 = selectReplenishmentMarkets(
        activePool,
        [],
        getCooldownUntilMap(),
        nowTriggerMs,
        AUTO_RESELECT_MARKET_COUNT,
        MIN_PAYOUT_THRESHOLD
      );
      if (top8.length > 0) {
        selectedSymbolsRef.current = top8;
        setSelectedSymbols(top8);
      }

      lastBlockIdRef.current = 0;

      if (aiRunningRef.current) {
        sessionStartRef.current = holdUntil;
        setSessionStartMs(holdUntil);
        setScanNote(
          isUnverified
            ? languageRef.current === 'bn'
              ? `রেজাল্ট শনাক্ত হয়নি (${settled.marketName}) · pause ছেড়ে পরবর্তী সিগন্যাল খোঁজা হচ্ছে...`
              : `Result unverifiable (${settled.marketName}) · Pause released, scanning for next signal...`
            : languageRef.current === 'bn'
            ? `রেজাল্ট এসেছে · প্রথম ${top8.length || selectedSymbolsRef.current.length}টি মার্কেট অটো সিলেক্ট, সময় ০ থেকে শুরু হচ্ছে...`
            : `Result settled · Auto-selected top ${top8.length || selectedSymbolsRef.current.length} markets, timer reset to 00:00`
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
    const STALE_SCAN_AGE_MS = 75_000;
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
    let lastBatchReady = 0;
    let lastBatchError: string | null = null;

    const evaluateAndMaybePublish = async (targets: string[]) => {
      if (aiRunTokenRef.current !== token || publishLockRef.current || targets.length === 0) return;
      try {
        const now = Date.now();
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
          resultResumeAtMsRef.current = null;
          setResultResumeAtMs(null);
          void persistSignal(released);
        }
        const activePendingObj =
          activePendingCandidate && !hasPendingResultTimedOut(activePendingCandidate, nowSecForPending)
            ? activePendingCandidate
            : null;
        const hasActivePendingSignal = Boolean(activePendingObj);
        if (typeof resultResumeAtMsRef.current === 'number' && now >= resultResumeAtMsRef.current) {
          resultResumeAtMsRef.current = null;
          setResultResumeAtMs(null);
        }
        const resultCooldownActive =
          !hasActivePendingSignal &&
          typeof resultResumeAtMsRef.current === 'number' &&
          now < resultResumeAtMsRef.current;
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
          hasSignalForTargetMinute,
          existingSignalKeys,
          sessionStartMs: activeStart,
          signalMode: 'auto_ai',
        });

        if (
          !hasActivePendingSignal &&
          !resultCooldownActive &&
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
            setRecentSettledSignal(null);
            resultResumeAtMsRef.current = null;
            setResultResumeAtMs(null);
            lastAutoFocusedSignalIdRef.current = newSignal.id;
            focusedSymbolRef.current = newSignal.symbol;
            setFocusedSymbol(newSignal.symbol);
            setScanNote(
              languageRef.current === 'bn'
                ? `${newSignal.marketName} সিগন্যাল চলমান · রেজাল্ট না আসা পর্যন্ত অ্যানালাইসিস বন্ধ`
                : `Signal active (${newSignal.marketName}) · Paused until result`
            );
            signalsRef.current = [newSignal, ...signalsRef.current.filter((item) => item.id !== newSignal.id)];
            await persistSignal(newSignal);
          } finally {
            publishLockRef.current = false;
          }
        } else if (hasActivePendingSignal && activePendingObj) {
          setScanNote(
            languageRef.current === 'bn'
              ? `${activePendingObj.marketName} সিগন্যাল চলমান · রেজাল্ট না আসা পর্যন্ত অ্যানালাইসিস বন্ধ`
              : `Signal active (${activePendingObj.marketName}) · Analysis paused until result settles...`
          );
        } else if (resultCooldownActive) {
          setScanNote(
            languageRef.current === 'bn'
              ? `রেজাল্ট এসেছে · প্রথম ${targets.length}টি মার্কেট সিলেক্ট, সময় ০ থেকে শুরু হচ্ছে...`
              : `Result settled · Top ${targets.length} markets selected · Restarting from 00:00...`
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

    const runLoop = async () => {
      while (aiRunTokenRef.current === token) {
        try {
          let targets = selectedSymbolsRef.current.slice();
          const activePool =
            marketTypeRef.current === 'OTC' ? otcMarketsRef.current : realMarketsRef.current;
          if (activePool.length > 0 && targets.length > 0) {
            const cooldownMap = getCooldownUntilMap();
            const nowLoopMs = Date.now();
            const hasCooledTarget = targets.some((sym) => {
              const until = cooldownMap[sym];
              return typeof until === 'number' && until > nowLoopMs;
            });
            if (hasCooledTarget) {
              const replenished = selectReplenishmentMarkets(
                activePool,
                targets,
                cooldownMap,
                nowLoopMs,
                Math.max(AUTO_RESELECT_MARKET_COUNT, targets.length),
                MIN_PAYOUT_THRESHOLD
              );
              if (
                replenished.length > 0 &&
                (replenished.length !== targets.length ||
                  replenished.some((s, i) => s !== targets[i]))
              ) {
                selectedSymbolsRef.current = replenished;
                setSelectedSymbols(replenished);
                targets = replenished;
              }
            }
          }

          if (targets.length === 0) {
            setScanNote('Select at least 1 market (≥77% payout) in Signals to begin.');
            await sleep(1200);
            continue;
          }

          // Strict pause while active signal, MTG step, or 2.5s post-result display is active
          if (isSignalCyclePaused(signalsRef.current, Date.now(), resultResumeAtMsRef.current)) {
            await evaluateAndMaybePublish(targets);
            await sleep(800);
            continue;
          }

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

          // If all scanned pairs in the batch are trap/cooldown/low-candle blocked, auto-swap to fresh open pairs
          if (activePool.length > targets.length) {
            const cands = Object.values(batchResults);
            const hasActionable = cands.some(
              (c) =>
                c.direction !== 'WAIT' &&
                c.candleCount >= 25 &&
                !c.blockedByTrap &&
                !c.knowledgeAvoid &&
                (c.blueprintHardVetoes?.length ?? 0) === 0
            );
            if (!hasActionable && cands.length > 0) {
              const rotated = selectReplenishmentMarkets(
                activePool,
                [],
                getCooldownUntilMap(),
                Date.now(),
                AUTO_RESELECT_MARKET_COUNT,
                MIN_PAYOUT_THRESHOLD
              );
              if (
                rotated.length > 0 &&
                rotated.some((s) => !targets.includes(s))
              ) {
                selectedSymbolsRef.current = rotated;
                setSelectedSymbols(rotated);
                targets = rotated;
              }
            }
          }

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
      if (selectedSymbols.length === 0) {
        setScanNote(
          languageRef.current === 'bn'
            ? 'শুরু করতে কমপক্ষে ১টি মার্কেট (≥77% পেআউট) সিলেক্ট করুন।'
            : 'Select at least 1 market (≥77% payout) first.'
        );
        return;
      }
      const start = Date.now();
      sessionStartRef.current = start;
      lastBlockIdRef.current = 0;
      setSessionStartMs(start);
      setNowMs(start);
      setScanNote(`Analyzing all ${selectedSymbols.length} selected markets together...`);
      setAiRunning(true);
    } else {
      aiRunTokenRef.current += 1;
      sessionStartRef.current = null;
      lastBlockIdRef.current = -1;
      setSessionStartMs(null);
      setAiRunning(false);
      setScanNote('Paused · Tap Start Ai auto Signal to reset from 00:00.');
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
