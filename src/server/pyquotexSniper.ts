import fs from 'fs';
import path from 'path';
import type { Express, Request, Response } from 'express';
import {
  type PyQuotexMarketItem,
  type PyQuotexMarketType,
  type PyQuotexNormalizedCandle,
  buildMultiTimeframeFromValidated,
  toEngineCandlesFromPyQuotex,
  toPyQuotexSymbolInfo,
  validatePyQuotexSymbolAndCategory,
} from '../engine/pyquotex.ts';
import { analyzeMarketStructure } from '../engine/pyquotexStructure.ts';
import {
  type RankedPyQuotexAnalysis,
  canPublishPyQuotexSignal,
  createPyQuotexSignalRecord,
  getPyQuotexSniperClock,
  pickBestPyQuotexCandidate,
  rankPyQuotexCandidates,
} from '../engine/pyquotexSniperLogic.ts';
import { analyzeOtcMarket } from '../engine/strategies.ts';
import {
  computePerformanceSummary,
  formatDhakaTime,
  getDhakaDayKey,
  settleSignalWithCandles,
} from '../engine/timingAndSettlement.ts';
import {
  applyVerifiedSignalToKnowledge,
  buildKnowledgeSummary,
  createInitialStrategyStats,
} from '../engine/knowledgeEngine.ts';
import type {
  MarketMemory,
  SignalPhase,
  SignalRecord,
  SniperEngineStatus,
  StrategyStats,
} from '../engine/types.ts';

export interface PyQuotexSniperConfig {
  scanMarketType: PyQuotexMarketType;
  selectedSymbols: string[];
  minConfidenceScore: number;
  minPayoutPct: number;
  mtgEnabled: boolean;
  marketScanEnabled: boolean;
}

interface PersistedPyQuotexSniperState {
  sniperStatus: SniperEngineStatus;
  config: PyQuotexSniperConfig;
  history: SignalRecord[];
  marketMemories: Record<string, MarketMemory>;
  strategyStats: Record<string, StrategyStats>;
  notes: {
    latestProfitDiscovery: string;
    latestLossDiagnosis: string;
    latestAdaptiveAdjustment: string;
  };
}

const DATA_DIR = path.resolve(process.cwd(), 'data');
const STATE_FILE = path.join(DATA_DIR, 'pyquotex-sniper-state.json');

const DEFAULT_NOTES = {
  latestProfitDiscovery: 'Awaiting first verified PyQuotex signal outcome.',
  latestLossDiagnosis: 'No verified losses recorded yet.',
  latestAdaptiveAdjustment: 'Weights stay neutral until 30 verified outcomes are saved.',
};

const DEFAULT_CONFIG: PyQuotexSniperConfig = {
  scanMarketType: 'OTC',
  selectedSymbols: [],
  minConfidenceScore: 72,
  minPayoutPct: 70,
  mtgEnabled: true,
  marketScanEnabled: true,
};

function loadPersistedState(): PersistedPyQuotexSniperState {
  try {
    if (fs.existsSync(STATE_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')) as Partial<PersistedPyQuotexSniperState>;
      return {
        sniperStatus: parsed.sniperStatus === 'ACTIVE' ? 'ACTIVE' : 'PAUSED',
        config: {
          scanMarketType: parsed.config?.scanMarketType === 'REAL' ? 'REAL' : 'OTC',
          selectedSymbols: Array.isArray(parsed.config?.selectedSymbols)
            ? parsed.config!.selectedSymbols.filter((s): s is string => typeof s === 'string').slice(0, 64)
            : [],
          minConfidenceScore:
            typeof parsed.config?.minConfidenceScore === 'number'
              ? Math.max(55, Math.min(95, parsed.config.minConfidenceScore))
              : DEFAULT_CONFIG.minConfidenceScore,
          minPayoutPct:
            typeof parsed.config?.minPayoutPct === 'number'
              ? Math.max(50, Math.min(95, parsed.config.minPayoutPct))
              : DEFAULT_CONFIG.minPayoutPct,
          mtgEnabled:
            typeof parsed.config?.mtgEnabled === 'boolean' ? parsed.config.mtgEnabled : DEFAULT_CONFIG.mtgEnabled,
          marketScanEnabled:
            typeof parsed.config?.marketScanEnabled === 'boolean'
              ? parsed.config.marketScanEnabled
              : DEFAULT_CONFIG.marketScanEnabled,
        },
        history: Array.isArray(parsed.history) ? parsed.history.slice(0, 200) : [],
        marketMemories:
          parsed.marketMemories && typeof parsed.marketMemories === 'object' ? parsed.marketMemories : {},
        strategyStats:
          parsed.strategyStats && typeof parsed.strategyStats === 'object'
            ? { ...createInitialStrategyStats(), ...parsed.strategyStats }
            : createInitialStrategyStats(),
        notes: {
          latestProfitDiscovery: parsed.notes?.latestProfitDiscovery ?? DEFAULT_NOTES.latestProfitDiscovery,
          latestLossDiagnosis: parsed.notes?.latestLossDiagnosis ?? DEFAULT_NOTES.latestLossDiagnosis,
          latestAdaptiveAdjustment: parsed.notes?.latestAdaptiveAdjustment ?? DEFAULT_NOTES.latestAdaptiveAdjustment,
        },
      };
    }
  } catch {
    // Fall back to clean defaults
  }
  return {
    sniperStatus: 'ACTIVE',
    config: { ...DEFAULT_CONFIG },
    history: [],
    marketMemories: {},
    strategyStats: createInitialStrategyStats(),
    notes: { ...DEFAULT_NOTES },
  };
}

function savePersistedState(state: PersistedPyQuotexSniperState): void {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmp = `${STATE_FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8');
    fs.renameSync(tmp, STATE_FILE);
  } catch {
    // Ignore transient disk errors
  }
}

function aggregateBarsFrom1m(
  candles1m: PyQuotexNormalizedCandle[],
  periodSec: number
): Array<{ time: number; open: number; high: number; low: number; close: number; complete: boolean }> {
  const buckets = new Map<number, { time: number; open: number; high: number; low: number; close: number; complete: boolean }>();
  for (const c of candles1m) {
    const bucketTime = Math.floor(c.time / periodSec) * periodSec;
    const prev = buckets.get(bucketTime);
    if (!prev) {
      buckets.set(bucketTime, {
        time: bucketTime,
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
        complete: c.complete,
      });
    } else {
      prev.high = Math.max(prev.high, c.high);
      prev.low = Math.min(prev.low, c.low);
      prev.close = c.close;
      prev.complete = c.complete;
    }
  }
  return [...buckets.values()].sort((a, b) => a.time - b.time);
}

export interface PyQuotexSniperDeps {
  isEnabled: () => boolean;
  isConfigured: () => boolean;
  fetchMarkets: () => Promise<{ ok: boolean; realMarkets: PyQuotexMarketItem[]; otcMarkets: PyQuotexMarketItem[]; error?: string }>;
  fetchCandles: (
    symbol: string,
    marketType: PyQuotexMarketType,
    period: number,
    limit: number
  ) => Promise<
    | { ok: true; data: Record<string, unknown> }
    | { ok: false; error: string }
  >;
  isSameOrigin: (req: Request) => boolean;
}

export function registerPyQuotexSniper(app: Express, deps: PyQuotexSniperDeps): void {
  const state = loadPersistedState();

  let phase: SignalPhase = 'SCANNING';
  let phaseMessage = 'Initializing multi-market PyQuotex live scanner...';
  let availableRealMarkets: PyQuotexMarketItem[] = [];
  let availableOtcMarkets: PyQuotexMarketItem[] = [];
  let lastMarketsSyncMs = 0;
  let lastMarketsAttemptMs = 0;
  let lastFeedError: string | null = null;
  let lastScanMs = 0;
  let lastConsoleActivityMs = 0;
  let scanInFlight = false;
  let scanGeneration = 0;
  let lockedCandidateSymbol: string | null = null;
  let lockedCycleKey: string | null = null;
  let activeSignal: SignalRecord | null = null;
  let lastAnalyses: RankedPyQuotexAnalysis[] = [];
  const candlesBySymbol = new Map<string, PyQuotexNormalizedCandle[]>();

  // Restore any unresolved signal from history after restart
  activeSignal = state.history.find((s) => s.finalOutcome === 'PENDING') ?? null;

  function ensureDefaultSymbols(): void {
    const pool = state.config.scanMarketType === 'REAL' ? availableRealMarkets : availableOtcMarkets;
    if (pool.length === 0) return;

    const validSelected = state.config.selectedSymbols.filter((sym) => {
      const check = validatePyQuotexSymbolAndCategory(sym, state.config.scanMarketType);
      return check.ok && pool.some((m) => m.symbol === sym && m.isOpen);
    });

    if (validSelected.length > 0) {
      if (validSelected.length !== state.config.selectedSymbols.length) {
        state.config.selectedSymbols = validSelected;
        savePersistedState(state);
      }
      return;
    }

    // Auto-switch to open OTC markets on weekends if currently empty
    let targetPool = pool.filter((m) => m.isOpen);
    if (targetPool.length === 0 && state.config.scanMarketType === 'REAL' && availableOtcMarkets.some((m) => m.isOpen)) {
      state.config.scanMarketType = 'OTC';
      targetPool = availableOtcMarkets.filter((m) => m.isOpen);
    }

    if (targetPool.length > 0) {
      const preferredOrder = ['EURUSD_otc', 'GBPUSD_otc', 'USDJPY_otc', 'AUDUSD_otc', 'USDCAD_otc', 'EURGBP_otc', 'EURUSD', 'GBPUSD', 'USDJPY'];
      const sorted = [...targetPool].sort((a, b) => {
        const pa = preferredOrder.indexOf(a.symbol);
        const pb = preferredOrder.indexOf(b.symbol);
        if ((b.payout1m ?? 0) !== (a.payout1m ?? 0)) return (b.payout1m ?? 0) - (a.payout1m ?? 0);
        if (pa >= 0 && pb >= 0) return pa - pb;
        return 0;
      });
      state.config.selectedSymbols = sorted.slice(0, 6).map((m) => m.symbol);
      savePersistedState(state);
    }
  }

  async function syncMarketsIfNeeded(force = false): Promise<void> {
    if (!deps.isEnabled() || !deps.isConfigured()) return;
    const now = Date.now();
    if (!force && now - lastMarketsSyncMs < 45_000 && (availableOtcMarkets.length > 0 || availableRealMarkets.length > 0)) {
      return;
    }
    if (!force && lastFeedError && now - lastMarketsAttemptMs < 15_000) {
      return;
    }
    lastMarketsAttemptMs = now;
    try {
      const res = await deps.fetchMarkets();
      if (res.ok) {
        availableRealMarkets = res.realMarkets;
        availableOtcMarkets = res.otcMarkets;
        lastMarketsSyncMs = Date.now();
        lastFeedError = null;
        ensureDefaultSymbols();
      } else {
        lastFeedError = res.error ?? 'PyQuotex live market feed is currently disconnected.';
      }
    } catch {
      lastFeedError = 'Unable to reach PyQuotex market feed.';
    }
  }

  async function scanAllSelectedMarkets(forceManual = false): Promise<void> {
    if (scanInFlight || !deps.isEnabled() || !deps.isConfigured()) return;
    if (!forceManual && !state.config.marketScanEnabled) return;
    const runGen = ++scanGeneration;
    scanInFlight = true;
    try {
      await syncMarketsIfNeeded(false);
      if (runGen !== scanGeneration || (!forceManual && !state.config.marketScanEnabled)) return;
      const marketType = state.config.scanMarketType;
      const pool = marketType === 'REAL' ? availableRealMarkets : availableOtcMarkets;
      const symbols = state.config.selectedSymbols.slice(0, 64);

      if (lastFeedError && availableOtcMarkets.length === 0 && availableRealMarkets.length === 0) {
        phaseMessage = `Feed disconnected: ${lastFeedError}`;
        return;
      }

      if (symbols.length === 0) {
        phaseMessage = `No open ${marketType} markets available to scan right now.`;
        return;
      }

      const marketMap = new Map(pool.map((m) => [m.symbol, m]));
      // Sequential scanning keeps Quotex's single WebSocket fast & timeout-free while streaming updates incrementally
      const bySymbol = new Map(lastAnalyses.map((item) => [item.card.symbol, item]));
      for (const sym of symbols) {
        if (runGen !== scanGeneration || (!forceManual && !state.config.marketScanEnabled)) break;
        const info = marketMap.get(sym);
        const check = validatePyQuotexSymbolAndCategory(sym, marketType);
        if (!check.ok) continue;

        const res = await deps.fetchCandles(sym, marketType, 60, 200);
        if (runGen !== scanGeneration || (!forceManual && !state.config.marketScanEnabled)) break;
        if (!res.ok) {
          lastFeedError = res.error;
          continue;
        }
        lastFeedError = null;

        const rawCandles = Array.isArray(res.data.candles)
          ? (res.data.candles as PyQuotexNormalizedCandle[])
          : [];
        if (rawCandles.length < 30) continue;

        candlesBySymbol.set(sym, rawCandles);
        const recvMs =
          typeof res.data.receivedAtTimestamp === 'number'
            ? res.data.receivedAtTimestamp
            : Date.now();
        const nowSec = Math.floor(recvMs / 1000);
        const structure = analyzeMarketStructure(rawCandles, { swingSpan: 2 });

        const converted = toEngineCandlesFromPyQuotex({
          symbol: sym,
          marketType,
          period: 60,
          candles: rawCandles,
          connectionActive: Boolean(res.data.ok),
          realtimeActive: true,
          lastRealtimeAtMs: recvMs,
          nowSec,
        });
        if (!converted.ok) continue;

        const payout = info?.payout1m && info.payout1m > 0 ? info.payout1m : 80;
        const m5 = aggregateBarsFrom1m(rawCandles, 300);
        const m15 = aggregateBarsFrom1m(rawCandles, 900);
        const m30 = aggregateBarsFrom1m(rawCandles, 1800);
        const h1 = aggregateBarsFrom1m(rawCandles, 3600);

        const card = analyzeOtcMarket({
          symbolInfo: toPyQuotexSymbolInfo(sym, marketType, converted.candles, payout),
          candlesByTf: buildMultiTimeframeFromValidated(converted.candles, { m5, m15, m30, h1 }),
          delayedMinutes: 0,
          minConfidenceScore: state.config.minConfidenceScore,
          minPayoutPct: state.config.minPayoutPct,
          strategyStats: state.strategyStats,
          marketMemory: state.marketMemories[sym],
          streamConnected: true,
          nowMs: recvMs,
        });

        bySymbol.set(sym, {
          card,
          structure,
          rank: 0,
          structureAligned: false,
          effectiveScore: card.confidenceScore,
          lastCandleTime: card.lastCandleTime,
          candleCount: converted.candles.length,
        });

        lastAnalyses = rankPyQuotexCandidates(
          [...bySymbol.values()]
            .filter((entry) => symbols.includes(entry.card.symbol))
            .map((entry) => ({
              card: entry.card,
              structure: entry.structure,
              candleCount: entry.candleCount,
            }))
        );
        lastScanMs = Date.now();
      }
    } catch {
      // Transient scan interruption — keep previous valid analyses
    } finally {
      scanInFlight = false;
    }
  }

  function settlePendingSignals(nowMs: number): void {
    let changed = false;
    const totalVerifiedBefore = state.history.filter(
      (s) => s.finalOutcome === 'DIRECT_WIN' || s.finalOutcome === 'MTG_WIN' || s.finalOutcome === 'LOSS'
    ).length;

    state.history = state.history.map((sig) => {
      if (sig.finalOutcome !== 'PENDING' && sig.finalOutcome !== 'UNVERIFIED') return sig;
      const raw = candlesBySymbol.get(sig.symbol);
      if (!raw || raw.length === 0) return sig;
      const engineCandles = raw.map((c) => ({
        time: c.time,
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
        complete: c.complete,
      }));
      const settled = settleSignalWithCandles(sig, engineCandles, nowMs, 150);
      if (settled !== sig && settled.finalOutcome !== sig.finalOutcome) {
        changed = true;
        if (
          settled.finalOutcome === 'DIRECT_WIN' ||
          settled.finalOutcome === 'MTG_WIN' ||
          settled.finalOutcome === 'LOSS' ||
          settled.finalOutcome === 'DRAW'
        ) {
          const learned = applyVerifiedSignalToKnowledge(
            settled,
            state.marketMemories,
            state.strategyStats,
            totalVerifiedBefore,
            state.notes
          );
          state.marketMemories = learned.marketMemories;
          state.strategyStats = learned.strategyStats;
          state.notes = {
            latestProfitDiscovery: learned.latestProfitDiscovery,
            latestLossDiagnosis: learned.latestLossDiagnosis,
            latestAdaptiveAdjustment: learned.latestAdaptiveAdjustment,
          };
        }
      } else if (settled !== sig) {
        changed = true;
      }
      return settled;
    });

    activeSignal = state.history.find((s) => s.finalOutcome === 'PENDING') ?? null;
    if (changed) {
      savePersistedState(state);
    }
  }

  function tickSniperEngine(): void {
    const nowMs = Date.now();
    const clock = getPyQuotexSniperClock(nowMs);

    settlePendingSignals(nowMs);

    // Only poll Render from the isolated #console sniper when #console is actively open (prevents hidden duplicate load on Render)
    const consoleActive = nowMs - lastConsoleActivityMs < 45_000;
    const scanIntervalMs = clock.isLockWindow || clock.isPublishWindow ? 3_000 : 8_000;
    if (
      consoleActive &&
      state.config.marketScanEnabled &&
      deps.isEnabled() &&
      deps.isConfigured() &&
      !scanInFlight &&
      nowMs - lastScanMs >= scanIntervalMs
    ) {
      void scanAllSelectedMarkets();
    }

    if (!state.config.marketScanEnabled) {
      if (!activeSignal) {
        lockedCandidateSymbol = null;
        phase = 'SCANNING';
        phaseMessage = 'Market Scan is OFF. Turn Market Scan ON to resume live multi-chart analysis.';
      }
      return;
    }

    if (state.sniperStatus !== 'ACTIVE') {
      phase = activeSignal ? (activeSignal.directOutcome === 'LOSS' && activeSignal.mtgEnabled ? 'MTG_RECOVERY' : 'ACTIVE_TRADE') : 'SCANNING';
      phaseMessage = 'Auto Sniper is paused. Click Start Sniper to resume 5s pre-entry signals.';
      return;
    }

    if (activeSignal) {
      if (activeSignal.directOutcome === 'LOSS' && activeSignal.mtgEnabled && activeSignal.mtgOutcome === 'PENDING') {
        phase = 'MTG_RECOVERY';
        phaseMessage = `MTG 1-Step Recovery active on ${activeSignal.marketName} (${activeSignal.action}).`;
        return;
      }
      if (nowMs < activeSignal.entryTime * 1000) {
        const secs = Math.max(0, Math.ceil(activeSignal.entryTime - nowMs / 1000));
        phase = 'PUBLISHED_PRE_ENTRY';
        phaseMessage = `ENTER ${activeSignal.action} on ${activeSignal.marketName} in ${secs}s!`;
        return;
      }
      phase = 'ACTIVE_TRADE';
      phaseMessage = `Active ${activeSignal.action} trade running on ${activeSignal.marketName} until candle close.`;
      return;
    }

    const cycleKey = String(clock.targetCandleTimeSec);
    const existingKeys = new Set(state.history.map((h) => h.cycleKey));
    const best = pickBestPyQuotexCandidate(
      lastAnalyses,
      state.config.minConfidenceScore,
      state.config.minPayoutPct
    );

    if (lastFeedError && lastAnalyses.length === 0) {
      lockedCandidateSymbol = null;
      phase = 'SCANNING';
      phaseMessage = `PyQuotex live feed disconnected (${lastFeedError})`;
      return;
    }

    if (clock.isLockWindow) {
      if (best) {
        lockedCandidateSymbol = best.card.symbol;
        lockedCycleKey = cycleKey;
        phase = 'CANDIDATE_LOCKED';
        phaseMessage = `Locked #1: ${best.card.name} (${best.card.bias} · ${Math.round(best.effectiveScore)}%) — publishing at 5s before entry (:55s).`;
      } else {
        lockedCandidateSymbol = null;
        phase = 'SCANNING';
        phaseMessage = `Scanning ${lastAnalyses.length} charts... waiting for >= ${state.config.minConfidenceScore}% valid setup.`;
      }
      return;
    }

    if (clock.isPublishWindow) {
      const gate = canPublishPyQuotexSignal(nowMs, clock.targetCandleTimeSec, existingKeys);
      if (gate.allowed) {
        const lockedOrBest =
          (lockedCycleKey === cycleKey && lockedCandidateSymbol
            ? lastAnalyses.find((a) => a.card.symbol === lockedCandidateSymbol && a.card.validForSignal)
            : null) ?? best;

        if (lockedOrBest && lockedOrBest.card.confidenceScore >= state.config.minConfidenceScore && lockedOrBest.card.payout >= state.config.minPayoutPct) {
          const signal = createPyQuotexSignalRecord(lockedOrBest, clock, nowMs, state.config.mtgEnabled);
          state.history.unshift(signal);
          state.history = state.history.slice(0, 200);
          activeSignal = signal;
          lockedCandidateSymbol = null;
          lockedCycleKey = null;
          savePersistedState(state);
          phase = 'PUBLISHED_PRE_ENTRY';
          const secs = Math.max(0, Math.ceil(signal.entryTime - nowMs / 1000));
          phaseMessage = `SIGNAL PUBLISHED (${secs}s before entry): ${signal.action} ${signal.marketName} (${signal.confidence}%)`;
          return;
        }
        phase = 'SKIPPED_CYCLE';
        phaseMessage = 'Cycle skipped: no valid high-conviction setup met thresholds at :55s.';
        return;
      }
    }

    if (clock.isPastPublishWindow && !existingKeys.has(cycleKey)) {
      phase = 'SKIPPED_CYCLE';
      phaseMessage = 'Cycle complete — preparing next minute multi-chart scan.';
      return;
    }

    phase = 'SCANNING';
    phaseMessage = lastAnalyses.length > 0
      ? `Live scanning ${lastAnalyses.length} charts — next 5s pre-entry check at :55s.`
      : 'Connecting to live PyQuotex charts for multi-market analysis...';
  }

  // Persistent 1-second server loop (completely isolated from main dashboard sniper)
  // Does NOT hammer shared Render PyQuotex service on boot unless a user actively opens #console
  const loopId = setInterval(tickSniperEngine, 1000);
  loopId.unref?.();

  function buildSnapshot() {
    const nowMs = Date.now();
    const clock = getPyQuotexSniperClock(nowMs);
    const todayKey = getDhakaDayKey(nowMs);
    const pool = state.config.scanMarketType === 'REAL' ? availableRealMarkets : availableOtcMarkets;

    return {
      ok: true,
      serverTimeUtcMs: nowMs,
      dhakaTimeFormatted: formatDhakaTime(nowMs, true),
      sniperStatus: state.sniperStatus,
      phase,
      phaseMessage,
      targetCandleTimeSec: clock.targetCandleTimeSec,
      publishSecondSec: clock.publishSecondSec,
      secondInMinute: clock.secondInMinute,
      secondsToEntry: Number(clock.secondsToEntry.toFixed(1)),
      secondsToPublish: Number(clock.secondsToPublish.toFixed(1)),
      isLockWindow: clock.isLockWindow,
      isPublishWindow: clock.isPublishWindow,
      config: state.config,
      lockedCandidateSymbol,
      activeSignal,
      analyses: lastAnalyses,
      history: state.history.slice(0, 60),
      performanceAllTime: computePerformanceSummary(state.history),
      performanceToday: computePerformanceSummary(state.history, todayKey),
      knowledge: buildKnowledgeSummary(
        state.history,
        state.marketMemories,
        state.strategyStats,
        state.notes
      ),
      availableOpenMarkets: pool.filter((m) => m.isOpen),
      realOpenCount: availableRealMarkets.filter((m) => m.isOpen).length,
      otcOpenCount: availableOtcMarkets.filter((m) => m.isOpen).length,
      lastScanAtMs: lastScanMs || null,
      scanning: scanInFlight,
      feedError: lastFeedError,
      orderExecutionEnabled: false,
    };
  }

  app.get('/api/pyquotex/sniper/state', (_req: Request, res: Response) => {
    lastConsoleActivityMs = Date.now();
    res.json(buildSnapshot());
  });

  app.post('/api/pyquotex/sniper/start', (req: Request, res: Response) => {
    if (!deps.isSameOrigin(req)) {
      res.status(403).json({ ok: false, error: 'Cross-origin request rejected.' });
      return;
    }
    lastConsoleActivityMs = Date.now();
    state.sniperStatus = 'ACTIVE';
    savePersistedState(state);
    if (state.config.marketScanEnabled) {
      void scanAllSelectedMarkets();
    }
    res.json(buildSnapshot());
  });

  app.post('/api/pyquotex/sniper/pause', (req: Request, res: Response) => {
    if (!deps.isSameOrigin(req)) {
      res.status(403).json({ ok: false, error: 'Cross-origin request rejected.' });
      return;
    }
    state.sniperStatus = 'PAUSED';
    savePersistedState(state);
    res.json(buildSnapshot());
  });

  app.post('/api/pyquotex/sniper/scan-now', async (req: Request, res: Response) => {
    if (!deps.isSameOrigin(req)) {
      res.status(403).json({ ok: false, error: 'Cross-origin request rejected.' });
      return;
    }
    await syncMarketsIfNeeded(true);
    await scanAllSelectedMarkets(true);
    res.json(buildSnapshot());
  });

  app.post('/api/pyquotex/sniper/config', async (req: Request, res: Response) => {
    if (!deps.isSameOrigin(req)) {
      res.status(403).json({ ok: false, error: 'Cross-origin request rejected.' });
      return;
    }
    const body = (req.body ?? {}) as Partial<PyQuotexSniperConfig>;
    let typeChanged = false;

    if (body.scanMarketType === 'REAL' || body.scanMarketType === 'OTC') {
      if (body.scanMarketType !== state.config.scanMarketType) {
        state.config.scanMarketType = body.scanMarketType;
        state.config.selectedSymbols = [];
        lastAnalyses = [];
        typeChanged = true;
      }
    }
    if (typeof body.minConfidenceScore === 'number' && Number.isFinite(body.minConfidenceScore)) {
      state.config.minConfidenceScore = Math.max(55, Math.min(95, Math.floor(body.minConfidenceScore)));
    }
    if (typeof body.minPayoutPct === 'number' && Number.isFinite(body.minPayoutPct)) {
      state.config.minPayoutPct = Math.max(50, Math.min(95, Math.floor(body.minPayoutPct)));
    }
    if (typeof body.mtgEnabled === 'boolean') {
      state.config.mtgEnabled = body.mtgEnabled;
    }
    if (typeof body.marketScanEnabled === 'boolean') {
      state.config.marketScanEnabled = body.marketScanEnabled;
      if (!state.config.marketScanEnabled) {
        scanGeneration += 1; // Cancel any in-flight scan loop immediately
        state.sniperStatus = 'PAUSED';
        lastAnalyses = [];
        lockedCandidateSymbol = null;
        lockedCycleKey = null;
        phase = 'SCANNING';
        phaseMessage = 'All analysis & Market Scan are OFF.';
      } else {
        state.sniperStatus = 'ACTIVE';
        phaseMessage = 'Market Scan turned ON — starting live multi-chart analysis...';
      }
    }
    if (Array.isArray(body.selectedSymbols)) {
      const valid = body.selectedSymbols
        .filter((s): s is string => typeof s === 'string')
        .filter((s) => validatePyQuotexSymbolAndCategory(s, state.config.scanMarketType).ok)
        .slice(0, 64);
      if (valid.length > 0) {
        state.config.selectedSymbols = [...new Set(valid)];
      }
    }

    if ((typeChanged || state.config.selectedSymbols.length === 0) && state.config.marketScanEnabled) {
      await syncMarketsIfNeeded(true);
      ensureDefaultSymbols();
    }
    savePersistedState(state);
    if (state.config.marketScanEnabled) {
      void scanAllSelectedMarkets();
    }
    res.json(buildSnapshot());
  });

  app.post('/api/pyquotex/sniper/clear-history', (req: Request, res: Response) => {
    if (!deps.isSameOrigin(req)) {
      res.status(403).json({ ok: false, error: 'Cross-origin request rejected.' });
      return;
    }
    state.history = [];
    state.marketMemories = {};
    state.strategyStats = createInitialStrategyStats();
    state.notes = { ...DEFAULT_NOTES };
    activeSignal = null;
    savePersistedState(state);
    res.json(buildSnapshot());
  });
}
