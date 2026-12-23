import * as signalR from '@microsoft/signalr';
import {
  applyBiquoteTickToCandles,
  BIQUOTE_DEFAULT_FX_PAYOUT,
  BIQUOTE_OHLC_HISTORY_LIMIT,
  BIQUOTE_PRIORITY_FOREX_SYMBOLS,
  filterSupportedForexSymbols,
  isTickStale,
  normalizeAndValidateBiquoteSymbol,
  normalizeBiquoteOhlcBars,
  normalizeBiquoteTick,
  toBiquoteQxSymbolInfo,
  type BiquoteConnectionState,
  type BiquoteRawActive,
  type BiquoteRawOhlcBar,
  type BiquoteRawSymbol,
  type BiquoteRawTick,
  type BiquoteTick,
} from '../engine/biquote.ts';
import { aggregateCandlesFrom1m } from '../engine/indicators.ts';
import type { MultiTimeframeCandles } from '../engine/strategies.ts';
import type { Candle, QxSymbolInfo, Timeframe } from '../engine/types.ts';
import { fetchWithRetry } from './fetchRetry.ts';
import type { CandlesFetchResult } from './otcFeedClient.ts';

export const BIQUOTE_BASE_URL = 'https://biquote.io';
export const BIQUOTE_HUB_URL = 'https://biquote.io/hubs/tick';

const TF_MINUTES: Record<Timeframe, number> = {
  '1m': 1,
  '5m': 5,
  '15m': 15,
  '30m': 30,
  '1h': 60,
  '4h': 240,
};

interface CachedCandlesEntry {
  candles: Candle[];
  fetchedAtMs: number;
}

export class BiquoteClient {
  private supportedRawSymbols: BiquoteRawSymbol[] = [];
  private supportedSet = new Set<string>();
  private activeSet = new Set<string>();
  private ticksBySymbol = new Map<string, BiquoteTick>();
  private candles1mCache = new Map<string, CachedCandlesEntry>();
  private higherTfCache = new Map<string, CachedCandlesEntry>();
  private inflightCandles = new Map<string, Promise<Candle[]>>();
  private inflightSymbols: Promise<void> | null = null;

  private connection: signalR.HubConnection | null = null;
  private connectionState: BiquoteConnectionState = 'OFFLINE';
  private desiredSubscriptions = new Set<string>();
  private hubSubscribedSymbols = new Set<string>();
  private lastTickAtMs: number | null = null;
  private totalTicksReceived = 0;
  private lastError: string | null = null;
  private rateLimitUntilMs = 0;
  private lastSymbolsFetchMs = 0;
  private lastLatestFetchMs = 0;
  private destroyed = false;

  private reconnectTimer: NodeJS.Timeout | null = null;
  private ohlcRefreshTimer: NodeJS.Timeout | null = null;
  private onTickHooks = new Set<(tick: BiquoteTick) => void>();

  private readonly baseUrl: string;
  private readonly hubUrl: string;

  constructor(baseUrl = BIQUOTE_BASE_URL, hubUrl = BIQUOTE_HUB_URL) {
    this.baseUrl = baseUrl;
    this.hubUrl = hubUrl;
  }

  public onTick(fn: (tick: BiquoteTick) => void): () => void {
    this.onTickHooks.add(fn);
    return () => {
      this.onTickHooks.delete(fn);
    };
  }

  public isBiquoteSymbol(symbol: string): boolean {
    const clean = normalizeAndValidateBiquoteSymbol(symbol);
    if (!clean) return false;
    if (this.supportedSet.size > 0) {
      return this.supportedSet.has(clean);
    }
    return (BIQUOTE_PRIORITY_FOREX_SYMBOLS as readonly string[]).includes(clean);
  }

  public async init(): Promise<void> {
    this.destroyed = false;
    await this.refreshCatalog(true);

    const priorityTargets = BIQUOTE_PRIORITY_FOREX_SYMBOLS.filter((sym) =>
      this.supportedSet.size === 0 ? true : this.supportedSet.has(sym)
    );
    priorityTargets.forEach((sym) => this.desiredSubscriptions.add(sym));

    // Seed REST live snapshot & initial 300x 1m OHLC history concurrently
    await Promise.allSettled([
      this.fetchLatestTicks(priorityTargets),
      ...priorityTargets.map((sym) => this.fetchOhlcCandles(sym, '1m', BIQUOTE_OHLC_HISTORY_LIMIT)),
    ]);

    await this.connectWebSocket();

    if (!this.ohlcRefreshTimer) {
      // Refresh 1m candles periodically cleanly to close any quiet-market bar gaps
      this.ohlcRefreshTimer = setInterval(() => {
        void this.periodicRefresh();
      }, 60_000);
    }
  }

  public async destroy(): Promise<void> {
    this.destroyed = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ohlcRefreshTimer) {
      clearInterval(this.ohlcRefreshTimer);
      this.ohlcRefreshTimer = null;
    }
    this.hubSubscribedSymbols.clear();
    if (this.connection) {
      try {
        await this.connection.stop();
      } catch {
        // ignore teardown errors
      }
      this.connection = null;
    }
    this.connectionState = 'OFFLINE';
  }

  private async fetchJson<T>(url: string, timeoutMs = 15_000): Promise<T> {
    const now = Date.now();
    if (now < this.rateLimitUntilMs) {
      throw new Error('Biquote API rate-limit backoff active');
    }

    const res = await fetchWithRetry(
      url,
      { headers: { Accept: 'application/json' } },
      { timeoutMs, retries: 2, retryDelayMs: 600 }
    );

    if (res.status === 429) {
      const retryAfterSec = Number(res.headers.get('Retry-After') ?? '60');
      const waitSec = Number.isFinite(retryAfterSec) && retryAfterSec > 0 ? retryAfterSec : 60;
      this.rateLimitUntilMs = Date.now() + waitSec * 1000;
      throw new Error(`Biquote rate limit (429) — retrying after ${waitSec}s`);
    }

    if (!res.ok) {
      let msg = `Biquote HTTP ${res.status}`;
      try {
        const body = (await res.json()) as { message?: string; error?: string };
        if (body?.message) msg = body.message;
      } catch {
        // ignore non-json error body
      }
      throw new Error(msg);
    }

    return (await res.json()) as T;
  }

  /**
   * Calls GET /api/symbols & GET /api/active to identify and validate supported Forex pairs.
   */
  public async refreshCatalog(force = false): Promise<BiquoteRawSymbol[]> {
    const now = Date.now();
    if (!force && this.supportedRawSymbols.length > 0 && now - this.lastSymbolsFetchMs < 5 * 60_000) {
      return this.supportedRawSymbols;
    }
    if (this.inflightSymbols) {
      await this.inflightSymbols;
      return this.supportedRawSymbols;
    }

    this.inflightSymbols = (async () => {
      try {
        const [rawSymbols, rawActive] = await Promise.all([
          this.fetchJson<BiquoteRawSymbol[]>(`${this.baseUrl}/api/symbols`, 18_000),
          this.fetchJson<BiquoteRawActive[]>(`${this.baseUrl}/api/active`, 15_000).catch(
            () => [] as BiquoteRawActive[]
          ),
        ]);

        const filtered = filterSupportedForexSymbols(
          Array.isArray(rawSymbols) ? rawSymbols : [],
          Array.isArray(rawActive) ? rawActive : []
        );
        this.supportedRawSymbols = filtered;
        this.supportedSet = new Set(
          filtered.map((s) => s.name?.trim().toUpperCase()).filter((s): s is string => Boolean(s))
        );
        this.activeSet = new Set(
          (Array.isArray(rawActive) ? rawActive : [])
            .map((a) => normalizeAndValidateBiquoteSymbol(a?.name, this.supportedSet))
            .filter((s): s is string => Boolean(s))
        );
        this.lastSymbolsFetchMs = Date.now();
        this.lastError = null;
      } catch (err) {
        this.lastError = err instanceof Error ? err.message : 'Failed to load Biquote symbols';
      } finally {
        this.inflightSymbols = null;
      }
    })();

    await this.inflightSymbols;
    return this.supportedRawSymbols;
  }

  /**
   * Calls GET /api/{symbol} for a single validated Forex symbol.
   */
  public async fetchSymbolTick(symbol: string, allowStale = true): Promise<BiquoteTick | null> {
    const clean = normalizeAndValidateBiquoteSymbol(
      symbol,
      this.supportedSet.size > 0 ? this.supportedSet : undefined
    );
    if (!clean) {
      throw new Error(`Invalid or unsupported Biquote Forex symbol: ${symbol}`);
    }

    const qs = allowStale ? '' : '?allowStale=false';
    const raw = await this.fetchJson<BiquoteRawTick>(
      `${this.baseUrl}/api/${encodeURIComponent(clean)}${qs}`
    );
    const tick = normalizeBiquoteTick(
      raw,
      Date.now(),
      this.supportedSet.size > 0 ? this.supportedSet : undefined
    );
    if (tick) {
      this.recordTick(tick, false);
    }
    return tick;
  }

  /**
   * Calls GET /api/latest?symbols=... using repeated query params for batched quotes.
   */
  public async fetchLatestTicks(symbols: readonly string[]): Promise<Record<string, BiquoteTick>> {
    const valid = Array.from(
      new Set(
        symbols
          .map((s) =>
            normalizeAndValidateBiquoteSymbol(
              s,
              this.supportedSet.size > 0 ? this.supportedSet : undefined
            )
          )
          .filter((s): s is string => Boolean(s))
      )
    );
    if (valid.length === 0) return {};

    const params = new URLSearchParams();
    for (const sym of valid) {
      params.append('symbols', sym);
    }

    const rawMap = await this.fetchJson<Record<string, BiquoteRawTick>>(
      `${this.baseUrl}/api/latest?${params.toString()}`
    );
    const now = Date.now();
    this.lastLatestFetchMs = now;
    const out: Record<string, BiquoteTick> = {};

    if (rawMap && typeof rawMap === 'object') {
      for (const [key, rawTick] of Object.entries(rawMap)) {
        const tick = normalizeBiquoteTick(
          { ...rawTick, symbol: rawTick?.symbol ?? key },
          now,
          this.supportedSet.size > 0 ? this.supportedSet : undefined
        );
        if (tick) {
          this.recordTick(tick, false);
          out[tick.symbol] = tick;
        }
      }
    }

    return out;
  }

  /**
   * Calls GET /api/{symbol}/ohlc?interval=1m&limit=300 (or requested interval/limit).
   */
  public async fetchOhlcCandles(
    symbol: string,
    interval: Timeframe = '1m',
    limit = BIQUOTE_OHLC_HISTORY_LIMIT
  ): Promise<Candle[]> {
    const clean = normalizeAndValidateBiquoteSymbol(
      symbol,
      this.supportedSet.size > 0 ? this.supportedSet : undefined
    );
    if (!clean) {
      throw new Error(`Invalid or unsupported Biquote Forex symbol: ${symbol}`);
    }

    const cacheKey = `${clean}:${interval}:${limit}`;
    const inflight = this.inflightCandles.get(cacheKey);
    if (inflight) return inflight;

    const promise = (async () => {
      try {
        const cappedLimit = Math.max(1, Math.min(1000, Math.round(limit)));
        const url = `${this.baseUrl}/api/${encodeURIComponent(clean)}/ohlc?interval=${encodeURIComponent(
          interval
        )}&limit=${cappedLimit}`;
        const data = await this.fetchJson<{
          symbol?: string;
          interval?: string;
          bars?: BiquoteRawOhlcBar[];
        }>(url, 15_000);

        let candles = normalizeBiquoteOhlcBars(data?.bars, Date.now());
        const latestTick = this.ticksBySymbol.get(clean);
        if (interval === '1m' && latestTick && !isTickStale(latestTick, Date.now())) {
          candles = applyBiquoteTickToCandles(candles, latestTick, Date.now());
        }

        const now = Date.now();
        if (interval === '1m') {
          const existing = this.candles1mCache.get(clean)?.candles;
          // Preserve longer cache if e.g. 1000 bars cached and a 300-bar refresh runs
          if (existing && existing.length > candles.length && candles.length > 0) {
            const byTime = new Map(existing.map((c) => [c.time, c]));
            for (const c of candles) byTime.set(c.time, c);
            candles = Array.from(byTime.values())
              .sort((a, b) => a.time - b.time)
              .slice(-1500);
          }
          this.candles1mCache.set(clean, { candles, fetchedAtMs: now });
        } else {
          this.higherTfCache.set(`${clean}:${interval}`, { candles, fetchedAtMs: now });
        }

        this.lastError = null;
        return candles;
      } catch (err) {
        this.lastError = err instanceof Error ? err.message : `Failed OHLC fetch for ${clean}`;
        if (interval === '1m') {
          const fallback = this.candles1mCache.get(clean)?.candles;
          if (fallback && fallback.length > 0) return fallback;
        }
        throw err;
      } finally {
        this.inflightCandles.delete(cacheKey);
      }
    })();

    this.inflightCandles.set(cacheKey, promise);
    return promise;
  }

  private recordTick(tick: BiquoteTick, fromWebSocket: boolean): void {
    this.ticksBySymbol.set(tick.symbol, tick);
    if (fromWebSocket && !tick.isStale) {
      this.lastTickAtMs = tick.receivedAtMs;
      this.totalTicksReceived += 1;
    } else if (!this.lastTickAtMs && !tick.isStale) {
      this.lastTickAtMs = tick.receivedAtMs;
    }

    if (!tick.isStale) {
      const existing = this.candles1mCache.get(tick.symbol);
      if (existing && existing.candles.length > 0) {
        const updated = applyBiquoteTickToCandles(existing.candles, tick, Date.now());
        this.candles1mCache.set(tick.symbol, {
          candles: updated,
          fetchedAtMs: existing.fetchedAtMs,
        });
      }
      for (const fn of this.onTickHooks) {
        try {
          fn(tick);
        } catch {
          // ignore listener errors
        }
      }
    }
  }

  /**
   * Builds and starts ONE persistent SignalR WebSocket connection to https://biquote.io/hubs/tick.
   */
  public async connectWebSocket(): Promise<void> {
    if (this.destroyed) return;
    if (
      this.connection &&
      (this.connection.state === signalR.HubConnectionState.Connected ||
        this.connection.state === signalR.HubConnectionState.Connecting ||
        this.connection.state === signalR.HubConnectionState.Reconnecting)
    ) {
      return;
    }

    this.connectionState = 'CONNECTING';
    const conn = new signalR.HubConnectionBuilder()
      .withUrl(this.hubUrl)
      .withAutomaticReconnect([0, 2000, 5000, 10000, 20000, 30000])
      .configureLogging(signalR.LogLevel.Warning)
      .build();

    conn.on('ReceiveTick', (raw: BiquoteRawTick) => {
      const tick = normalizeBiquoteTick(
        raw,
        Date.now(),
        this.supportedSet.size > 0 ? this.supportedSet : undefined
      );
      if (tick) {
        this.recordTick(tick, true);
      }
    });

    conn.on('ReceiveSubscriptionState', () => {
      // Optional hub acknowledgement event
    });

    conn.onreconnecting((err) => {
      this.connectionState = 'RECONNECTING';
      this.hubSubscribedSymbols.clear();
      if (err) {
        this.lastError = `SignalR reconnecting: ${err.message}`;
      }
    });

    conn.onreconnected(() => {
      this.connectionState = 'CONNECTED';
      this.lastError = null;
      this.hubSubscribedSymbols.clear();
      void this.resubscribeAndSyncGap();
    });

    conn.onclose((err) => {
      this.connectionState = 'OFFLINE';
      this.hubSubscribedSymbols.clear();
      if (err) {
        this.lastError = `SignalR disconnected: ${err.message}`;
      }
      if (!this.destroyed && this.connection === conn) {
        this.connection = null;
        this.scheduleReconnect();
      }
    });

    this.connection = conn;

    try {
      await conn.start();
      if (this.destroyed || this.connection !== conn) return;
      this.connectionState = 'CONNECTED';
      this.lastError = null;
      await this.subscribePendingSymbols();
    } catch (err) {
      this.connectionState = 'OFFLINE';
      this.lastError = err instanceof Error ? err.message : 'SignalR connection failed';
      if (this.connection === conn) {
        this.connection = null;
      }
      this.scheduleReconnect();
    }
  }

  private scheduleReconnect(delayMs = 5000): void {
    if (this.destroyed || this.reconnectTimer) return;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.destroyed) {
        void this.connectWebSocket();
      }
    }, delayMs);
  }

  private async resubscribeAndSyncGap(): Promise<void> {
    await this.subscribePendingSymbols();
    const targets = Array.from(this.desiredSubscriptions);
    if (targets.length > 0) {
      await Promise.allSettled([
        this.fetchLatestTicks(targets),
        ...targets.map((sym) => this.fetchOhlcCandles(sym, '1m', BIQUOTE_OHLC_HISTORY_LIMIT)),
      ]);
    }
  }

  private async subscribePendingSymbols(): Promise<void> {
    if (
      !this.connection ||
      this.connection.state !== signalR.HubConnectionState.Connected
    ) {
      return;
    }

    const toSubscribe = Array.from(this.desiredSubscriptions).filter(
      (sym) => !this.hubSubscribedSymbols.has(sym)
    );
    if (toSubscribe.length === 0) return;

    try {
      await this.connection.invoke('Subscribe', toSubscribe);
      for (const sym of toSubscribe) {
        this.hubSubscribedSymbols.add(sym);
      }
    } catch (err) {
      this.lastError =
        err instanceof Error ? err.message : 'Failed to subscribe SignalR symbols';
    }
  }

  /**
   * Ensures all needed Biquote Forex markets are subscribed over the single persistent hub
   * without duplicating subscriptions or creating extra connections.
   */
  public async syncSubscriptions(symbols: readonly string[]): Promise<void> {
    for (const raw of symbols) {
      const clean = normalizeAndValidateBiquoteSymbol(
        raw,
        this.supportedSet.size > 0 ? this.supportedSet : undefined
      );
      if (clean) {
        this.desiredSubscriptions.add(clean);
      }
    }

    if (
      this.connection &&
      this.connection.state === signalR.HubConnectionState.Connected
    ) {
      await this.subscribePendingSymbols();
    } else if (!this.destroyed && this.connectionState === 'OFFLINE' && !this.reconnectTimer) {
      await this.connectWebSocket();
    }
  }

  private async periodicRefresh(): Promise<void> {
    if (this.destroyed) return;
    if (Date.now() - this.lastSymbolsFetchMs > 5 * 60_000) {
      await this.refreshCatalog(true);
    }

    const targets = Array.from(this.desiredSubscriptions);
    if (targets.length === 0) return;

    // Heartbeat /api/latest every 45s (12s when disconnected) so marketState & stale flags stay verified
    const heartbeatMs = this.connectionState === 'CONNECTED' ? 45_000 : 12_000;
    if (Date.now() - this.lastLatestFetchMs > heartbeatMs) {
      await this.fetchLatestTicks(targets).catch(() => {});
    }

    // Periodically refresh 1m candles via REST every ~65s for subscribed pairs
    const now = Date.now();
    const staleCandles = targets.filter((sym) => {
      const cached = this.candles1mCache.get(sym);
      return !cached || now - cached.fetchedAtMs >= 60_000;
    });
    for (let i = 0; i < staleCandles.length; i += 6) {
      const batch = staleCandles.slice(i, i + 6);
      await Promise.allSettled(
        batch.map((sym) => this.fetchOhlcCandles(sym, '1m', BIQUOTE_OHLC_HISTORY_LIMIT))
      );
    }
  }

  public isStreamConnected(symbol: string): boolean {
    if (this.connectionState !== 'CONNECTED') return false;
    const clean = normalizeAndValidateBiquoteSymbol(symbol);
    if (!clean) return false;
    const tick = this.ticksBySymbol.get(clean) ?? null;
    return Boolean(tick && !isTickStale(tick, Date.now()));
  }

  public getLatestTick(symbol: string): BiquoteTick | null {
    const clean = normalizeAndValidateBiquoteSymbol(symbol);
    if (!clean) return null;
    return this.ticksBySymbol.get(clean) ?? null;
  }

  public getSupportedMarkets(nowMs = Date.now()): QxSymbolInfo[] {
    return this.supportedRawSymbols.map((raw) => {
      const sym = (raw.name ?? '').trim().toUpperCase();
      const tick = this.ticksBySymbol.get(sym) ?? null;
      const candles1m = this.candles1mCache.get(sym)?.candles ?? [];
      return toBiquoteQxSymbolInfo(
        raw,
        tick,
        candles1m,
        this.connectionState,
        nowMs,
        BIQUOTE_DEFAULT_FX_PAYOUT
      );
    });
  }

  public async getCandles(
    symbol: string,
    tf: Timeframe = '1m',
    limit = BIQUOTE_OHLC_HISTORY_LIMIT,
    forceRefresh = false
  ): Promise<CandlesFetchResult> {
    const clean = normalizeAndValidateBiquoteSymbol(
      symbol,
      this.supportedSet.size > 0 ? this.supportedSet : undefined
    );
    if (!clean) {
      return {
        candles: [],
        tier: 'live',
        delayedMinutes: 0,
        payout: null,
        subscriptionBlocked: true,
        error: `Unsupported or invalid Forex symbol: ${symbol}`,
      };
    }

    await this.syncSubscriptions([clean]);

    const now = Date.now();
    const cached1m = this.candles1mCache.get(clean);
    const minNeeded1m = Math.max(BIQUOTE_OHLC_HISTORY_LIMIT, limit);
    const needRestRefresh =
      forceRefresh ||
      !cached1m ||
      cached1m.candles.length < Math.min(200, minNeeded1m) ||
      (limit > cached1m.candles.length && cached1m.candles.length < 900) ||
      now - cached1m.fetchedAtMs > 65_000;

    let candles1m: Candle[];
    if (needRestRefresh) {
      candles1m = await this.fetchOhlcCandles(
        clean,
        '1m',
        Math.min(1000, Math.max(BIQUOTE_OHLC_HISTORY_LIMIT, limit))
      );
    } else {
      candles1m = cached1m.candles;
    }

    if (tf === '1m') {
      return {
        candles: candles1m.slice(-limit),
        tier: 'live',
        delayedMinutes: 0,
        payout: BIQUOTE_DEFAULT_FX_PAYOUT,
      };
    }

    const agg = aggregateCandlesFrom1m(candles1m, TF_MINUTES[tf]);
    if ((tf === '30m' || tf === '1h' || tf === '4h') && agg.length < 25) {
      try {
        const direct = await this.fetchOhlcCandles(clean, tf, Math.max(60, limit));
        if (direct.length > agg.length) {
          return {
            candles: direct.slice(-limit),
            tier: 'live',
            delayedMinutes: 0,
            payout: BIQUOTE_DEFAULT_FX_PAYOUT,
          };
        }
      } catch {
        // Fallback smoothly to aggregated 1m candles
      }
    }

    return {
      candles: agg.slice(-limit),
      tier: 'live',
      delayedMinutes: 0,
      payout: BIQUOTE_DEFAULT_FX_PAYOUT,
    };
  }

  public async getMultiTimeframeCandles(
    symbol: string,
    ttlOverrideMs?: number
  ): Promise<{
    candlesByTf: MultiTimeframeCandles;
    delayedMinutes: number;
    stale: boolean;
    streamConnected: boolean;
    error?: string;
  }> {
    const clean = normalizeAndValidateBiquoteSymbol(
      symbol,
      this.supportedSet.size > 0 ? this.supportedSet : undefined
    );
    if (!clean) {
      return {
        candlesByTf: { m1: [], m5: [], m15: [], m30: [], h1: [], h4: [] },
        delayedMinutes: 0,
        stale: true,
        streamConnected: false,
        error: `Invalid or unsupported Forex symbol: ${symbol}`,
      };
    }

    await this.syncSubscriptions([clean]);

    const now = Date.now();
    const cached = this.candles1mCache.get(clean);
    const maxAgeMs =
      this.connectionState === 'CONNECTED'
        ? 60_000
        : Math.max(ttlOverrideMs ?? 8_000, 3_000);

    let candles1m = cached?.candles ?? [];
    if (!cached || candles1m.length < 50 || now - cached.fetchedAtMs > maxAgeMs) {
      try {
        candles1m = await this.fetchOhlcCandles(clean, '1m', BIQUOTE_OHLC_HISTORY_LIMIT);
      } catch (err) {
        if (candles1m.length === 0) {
          return {
            candlesByTf: { m1: [], m5: [], m15: [], m30: [], h1: [], h4: [] },
            delayedMinutes: 0,
            stale: true,
            streamConnected: false,
            error: err instanceof Error ? err.message : 'Failed to load Biquote OHLC',
          };
        }
      }
    }

    // Ensure latest REST tick if we have never received one for this symbol yet
    if (!this.ticksBySymbol.has(clean)) {
      await this.fetchSymbolTick(clean, true).catch(() => null);
      candles1m = this.candles1mCache.get(clean)?.candles ?? candles1m;
    }

    const tick = this.ticksBySymbol.get(clean) ?? null;
    const stale =
      this.connectionState === 'OFFLINE' ||
      !tick ||
      isTickStale(tick, Date.now());

    return {
      candlesByTf: {
        m1: candles1m.slice(-300),
        m5: aggregateCandlesFrom1m(candles1m, 5).slice(-60),
        m15: aggregateCandlesFrom1m(candles1m, 15).slice(-40),
        m30: aggregateCandlesFrom1m(candles1m, 30).slice(-30),
        h1: aggregateCandlesFrom1m(candles1m, 60).slice(-24),
        h4: aggregateCandlesFrom1m(candles1m, 240).slice(-12),
      },
      delayedMinutes: 0,
      stale,
      streamConnected: this.isStreamConnected(clean),
    };
  }

  public getStatus(nowMs = Date.now()) {
    const priorityHealth = BIQUOTE_PRIORITY_FOREX_SYMBOLS.map((sym) => {
      const tick = this.ticksBySymbol.get(sym) ?? null;
      const stale = this.connectionState === 'OFFLINE' || !tick || isTickStale(tick, nowMs);
      const candles = this.candles1mCache.get(sym)?.candles ?? [];
      return {
        symbol: sym,
        bid: tick?.bid ?? null,
        ask: tick?.ask ?? null,
        mid: tick?.mid ?? null,
        spread: tick?.spread ?? null,
        timestamp: tick?.timestampIso ?? null,
        quoteAgeSeconds: tick
          ? Math.max(tick.quoteAgeSeconds, Math.max(0, Math.round((nowMs - tick.timestampMs) / 1000)))
          : null,
        marketState: this.connectionState === 'OFFLINE' ? 'offline' : tick?.marketState ?? 'unknown',
        stale,
        live: !stale,
        bars1m: candles.length,
      };
    });

    return {
      biquoteConnected: this.connectionState === 'CONNECTED',
      biquoteStatus: this.connectionState,
      biquoteSubscribedSymbols: Array.from(this.hubSubscribedSymbols),
      biquoteLastTickAt: this.lastTickAtMs,
      biquoteTickCount: this.totalTicksReceived,
      biquoteSupportedCount: this.supportedRawSymbols.length,
      biquoteActiveCount: this.activeSet.size,
      biquoteError: this.lastError,
      priorityPairsHealth: priorityHealth,
    };
  }
}
