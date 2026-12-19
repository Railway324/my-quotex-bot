import {
  collectConfiguredOtcFeedKeys,
  getCombinedUnlockedSymbols,
  isPoolGloballyLimited,
  pickAccountForSymbol,
  pruneInactiveAccountQuotas,
  shouldLockUnopenedMarkets,
  type AccountQuotaMap,
  type ConfiguredOtcFeedKey,
} from '../engine/otcFeedPool.ts';
import { aggregateCandlesFrom1m } from '../engine/indicators.ts';
import {
  filterApprovedQxSymbols,
  parseOpenedChartsNotice,
  type RawOtcFeedSymbol,
} from '../engine/qxCatalog.ts';
import type { MultiTimeframeCandles } from '../engine/strategies.ts';
import type { Candle, QxSymbolInfo, Timeframe } from '../engine/types.ts';
import { fetchWithRetry } from './fetchRetry.ts';
import { getUtcDayKey, type PersistedQuotaState } from './storage.ts';

const OTCFEED_BASE = 'https://otcfeed.com';

interface CachedEntry<T> {
  value: T;
  fetchedAt: number;
}

export interface CandlesFetchResult {
  candles: Candle[];
  tier: 'live' | 'free' | 'pro' | 'preview';
  delayedMinutes: number;
  payout: number | null;
  subscriptionBlocked?: boolean;
  error?: string;
}

export interface OverviewSymbolData {
  symbol: string;
  price: number;
  change1h: number | null;
  payout: number | null;
}

const TF_MINUTES: Record<Timeframe, number> = {
  '1m': 1,
  '5m': 5,
  '15m': 15,
  '30m': 30,
  '1h': 60,
  '4h': 240,
};

interface StreamHandle {
  symbol: string;
  abortController: AbortController;
  connectedAt: number;
  lastEventAt: number;
}

export class OtcFeedClient {
  private symbolsCache: CachedEntry<QxSymbolInfo[]> | null = null;
  private overviewCache: CachedEntry<Map<string, OverviewSymbolData>> | null = null;
  private candleCache = new Map<string, CachedEntry<CandlesFetchResult>>();
  private previewCandleCache = new Map<string, CachedEntry<CandlesFetchResult>>();
  private inflightSymbols: Promise<QxSymbolInfo[]> | null = null;
  private inflightCandles = new Map<string, Promise<CandlesFetchResult>>();
  private inflightPreviewCandles = new Map<string, Promise<CandlesFetchResult>>();
  private subscriptionErrors = new Map<string, { error: string; recordedAt: number }>();
  private unlockedTodaySymbols = new Set<string>();
  private accountQuotas: AccountQuotaMap = {};
  private freePlanLimitReached = false;
  private lockUnopenedMarkets = false;
  private quotaUtcDayKey = getUtcDayKey();
  private onQuotaChange?: (quota: PersistedQuotaState) => void;
  private activeStreams = new Map<string, StreamHandle>();
  private livePayoutOverrides = new Map<string, number>();

  private lastTier: 'live' | 'free' | 'pro' | 'preview' | 'offline' = 'offline';
  private lastDelayedMinutes = 0;
  private healthLagSeconds: number | null = null;
  private lastHealthCheckMs = 0;
  private lastRateLimitWarning: string | null = null;
  private rateLimitUntilMs = 0;
  private discoveryInProgress = false;
  private lastDiscoveryAttemptMs = 0;

  private getConfiguredKeys(): ConfiguredOtcFeedKey[] {
    return collectConfiguredOtcFeedKeys(process.env);
  }

  private getValidConfiguredKeys(): ConfiguredOtcFeedKey[] {
    return this.getConfiguredKeys().filter((k) => !this.accountQuotas[k.keyId]?.invalid);
  }

  private recomputePoolSummary(): void {
    const keys = this.getConfiguredKeys();
    const keyIds = keys.map((k) => k.keyId);
    if (keyIds.length > 0) {
      this.accountQuotas = pruneInactiveAccountQuotas(this.accountQuotas, keyIds);
    }
    const hasAccountEntries = Object.keys(this.accountQuotas).length > 0;
    const combined = getCombinedUnlockedSymbols(
      this.accountQuotas,
      keyIds,
      hasAccountEntries ? [] : Array.from(this.unlockedTodaySymbols)
    );
    this.unlockedTodaySymbols = new Set(combined);
    this.freePlanLimitReached =
      keys.length > 0 ? isPoolGloballyLimited(this.accountQuotas, keys) : false;
    this.lockUnopenedMarkets =
      keys.length > 0
        ? shouldLockUnopenedMarkets(this.accountQuotas, keys, this.discoveryInProgress)
        : false;
  }

  public setOnQuotaChange(cb: (quota: PersistedQuotaState) => void): void {
    this.onQuotaChange = cb;
  }

  public restoreQuotaState(state?: PersistedQuotaState): void {
    const today = getUtcDayKey();
    this.quotaUtcDayKey = today;
    const keys = this.getConfiguredKeys();
    const activeIds = keys.map((k) => k.keyId);
    if (state && state.utcDayKey === today) {
      this.accountQuotas = state.accountQuotas
        ? pruneInactiveAccountQuotas({ ...state.accountQuotas }, activeIds)
        : {};
      this.unlockedTodaySymbols = new Set(
        Array.isArray(state.unlockedSymbols) ? state.unlockedSymbols : []
      );
      if (
        keys.length > 0 &&
        Object.keys(this.accountQuotas).length === 0 &&
        (this.unlockedTodaySymbols.size > 0 || state.freePlanLimitReached)
      ) {
        this.accountQuotas[keys[0].keyId] = {
          freePlanLimitReached: Boolean(state.freePlanLimitReached),
          unlockedSymbols: Array.from(this.unlockedTodaySymbols),
          probedToday: Boolean(state.freePlanLimitReached),
        };
      }
      this.recomputePoolSummary();
    } else {
      this.freePlanLimitReached = false;
      this.unlockedTodaySymbols.clear();
      this.accountQuotas = {};
    }
  }

  public exportQuotaState(): PersistedQuotaState {
    this.ensureQuotaDayCurrent();
    this.recomputePoolSummary();
    return {
      utcDayKey: this.quotaUtcDayKey,
      freePlanLimitReached: this.freePlanLimitReached,
      unlockedSymbols: Array.from(this.unlockedTodaySymbols),
      accountQuotas: this.accountQuotas,
    };
  }

  private ensureQuotaDayCurrent(): void {
    const today = getUtcDayKey();
    if (today !== this.quotaUtcDayKey) {
      this.quotaUtcDayKey = today;
      this.freePlanLimitReached = false;
      this.unlockedTodaySymbols.clear();
      this.accountQuotas = {};
      this.subscriptionErrors.clear();
      this.emitQuotaChange();
    }
  }

  private emitQuotaChange(): void {
    this.recomputePoolSummary();
    this.onQuotaChange?.({
      utcDayKey: this.quotaUtcDayKey,
      freePlanLimitReached: this.freePlanLimitReached,
      unlockedSymbols: Array.from(this.unlockedTodaySymbols),
      accountQuotas: this.accountQuotas,
    });
  }

  private getAuthHeaders(apiKeyOverride?: string): Record<string, string> {
    const key =
      apiKeyOverride?.trim() ??
      this.getValidConfiguredKeys()[0]?.apiKey ??
      this.getConfiguredKeys()[0]?.apiKey;
    if (!key) return {};
    return { Authorization: `Bearer ${key}` };
  }

  public hasApiKey(): boolean {
    return this.getConfiguredKeys().length > 0;
  }

  public getAccountCount(): number {
    const valid = this.getValidConfiguredKeys();
    return valid.length > 0 ? valid.length : this.getConfiguredKeys().length;
  }

  public getOverviewEntry(symbol: string): OverviewSymbolData | null {
    return this.overviewCache?.value.get(symbol) ?? null;
  }

  public isStreamConnected(symbol: string): boolean {
    const handle = this.activeStreams.get(symbol);
    if (!handle) return false;
    return Date.now() - handle.lastEventAt < 15_000;
  }

  public getStatus() {
    this.ensureQuotaDayCurrent();
    this.recomputePoolSummary();
    const keys = this.getConfiguredKeys();
    const streamedSymbols = Array.from(this.activeStreams.entries())
      .filter(([, h]) => Date.now() - h.lastEventAt < 15_000)
      .map(([sym]) => sym);

    const subErrors = Array.from(this.subscriptionErrors.values()).map((v) => v.error);
    const subscriptionLimitNotice = subErrors.length > 0 ? subErrors[0] : null;

    const activeCount = this.getAccountCount();
    return {
      otcFeedConnected: this.lastTier !== 'offline',
      tier: this.lastTier,
      delayedMinutes: this.lastDelayedMinutes,
      healthLagSeconds: this.healthLagSeconds,
      streamActive: streamedSymbols.length > 0,
      streamedSymbols,
      streamError: this.lastRateLimitWarning,
      subscriptionLimitNotice,
      freePlanLimitReached: this.lockUnopenedMarkets,
      unlockedSymbols: Array.from(this.unlockedTodaySymbols),
      accountCount: activeCount,
      dailyChartCapacity: activeCount * 5,
    };
  }

  private recordAccountUnlock(keyId: string, symbol: string): void {
    this.ensureQuotaDayCurrent();
    const existing = this.accountQuotas[keyId] ?? {
      freePlanLimitReached: false,
      unlockedSymbols: [],
      probedToday: true,
    };
    const changed =
      !existing.unlockedSymbols.includes(symbol) || !existing.probedToday || Boolean(existing.invalid);
    if (!existing.unlockedSymbols.includes(symbol)) {
      existing.unlockedSymbols = [...existing.unlockedSymbols, symbol];
    }
    existing.probedToday = true;
    existing.invalid = false;
    this.accountQuotas[keyId] = existing;
    this.subscriptionErrors.delete(symbol);
    if (changed) {
      this.emitQuotaChange();
    }
  }

  private recordAccountPro(keyId: string): void {
    this.ensureQuotaDayCurrent();
    const existing = this.accountQuotas[keyId] ?? {
      freePlanLimitReached: false,
      unlockedSymbols: [],
      probedToday: true,
    };
    if (existing.isPro && !existing.invalid && !existing.freePlanLimitReached) return;
    this.accountQuotas[keyId] = {
      ...existing,
      freePlanLimitReached: false,
      probedToday: true,
      isPro: true,
      invalid: false,
    };
    this.emitQuotaChange();
  }

  private recordAccountInvalid(keyId: string): void {
    this.ensureQuotaDayCurrent();
    const existing = this.accountQuotas[keyId] ?? {
      freePlanLimitReached: false,
      unlockedSymbols: [],
      probedToday: true,
    };
    if (existing.invalid) return;
    this.accountQuotas[keyId] = {
      ...existing,
      unlockedSymbols: [],
      probedToday: true,
      invalid: true,
    };
    this.emitQuotaChange();
  }

  private recordAccountLimitNotice(keyId: string | null, symbol: string, errMsg: string): void {
    this.ensureQuotaDayCurrent();
    const parsed = parseOpenedChartsNotice(errMsg, this.symbolsCache?.value ?? []);
    if (keyId) {
      const prev = this.accountQuotas[keyId] ?? {
        freePlanLimitReached: false,
        unlockedSymbols: [],
        probedToday: true,
      };
      // OTCFeed's "Today you opened: ..." is the authoritative list of unlocked charts for this key;
      // replace stale entries if OTCFeed explicitly gave us the opened set.
      const authoritative = parsed.length > 0 ? parsed : prev.unlockedSymbols;
      this.accountQuotas[keyId] = {
        freePlanLimitReached: true,
        unlockedSymbols: authoritative,
        probedToday: true,
        invalid: false,
      };
      for (const oldSym of prev.unlockedSymbols) {
        if (!authoritative.includes(oldSym)) {
          this.candleCache.delete(`${oldSym}:1m`);
        }
      }
    } else {
      this.freePlanLimitReached = true;
      if (parsed.length > 0) {
        this.unlockedTodaySymbols = new Set(parsed);
      }
    }

    for (const sym of parsed) {
      this.unlockedTodaySymbols.add(sym);
      this.subscriptionErrors.delete(sym);
    }
    this.recomputePoolSummary();
    if (this.freePlanLimitReached && !this.unlockedTodaySymbols.has(symbol)) {
      this.subscriptionErrors.set(symbol, { error: errMsg, recordedAt: Date.now() });
    }
    this.emitQuotaChange();
  }

  public hasPendingAccountDiscovery(): boolean {
    this.ensureQuotaDayCurrent();
    const keys = this.getConfiguredKeys();
    return keys.some((k) => {
      const e = this.accountQuotas[k.keyId];
      if (!e) return true;
      if (e.invalid || e.isPro || e.freePlanLimitReached) return false;
      return true;
    });
  }

  /**
   * Thoroughly inspects every configured OTCFeed API key (that is not already confirmed Pro,
   * Invalid, or at its 5/day limit) so all unlocked charts across all accounts are discovered,
   * overlapping markets are deduplicated cleanly, and non-unlocked markets stay locked.
   */
  public async discoverUnlockedAcrossAccounts(
    candidateOpenSymbols: string[],
    forceCooldownBypass = false
  ): Promise<void> {
    this.ensureQuotaDayCurrent();
    const keys = this.getConfiguredKeys();
    if (keys.length === 0 || candidateOpenSymbols.length === 0) return;
    if (this.discoveryInProgress) return;
    const now = Date.now();
    if (now < this.rateLimitUntilMs) return;
    if (!forceCooldownBypass && now - this.lastDiscoveryAttemptMs < 15_000) return;

    this.discoveryInProgress = true;
    this.lastDiscoveryAttemptMs = now;
    this.recomputePoolSummary();

    try {
      for (const account of keys) {
        const entry = this.accountQuotas[account.keyId];
        if (entry?.invalid || entry?.isPro) continue;
        if (entry?.freePlanLimitReached && entry.unlockedSymbols.length > 0) continue;

        const triedForAccount = new Set<string>(entry?.unlockedSymbols ?? []);

        // Since OTCFeed Free allows 5 charts/day, at most 6 distinct probes guarantee hitting
        // either the authoritative `402 Today you opened: ...` list or confirming Pro/invalid status.
        for (let probeAttempt = 0; probeAttempt < 6; probeAttempt++) {
          const curEntry = this.accountQuotas[account.keyId];
          if (curEntry?.invalid || curEntry?.isPro || curEntry?.freePlanLimitReached) break;

          const combined = new Set(this.unlockedTodaySymbols);
          const probeSym =
            candidateOpenSymbols.find((s) => !combined.has(s) && !triedForAccount.has(s)) ??
            candidateOpenSymbols.find((s) => !triedForAccount.has(s));
          if (!probeSym) break;
          triedForAccount.add(probeSym);

          try {
            const res = await fetchWithRetry(
              `${OTCFEED_BASE}/v1/candles?symbol=${encodeURIComponent(probeSym)}&tf=1m&limit=60`,
              {
                headers: {
                  Accept: 'application/json',
                  ...this.getAuthHeaders(account.apiKey),
                },
              },
              { timeoutMs: 12_000, retries: 1, retryDelayMs: 600 }
            );
            if (res.status === 429) {
              this.rateLimitUntilMs = Date.now() + 18_000;
              break;
            }
            if (res.status === 401) {
              this.recordAccountInvalid(account.keyId);
              break;
            }
            const data = (await res.json()) as {
              ok?: boolean;
              error?: string;
              tier?: string;
              candles?: unknown[];
            };
            if (!data.ok || !Array.isArray(data.candles)) {
              const errMsg = data.error ?? `OTCFeed limit for ${probeSym}`;
              if (/invalid or revoked/i.test(errMsg)) {
                this.recordAccountInvalid(account.keyId);
                break;
              }
              if (
                res.status === 402 ||
                res.status === 403 ||
                /free plan|upgrade to pro|charts a day/i.test(errMsg)
              ) {
                this.recordAccountLimitNotice(account.keyId, probeSym, errMsg);
                break;
              }
            } else if (data.tier === 'pro' || data.tier === 'live') {
              this.recordAccountPro(account.keyId);
              break;
            } else if (data.tier !== 'preview') {
              this.recordAccountUnlock(account.keyId, probeSym);
            } else {
              break;
            }
          } catch {
            // transient network error; leave remaining probes for next cycle
            break;
          }
          await new Promise((r) => setTimeout(r, 220));
        }

        if (Date.now() < this.rateLimitUntilMs) break;
      }
    } finally {
      this.discoveryInProgress = false;
      this.emitQuotaChange();
    }
  }

  public async refreshHealth(): Promise<void> {
    const now = Date.now();
    if (now - this.lastHealthCheckMs < 15_000) return;
    this.lastHealthCheckMs = now;
    try {
      const res = await fetchWithRetry(
        `${OTCFEED_BASE}/v1/health`,
        {
          headers: { Accept: 'application/json' },
        },
        { timeoutMs: 8000, retries: 1, retryDelayMs: 500 }
      );
      if (!res.ok) return;
      const data = (await res.json()) as {
        ok?: boolean;
        lag_seconds?: number;
        brokers?: { quotex?: { lag_seconds?: number } };
      };
      if (data.ok) {
        this.healthLagSeconds =
          typeof data.brokers?.quotex?.lag_seconds === 'number'
            ? data.brokers.quotex.lag_seconds
            : typeof data.lag_seconds === 'number'
            ? data.lag_seconds
            : null;
      }
    } catch {
      // ignore transient health ping error
    }
  }

  public async refreshOverview(): Promise<void> {
    const now = Date.now();
    if (this.overviewCache && now - this.overviewCache.fetchedAt < 4000) return;
    try {
      const res = await fetchWithRetry(
        `${OTCFEED_BASE}/v1/overview`,
        {
          headers: {
            Accept: 'application/json',
            ...this.getAuthHeaders(),
          },
        },
        { timeoutMs: 10_000, retries: 1, retryDelayMs: 600 }
      );
      if (!res.ok) return;
      const data = (await res.json()) as {
        ok?: boolean;
        symbols?: Array<{
          symbol?: string;
          broker?: string;
          market?: string;
          price?: number;
          change_1h?: number;
          payout?: { value?: number } | number | null;
        }>;
      };
      if (!data.ok || !Array.isArray(data.symbols)) return;

      const map = new Map<string, OverviewSymbolData>();
      for (const s of data.symbols) {
        if (!s.symbol || s.broker !== 'quotex' || s.market !== 'otc') continue;
        const payoutVal =
          typeof s.payout === 'number'
            ? s.payout
            : typeof s.payout === 'object' && s.payout && typeof s.payout.value === 'number'
            ? s.payout.value
            : null;
        map.set(s.symbol, {
          symbol: s.symbol,
          price: Number(s.price ?? 0),
          change1h: typeof s.change_1h === 'number' ? s.change_1h : null,
          payout: payoutVal,
        });
      }
      this.overviewCache = { value: map, fetchedAt: now };
    } catch {
      // ignore transient overview error
    }
  }

  private sortByHighestPayout(list: QxSymbolInfo[]): QxSymbolInfo[] {
    return list
      .map((s) => {
        const ovPayout = this.overviewCache?.value.get(s.symbol)?.payout;
        const override = this.livePayoutOverrides.get(s.symbol);
        return {
          ...s,
          payout: override ?? ovPayout ?? s.payout,
        };
      })
      .sort((a, b) => {
        if (a.live !== b.live) return a.live ? -1 : 1;
        if (b.payout !== a.payout) return b.payout - a.payout;
        return a.name.localeCompare(b.name);
      });
  }

  public async getApprovedQxSymbols(forceRefresh = false): Promise<QxSymbolInfo[]> {
    const now = Date.now();
    if (!forceRefresh && this.symbolsCache && now - this.symbolsCache.fetchedAt < 20_000) {
      return this.sortByHighestPayout(this.symbolsCache.value);
    }

    if (this.inflightSymbols) {
      return this.inflightSymbols;
    }

    const promise = (async () => {
      try {
        const validKeys = this.getValidConfiguredKeys();
        const keyToUse = validKeys[0] ?? this.getConfiguredKeys()[0];
        let res = await fetchWithRetry(
          `${OTCFEED_BASE}/v1/symbols`,
          {
            headers: {
              Accept: 'application/json',
              ...this.getAuthHeaders(keyToUse?.apiKey),
            },
          },
          { timeoutMs: 15_000, retries: 2, retryDelayMs: 900 }
        );

        if (res.status === 401 && keyToUse) {
          this.recordAccountInvalid(keyToUse.keyId);
          const fallbackKey = this.getValidConfiguredKeys()[0];
          if (fallbackKey) {
            res = await fetchWithRetry(
              `${OTCFEED_BASE}/v1/symbols`,
              {
                headers: {
                  Accept: 'application/json',
                  ...this.getAuthHeaders(fallbackKey.apiKey),
                },
              },
              { timeoutMs: 15_000, retries: 1, retryDelayMs: 700 }
            );
          }
        }

        if (res.status === 429) {
          this.rateLimitUntilMs = Date.now() + 15_000;
          this.lastRateLimitWarning = 'OTCFeed rate limit reached temporarily; serving cached data.';
          if (this.symbolsCache) return this.sortByHighestPayout(this.symbolsCache.value);
          throw new Error(this.lastRateLimitWarning);
        }

        if (!res.ok) {
          throw new Error(`OTCFeed /v1/symbols HTTP ${res.status}`);
        }

        const data = (await res.json()) as { ok?: boolean; symbols?: RawOtcFeedSymbol[] };
        if (!data.ok || !Array.isArray(data.symbols)) {
          throw new Error('Unexpected OTCFeed /v1/symbols payload');
        }

        this.lastRateLimitWarning = null;
        const filtered = this.sortByHighestPayout(filterApprovedQxSymbols(data.symbols));
        this.symbolsCache = { value: filtered, fetchedAt: Date.now() };
        if (this.lastTier === 'offline') {
          this.lastTier = this.hasApiKey() ? 'free' : 'preview';
        }
        return filtered;
      } catch (err) {
        if (this.symbolsCache) {
          return this.sortByHighestPayout(this.symbolsCache.value);
        }
        this.lastTier = 'offline';
        throw err;
      } finally {
        this.inflightSymbols = null;
      }
    })();

    this.inflightSymbols = promise;
    return promise;
  }

  /**
   * Maintains live 1-second SSE /v1/stream connections for unlocked selected symbols
   * (auto-reconnecting before OTCFeed's 10-minute connection timeout).
   */
  public syncStreams(desiredSymbols: string[]): void {
    if (!this.hasApiKey()) return;

    const desiredSet = new Set(desiredSymbols);

    // Close streams no longer selected
    for (const [sym, handle] of this.activeStreams.entries()) {
      if (!desiredSet.has(sym)) {
        handle.abortController.abort();
        this.activeStreams.delete(sym);
      }
    }

    // Open streams only for unlocked symbols that have already succeeded on /v1/candles (never waste quota!)
    const now = Date.now();
    for (const sym of desiredSymbols) {
      if (this.subscriptionErrors.has(sym)) continue;
      if (this.freePlanLimitReached && !this.unlockedTodaySymbols.has(sym)) continue;
      if (!this.candleCache.has(`${sym}:1m`)) continue;

      const existing = this.activeStreams.get(sym);
      // Reconnect before 10m limit (at 9 minutes) or if stale > 25s
      if (existing) {
        const age = now - existing.connectedAt;
        const stale = now - existing.lastEventAt > 25_000;
        if (age < 9 * 60_000 && !stale) continue;
        existing.abortController.abort();
        this.activeStreams.delete(sym);
      }

      void this.startStreamForSymbol(sym);
    }
  }

  private async startStreamForSymbol(symbol: string): Promise<void> {
    const abortController = new AbortController();
    const handle: StreamHandle = {
      symbol,
      abortController,
      connectedAt: Date.now(),
      lastEventAt: Date.now(),
    };
    this.activeStreams.set(symbol, handle);

    try {
      const activeKeys = this.getConfiguredKeys();
      const account = pickAccountForSymbol(this.accountQuotas, activeKeys, symbol);
      const res = await fetch(
        `${OTCFEED_BASE}/v1/stream?symbol=${encodeURIComponent(symbol)}`,
        {
          headers: {
            Accept: 'text/event-stream',
            ...this.getAuthHeaders(account?.apiKey),
          },
          signal: abortController.signal,
        }
      );

      if (!res.ok || !res.body) {
        if (res.status === 401 && account) {
          this.recordAccountInvalid(account.keyId);
        }
        this.activeStreams.delete(symbol);
        return;
      }

      const contentType = res.headers.get('content-type') ?? '';
      if (contentType.includes('application/json')) {
        const jsonErr = (await res.json()) as { ok?: boolean; error?: string };
        if (jsonErr.error) {
          if (/invalid or revoked/i.test(jsonErr.error) && account) {
            this.recordAccountInvalid(account.keyId);
          } else if (/free plan|upgrade to pro|charts a day/i.test(jsonErr.error)) {
            this.recordAccountLimitNotice(account?.keyId ?? null, symbol, jsonErr.error);
          } else {
            this.subscriptionErrors.set(symbol, { error: jsonErr.error, recordedAt: Date.now() });
          }
        }
        this.activeStreams.delete(symbol);
        return;
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      while (!abortController.signal.aborted) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        let newlineIdx: number;
        while ((newlineIdx = buffer.indexOf('\n')) !== -1) {
          const line = buffer.slice(0, newlineIdx).trim();
          buffer = buffer.slice(newlineIdx + 1);
          if (!line.startsWith('data:')) continue;
          const rawJson = line.slice(5).trim();
          if (!rawJson) continue;
          try {
            const ev = JSON.parse(rawJson) as {
              ok?: boolean;
              error?: string;
              time?: number;
              open?: number;
              high?: number;
              low?: number;
              close?: number;
              payout?: number;
            };
            if (ev.ok === false && ev.error) {
              if (/free plan|upgrade to pro|charts a day/i.test(ev.error)) {
                this.recordAccountLimitNotice(account?.keyId ?? null, symbol, ev.error);
              } else {
                this.subscriptionErrors.set(symbol, { error: ev.error, recordedAt: Date.now() });
              }
              abortController.abort();
              break;
            }
            if (typeof ev.time === 'number' && typeof ev.close === 'number') {
              handle.lastEventAt = Date.now();
              if (typeof ev.payout === 'number') {
                this.livePayoutOverrides.set(symbol, ev.payout);
              }
              this.mergeStreamTick(symbol, {
                time: Number(ev.time),
                open: Number(ev.open),
                high: Number(ev.high),
                low: Number(ev.low),
                close: Number(ev.close),
                complete: false,
              });
            }
          } catch {
            // ignore partial JSON line
          }
        }
      }
    } catch {
      // ignore abort or transient stream drop; syncStreams will reconnect
    } finally {
      if (this.activeStreams.get(symbol) === handle) {
        this.activeStreams.delete(symbol);
      }
    }
  }

  private mergeStreamTick(symbol: string, tick: Candle): void {
    const baseKey = `${symbol}:1m`;
    const entry = this.candleCache.get(baseKey);
    if (!entry) return;

    const list = entry.value.candles;
    if (list.length === 0) {
      list.push(tick);
      return;
    }

    const last = list[list.length - 1];
    if (last.time === tick.time) {
      list[list.length - 1] = tick;
    } else if (tick.time > last.time) {
      // Previous forming minute is now closed
      last.complete = true;
      list.push(tick);
      if (list.length > 1500) list.shift();
    }
    entry.fetchedAt = Date.now();
  }

  private async fetchPreviewCandles(
    symbol: string,
    limit = 1440
  ): Promise<CandlesFetchResult> {
    const now = Date.now();
    const key = `${symbol}:preview:1m`;
    const cached = this.previewCandleCache.get(key);
    if (cached && now - cached.fetchedAt < 15_000) {
      return {
        ...cached.value,
        candles: cached.value.candles.slice(-limit),
      };
    }

    const inflight = this.inflightPreviewCandles.get(key);
    if (inflight) {
      const res = await inflight;
      return { ...res, candles: res.candles.slice(-limit) };
    }

    const promise = (async () => {
      try {
        const fetchLimit = Math.max(limit, 1440);
        const url = `${OTCFEED_BASE}/v1/candles?symbol=${encodeURIComponent(symbol)}&tf=1m&limit=${fetchLimit}`;
        const res = await fetchWithRetry(
          url,
          {
            headers: { Accept: 'application/json' },
          },
          { timeoutMs: 15_000, retries: 1, retryDelayMs: 700 }
        );
        if (!res.ok) {
          throw new Error(`OTCFeed preview /v1/candles HTTP ${res.status} for ${symbol}`);
        }
        const data = (await res.json()) as {
          ok?: boolean;
          error?: string;
          delayed_minutes?: number;
          candles?: Array<{
            time: number;
            open: number;
            high: number;
            low: number;
            close: number;
            complete?: boolean;
          }>;
        };
        if (!data.ok || !Array.isArray(data.candles)) {
          throw new Error(data.error ?? `OTCFeed preview unavailable for ${symbol}`);
        }

        const candles: Candle[] = data.candles.map((c) => ({
          time: Number(c.time),
          open: Number(c.open),
          high: Number(c.high),
          low: Number(c.low),
          close: Number(c.close),
          complete: c.complete !== false,
        }));

        const ovPayout = this.overviewCache?.value.get(symbol)?.payout ?? null;
        const result: CandlesFetchResult = {
          candles,
          tier: 'preview',
          delayedMinutes: typeof data.delayed_minutes === 'number' ? data.delayed_minutes : 15,
          payout: ovPayout,
        };
        this.previewCandleCache.set(key, { value: result, fetchedAt: Date.now() });
        return result;
      } catch (err) {
        if (cached) return cached.value;
        throw err;
      } finally {
        this.inflightPreviewCandles.delete(key);
      }
    })();

    this.inflightPreviewCandles.set(key, promise);
    const finalRes = await promise;
    return {
      ...finalRes,
      candles: finalRes.candles.slice(-limit),
    };
  }

  public async getCandles(
    symbol: string,
    tf: Timeframe = '1m',
    limit = 1440,
    forceRefresh = false,
    ttlOverrideMs?: number,
    allowPreviewFallback = false,
    previewOnly = false
  ): Promise<CandlesFetchResult> {
    this.ensureQuotaDayCurrent();
    const now = Date.now();

    if (previewOnly) {
      const preview1m = await this.fetchPreviewCandles(symbol, tf === '1m' ? limit : 1440);
      if (tf === '1m') return preview1m;
      return {
        ...preview1m,
        candles: aggregateCandlesFrom1m(preview1m.candles, TF_MINUTES[tf]).slice(-limit),
      };
    }

    // If OTCFeed already told us this symbol hit the plan limit, avoid hammering auth endpoints;
    // for charts and historical backtesting, transparently load OTCFeed evaluation preview candles.
    const knownSubErr = this.subscriptionErrors.get(symbol);
    const blockedByPlanCap =
      (knownSubErr && now - knownSubErr.recordedAt < 120_000) ||
      (this.freePlanLimitReached && !this.unlockedTodaySymbols.has(symbol));

    if (blockedByPlanCap) {
      if (allowPreviewFallback) {
        const preview1m = await this.fetchPreviewCandles(symbol, tf === '1m' ? limit : 1440);
        if (tf === '1m') return preview1m;
        return {
          ...preview1m,
          candles: aggregateCandlesFrom1m(preview1m.candles, TF_MINUTES[tf]).slice(-limit),
        };
      }
      return {
        candles: [],
        tier: this.lastTier === 'offline' ? 'free' : this.lastTier,
        delayedMinutes: 0,
        payout: null,
        subscriptionBlocked: true,
        error:
          knownSubErr?.error ??
          'OTCFeed Free plan (5 charts/day) limit reached for this pair.',
      };
    }

    const baseKey = `${symbol}:1m`;
    const cached1m = this.candleCache.get(baseKey);
    const streamActiveForSym = this.isStreamConnected(symbol);
    // When SSE /v1/stream is actively feeding 1s ticks, REST refresh only needs 30s safety sync!
    const baseTtl = streamActiveForSym
      ? 30_000
      : this.hasApiKey()
      ? Math.max(ttlOverrideMs ?? 8_000, 1_500)
      : Math.max(ttlOverrideMs ?? 12_000, 2_500);

    if (tf !== '1m') {
      const baseRes =
        cached1m && now - cached1m.fetchedAt < baseTtl
          ? cached1m.value
          : await this.getCandles(symbol, '1m', 1440, false, baseTtl, allowPreviewFallback, previewOnly);
      if (baseRes.subscriptionBlocked) return baseRes;
      const aggregated = aggregateCandlesFrom1m(baseRes.candles, TF_MINUTES[tf]);
      return {
        ...baseRes,
        candles: aggregated.slice(-limit),
      };
    }

    if (!forceRefresh && cached1m && now - cached1m.fetchedAt < baseTtl) {
      return {
        ...cached1m.value,
        candles: cached1m.value.candles.slice(-limit),
      };
    }

    if (now < this.rateLimitUntilMs && cached1m) {
      return {
        ...cached1m.value,
        candles: cached1m.value.candles.slice(-limit),
      };
    }

    const inflight = this.inflightCandles.get(baseKey);
    if (inflight) {
      const res = await inflight;
      if (res.subscriptionBlocked && allowPreviewFallback) {
        return this.fetchPreviewCandles(symbol, limit);
      }
      return res.subscriptionBlocked
        ? res
        : { ...res, candles: res.candles.slice(-limit) };
    }

    const promise = (async () => {
      try {
        const fetchLimit = Math.max(limit, 1440);
        const url = `${OTCFEED_BASE}/v1/candles?symbol=${encodeURIComponent(symbol)}&tf=1m&limit=${fetchLimit}`;
        const activeKeys = this.getConfiguredKeys();
        const triedKeys = new Set<string>();
        const maxAttempts = Math.max(1, activeKeys.length);

        for (let attempt = 0; attempt < maxAttempts; attempt++) {
          const account =
            activeKeys.length > 0
              ? pickAccountForSymbol(this.accountQuotas, activeKeys, symbol, triedKeys)
              : null;

          if (activeKeys.length > 0 && !account) {
            return {
              candles: [],
              tier: 'free' as const,
              delayedMinutes: 0,
              payout: null,
              subscriptionBlocked: true,
              error: `All ${activeKeys.length} OTCFeed accounts reached their 5 charts/day Free plan cap for un-unlocked pairs.`,
            };
          }

          if (account) triedKeys.add(account.keyId);

          const res = await fetchWithRetry(
            url,
            {
              headers: {
                Accept: 'application/json',
                ...this.getAuthHeaders(account?.apiKey),
              },
            },
            { timeoutMs: 15_000, retries: 1, retryDelayMs: 700 }
          );

          if (res.status === 429) {
            this.rateLimitUntilMs = Date.now() + 18_000;
            this.lastRateLimitWarning = 'OTCFeed rate limit reached; serving cached OHLC.';
            if (cached1m) return cached1m.value;
            throw new Error(this.lastRateLimitWarning);
          }

          if (res.status === 401 && account) {
            this.recordAccountInvalid(account.keyId);
            const hasNextValid =
              pickAccountForSymbol(this.accountQuotas, activeKeys, symbol, triedKeys) !== null;
            if (hasNextValid) continue;
          }

          const data = (await res.json()) as {
            ok?: boolean;
            error?: string;
            tier?: string;
            delayed_minutes?: number;
            payout?: { value?: number } | number | null;
            candles?: Array<{
              time: number;
              open: number;
              high: number;
              low: number;
              close: number;
              complete?: boolean;
            }>;
          };

          if (!data.ok || !Array.isArray(data.candles)) {
            const errMsg = data.error ?? `OTCFeed /v1/candles error for ${symbol}`;
            if (/invalid or revoked/i.test(errMsg) && account) {
              this.recordAccountInvalid(account.keyId);
              const hasNextValid =
                pickAccountForSymbol(this.accountQuotas, activeKeys, symbol, triedKeys) !== null;
              if (hasNextValid) continue;
            }
            const isPlanLimit =
              res.status === 402 ||
              res.status === 403 ||
              /free plan|upgrade to pro|charts a day/i.test(errMsg);
            if (isPlanLimit) {
              this.recordAccountLimitNotice(account?.keyId ?? null, symbol, errMsg);
              // Automatically try next configured OTCFeed account if one still has quota
              const hasNext =
                activeKeys.length > 0 &&
                pickAccountForSymbol(this.accountQuotas, activeKeys, symbol, triedKeys) !== null;
              if (hasNext) continue;

              return {
                candles: [],
                tier: 'free' as const,
                delayedMinutes: 0,
                payout: null,
                subscriptionBlocked: true,
                error: errMsg,
              };
            }
            throw new Error(errMsg);
          }

          this.subscriptionErrors.delete(symbol);
          const tier: 'live' | 'free' | 'pro' | 'preview' =
            data.tier === 'preview'
              ? 'preview'
              : data.tier === 'free'
              ? 'free'
              : data.tier === 'pro'
              ? 'pro'
              : 'live';
          if ((tier === 'pro' || tier === 'live') && account) {
            this.recordAccountPro(account.keyId);
          } else if (tier !== 'preview' && account) {
            this.recordAccountUnlock(account.keyId, symbol);
          } else if (tier !== 'preview') {
            const isNewUnlock = !this.unlockedTodaySymbols.has(symbol);
            this.unlockedTodaySymbols.add(symbol);
            if (isNewUnlock) {
              this.emitQuotaChange();
            }
          }
          const delayedMinutes = typeof data.delayed_minutes === 'number' ? data.delayed_minutes : 0;
          this.lastTier = tier;
          this.lastDelayedMinutes = delayedMinutes;
          this.lastRateLimitWarning = null;

          const candles: Candle[] = data.candles.map((c) => ({
            time: Number(c.time),
            open: Number(c.open),
            high: Number(c.high),
            low: Number(c.low),
            close: Number(c.close),
            complete: c.complete !== false,
          }));

          const payoutVal =
            typeof data.payout === 'number'
              ? data.payout
              : typeof data.payout === 'object' && data.payout && typeof data.payout.value === 'number'
              ? data.payout.value
              : null;
          if (payoutVal !== null) {
            this.livePayoutOverrides.set(symbol, payoutVal);
          }

          const result: CandlesFetchResult = {
            candles,
            tier,
            delayedMinutes,
            payout: payoutVal,
          };

          this.candleCache.set(baseKey, { value: result, fetchedAt: Date.now() });
          return result;
        }

        return {
          candles: [],
          tier: 'free' as const,
          delayedMinutes: 0,
          payout: null,
          subscriptionBlocked: true,
          error: 'No OTCFeed account quota available for this symbol today.',
        };
      } catch (err) {
        if (cached1m) return cached1m.value;
        throw err;
      } finally {
        this.inflightCandles.delete(baseKey);
      }
    })();

    this.inflightCandles.set(baseKey, promise);
    const finalRes = await promise;
    if (finalRes.subscriptionBlocked && allowPreviewFallback) {
      return this.fetchPreviewCandles(symbol, limit);
    }
    return finalRes.subscriptionBlocked
      ? finalRes
      : {
          ...finalRes,
          candles: finalRes.candles.slice(-limit),
        };
  }

  public async getMultiTimeframeCandles(
    symbol: string,
    selectedCount = 6,
    ttlOverrideMs?: number
  ): Promise<{
    candlesByTf: MultiTimeframeCandles;
    delayedMinutes: number;
    subscriptionBlocked: boolean;
    subscriptionError: string | null;
  }> {
    const dynamicTtlMs = ttlOverrideMs ?? Math.max(8_000, selectedCount * 2000);
    const r1m = await this.getCandles(symbol, '1m', 1440, false, dynamicTtlMs);

    if (r1m.subscriptionBlocked) {
      return {
        candlesByTf: { m1: [], m5: [], m15: [], m30: [], h1: [], h4: [] },
        delayedMinutes: 0,
        subscriptionBlocked: true,
        subscriptionError: r1m.error ?? 'OTCFeed plan limit reached',
      };
    }

    return {
      candlesByTf: {
        m1: r1m.candles.slice(-120),
        m5: aggregateCandlesFrom1m(r1m.candles, 5).slice(-60),
        m15: aggregateCandlesFrom1m(r1m.candles, 15).slice(-48),
        m30: aggregateCandlesFrom1m(r1m.candles, 30).slice(-40),
        h1: aggregateCandlesFrom1m(r1m.candles, 60).slice(-36),
        h4: aggregateCandlesFrom1m(r1m.candles, 240).slice(-24),
      },
      delayedMinutes: r1m.delayedMinutes,
      subscriptionBlocked: false,
      subscriptionError: null,
    };
  }
}
