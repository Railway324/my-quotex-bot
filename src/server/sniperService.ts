import { runOtcBacktest, type MarketBacktestResult } from '../engine/backtester.ts';
import {
  applyVerifiedSignalToKnowledge,
  buildKnowledgeSummary,
  createEmptyMarketMemory,
} from '../engine/knowledgeEngine.ts';
import { mergeUnlockedOpenMarkets } from '../engine/otcFeedPool.ts';
import {
  isMarketLocked,
  prioritizeDailyUnlockCandidates,
  sortMarketsOpenFirst,
} from '../engine/qxCatalog.ts';
import {
  analyzeOtcMarket,
  rankMarketAnalyses,
  selectBestMinuteCandidate,
} from '../engine/strategies.ts';
import {
  canPublishSignalForCycle,
  computePerformanceSummary,
  formatDhakaTime,
  getCycleClock,
  getDhakaDayKey,
  settleSignalWithCandles,
} from '../engine/timingAndSettlement.ts';
import type {
  Candle,
  MarketAnalysisCard,
  MarketMemory,
  QxSymbolInfo,
  SignalPhase,
  SignalRecord,
  SniperConfig,
  SniperEngineStatus,
  SniperStateSnapshot,
  Timeframe,
} from '../engine/types.ts';
import { BIQUOTE_PRIORITY_FOREX_SYMBOLS } from '../engine/biquote.ts';
import { BiquoteClient } from './biquoteClient.ts';
import { GeminiOtcAnalyst } from './geminiAnalyst.ts';
import { OtcFeedClient } from './otcFeedClient.ts';
import {
  loadStore,
  saveStore,
  type PersistedQuotaState,
  type PersistedSniperStore,
} from './storage.ts';

interface LockedCandidate {
  cycleKey: string;
  targetCandleTimeSec: number;
  card: MarketAnalysisCard;
  approved: boolean;
  rationale: string;
  lockedAtMs: number;
}

export class SniperService {
  private store: PersistedSniperStore;
  private otcFeed = new OtcFeedClient();
  private biquote = new BiquoteClient();
  private gemini: GeminiOtcAnalyst;
  private otcMarkets: QxSymbolInfo[] = [];
  private availableMarkets: QxSymbolInfo[] = [];
  private analyses: MarketAnalysisCard[] = [];
  private lockedCandidate: LockedCandidate | null = null;
  private lockingCycleKey: string | null = null;
  private phase: SignalPhase = 'SCANNING';
  private phaseMessage = 'Ready to scan approved Quotex QX OTC markets.';
  private lastRadarRefreshMs = 0;
  private lastVerifyMs = 0;
  private lastSymbolRefreshMs = 0;
  private isRefreshingRadar = false;
  private isVerifying = false;
  private knownUnlockedSymbols = new Set<string>();
  private hasSyncedInitialUnlocked = false;
  private sessionWarmupMemories: Record<string, { memory: MarketMemory; computedAtMs: number }> = {};
  private subscribers = new Set<(snapshot: SniperStateSnapshot) => void>();
  private tickTimer: NodeJS.Timeout | null = null;
  private broadcastTimer: NodeJS.Timeout | null = null;

  constructor(geminiAnalyst?: GeminiOtcAnalyst) {
    this.gemini = geminiAnalyst ?? new GeminiOtcAnalyst();
    this.store = loadStore();
    this.otcFeed.restoreQuotaState(this.store.quotaState);
    this.knownUnlockedSymbols = new Set(this.otcFeed.getStatus().unlockedSymbols ?? []);
    this.otcFeed.setOnQuotaChange((quota) => {
      this.handleQuotaChange(quota);
    });
  }

  private syncUnlockedMarketsIntoSelection(includeAllUnlocked: boolean, specificNew: string[] = []): void {
    if (this.availableMarkets.length === 0) return;
    const status = this.otcFeed.getStatus();
    const unlocked = status.unlockedSymbols ?? [];
    const freeLimit = Boolean(status.freePlanLimitReached);
    const minPayout = this.store.config.minPayoutPct;
    const autoAdd = includeAllUnlocked ? unlocked : specificNew;

    const merged = mergeUnlockedOpenMarkets(
      this.store.selectedSymbols,
      this.availableMarkets,
      unlocked,
      freeLimit,
      minPayout,
      autoAdd
    );

    const changed =
      merged.length !== this.store.selectedSymbols.length ||
      merged.some((s, i) => s !== this.store.selectedSymbols[i]);
    if (changed) {
      this.store.selectedSymbols = merged;
      if (merged.length === 0 && this.store.sniperStatus === 'ACTIVE') {
        this.store.sniperStatus = 'IDLE';
        this.lockedCandidate = null;
        this.phase = 'SCANNING';
        this.phaseMessage = 'Select open OTC markets above.';
      } else if (merged.length > 0 && !merged.includes(this.store.focusedSymbol)) {
        this.store.focusedSymbol = merged[0];
      }
      this.persist();
    }
  }

  private startLoops(): void {
    if (!this.tickTimer) {
      // Internal 400ms timing loop for instant lock/publish/settle transitions
      this.tickTimer = setInterval(() => {
        void this.onTimingTick();
      }, 400);
    }
    if (!this.broadcastTimer) {
      // 500ms live state broadcast to connected browser terminals
      this.broadcastTimer = setInterval(() => {
        this.broadcast();
      }, 500);
    }
  }

  private rebuildAvailableMarkets(): QxSymbolInfo[] {
    const feedStatus = this.otcFeed.getStatus();
    const freeLimit = Boolean(feedStatus.freePlanLimitReached);
    const unlocked = feedStatus.unlockedSymbols ?? [];
    const minPayout = this.store.config.minPayoutPct;
    const biquoteMarkets = this.biquote.getSupportedMarkets();
    const merged = [...this.otcMarkets, ...biquoteMarkets];
    const sorted = sortMarketsOpenFirst(merged, freeLimit, unlocked, minPayout);
    this.availableMarkets = sorted;
    return sorted;
  }

  private seedPriorityForexSelection(): void {
    if (this.store.biquoteSeeded) return;
    const marketMap = new Map(this.availableMarkets.map((m) => [m.symbol, m]));
    const priorityAvailable = BIQUOTE_PRIORITY_FOREX_SYMBOLS.filter((sym) => marketMap.has(sym));
    if (priorityAvailable.length === 0) return;

    const existing = new Set(this.store.selectedSymbols);
    const next = [...this.store.selectedSymbols];
    for (const sym of priorityAvailable) {
      if (!existing.has(sym)) {
        next.push(sym);
        existing.add(sym);
      }
    }
    this.store.selectedSymbols = next;
    this.store.biquoteSeeded = true;
    if (!this.store.focusedSymbol || !marketMap.has(this.store.focusedSymbol)) {
      this.store.focusedSymbol = priorityAvailable[0];
    }
    this.persist();
  }

  public async init(): Promise<void> {
    // 500ms live state broadcast to connected browser terminals
    this.broadcastTimer = setInterval(() => {
      this.broadcast();
    }, 500);

    try {
      for (let attempt = 1; attempt <= 2; attempt++) {
        try {
          await Promise.allSettled([
            this.refreshSymbols(true),
            this.otcFeed.refreshHealth(),
            this.otcFeed.refreshOverview(),
            this.biquote.init(),
          ]);

          this.rebuildAvailableMarkets();

          const minPayout = this.store.config.minPayoutPct;
          const openCandidates = prioritizeDailyUnlockCandidates(this.otcMarkets, minPayout);
          if (openCandidates.length > 0) {
            await this.otcFeed.discoverUnlockedAcrossAccounts(openCandidates, true);
          }

          if (this.availableMarkets.length > 0) {
            this.syncUnlockedMarketsIntoSelection(true);
            this.seedPriorityForexSelection();
            this.hasSyncedInitialUnlocked = true;
            this.knownUnlockedSymbols = new Set(this.otcFeed.getStatus().unlockedSymbols ?? []);
          }

          await this.refreshRadar(true);
          if (this.availableMarkets.length > 0) {
            this.broadcast();
            return;
          }
        } catch (err) {
          if (attempt === 2) {
            const msg = err instanceof Error ? err.message : String(err);
            console.warn(`[SniperService] Initial sync delayed (${msg}); continuing background recovery.`);
          } else {
            await new Promise((r) => setTimeout(r, 1500));
          }
        }
      }
    } finally {
      this.startLoops();
    }
  }

  public destroy(): void {
    if (this.tickTimer) clearInterval(this.tickTimer);
    if (this.broadcastTimer) clearInterval(this.broadcastTimer);
    void this.biquote.destroy();
  }

  public subscribe(fn: (snapshot: SniperStateSnapshot) => void): () => void {
    this.subscribers.add(fn);
    return () => {
      this.subscribers.delete(fn);
    };
  }

  private broadcast(): void {
    if (this.subscribers.size === 0) return;
    const snap = this.getSnapshot();
    for (const fn of this.subscribers) {
      try {
        fn(snap);
      } catch {
        // ignore closed client stream
      }
    }
  }

  private persist(): void {
    saveStore(this.store);
  }

  private handleQuotaChange(quota: PersistedQuotaState): void {
    this.store.quotaState = quota;
    const minPayout = this.store.config.minPayoutPct;
    const status = this.otcFeed.getStatus();
    const effectiveLimit = Boolean(status.freePlanLimitReached);
    const unlockedList = status.unlockedSymbols ?? quota.unlockedSymbols;
    const unlockedSet = new Set(unlockedList);
    const newlyUnlocked = unlockedList.filter((sym) => !this.knownUnlockedSymbols.has(sym));
    this.knownUnlockedSymbols = new Set(unlockedList);

    if (this.otcMarkets.length > 0 || this.availableMarkets.length > 0) {
      const sorted = this.rebuildAvailableMarkets();

      this.syncUnlockedMarketsIntoSelection(false, newlyUnlocked);

      const marketMap = new Map(sorted.map((m) => [m.symbol, m]));
      const focusedInfo = marketMap.get(this.store.focusedSymbol);
      if (!focusedInfo || isMarketLocked(focusedInfo, effectiveLimit, unlockedSet, minPayout)) {
        const firstOpen =
          sorted.find((s) => !isMarketLocked(s, effectiveLimit, unlockedSet, minPayout)) ??
          sorted[0];
        if (firstOpen) {
          this.store.focusedSymbol = firstOpen.symbol;
        }
      }
    }

    this.persist();
    this.broadcast();
  }

  private async refreshSymbols(force = false): Promise<void> {
    const now = Date.now();
    if (!force && this.otcMarkets.length > 0 && now - this.lastSymbolRefreshMs < 20_000) {
      return;
    }

    let symbols: QxSymbolInfo[];
    try {
      symbols = await this.otcFeed.getApprovedQxSymbols(force);
      this.lastSymbolRefreshMs = Date.now();
    } catch (err) {
      if (this.otcMarkets.length === 0) {
        this.lastSymbolRefreshMs = 0;
      }
      throw err;
    }

    if (symbols.length > 0) {
      this.otcMarkets = symbols;
      const feedStatus = this.otcFeed.getStatus();
      const freeLimit = Boolean(feedStatus.freePlanLimitReached);
      const unlocked = feedStatus.unlockedSymbols ?? [];
      const unlockedSet = new Set(unlocked);
      const minPayout = this.store.config.minPayoutPct;
      const sorted = this.rebuildAvailableMarkets();

      if (!this.hasSyncedInitialUnlocked && unlocked.length > 0) {
        this.syncUnlockedMarketsIntoSelection(true);
        this.hasSyncedInitialUnlocked = true;
        this.knownUnlockedSymbols = new Set(unlocked);
      } else {
        this.syncUnlockedMarketsIntoSelection(false, []);
      }

      const marketMap = new Map(sorted.map((s) => [s.symbol, s]));
      const focusedInfo = marketMap.get(this.store.focusedSymbol);
      if (!focusedInfo || isMarketLocked(focusedInfo, freeLimit, unlockedSet, minPayout)) {
        const firstOpen =
          sorted.find((s) => !isMarketLocked(s, freeLimit, unlockedSet, minPayout)) ?? sorted[0];
        if (firstOpen) {
          this.store.focusedSymbol = firstOpen.symbol;
          this.persist();
        }
      }
    }
  }

  private async refreshRadar(force = false): Promise<void> {
    if (this.isRefreshingRadar) return;
    const now = Date.now();
    const secInMin = Math.floor(now / 1000) % 60;
    const inPreEntryScan = secInMin >= 42 && secInMin <= 57;
    const minInterval = inPreEntryScan ? 1200 : 3500;
    if (!force && now - this.lastRadarRefreshMs < minInterval) return;

    this.isRefreshingRadar = true;
    this.lastRadarRefreshMs = now;

    try {
      await Promise.allSettled([
        this.refreshSymbols(this.otcMarkets.length === 0),
        this.otcFeed.refreshHealth(),
        this.otcFeed.refreshOverview(),
        this.biquote.refreshCatalog(false),
      ]);
      this.rebuildAvailableMarkets();

      if (this.otcMarkets.length > 0 && this.otcFeed.hasPendingAccountDiscovery()) {
        const minPayout = this.store.config.minPayoutPct;
        const openCandidates = prioritizeDailyUnlockCandidates(this.otcMarkets, minPayout);
        if (openCandidates.length > 0) {
          await this.otcFeed.discoverUnlockedAcrossAccounts(openCandidates);
          this.syncUnlockedMarketsIntoSelection(true);
        }
      }
      const symbolMap = new Map(this.availableMarkets.map((m) => [m.symbol, m]));
      const targetSymbols = this.store.selectedSymbols.filter((s) => symbolMap.has(s));
      const ttlOverride = inPreEntryScan ? 1500 : undefined;

      const biquoteTargets = targetSymbols.filter(
        (s) => symbolMap.get(s)?.sourceProvider === 'biquote' || this.biquote.isBiquoteSymbol(s)
      );
      const otcTargets = targetSymbols.filter((s) => !biquoteTargets.includes(s));

      if (biquoteTargets.length > 0) {
        await this.biquote.syncSubscriptions(biquoteTargets);
      }

      // Analyze selected markets simultaneously (batched politely)
      const cards: MarketAnalysisCard[] = [];
      const batchSize = 6;
      for (let i = 0; i < targetSymbols.length; i += batchSize) {
        const chunk = targetSymbols.slice(i, i + batchSize);
        const results = await Promise.allSettled(
          chunk.map(async (sym) => {
            const info = symbolMap.get(sym)!;
            const isBiquote =
              info.sourceProvider === 'biquote' || this.biquote.isBiquoteSymbol(sym);

            if (isBiquote) {
              const mtf = await this.biquote.getMultiTimeframeCandles(sym, ttlOverride);
              const latestTick = this.biquote.getLatestTick(sym);
              const effectiveInfo: QxSymbolInfo = mtf.stale
                ? { ...info, live: false, payoutActive: false, stale: true }
                : info;
              const liveMem = this.store.marketMemories[sym];
              const effectiveMem =
                liveMem && liveMem.verifiedCycles >= 3
                  ? liveMem
                  : await this.getOrWarmupSessionMemory(effectiveInfo, mtf.stale);
              return analyzeOtcMarket({
                symbolInfo: effectiveInfo,
                candlesByTf: mtf.candlesByTf,
                delayedMinutes: mtf.delayedMinutes,
                minConfidenceScore: this.store.config.minConfidenceScore,
                minPayoutPct: this.store.config.minPayoutPct,
                strategyStats: this.store.strategyStats,
                marketMemory: effectiveMem,
                nowMs: Date.now(),
                subscriptionBlocked: false,
                subscriptionError: mtf.stale
                  ? mtf.error ?? 'Biquote quote stale/offline — waiting for live tick'
                  : null,
                overviewPrice: latestTick && !latestTick.isStale ? latestTick.mid : null,
                overviewChange1h: null,
                streamConnected: mtf.streamConnected,
              });
            }

            const mtf = await this.otcFeed.getMultiTimeframeCandles(
              sym,
              otcTargets.length || targetSymbols.length,
              ttlOverride
            );
            const ov = this.otcFeed.getOverviewEntry(sym);
            const liveMem = this.store.marketMemories[sym];
            const effectiveMem =
              liveMem && liveMem.verifiedCycles >= 3
                ? liveMem
                : await this.getOrWarmupSessionMemory(info, mtf.subscriptionBlocked);
            return analyzeOtcMarket({
              symbolInfo: info,
              candlesByTf: mtf.candlesByTf,
              delayedMinutes: mtf.delayedMinutes,
              minConfidenceScore: this.store.config.minConfidenceScore,
              minPayoutPct: this.store.config.minPayoutPct,
              strategyStats: this.store.strategyStats,
              marketMemory: effectiveMem,
              nowMs: Date.now(),
              subscriptionBlocked: mtf.subscriptionBlocked,
              subscriptionError: mtf.subscriptionError,
              overviewPrice: ov?.price ?? null,
              overviewChange1h: ov?.change1h ?? null,
              streamConnected: this.otcFeed.isStreamConnected(sym),
            });
          })
        );

        for (const r of results) {
          if (r.status === 'fulfilled') {
            cards.push(r.value);
          }
        }
      }

      this.otcFeed.syncStreams(otcTargets);

      if (cards.length > 0 || targetSymbols.length === 0) {
        this.analyses = targetSymbols.length === 0 ? [] : rankMarketAnalyses(cards);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.warn(`[SniperService] Radar refresh transient warning: ${msg}`);
    } finally {
      this.isRefreshingRadar = false;
    }
  }

  private async getOrWarmupSessionMemory(
    info: QxSymbolInfo,
    subscriptionBlocked: boolean
  ): Promise<MarketMemory | undefined> {
    if (subscriptionBlocked) return undefined;
    const now = Date.now();
    const cached = this.sessionWarmupMemories[info.symbol];
    if (cached && now - cached.computedAtMs < 10 * 60_000) {
      return cached.memory;
    }

    try {
      const isBiquote =
        info.sourceProvider === 'biquote' || this.biquote.isBiquoteSymbol(info.symbol);
      const hist = isBiquote
        ? await this.biquote.getCandles(info.symbol, '1m', 300, false)
        : await this.otcFeed.getCandles(info.symbol, '1m', 360, false);
      const completed: Candle[] = hist.candles.filter((c) => c.complete !== false);
      if (completed.length < 120) return cached?.memory;

      const bt = runOtcBacktest({
        symbolInfo: info,
        candles1m: completed,
        minConfidenceScore: this.store.config.minConfidenceScore,
        minPayoutPct: this.store.config.minPayoutPct,
        maxBars: 360,
        includeAllTrades: true,
      });

      const trades = (bt.allTrades ?? bt.recentTrades ?? []).filter(
        (t) => t.finalOutcome !== 'DRAW'
      );
      const windowTrades = trades.slice(-10);
      const mem = createEmptyMarketMemory(info.symbol, info.name);
      const dw = windowTrades.filter((t) => t.directOutcome === 'WIN').length;
      const mw = windowTrades.filter((t) => t.finalOutcome === 'MTG_WIN').length;
      const losses = windowTrades.filter((t) => t.finalOutcome === 'LOSS').length;
      const dl = windowTrades.filter((t) => t.directOutcome === 'LOSS').length;
      const verifiedCycles = windowTrades.length;
      const winRatePct = verifiedCycles > 0 ? ((dw + mw) / verifiedCycles) * 100 : 0;

      mem.observedCycles = trades.length;
      mem.verifiedCycles = verifiedCycles;
      mem.directWins = dw;
      mem.directLosses = dl;
      mem.mtgWins = mw;
      mem.mtgLosses = losses;
      mem.netPnlUnits = bt.netSimulatedPnl;
      mem.marketState =
        verifiedCycles >= 3
          ? winRatePct >= 75
            ? 'High-Clarity Trend/Structure'
            : winRatePct >= 55
            ? 'Moderate / Selective'
            : 'Choppy / Elevated Caution'
          : 'Observing Baseline';
      const lastWin = [...windowTrades]
        .reverse()
        .find((t) => t.finalOutcome === 'DIRECT_WIN' || t.finalOutcome === 'MTG_WIN');
      if (lastWin?.strategies?.length) {
        mem.bestHistoricalSetup = lastWin.strategies.slice(0, 3).join(' + ');
      }
      mem.lastUpdatedAt = now;

      this.sessionWarmupMemories[info.symbol] = { memory: mem, computedAtMs: now };
      return mem;
    } catch {
      return cached?.memory;
    }
  }

  private async verifyPendingSignals(nowMs: number, urgent = false): Promise<void> {
    if (this.isVerifying) return;
    if (!urgent && nowMs - this.lastVerifyMs < 4000) return;
    if (urgent && nowMs - this.lastVerifyMs < 1500) return;

    const activePending = this.store.history.filter((s) => s.finalOutcome === 'PENDING');
    const unverifiedOld = this.store.history.filter((s) => s.finalOutcome === 'UNVERIFIED');
    const pending = [...activePending, ...unverifiedOld];
    if (pending.length === 0) return;

    this.isVerifying = true;
    this.lastVerifyMs = nowMs;

    try {
      const feedStatus = this.otcFeed.getStatus();
      const nowSec = Math.floor(nowMs / 1000);
      // Always prioritize live PENDING settlements before old UNVERIFIED records
      const toCheck = pending.slice(0, 4);
      const completedToDiagnose: SignalRecord[] = [];
      let changed = false;

      for (const sig of toCheck) {
        try {
          const needsFreshDirect =
            (sig.directOutcome === 'PENDING' || sig.directOutcome === 'UNVERIFIED') &&
            nowSec >= sig.expiryTime + 2;
          const needsFreshMtg =
            sig.directOutcome === 'LOSS' &&
            sig.mtgEnabled &&
            (sig.mtgOutcome === 'PENDING' || sig.mtgOutcome === 'UNVERIFIED') &&
            nowSec >= (sig.mtgExpiryTime ?? sig.expiryTime + 60) + 2;
          const forceFresh = needsFreshDirect || needsFreshMtg;

          const isBiquote = this.biquote.isBiquoteSymbol(sig.symbol);
          const { candles } = isBiquote
            ? await this.biquote.getCandles(sig.symbol, '1m', 300, forceFresh)
            : await this.otcFeed.getCandles(sig.symbol, '1m', 240, forceFresh);
          const grace = !isBiquote && (sig.isDelayedReference || feedStatus.delayedMinutes > 0) ? 18 * 60 : 150;
          const settled = settleSignalWithCandles(sig, candles, nowMs, grace);

          if (
            settled.directOutcome !== sig.directOutcome ||
            settled.mtgOutcome !== sig.mtgOutcome ||
            settled.finalOutcome !== sig.finalOutcome
          ) {
            const idx = this.store.history.findIndex((h) => h.id === sig.id);
            if (idx >= 0) {
              this.store.history[idx] = settled;
              changed = true;
              if (
                settled.finalOutcome === 'DIRECT_WIN' ||
                settled.finalOutcome === 'MTG_WIN' ||
                settled.finalOutcome === 'LOSS'
              ) {
                completedToDiagnose.push(settled);
              }
            }
          }
        } catch {
          // ignore transient fetch error during settlement check
        }
      }

      if (changed) {
        // Persist & broadcast immediately so Win/Loss counts & history update right away
        this.persist();
        this.broadcast();
      }

      if (completedToDiagnose.length > 0) {
        void this.enrichCompletedSignalsWithKnowledge(completedToDiagnose);
      }
    } finally {
      this.isVerifying = false;
    }
  }

  private async enrichCompletedSignalsWithKnowledge(records: SignalRecord[]): Promise<void> {
    let updated = false;
    for (const settled of records) {
      try {
        const idx = this.store.history.findIndex((h) => h.id === settled.id);
        if (idx < 0) continue;
        const totalVerifiedBefore = this.store.history.filter(
          (h) =>
            h.id !== settled.id &&
            (h.finalOutcome === 'DIRECT_WIN' ||
              h.finalOutcome === 'MTG_WIN' ||
              h.finalOutcome === 'LOSS')
        ).length;

        const aiDiag = await this.gemini.diagnoseCompletedSignal(settled);
        this.store.history[idx] = {
          ...this.store.history[idx],
          failureDiagnosis: aiDiag.diagnosis,
          winningPatternNote: aiDiag.winningPattern,
        };

        const learning = applyVerifiedSignalToKnowledge(
          this.store.history[idx],
          this.store.marketMemories,
          this.store.strategyStats,
          totalVerifiedBefore,
          this.store.knowledgeNotes,
          aiDiag
        );
        this.store.marketMemories = learning.marketMemories;
        this.store.strategyStats = learning.strategyStats;
        this.store.knowledgeNotes = {
          latestProfitDiscovery: learning.latestProfitDiscovery,
          latestLossDiagnosis: learning.latestLossDiagnosis,
          latestAdaptiveAdjustment: learning.latestAdaptiveAdjustment,
        };
        updated = true;
      } catch {
        // ignore transient knowledge enrichment error
      }
    }
    if (updated) {
      this.persist();
      this.broadcast();
    }
  }

  private async onTimingTick(): Promise<void> {
    const nowMs = Date.now();
    const nowSec = nowMs / 1000;
    const clock = getCycleClock(nowMs);

    // Trigger radar scan whenever IDLE or ACTIVE (paused freezes new signal locks)
    if (this.store.sniperStatus !== 'PAUSED') {
      void this.refreshRadar(false);
    }

    const activePending = this.store.history.find((h) => h.finalOutcome === 'PENDING');
    const needsUrgentVerify = Boolean(
      activePending &&
        (((activePending.directOutcome === 'PENDING' || activePending.directOutcome === 'UNVERIFIED') &&
          nowSec >= activePending.expiryTime + 2) ||
          (activePending.directOutcome === 'LOSS' &&
            activePending.mtgEnabled &&
            nowSec >= (activePending.mtgExpiryTime ?? activePending.expiryTime + 60) + 2))
    );

    // Check pending / unverified signals continuously (urgently right after candle expiry)
    void this.verifyPendingSignals(nowMs, needsUrgentVerify);

    if (this.store.sniperStatus !== 'ACTIVE') {
      this.phase = 'SCANNING';
      this.phaseMessage =
        this.store.sniperStatus === 'PAUSED'
          ? 'Auto Signal paused.'
          : this.store.selectedSymbols.length === 0
          ? 'Select one or more OTC markets above.'
          : 'Ready — click Auto Signal Start to scan selected markets.';
      return;
    }

    if (this.store.selectedSymbols.length === 0) {
      this.store.sniperStatus = 'IDLE';
      this.phase = 'SCANNING';
      this.phaseMessage = 'Select one or more OTC markets above.';
      this.persist();
      return;
    }

    const cycleKey = String(clock.targetCandleTimeSec);
    const existingKeys = new Set(this.store.history.map((h) => h.cycleKey));

    // Wait for any active trade (including 1-Step MTG recovery candle) to settle before starting a new trade
    if (activePending) {
      if (nowSec < activePending.entryTime) {
        this.phase = 'PUBLISHED_PRE_ENTRY';
        this.phaseMessage = `Signal Ready: ${activePending.marketName} ${activePending.direction} — Entry in ${Math.ceil(
          activePending.entryTime - nowSec
        )}s`;
      } else if (nowSec < activePending.expiryTime) {
        this.phase = 'ACTIVE_TRADE';
        this.phaseMessage = `Active 1M Trade: ${activePending.marketName} ${activePending.direction} — ${Math.max(
          0,
          Math.ceil(activePending.expiryTime - nowSec)
        )}s left`;
      } else if (
        activePending.directOutcome === 'LOSS' &&
        activePending.mtgEnabled &&
        activePending.mtgOutcome === 'PENDING'
      ) {
        const mtgExp = activePending.mtgExpiryTime ?? activePending.expiryTime + 60;
        this.phase = 'ACTIVE_TRADE';
        this.phaseMessage = `1-Step MTG Active: ${activePending.marketName} ${activePending.direction} — ${Math.max(
          0,
          Math.ceil(mtgExp - nowSec)
        )}s left`;
      } else {
        this.phase = 'ACTIVE_TRADE';
        this.phaseMessage = `Settling 1M candle result for ${activePending.marketName}...`;
      }
      return;
    }

    // Clear stale lock from previous minute
    if (this.lockedCandidate && this.lockedCandidate.cycleKey !== cycleKey) {
      this.lockedCandidate = null;
    }

    // Step 4: Fast lock best valid candidate during :44..:55; once :48..:55 publish window opens,
    // automatically select the #1 trap-cleared Reversal or Continuation setup across the market pool
    if (
      clock.isLockWindow &&
      !existingKeys.has(cycleKey) &&
      this.lockedCandidate?.cycleKey !== cycleKey &&
      this.lockingCycleKey !== cycleKey
    ) {
      const allowBestTrapCleared = clock.isPublishWindow && this.analyses.length >= 2;
      const pick = selectBestMinuteCandidate(
        this.analyses,
        this.store.config.minConfidenceScore,
        allowBestTrapCleared
      );
      const top = pick.card;
      if (!top || top.bias === 'NEUTRAL') {
        const allQuotaLimited =
          this.analyses.length > 0 && this.analyses.every((a) => a.subscriptionBlocked);
        const unlockedNames = (this.otcFeed.getStatus().unlockedSymbols ?? [])
          .map((sym) => this.availableMarkets.find((m) => m.symbol === sym)?.name)
          .filter(Boolean)
          .join(', ');
        this.phase = clock.isPublishWindow ? 'SKIPPED_CYCLE' : 'SCANNING';
        this.phaseMessage = allQuotaLimited
          ? `OTCFeed Free plan (5/day) limit reached on selected pairs. Live today: ${unlockedNames || 'check unlocked markets'}.`
          : `All ${this.analyses.length} active QX pairs filtered by OTC trap/chop guards — awaiting clean candle.`;
        return;
      }

      this.lockingCycleKey = cycleKey;
      this.phase = 'CANDIDATE_LOCKED';
      this.phaseMessage = `Confirming #1 ${top.setupType ?? 'SETUP'} candidate ${top.name} (${top.bias}, ${top.confidenceScore}/100)...`;

      try {
        const aiVerdict = await this.gemini.evaluateCandidateLock(top);
        this.lockedCandidate = {
          cycleKey,
          targetCandleTimeSec: clock.targetCandleTimeSec,
          card: top,
          approved: aiVerdict.approved,
          rationale: aiVerdict.rationale,
          lockedAtMs: Date.now(),
        };
        if (!aiVerdict.approved) {
          this.phase = 'SKIPPED_CYCLE';
          this.phaseMessage = `Candidate ${top.name} held by AI filter: ${aiVerdict.rationale}`;
          return;
        }
        this.phase = 'CANDIDATE_LOCKED';
        this.phaseMessage = `Confirmed: ${top.name} (${top.bias}) — preparing immediate entry signal...`;
        this.broadcast();
      } finally {
        this.lockingCycleKey = null;
      }

      // If we are already inside :48..:57 publish window, do NOT delay another tick — fall through & publish immediately!
      if (!getCycleClock(Date.now()).isPublishWindow) {
        return;
      }
    }

    // Step 5: Publish immediately once confirmed inside :48..:57 pre-entry window
    const publishClock = getCycleClock(Date.now());
    if (publishClock.isPublishWindow && !existingKeys.has(cycleKey) && this.lockingCycleKey !== cycleKey) {
      const guard = canPublishSignalForCycle(Date.now(), publishClock.targetCandleTimeSec, existingKeys);
      if (!guard.allowed) return;

      let candidate = this.lockedCandidate;
      if (!candidate) {
        const pick = selectBestMinuteCandidate(
          this.analyses,
          this.store.config.minConfidenceScore,
          this.analyses.length >= 2
        );
        const top = pick.card;
        if (!top) {
          this.phase = 'SKIPPED_CYCLE';
          this.phaseMessage = 'All scanned QX markets blocked by OTC trap/fakeout filters — skipping risky candle.';
          return;
        }
        const topConds = top.strategies
          .filter((s) => s.direction === top.bias && s.confidence >= 60)
          .slice(0, 3)
          .flatMap((s) => s.conditions)
          .slice(0, 3);
        const patternName = top.indicators.candlePattern?.name ?? 'Price Action';
        const psych = top.indicators.candlePattern?.psychology ?? '';
        candidate = {
          cycleKey,
          targetCandleTimeSec: publishClock.targetCandleTimeSec,
          card: top,
          approved: true,
          rationale: `[${top.setupType ?? 'SETUP'} · ${patternName}] ${top.strategyConfirmation}${
            topConds.length > 0 ? ` — ${topConds.join('; ')}` : ''
          }${psych ? ` | Psychology: ${psych}` : ''} | Trap Filter: ${top.liquidityReaction} · ${top.marketRegime ?? 'CLEAN'} · AI: ${top.aiKnowledgeStatus} (1m ${top.trends.m1}, 5m ${top.trends.m5}, RSI ${top.indicators.rsi9.toFixed(1)}, ${top.supportResistanceCondition}).`,
          lockedAtMs: Date.now(),
        };
        this.lockedCandidate = candidate;
      }

      if (!candidate.approved || candidate.card.bias === 'NEUTRAL') {
        this.phase = 'SKIPPED_CYCLE';
        this.phaseMessage = 'Locked candidate did not pass final confirmation — skipping cycle.';
        return;
      }

      const card = candidate.card;
      const direction = card.bias === 'UP' ? 'UP' : 'DOWN';
      const feedStatus = this.otcFeed.getStatus();
      const expectedWinProfitUsd = Number((card.payout / 100).toFixed(2));
      const expectedPayoutReturnUsd = Number((1 + card.payout / 100).toFixed(2));

      const newSignal: SignalRecord = {
        id: `qx-${cycleKey}-${card.symbol}`,
        cycleKey,
        symbol: card.symbol,
        marketName: card.name,
        direction,
        action: direction === 'UP' ? 'BUY' : 'SELL',
        timeframe: '1 MINUTE',
        publishedAt: Date.now(),
        entryTime: publishClock.targetCandleTimeSec,
        expiryTime: publishClock.expiryTimeSec,
        entryPrice: card.price,
        exitPrice: null,
        confidence: card.confidenceScore,
        payout: card.payout,
        strategies: card.confirmingStrategies.length > 0 ? card.confirmingStrategies : [card.strategyConfirmation],
        setupType: card.setupType,
        candlePatternName: card.indicators.candlePattern?.name,
        candlePsychology: card.candlePsychology,
        candleStructure: `${card.indicators.candlePattern?.name ?? 'Bar'} · Body ${(card.indicators.anatomy.bodyRatio * 100).toFixed(0)}% · Buyer ${card.indicators.anatomy.buyerPowerPct}% / Seller ${card.indicators.anatomy.sellerPowerPct}%`,
        trendContext: `1m ${card.trends.m1} · 5m ${card.trends.m5} · 15m ${card.trends.m15}`,
        indicatorSummary: {
          ema6: Number(card.indicators.ema6.toFixed(5)),
          ema18: Number(card.indicators.ema18.toFixed(5)),
          rsi9: Number(card.indicators.rsi9.toFixed(2)),
          macdHistogram: Number(card.indicators.macdHistogram.toFixed(6)),
          atr14: Number(card.indicators.atr14.toFixed(5)),
          bbPosition:
            card.price >= card.indicators.bbUpper
              ? 'Upper Band'
              : card.price <= card.indicators.bbLower
              ? 'Lower Band'
              : card.price >= card.indicators.bbMiddle
              ? 'Upper Half'
              : 'Lower Half',
        },
        directOutcome: 'PENDING',
        mtgEnabled: this.store.config.mtgEnabled,
        mtgEntryTime: null,
        mtgExpiryTime: null,
        mtgEntryPrice: null,
        mtgExitPrice: null,
        mtgOutcome: this.store.config.mtgEnabled ? 'PENDING' : 'SKIPPED',
        finalOutcome: 'PENDING',
        simulatedPnlUnits: 0,
        stakeUsd: 1,
        expectedWinProfitUsd,
        expectedPayoutReturnUsd,
        actualReturnUsd: 0,
        aiRationale: candidate.rationale,
        failureDiagnosis: null,
        winningPatternNote: null,
        verifiedAt: null,
        isDelayedReference: feedStatus.delayedMinutes > 0,
      };

      this.store.history.unshift(newSignal);
      // Keep up to 300 persisted signals
      if (this.store.history.length > 300) {
        this.store.history = this.store.history.slice(0, 300);
      }
      this.store.focusedSymbol = card.symbol;
      this.phase = 'PUBLISHED_PRE_ENTRY';
      this.phaseMessage = `OTC SUPER SIGNAL PUBLISHED: ${card.name} ${direction} — Entry at ${formatDhakaTime(
        publishClock.targetCandleTimeSec * 1000
      )}`;
      this.persist();
      this.broadcast();
      return;
    }

    if (clock.isPastPublishWindow && !existingKeys.has(cycleKey)) {
      this.phase = 'SKIPPED_CYCLE';
      this.phaseMessage = `Window closed for ${formatDhakaTime(clock.targetCandleTimeSec * 1000)} candle — scanning next minute.`;
    } else {
      const top = this.analyses[0];
      const allQuotaLimited =
        this.analyses.length > 0 && this.analyses.every((a) => a.subscriptionBlocked);
      const unlockedNames = (this.otcFeed.getStatus().unlockedSymbols ?? [])
        .map((sym) => this.availableMarkets.find((m) => m.symbol === sym)?.name)
        .filter(Boolean)
        .join(', ');
      this.phase = 'SCANNING';
      this.phaseMessage = allQuotaLimited
        ? `Selected pairs hit Free Plan 5/day limit — switch to unlocked live pairs (${unlockedNames || 'highlighted green'}) for real-time 1M signals.`
        : top
        ? `Scanning ${this.analyses.length} QX OTC markets · Leader: ${top.name} (${top.bias} ${top.confidenceScore}/100)`
        : `Scanning ${this.store.selectedSymbols.length} QX OTC markets...`;
    }
  }

  public async setSelectedSymbols(symbols: string[]): Promise<SniperStateSnapshot> {
    const feedStatus = this.otcFeed.getStatus();
    const freeLimit = Boolean(feedStatus.freePlanLimitReached);
    const unlockedSet = new Set(feedStatus.unlockedSymbols ?? []);
    const minPayout = this.store.config.minPayoutPct;
    const marketMap = new Map(this.availableMarkets.map((m) => [m.symbol, m]));
    const filtered = Array.from(new Set(symbols)).filter((s) => {
      const m = marketMap.get(s);
      if (!m) return false;
      return !isMarketLocked(m, freeLimit, unlockedSet, minPayout);
    });
    this.store.selectedSymbols = filtered;
    const biquoteSelected = filtered.filter(
      (s) => marketMap.get(s)?.sourceProvider === 'biquote' || this.biquote.isBiquoteSymbol(s)
    );
    if (biquoteSelected.length > 0) {
      await this.biquote.syncSubscriptions(biquoteSelected);
    }
    if (filtered.length === 0) {
      this.store.sniperStatus = 'IDLE';
      this.lockedCandidate = null;
      this.phase = 'SCANNING';
      this.phaseMessage = 'Select one or more OTC markets above.';
    } else if (!filtered.includes(this.store.focusedSymbol)) {
      this.store.focusedSymbol = filtered[0];
    }
    this.persist();
    await this.refreshRadar(true);
    this.broadcast();
    return this.getSnapshot();
  }

  public setFocusedSymbol(symbol: string): SniperStateSnapshot {
    const info = this.availableMarkets.find((m) => m.symbol === symbol);
    const feedStatus = this.otcFeed.getStatus();
    const freeLimit = Boolean(feedStatus.freePlanLimitReached);
    const unlockedSet = new Set(feedStatus.unlockedSymbols ?? []);
    const minPayout = this.store.config.minPayoutPct;
    if (info && !isMarketLocked(info, freeLimit, unlockedSet, minPayout)) {
      this.store.focusedSymbol = symbol;
      if (info.sourceProvider === 'biquote' || this.biquote.isBiquoteSymbol(symbol)) {
        void this.biquote.syncSubscriptions([symbol]);
      }
      this.persist();
      this.broadcast();
    }
    return this.getSnapshot();
  }

  public setControl(action: 'START' | 'STOP' | 'PAUSE' | 'RESUME'): SniperStateSnapshot {
    const map: Record<typeof action, SniperEngineStatus> = {
      START: 'ACTIVE',
      STOP: 'IDLE',
      PAUSE: 'PAUSED',
      RESUME: 'ACTIVE',
    };
    this.store.sniperStatus = map[action];
    if (action === 'STOP') {
      this.lockedCandidate = null;
      this.phase = 'SCANNING';
      this.phaseMessage = 'Auto Sniper stopped.';
    } else if (action === 'START' || action === 'RESUME') {
      this.phase = 'SCANNING';
      this.phaseMessage = 'AUTO HIGH-ACCURACY SNIPER — ACTIVE';
      void this.refreshRadar(true);
    } else if (action === 'PAUSE') {
      this.phaseMessage = 'Auto Sniper paused.';
    }
    this.persist();
    this.broadcast();
    return this.getSnapshot();
  }

  public async updateConfig(partial: Partial<SniperConfig>): Promise<SniperStateSnapshot> {
    this.store.config = {
      minConfidenceScore:
        typeof partial.minConfidenceScore === 'number'
          ? Math.max(50, Math.min(95, Math.round(partial.minConfidenceScore)))
          : this.store.config.minConfidenceScore,
      minPayoutPct:
        typeof partial.minPayoutPct === 'number'
          ? Math.max(40, Math.min(95, Math.round(partial.minPayoutPct)))
          : this.store.config.minPayoutPct,
      mtgEnabled:
        typeof partial.mtgEnabled === 'boolean' ? partial.mtgEnabled : this.store.config.mtgEnabled,
    };
    this.handleQuotaChange(this.otcFeed.exportQuotaState());
    await this.refreshRadar(true);
    this.broadcast();
    return this.getSnapshot();
  }

  public async getChartCandles(symbol: string, tf: Timeframe) {
    this.rebuildAvailableMarkets();
    const info = this.availableMarkets.find((m) => m.symbol === symbol);
    const isBiquote =
      info?.sourceProvider === 'biquote' || this.biquote.isBiquoteSymbol(symbol);

    if (isBiquote) {
      if (info && (!info.live || info.stale)) {
        return {
          candles: [],
          tier: 'live' as const,
          delayedMinutes: 0,
          payout: info.payout,
          subscriptionBlocked: true,
          error: `${info.name} Biquote quote is stale/offline (${info.marketState ?? 'closed'}) — waiting for live tick.`,
        };
      }
      return this.biquote.getCandles(symbol, tf, 90, false);
    }

    const feedStatus = this.otcFeed.getStatus();
    const freeLimit = Boolean(feedStatus.freePlanLimitReached);
    const unlocked = feedStatus.unlockedSymbols ?? [];
    const unlockedSet = new Set(unlocked);
    const minPayout = this.store.config.minPayoutPct;

    if (info && isMarketLocked(info, freeLimit, unlockedSet, minPayout)) {
      return {
        candles: [],
        tier: 'free' as const,
        delayedMinutes: 0,
        payout: info.payout,
        subscriptionBlocked: true,
        error: `${info.name} is locked — charts are disabled for locked markets.`,
      };
    }

    // Strict chart rule: only signal-capable open markets show live charts (never bypass via 15m preview)
    const res = await this.otcFeed.getCandles(symbol, tf, 90, false, undefined, false, false);
    if (res.subscriptionBlocked) {
      return {
        candles: [],
        tier: 'free' as const,
        delayedMinutes: 0,
        payout: info?.payout ?? null,
        subscriptionBlocked: true,
        error: res.error ?? 'Market is locked — charts are disabled for locked markets.',
      };
    }
    return res;
  }

  public async runBacktest(symbol?: string, includeAllTrades = false): Promise<{
    results: MarketBacktestResult[];
    aggregate: {
      totalTrades: number;
      directWins: number;
      mtgWins: number;
      losses: number;
      draws: number;
      directWinRate: number;
      cycleWinRate: number;
      netSimulatedPnl: number;
    };
  }> {
    const symbolMap = new Map(this.availableMarkets.map((m) => [m.symbol, m]));
    const targets = symbol
      ? symbolMap.has(symbol)
        ? [symbol]
        : []
      : this.store.selectedSymbols.filter((s) => symbolMap.has(s));

    const results: MarketBacktestResult[] = [];
    const unlockedSet = new Set(this.otcFeed.getStatus().unlockedSymbols ?? []);
    for (const sym of targets) {
      const info = symbolMap.get(sym)!;
      try {
        const isBiquote =
          info.sourceProvider === 'biquote' || this.biquote.isBiquoteSymbol(sym);
        const previewOnly = !isBiquote && !unlockedSet.has(sym) && !this.store.selectedSymbols.includes(sym);
        const fetched = isBiquote
          ? await this.biquote.getCandles(sym, '1m', 1000, false)
          : await this.otcFeed.getCandles(
              sym,
              '1m',
              2000,
              false,
              undefined,
              true,
              previewOnly
            );
        if (fetched.subscriptionBlocked || fetched.candles.length === 0) {
          results.push({
            symbol: sym,
            marketName: info.name,
            payout: info.payout,
            barsTested: 0,
            totalTrades: 0,
            directWins: 0,
            directLosses: 0,
            mtgWins: 0,
            mtgLosses: 0,
            draws: 0,
            directWinRate: 0,
            cycleWinRate: 0,
            netSimulatedPnl: 0,
            recentTrades: [],
            subscriptionBlocked: fetched.subscriptionBlocked,
            error: fetched.error ?? 'No historical candles available',
          });
          continue;
        }
        results.push(
          runOtcBacktest({
            symbolInfo: info,
            candles1m: fetched.candles,
            minConfidenceScore: this.store.config.minConfidenceScore,
            minPayoutPct: this.store.config.minPayoutPct,
            maxBars: isBiquote ? 1000 : 2000,
            includeAllTrades,
          })
        );
      } catch (err) {
        results.push({
          symbol: sym,
          marketName: info.name,
          payout: info.payout,
          barsTested: 0,
          totalTrades: 0,
          directWins: 0,
          directLosses: 0,
          mtgWins: 0,
          mtgLosses: 0,
          draws: 0,
          directWinRate: 0,
          cycleWinRate: 0,
          netSimulatedPnl: 0,
          recentTrades: [],
          error: err instanceof Error ? err.message : 'Backtest failed',
        });
      }
    }

    const totalTrades = results.reduce((a, r) => a + r.totalTrades, 0);
    const directWins = results.reduce((a, r) => a + r.directWins, 0);
    const directLosses = results.reduce((a, r) => a + r.directLosses, 0);
    const mtgWins = results.reduce((a, r) => a + r.mtgWins, 0);
    const mtgLosses = results.reduce((a, r) => a + r.mtgLosses, 0);
    const draws = results.reduce((a, r) => a + r.draws, 0);
    const netSimulatedPnl = Number(results.reduce((a, r) => a + r.netSimulatedPnl, 0).toFixed(2));
    const decisive = directWins + mtgWins + mtgLosses;
    const directDecisive = directWins + directLosses;

    return {
      results,
      aggregate: {
        totalTrades,
        directWins,
        mtgWins,
        losses: mtgLosses,
        draws,
        directWinRate: directDecisive > 0 ? Number(((directWins / directDecisive) * 100).toFixed(1)) : 0,
        cycleWinRate: decisive > 0 ? Number((((directWins + mtgWins) / decisive) * 100).toFixed(1)) : 0,
        netSimulatedPnl,
      },
    };
  }

  public getBiquoteStatus() {
    return this.biquote.getStatus();
  }

  public getSnapshot(): SniperStateSnapshot {
    const nowMs = Date.now();
    const clock = getCycleClock(nowMs);
    const todayKey = getDhakaDayKey(nowMs);
    const otcStatus = this.otcFeed.getStatus();
    const geminiStatus = this.gemini.getStatus();
    const biquoteStatus = this.biquote.getStatus(nowMs);
    const freshMarkets = this.rebuildAvailableMarkets();

    const activeSignal =
      this.store.history.find((h) => h.finalOutcome === 'PENDING') ?? null;

    return {
      serverTimeUtcMs: nowMs,
      dhakaTimeFormatted: formatDhakaTime(nowMs, false),
      sniperStatus: this.store.sniperStatus,
      phase: this.phase,
      phaseMessage: this.phaseMessage,
      nextTargetCandleTime: clock.targetCandleTimeSec,
      nextSignalWindowStart: clock.signalWindowStartSec,
      nextSignalWindowEnd: clock.signalWindowEndSec,
      secondsToEntry: Number(clock.secondsToEntry.toFixed(1)),
      secondsToSignalWindow: Number(clock.secondsToSignalWindow.toFixed(1)),
      availableMarkets: freshMarkets,
      selectedSymbols: this.store.selectedSymbols,
      focusedSymbol: this.store.focusedSymbol,
      analyses: this.analyses,
      lockedCandidateSymbol: this.lockedCandidate?.approved ? this.lockedCandidate.card.symbol : null,
      activeSignal,
      history: this.store.history.slice(0, 60),
      performanceAllTime: computePerformanceSummary(this.store.history),
      performanceToday: computePerformanceSummary(this.store.history, todayKey),
      knowledge: buildKnowledgeSummary(
        this.store.history,
        this.store.marketMemories,
        this.store.strategyStats,
        this.store.knowledgeNotes
      ),
      marketMemories: this.store.marketMemories,
      strategyStats: this.store.strategyStats,
      config: this.store.config,
      feedStatus: {
        ...otcStatus,
        ...geminiStatus,
        biquoteConnected: biquoteStatus.biquoteConnected,
        biquoteStatus: biquoteStatus.biquoteStatus,
        biquoteSubscribedSymbols: biquoteStatus.biquoteSubscribedSymbols,
        biquoteLastTickAt: biquoteStatus.biquoteLastTickAt,
        biquoteTickCount: biquoteStatus.biquoteTickCount,
        biquoteSupportedCount: biquoteStatus.biquoteSupportedCount,
        biquoteError: biquoteStatus.biquoteError,
        lastSyncedAt: this.lastRadarRefreshMs || null,
      },
    };
  }
}
