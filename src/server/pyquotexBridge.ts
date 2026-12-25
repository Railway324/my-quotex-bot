import fs from 'fs';
import path from 'path';
import type { IncomingMessage, Server as HttpServer } from 'http';
import type { Duplex } from 'stream';
import type { Express, Request, Response } from 'express';
import WebSocket, { WebSocketServer } from 'ws';
import {
  HTF_TIMEFRAME_SPECS,
  MTF_TIMEFRAME_SPECS,
  type MtfTimeframeStatus,
  PYQUOTEX_SUPPORTED_PERIODS,
  type PyQuotexMarketType,
  aggregateCandlesToTimeframe,
  buildMultiTimeframeFromValidated,
  getDefaultPyQuotexMarketLists,
  getMtfSpecByPeriod,
  getTargetCandlesForPeriod,
  isValidPyQuotexPeriod,
  normalizePyQuotexCandles,
  selectBestMtfCandles,
  toEngineCandlesFromPyQuotex,
  toPyQuotexSymbolInfo,
  validatePyQuotexDataset,
  validatePyQuotexSymbolAndCategory,
} from '../engine/pyquotex.ts';
import {
  type EngineAnalysisSummary,
  analyzeMarketStructure,
  evaluatePyQuotexSignal,
  mergePyQuotexCandles,
} from '../engine/pyquotexStructure.ts';
import type { PyQuotexMarketItem } from '../engine/pyquotex.ts';
import { registerPyQuotexSniper } from './pyquotexSniper.ts';
import { registerOtcQuantRoutes } from './otcQuantRoutes.ts';
import { determineTrend } from '../engine/indicators.ts';
import { analyzeOtcMarket } from '../engine/strategies.ts';
import { evaluateEnhancedOtcConfluence } from '../engine/otcCandlePatterns.ts';
import { evaluateOtcBlueprintSnapshot } from '../engine/otcBlueprintEngine.ts';
import { evaluateOtcSignalContract } from '../engine/otcSignalEvaluator.ts';
import type { Candle, TrendState } from '../engine/types.ts';
import { getSharedAiKnowledgeSnapshot } from './aiKnowledgeRoutes.ts';

const REQUEST_TIMEOUT_MS = 14_000;
const HISTORY_TIMEOUT_MS = 18_000;
const BG_HISTORY_TIMEOUT_MS = 16_000;
const MERGED_CACHE_TTL_MS = 15_000;
const PREVIEW_CACHE_TTL_MS = 20_000;
const HIGH_PRIORITY_CACHE_TTL_MS = 5_000;
const STALE_FALLBACK_MAX_MS = 420_000;
const BACKFILL_COOLDOWN_MS = 18_000;
const BACKFILL_STEP_DELAY_MS = 750;
const SHORT_HISTORY_BACKOFF_MS = 25_000;
const COLD_HISTORY_BACKOFF_MS = 6_500;
const PLATEAU_BACKFILL_COOLDOWN_MS = 60_000;
const TARGET_CHART_CANDLES = 180;
const MAX_CACHED_CANDLES = 260;
// Remote Python service holds a single asyncio _candle_lock; serializing in Node prevents 2nd calls from timing out on lock wait.
const MAX_UPSTREAM_CANDLE_CONCURRENCY = 1;
const MAX_QUEUE_WAIT_MS = 28_000;
const CANDLE_CACHE_FILE = path.resolve(process.cwd(), 'data', 'pyquotex-candle-cache.json');

interface BridgeConfig {
  enabled: boolean;
  serviceUrl: string | null;
  apiToken: string;
}

function parseSafeServiceUrl(raw: string | undefined): string | null {
  const trimmed = (raw ?? '').trim().replace(/\/+$/, '');
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed.origin + parsed.pathname.replace(/\/+$/, '');
  } catch {
    return null;
  }
}

function toWsBaseUrl(httpBaseUrl: string): string {
  const parsed = new URL(httpBaseUrl);
  parsed.protocol = parsed.protocol === 'https:' ? 'wss:' : 'ws:';
  return parsed.origin + parsed.pathname.replace(/\/+$/, '');
}

function isSameOrigin(req: Request): boolean {
  const origin = req.headers.origin;
  if (!origin) return true; // Non-browser/same-origin curl
  try {
    const originHost = new URL(origin).host.toLowerCase();
    const directHost = String(req.headers.host ?? '').split(',')[0].trim().toLowerCase();
    const forwardedHost = String(req.headers['x-forwarded-host'] ?? '').split(',')[0].trim().toLowerCase();
    return Boolean(originHost) && (originHost === directHost || (Boolean(forwardedHost) && originHost === forwardedHost));
  } catch {
    return false;
  }
}

function parseMarketType(raw: unknown): PyQuotexMarketType | null {
  const upper = String(raw ?? '').trim().toUpperCase();
  if (upper === 'REAL' || upper === 'OTC') return upper;
  return null;
}

function parsePeriod(raw: unknown): number {
  const n = Number(raw ?? 60);
  return isValidPyQuotexPeriod(n) ? n : 60;
}

function parseLimit(raw: unknown): number {
  const n = Number(raw ?? TARGET_CHART_CANDLES);
  if (!Number.isFinite(n)) return TARGET_CHART_CANDLES;
  return Math.max(1, Math.min(Math.floor(n), 1000));
}

function scrubSensitive(text: string): string {
  const lower = text.toLowerCase();
  if (
    lower.includes('ssid=') ||
    lower.includes('"ssid"') ||
    lower.includes('cookie:') ||
    lower.includes('set-cookie') ||
    lower.includes('authorization:') ||
    lower.includes('password=') ||
    lower.includes('bearer ') ||
    lower.includes('token=')
  ) {
    return 'Upstream authentication or session error (details redacted).';
  }
  return text.slice(0, 260);
}

export function registerPyQuotexBridge(app: Express, httpServer: HttpServer): void {
  const config: BridgeConfig = {
    enabled: String(process.env.PYQUOTEX_ENABLED ?? '').toLowerCase() === 'true',
    serviceUrl: parseSafeServiceUrl(process.env.PYQUOTEX_SERVICE_URL),
    apiToken: (process.env.PYQUOTEX_API_TOKEN ?? '').trim(),
  };

  const authHeaders = (): Record<string, string> => {
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (config.apiToken) {
      headers.Authorization = `Bearer ${config.apiToken}`;
    }
    return headers;
  };

  // Ephemeral in-session candle cache only (wiped cleanly on exit; never reloads stale startup candles)
  const historyCache = new Map<
    string,
    {
      fetchedAtMs: number;
      updatedAtMs: number;
      lastBackfillAttemptMs: number;
      candles: ReturnType<typeof normalizePyQuotexCandles>;
      lastData: Record<string, unknown>;
    }
  >();

  try {
    if (fs.existsSync(CANDLE_CACHE_FILE)) {
      fs.unlinkSync(CANDLE_CACHE_FILE);
    }
  } catch {
    // Ignore stale file cleanup error
  }

  const clearSessionCandles = (): number => {
    const cleared = historyCache.size;
    historyCache.clear();
    historyInitialTried.clear();
    historyPlateauUntil.clear();
    shortHistoryRetryAfter.clear();
    backfillQueue.length = 0;
    try {
      if (fs.existsSync(CANDLE_CACHE_FILE)) {
        fs.unlinkSync(CANDLE_CACHE_FILE);
      }
    } catch {
      // Ignore cleanup error
    }
    return cleared;
  };

  const backfillInFlightKeys = new Set<string>();
  const historyInitialTried = new Set<string>();
  const historyPlateauUntil = new Map<string, number>();
  let lastForegroundFetchAtMs = 0;
  let lastWarmupAtMs = 0;
  const backfillQueue: Array<{
    symbol: string;
    marketType: PyQuotexMarketType;
    period: number;
    cacheKey: string;
    refreshOnly?: boolean;
    priority?: boolean;
  }> = [];
  let backfillTimer: ReturnType<typeof setTimeout> | null = null;
  const shortHistoryRetryAfter = new Map<string, number>();
  const inFlightMerged = new Map<
    string,
    Promise<{ ok: true; status: number; data: Record<string, unknown> } | { ok: false; status: number; error: string }>
  >();

  // Strict single-flight upstream semaphore with high-priority lane + wait cap
  // (Python PyQuotex WebSocket serializes candle calls anyway; piling up requests only causes 45s timeouts!)
  let activeCandleFetches = 0;
  const candleWaitQueue: Array<{ resolve: (ok: boolean) => void; high: boolean; timer: ReturnType<typeof setTimeout> }> = [];
  const acquireCandleSlot = async (highPriority = false, maxWaitMs = MAX_QUEUE_WAIT_MS): Promise<boolean> => {
    if (activeCandleFetches < MAX_UPSTREAM_CANDLE_CONCURRENCY) {
      activeCandleFetches += 1;
      return true;
    }
    return new Promise<boolean>((resolve) => {
      const entry = {
        high: highPriority,
        resolve,
        timer: setTimeout(() => {
          const idx = candleWaitQueue.indexOf(entry);
          if (idx !== -1) candleWaitQueue.splice(idx, 1);
          resolve(false);
        }, maxWaitMs),
      };
      if (highPriority) {
        const firstNormalIdx = candleWaitQueue.findIndex((item) => !item.high);
        if (firstNormalIdx === -1) candleWaitQueue.push(entry);
        else candleWaitQueue.splice(firstNormalIdx, 0, entry);
      } else {
        candleWaitQueue.push(entry);
      }
    });
  };
  const releaseCandleSlot = (): void => {
    activeCandleFetches = Math.max(0, activeCandleFetches - 1);
    const next = candleWaitQueue.shift();
    if (next) {
      clearTimeout(next.timer);
      activeCandleFetches += 1;
      next.resolve(true);
    }
  };

  function buildMergedPayload(
    symbol: string,
    marketType: PyQuotexMarketType,
    period: number,
    merged: ReturnType<typeof normalizePyQuotexCandles>,
    primaryData: Record<string, unknown>,
    recvMs: number,
    recentLen: number
  ) {
    const nowSec = Math.floor(recvMs / 1000);
    const upstreamValidation = primaryData.validation as
      | { checks?: Record<string, unknown> }
      | undefined;
    const realtimeActive = Boolean(upstreamValidation?.checks?.realtimeUpdatesArriving ?? primaryData.ok);
    const validation = validatePyQuotexDataset({
      symbol,
      marketType,
      period,
      candles: merged,
      connectionActive: Boolean(primaryData.ok),
      realtimeActive,
      lastRealtimeAtMs: recvMs,
      nowSec,
    });
    const latest = merged.length > 0 ? merged[merged.length - 1] : null;
    const structure = analyzeMarketStructure(merged, { swingSpan: 2 });
    const targetForPeriod = getTargetCandlesForPeriod(period);
    return {
      ok: true as const,
      status: 200,
      data: {
        ...primaryData,
        ok: Boolean(primaryData.ok) && merged.length > 0,
        symbol,
        marketType,
        period,
        currentPrice: latest ? latest.close : (primaryData.currentPrice ?? null),
        latestCandle: latest,
        candleCount: merged.length,
        candles: merged,
        validation,
        structure,
        receivedAtTimestamp: recvMs,
        mergedHistory: merged.length > recentLen,
        targetCandles: targetForPeriod,
        historyComplete: merged.length >= targetForPeriod,
        historyBackfilling: backfillInFlightKeys.has(`${symbol}:${marketType}:${period}`),
      },
    };
  }

  function pumpBackfillQueue(delayMs = 120): void {
    if (backfillTimer) return;
    backfillTimer = setTimeout(() => {
      backfillTimer = null;
      if (
        backfillInFlightKeys.size > 0 ||
        activeCandleFetches > 0 ||
        candleWaitQueue.length > 0 ||
        Date.now() - lastForegroundFetchAtMs < 1_800 ||
        Date.now() - lastWarmupAtMs < 4_500
      ) {
        if (backfillQueue.length > 0) pumpBackfillQueue(1_000);
        return;
      }
      // Keep the :52..:03 window (pre-entry signal fire + candle close settlement) clear of background backfills
      const secOfMin = new Date().getSeconds();
      if (secOfMin >= 52 || secOfMin <= 3) {
        if (backfillQueue.length > 0) pumpBackfillQueue(1_500);
        return;
      }
      const nowMs = Date.now();
      let pickedIdx = -1;
      // Always service active focused chart items (1m & HTF) ahead of background warm-ups so focused MTF loads fast.
      const passOrder: Array<(item: (typeof backfillQueue)[number]) => boolean> = [
        (item) => Boolean(item.priority && item.period === 60),
        (item) => Boolean(item.priority && item.period > 60),
        (item) => !item.priority && item.period === 60,
        (item) => !item.priority && item.period > 60,
      ];
      for (const matchesTier of passOrder) {
        for (let i = 0; i < backfillQueue.length; i += 1) {
          const item = backfillQueue[i];
          if (!matchesTier(item)) continue;
          const cached = historyCache.get(item.cacheKey);
          const targetForItem = getTargetCandlesForPeriod(item.period);
          const spec = getMtfSpecByPeriod(item.period);
          const isStaleHtf =
            item.period > 60 &&
            spec !== undefined &&
            cached !== undefined &&
            nowMs - cached.updatedAtMs >= spec.ttlMs;
          if (!item.refreshOnly && !isStaleHtf && cached && cached.candles.length >= targetForItem) {
            backfillQueue.splice(i, 1);
            i -= 1;
            continue;
          }
          const retryAfter = shortHistoryRetryAfter.get(item.cacheKey) ?? 0;
          if (nowMs < retryAfter) continue;
          if (
            !item.refreshOnly &&
            cached &&
            cached.candles.length >= 35 &&
            nowMs - cached.lastBackfillAttemptMs < BACKFILL_COOLDOWN_MS &&
            historyInitialTried.has(item.cacheKey)
          ) {
            continue;
          }
          pickedIdx = i;
          break;
        }
        if (pickedIdx !== -1) break;
      }
      if (pickedIdx === -1) {
        if (backfillQueue.length > 0) pumpBackfillQueue(2_000);
        return;
      }
      const next = backfillQueue.splice(pickedIdx, 1)[0];
      void runBackgroundBackfill(next.symbol, next.marketType, next.period, Boolean(next.refreshOnly));
    }, delayMs);
  }

  function scheduleBackgroundBackfill(
    symbol: string,
    marketType: PyQuotexMarketType,
    period: number,
    front = false,
    refreshOnly = false
  ): void {
    const cacheKey = `${symbol}:${marketType}:${period}`;
    const cached = historyCache.get(cacheKey);
    const targetForPeriod = getTargetCandlesForPeriod(period);
    if (!refreshOnly && cached && cached.candles.length >= targetForPeriod) return;
    if (backfillInFlightKeys.has(cacheKey)) return;
    const existingIdx = backfillQueue.findIndex((item) => item.cacheKey === cacheKey);
    if (existingIdx !== -1) {
      if (refreshOnly) backfillQueue[existingIdx].refreshOnly = true;
      if (front) backfillQueue[existingIdx].priority = true;
      if (front && existingIdx > 0) {
        const [item] = backfillQueue.splice(existingIdx, 1);
        backfillQueue.unshift(item);
      }
    } else {
      const entry = { symbol, marketType, period, cacheKey, refreshOnly, priority: front };
      if (front) backfillQueue.unshift(entry);
      else backfillQueue.push(entry);
    }
    pumpBackfillQueue(100);
  }

  function enqueueHtfWarmup(
    symbol: string,
    marketType: PyQuotexMarketType,
    basePeriod: number,
    highPriority = false
  ): void {
    // High-priority focused chart warms all HTF timeframes at the front of the queue immediately;
    // background Auto-Scans only warm 5m/15m once 1m history is healthy and queue isn't busy.
    const m1Cache = historyCache.get(`${symbol}:${marketType}:60`);
    const minM1Bars = highPriority ? 10 : 120;
    if (!m1Cache || m1Cache.candles.length < minM1Bars) return;
    if (!highPriority && backfillQueue.length >= 12) return;
    const nowMs = Date.now();
    const specsOrder = highPriority ? [...HTF_TIMEFRAME_SPECS].reverse() : HTF_TIMEFRAME_SPECS;
    for (const spec of specsOrder) {
      if (spec.period === basePeriod) continue;
      if (!highPriority && spec.period > 900) continue;
      const cacheKey = `${symbol}:${marketType}:${spec.period}`;
      const cached = historyCache.get(cacheKey);
      if (!cached || cached.candles.length < spec.targetCandles) {
        scheduleBackgroundBackfill(symbol, marketType, spec.period, highPriority, false);
      } else if (nowMs - cached.updatedAtMs >= spec.ttlMs) {
        scheduleBackgroundBackfill(symbol, marketType, spec.period, highPriority, true);
      }
    }
  }

  async function runBackgroundBackfill(
    symbol: string,
    marketType: PyQuotexMarketType,
    period: number,
    refreshOnly = false
  ): Promise<void> {
    const cacheKey = `${symbol}:${marketType}:${period}`;
    if (backfillInFlightKeys.has(cacheKey)) return;
    const acquired = await acquireCandleSlot(false, 2_500);
    if (!acquired) {
      scheduleBackgroundBackfill(symbol, marketType, period, false, refreshOnly);
      return;
    }

    backfillInFlightKeys.add(cacheKey);
    const attemptAtMs = Date.now();
    const beforeCached = historyCache.get(cacheKey);
    if (beforeCached) {
      beforeCached.lastBackfillAttemptMs = attemptAtMs;
    }

    try {
      const targetForPeriod = getTargetCandlesForPeriod(period);
      const beforeCount = beforeCached?.candles.length ?? 0;
      const earliestSec = beforeCached && beforeCached.candles.length > 0 ? beforeCached.candles[0].time : null;
      const isInitialHistoryPass = !historyInitialTried.has(cacheKey);
      historyInitialTried.add(cacheKey);

      const useTipRefresh = refreshOnly && beforeCount >= targetForPeriod;
      // On HTF (>60s) initial pass, fast /candles returns 80-120 bars in ~1.5s instead of 16s /candles/history stalls
      const useFastHtfEndpoint = period > 60 && (useTipRefresh || isInitialHistoryPass || beforeCount === 0);
      const histQs = new URLSearchParams({
        symbol,
        marketType,
        period: String(period),
        limit: String(useTipRefresh ? 25 : Math.min(targetForPeriod + 20, MAX_CACHED_CANDLES)),
      });
      // Only use `before` cursor once we already have a warm chunk (>= 35 bars);
      // cold streams (< 35 bars) must re-request without `before` so upstream invokes full get_historical_candles.
      if (!useFastHtfEndpoint && !useTipRefresh && !isInitialHistoryPass && earliestSec !== null && beforeCount >= 35 && beforeCount < targetForPeriod) {
        histQs.set('before', String(Math.max(1, Math.floor(earliestSec) - 1)));
      }

      const endpoint = useFastHtfEndpoint || useTipRefresh ? '/api/pyquotex/candles' : '/api/pyquotex/candles/history';
      const upstream = await proxyJson(
        `${endpoint}?${histQs.toString()}`,
        undefined,
        useFastHtfEndpoint || useTipRefresh ? 7_500 : BG_HISTORY_TIMEOUT_MS
      );
      if (!upstream.ok) {
        shortHistoryRetryAfter.set(
          cacheKey,
          Date.now() + (beforeCount < 35 ? COLD_HISTORY_BACKOFF_MS : SHORT_HISTORY_BACKOFF_MS)
        );
        return;
      }

      const rawList = Array.isArray(upstream.data.candles) ? upstream.data.candles : [];
      const recvMs =
        typeof upstream.data.receivedAtTimestamp === 'number'
          ? upstream.data.receivedAtTimestamp
          : Date.now();
      const nowSec = Math.floor(recvMs / 1000);
      const normalized = normalizePyQuotexCandles(rawList, period, { receivedAtMs: recvMs, nowSec });
      if (normalized.length === 0) {
        shortHistoryRetryAfter.set(
          cacheKey,
          Date.now() + (beforeCount < 35 ? COLD_HISTORY_BACKOFF_MS : SHORT_HISTORY_BACKOFF_MS)
        );
        return;
      }

      const curCached = historyCache.get(cacheKey);
      const merged = mergePyQuotexCandles(curCached?.candles ?? [], normalized, period, {
        nowSec,
        limit: MAX_CACHED_CANDLES,
      });
      const grewHistory = merged.length > beforeCount + 1;
      if (merged.length > 0) {
        historyCache.set(cacheKey, {
          fetchedAtMs: merged.length >= targetForPeriod ? Date.now() : (curCached?.fetchedAtMs ?? Date.now()),
          updatedAtMs: Math.max(curCached?.updatedAtMs ?? 0, Date.now()),
          lastBackfillAttemptMs: grewHistory ? Date.now() - BACKFILL_COOLDOWN_MS + BACKFILL_STEP_DELAY_MS : Date.now(),
          candles: merged,
          lastData: upstream.data,
        });
      }

      if (merged.length >= targetForPeriod) {
        shortHistoryRetryAfter.delete(cacheKey);
        historyPlateauUntil.delete(cacheKey);
      } else if (grewHistory && !useTipRefresh) {
        // Keep stepping smoothly right away until we hit target real bars for this timeframe
        shortHistoryRetryAfter.delete(cacheKey);
        historyPlateauUntil.delete(cacheKey);
        backfillQueue.push({ symbol, marketType, period, cacheKey, refreshOnly: false });
      } else {
        const spec = getMtfSpecByPeriod(period);
        const backoffMs =
          merged.length < 35 && normalized.length > 0 && !grewHistory
            ? PLATEAU_BACKFILL_COOLDOWN_MS
            : merged.length < 35
            ? COLD_HISTORY_BACKOFF_MS
            : period >= 3600 && merged.length >= 25 && spec
            ? spec.ttlMs
            : SHORT_HISTORY_BACKOFF_MS;
        if (backoffMs >= PLATEAU_BACKFILL_COOLDOWN_MS) {
          historyPlateauUntil.set(cacheKey, Date.now() + backoffMs);
        }
        shortHistoryRetryAfter.set(cacheKey, Date.now() + backoffMs);
      }
    } catch {
      shortHistoryRetryAfter.set(cacheKey, Date.now() + COLD_HISTORY_BACKOFF_MS);
    } finally {
      backfillInFlightKeys.delete(cacheKey);
      releaseCandleSlot();
      if (backfillQueue.length > 0) pumpBackfillQueue(350);
    }
  }

  async function fetchMergedCandles(
    symbol: string,
    marketType: PyQuotexMarketType,
    period: number,
    requestedLimit: number,
    options?: {
      allowBackfill?: boolean;
      forceFresh?: boolean;
      highPriority?: boolean;
      fast?: boolean;
      preferTipOverHistory?: boolean;
      preferFastWarmup?: boolean;
      maxAgeMs?: number;
      historyTimeoutMs?: number;
    }
  ): Promise<{ ok: true; status: number; data: Record<string, unknown> } | { ok: false; status: number; error: string }> {
    const cacheKey = `${symbol}:${marketType}:${period}`;
    const nowMs = Date.now();
    const cached = historyCache.get(cacheKey);
    const forceFresh = Boolean(options?.forceFresh);
    const highPriority = Boolean(options?.highPriority);
    const fast = Boolean(options?.fast);
    const preferTipOverHistory = Boolean(options?.preferTipOverHistory);
    const preferFastWarmup = Boolean(options?.preferFastWarmup);
    const allowBackfill = options?.allowBackfill !== false;
    const plateauUntil = historyPlateauUntil.get(cacheKey) ?? 0;
    const isPlateaued = nowMs < plateauUntil;
    const cacheTtl = options?.maxAgeMs ?? (highPriority ? HIGH_PRIORITY_CACHE_TTL_MS : MERGED_CACHE_TTL_MS);
    const minWarmBars = preferTipOverHistory ? 35 : 120;
    const effectiveCacheTtl =
      !fast && !isPlateaued && cached && cached.candles.length < minWarmBars && requestedLimit >= 60
        ? preferTipOverHistory
          ? Math.min(cacheTtl, 2_000)
          : 0
        : cacheTtl;

    const latestCachedBar =
      cached && cached.candles.length > 0 ? cached.candles[cached.candles.length - 1] : null;
    const nowSec = Math.floor(nowMs / 1000);
    const isCachedTailStale = latestCachedBar
      ? nowSec - latestCachedBar.time > Math.max(period * 2, 140)
      : true;

    // 1. Serve cached candles immediately only when tail is live-fresh (never serve a STALE dataset during warm-up/scan)
    if (
      !forceFresh &&
      cached &&
      cached.candles.length > 0 &&
      !isCachedTailStale &&
      (fast || nowMs - cached.updatedAtMs < effectiveCacheTtl)
    ) {
      if (allowBackfill && !isPlateaued && cached.candles.length < TARGET_CHART_CANDLES) {
        scheduleBackgroundBackfill(symbol, marketType, period, highPriority);
      }
      return buildMergedPayload(
        symbol,
        marketType,
        period,
        cached.candles.slice(-Math.max(requestedLimit, 1)),
        cached.lastData,
        cached.updatedAtMs,
        cached.candles.length
      );
    }

    // 2. Single-flight deduplication per fetch tier so fast=1 preloads never hijack full warm-up probes
    const inFlightKey = `${cacheKey}:${fast ? 'fast' : 'full'}`;
    const existing = inFlightMerged.get(inFlightKey);
    if (existing && !forceFresh) {
      return existing;
    }

    const work = (async (): Promise<
      { ok: true; status: number; data: Record<string, unknown> } | { ok: false; status: number; error: string }
    > => {
      let needsBackfillAfterRelease = false;
      if (!forceFresh || highPriority) {
        lastForegroundFetchAtMs = Date.now();
      }
      const acquired = await acquireCandleSlot(highPriority, preferFastWarmup ? 14_000 : MAX_QUEUE_WAIT_MS);
      if (!acquired) {
        const curCached = historyCache.get(cacheKey);
        if (!forceFresh && curCached && curCached.candles.length > 0) {
          return buildMergedPayload(
            symbol,
            marketType,
            period,
            curCached.candles.slice(-Math.max(requestedLimit, 1)),
            { ...curCached.lastData, staleFallback: true },
            curCached.updatedAtMs,
            curCached.candles.length
          );
        }
        return { ok: false, status: 504, error: 'Live candle queue busy — retrying shortly.' };
      }
      let upstreamTimedOut = false;
      try {
        lastForegroundFetchAtMs = Date.now();
        const curCached = historyCache.get(cacheKey);
        const targetForPeriod = getTargetCandlesForPeriod(period);
        const targetForCall = forceFresh
          ? Math.min(Math.max(requestedLimit, 20), 60)
          : Math.max(requestedLimit, targetForPeriod);
        const hasWarmAnalysisHistory = Boolean(curCached && curCached.candles.length >= 35);
        const isShortHistory = !curCached || curCached.candles.length < targetForPeriod;
        const alreadyProbed = historyInitialTried.has(cacheKey);
        const nowPlateau = Date.now() < (historyPlateauUntil.get(cacheKey) ?? 0);

        let upstream: { ok: true; status: number; data: Record<string, unknown> } | { ok: false; status: number; error: string };
        const histTimeout = options?.historyTimeoutMs ?? HISTORY_TIMEOUT_MS;
        let ranDeepHistory = false;
        if ((preferFastWarmup || highPriority) && !forceFresh && !fast && isShortHistory) {
          // Fast primary load for warm-up and focused chart (~1s via /candles?limit=180);
          // any still-short depth (<180 bars) backfills cleanly in background via /candles/history without freezing the chart.
          upstream = await proxyJson(
            `/api/pyquotex/candles?${new URLSearchParams({
              symbol,
              marketType,
              period: String(period),
              limit: String(Math.min(targetForPeriod, TARGET_CHART_CANDLES)),
            }).toString()}`,
            undefined,
            8_000
          );
          if (!upstream.ok && upstream.error.toLowerCase().includes('timed out')) {
            upstreamTimedOut = true;
          }
        } else {
          const useDeepHistoryRoute =
            !forceFresh &&
            !fast &&
            !nowPlateau &&
            (!hasWarmAnalysisHistory || !preferTipOverHistory) &&
            isShortHistory &&
            targetForCall >= Math.min(120, targetForPeriod);

          if (useDeepHistoryRoute) {
            ranDeepHistory = true;
            historyInitialTried.add(cacheKey);
            const histQs = new URLSearchParams({
              symbol,
              marketType,
              period: String(period),
              limit: String(Math.min(Math.max(targetForCall, targetForPeriod) + 20, MAX_CACHED_CANDLES)),
            });
            upstream = await proxyJson(
              `/api/pyquotex/candles/history?${histQs.toString()}`,
              undefined,
              histTimeout
            );
            if (!upstream.ok && upstream.error.toLowerCase().includes('timed out')) {
              upstreamTimedOut = true;
            }
            if (!upstream.ok && !upstreamTimedOut && upstream.status !== 400) {
              const tipQs = new URLSearchParams({
                symbol,
                marketType,
                period: String(period),
                limit: String(Math.min(targetForCall, 120)),
              });
              upstream = await proxyJson(`/api/pyquotex/candles?${tipQs.toString()}`, undefined, 7_500);
            }
          } else {
            const latestCachedSec =
              curCached && curCached.candles.length > 0
                ? curCached.candles[curCached.candles.length - 1].time
                : null;
            const gapBarsFromCache =
              latestCachedSec !== null
                ? Math.max(0, Math.floor((Math.floor(Date.now() / 1000) - latestCachedSec) / Math.max(period, 1)))
                : 0;
            const defaultTip = forceFresh
              ? targetForCall
              : nowPlateau || preferTipOverHistory
              ? isShortHistory
                ? 45
                : 35
              : isShortHistory
              ? 120
              : 35;
            const tipLimit =
              !forceFresh && gapBarsFromCache > 20
                ? Math.min(targetForPeriod, Math.max(defaultTip, gapBarsFromCache + 15))
                : defaultTip;
            const qs = new URLSearchParams({
              symbol,
              marketType,
              period: String(period),
              limit: String(tipLimit),
            });
            upstream = await proxyJson(
              `/api/pyquotex/candles?${qs.toString()}`,
              undefined,
              REQUEST_TIMEOUT_MS
            );
          }
        }

        if (!upstream.ok) {
          shortHistoryRetryAfter.set(cacheKey, Date.now() + COLD_HISTORY_BACKOFF_MS);
          if (
            !forceFresh &&
            curCached &&
            curCached.candles.length > 0 &&
            Date.now() - curCached.updatedAtMs < STALE_FALLBACK_MAX_MS
          ) {
            return buildMergedPayload(
              symbol,
              marketType,
              period,
              curCached.candles.slice(-Math.max(requestedLimit, 1)),
              { ...curCached.lastData, staleFallback: true },
              curCached.updatedAtMs,
              curCached.candles.length
            );
          }
          return upstream;
        }

        let primaryRawList = Array.isArray(upstream.data.candles) ? upstream.data.candles : [];
        let recvMs =
          typeof upstream.data.receivedAtTimestamp === 'number'
            ? upstream.data.receivedAtTimestamp
            : Date.now();
        let nowSec = Math.floor(recvMs / 1000);
        let normalized = normalizePyQuotexCandles(primaryRawList, period, { receivedAtMs: recvMs, nowSec });

        let merged = mergePyQuotexCandles(curCached?.candles ?? [], normalized, period, {
          nowSec,
          limit: MAX_CACHED_CANDLES,
        });

        // If tip route succeeded cleanly on an unprobed short cache (<10 bars), recover immediately via deep history (never stack during warmup=1)
        if (!preferFastWarmup && !forceFresh && !fast && !ranDeepHistory && !alreadyProbed && merged.length < 10 && targetForCall >= 60) {
          historyInitialTried.add(cacheKey);
          const recoveryQs = new URLSearchParams({
            symbol,
            marketType,
            period: String(period),
            limit: String(Math.min(Math.max(targetForCall, targetForPeriod) + 20, MAX_CACHED_CANDLES)),
          });
          const histRecovery = await proxyJson(
            `/api/pyquotex/candles/history?${recoveryQs.toString()}`,
            undefined,
            histTimeout
          );
          if (histRecovery.ok && Array.isArray(histRecovery.data.candles)) {
            const hRecvMs =
              typeof histRecovery.data.receivedAtTimestamp === 'number'
                ? histRecovery.data.receivedAtTimestamp
                : Date.now();
            const hNowSec = Math.floor(hRecvMs / 1000);
            const hNorm = normalizePyQuotexCandles(histRecovery.data.candles, period, {
              receivedAtMs: hRecvMs,
              nowSec: hNowSec,
            });
            const hMerged = mergePyQuotexCandles(merged, hNorm, period, {
              nowSec: hNowSec,
              limit: MAX_CACHED_CANDLES,
            });
            if (hMerged.length > merged.length) {
              merged = hMerged;
              normalized = hNorm;
              recvMs = hRecvMs;
              nowSec = hNowSec;
              upstream = histRecovery;
            }
          }
        }

        if (merged.length > 0) {
          historyCache.set(cacheKey, {
            fetchedAtMs: merged.length >= targetForPeriod ? Date.now() : (curCached?.fetchedAtMs ?? Date.now()),
            updatedAtMs: Date.now(),
            lastBackfillAttemptMs: ranDeepHistory ? Date.now() - BACKFILL_COOLDOWN_MS + BACKFILL_STEP_DELAY_MS : (curCached?.lastBackfillAttemptMs ?? 0),
            candles: merged,
            lastData: upstream.data,
          });
        }

        const beforeLen = curCached?.candles.length ?? 0;
        const grewFromDeep = ranDeepHistory && merged.length > beforeLen + 1;
        if (merged.length >= targetForPeriod) {
          shortHistoryRetryAfter.delete(cacheKey);
          historyPlateauUntil.delete(cacheKey);
        } else if (ranDeepHistory && !grewFromDeep && merged.length >= 6 && merged.length < 35) {
          // Only cool down after a REAL /candles/history call ran and returned no additional bars
          historyPlateauUntil.set(cacheKey, Date.now() + PLATEAU_BACKFILL_COOLDOWN_MS);
          shortHistoryRetryAfter.set(cacheKey, Date.now() + PLATEAU_BACKFILL_COOLDOWN_MS);
        } else if (allowBackfill && !forceFresh && merged.length < targetForPeriod) {
          needsBackfillAfterRelease = true;
        }

        return buildMergedPayload(
          symbol,
          marketType,
          period,
          merged.slice(-Math.max(requestedLimit, 1)),
          upstream.data,
          recvMs,
          normalized.length
        );
      } finally {
        if (upstreamTimedOut) {
          // Brief pause before releasing single-flight slot so remote Python's _candle_lock drains cleanly
          await new Promise((r) => setTimeout(r, preferFastWarmup ? 500 : 1_200));
        }
        releaseCandleSlot();
        inFlightMerged.delete(inFlightKey);
        if (needsBackfillAfterRelease && !preferFastWarmup) {
          scheduleBackgroundBackfill(symbol, marketType, period, highPriority);
        } else if (needsBackfillAfterRelease && preferFastWarmup) {
          // Queue gently behind active warm-up (quiet gate keeps slot clear until warm-up finishes)
          scheduleBackgroundBackfill(symbol, marketType, period, false);
        } else if (backfillQueue.length > 0) {
          pumpBackfillQueue(250);
        }
      }
    })();

    inFlightMerged.set(inFlightKey, work);
    return work;
  }

  async function proxyJson(
    pathWithQuery: string,
    init?: RequestInit,
    timeoutMs: number = REQUEST_TIMEOUT_MS
  ): Promise<{ ok: true; status: number; data: Record<string, unknown> } | { ok: false; status: number; error: string }> {
    if (!config.serviceUrl) {
      return {
        ok: false,
        status: 503,
        error: 'PYQUOTEX_SERVICE_URL is not configured on the Node.js backend.',
      };
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(`${config.serviceUrl}${pathWithQuery}`, {
        ...init,
        signal: controller.signal,
        headers: {
          ...authHeaders(),
          ...(init?.headers ?? {}),
        },
      });
      const text = await response.text();
      let parsed: Record<string, unknown> = {};
      try {
        parsed = text ? (JSON.parse(text) as Record<string, unknown>) : {};
      } catch {
        parsed = { detail: scrubSensitive(text || 'Invalid JSON from PyQuotex service') };
      }
      if (!response.ok) {
        const detail =
          typeof parsed.detail === 'string'
            ? parsed.detail
            : typeof parsed.error === 'string'
            ? parsed.error
            : `Upstream PyQuotex service returned HTTP ${response.status}.`;
        return { ok: false, status: response.status, error: scrubSensitive(detail) };
      }
      return { ok: true, status: response.status, data: parsed };
    } catch (err) {
      const msg =
        err instanceof Error && err.name === 'AbortError'
          ? 'PyQuotex Python service request timed out.'
          : 'PyQuotex Python service is unreachable. Start pyquotex_service on Python 3.12+ and set PYQUOTEX_SERVICE_URL.';
      return { ok: false, status: 503, error: msg };
    } finally {
      clearTimeout(timer);
    }
  }

  // Independent enable/disable toggle (never impacts OTCFeed or Biquote)
  app.post('/api/pyquotex/toggle', (req: Request, res: Response) => {
    if (!isSameOrigin(req)) {
      res.status(403).json({ ok: false, error: 'Cross-origin request rejected.' });
      return;
    }
    if (typeof req.body?.enabled !== 'boolean') {
      res.status(400).json({ ok: false, error: 'Body must contain boolean "enabled".' });
      return;
    }
    config.enabled = req.body.enabled;
    res.json({
      ok: true,
      enabled: config.enabled,
      serviceConfigured: Boolean(config.serviceUrl),
    });
  });

  app.get('/api/pyquotex/status', async (_req: Request, res: Response) => {
    const base = {
      provider: 'pyquotex',
      enabled: config.enabled,
      serviceConfigured: Boolean(config.serviceUrl),
      apiTokenConfigured: Boolean(config.apiToken),
      supportedPeriods: [...PYQUOTEX_SUPPORTED_PERIODS],
      orderExecutionEnabled: false,
      credentialsExposedToClient: false,
    };

    if (!config.enabled) {
      res.json({
        ...base,
        status: 'DISABLED',
        authState: 'DISABLED',
        connected: false,
        dataAvailable: false,
        otpRequired: false,
        error: 'PyQuotex connector is disabled. Enable it on this page or set PYQUOTEX_ENABLED=true.',
      });
      return;
    }

    if (!config.serviceUrl) {
      res.json({
        ...base,
        status: 'NOT_CONFIGURED',
        authState: 'NOT_CONFIGURED',
        connected: false,
        dataAvailable: false,
        otpRequired: false,
        error:
          'PYQUOTEX_SERVICE_URL is not configured yet. Deploy /pyquotex_service/ on Render or Railway and add its public HTTPS URL plus the shared PYQUOTEX_API_TOKEN to backend Secrets.',
      });
      return;
    }

    const upstream = await proxyJson('/api/pyquotex/status');
    if (!upstream.ok) {
      const isTokenErr = upstream.status === 401 || upstream.status === 403;
      res.json({
        ...base,
        status: isTokenErr ? 'TOKEN_AUTH_FAILED' : 'SERVICE_UNREACHABLE',
        authState: isTokenErr ? 'TOKEN_MISMATCH' : 'UNREACHABLE',
        connected: false,
        dataAvailable: false,
        otpRequired: false,
        error: isTokenErr
          ? 'Backend-to-backend token mismatch (HTTP ' + upstream.status + '). Ensure PYQUOTEX_API_TOKEN matches on both services.'
          : upstream.error,
      });
      return;
    }

    // Explicitly whitelist safe status fields (never forward raw tokens/cookies/SSID)
    const d = upstream.data;
    res.json({
      ...base,
      libraryInstalled: Boolean(d.libraryInstalled),
      credentialsConfigured: Boolean(d.credentialsConfigured),
      authState: typeof d.authState === 'string' ? d.authState : 'DISCONNECTED',
      accountMode: typeof d.accountMode === 'string' ? d.accountMode : 'PRACTICE',
      status: typeof d.status === 'string' ? d.status : 'DISCONNECTED',
      connected: Boolean(d.connected),
      dataAvailable: Boolean(d.dataAvailable),
      lastDataAt: typeof d.lastDataAt === 'number' ? d.lastDataAt : null,
      reconnectAttempts: typeof d.reconnectAttempts === 'number' ? d.reconnectAttempts : 0,
      otpRequired: Boolean(d.otpRequired),
      otpHint: typeof d.otpHint === 'string' ? d.otpHint : null,
      lastConnectedAt: typeof d.lastConnectedAt === 'number' ? d.lastConnectedAt : null,
      lastUpdateAt: typeof d.lastUpdateAt === 'number' ? d.lastUpdateAt : null,
      activeStreamCount: typeof d.activeStreamCount === 'number' ? d.activeStreamCount : 0,
      error: typeof d.error === 'string' ? scrubSensitive(d.error) : null,
    });
  });

  // Safe backend-to-backend connectivity & auth verification endpoint (never exposes secrets or URLs)
  app.get('/api/pyquotex/verify', async (_req: Request, res: Response) => {
    const result = {
      enabled: config.enabled,
      serviceConfigured: Boolean(config.serviceUrl),
      apiTokenConfigured: Boolean(config.apiToken),
      healthOk: false,
      backendAuthOk: false,
      quotexConnected: false,
      dataAvailable: false,
      status: 'NOT_CONFIGURED' as string,
      error: null as string | null,
    };

    if (!config.enabled) {
      result.status = 'DISABLED';
      result.error = 'PYQUOTEX_ENABLED is false.';
      res.json(result);
      return;
    }
    if (!config.serviceUrl) {
      result.status = 'NOT_CONFIGURED';
      result.error = 'PYQUOTEX_SERVICE_URL is not configured yet.';
      res.json(result);
      return;
    }

    const health = await proxyJson('/health');
    result.healthOk = health.ok;
    if (!health.ok) {
      result.status = 'SERVICE_UNREACHABLE';
      result.error = health.error;
      res.json(result);
      return;
    }

    const statusCheck = await proxyJson('/api/pyquotex/status');
    if (!statusCheck.ok) {
      const isTokenErr = statusCheck.status === 401 || statusCheck.status === 403;
      result.status = isTokenErr ? 'TOKEN_AUTH_FAILED' : 'SERVICE_UNREACHABLE';
      result.error = isTokenErr
        ? 'Shared PYQUOTEX_API_TOKEN was rejected by the Python service (HTTP ' + statusCheck.status + ').'
        : statusCheck.error;
      res.json(result);
      return;
    }

    result.backendAuthOk = true;
    result.quotexConnected = Boolean(statusCheck.data.connected);
    result.dataAvailable = Boolean(statusCheck.data.dataAvailable);
    result.status = typeof statusCheck.data.status === 'string' ? statusCheck.data.status : 'DISCONNECTED';
    result.error = typeof statusCheck.data.error === 'string' ? scrubSensitive(statusCheck.data.error) : null;
    res.json(result);
  });

  app.get('/api/pyquotex/markets', async (req: Request, res: Response) => {
    const requestedType = req.query.marketType ? parseMarketType(req.query.marketType) : null;
    if (req.query.marketType && !requestedType) {
      res.status(400).json({ ok: false, error: 'marketType must be REAL or OTC.' });
      return;
    }

    const fallbackLists = getDefaultPyQuotexMarketLists();
    if (!config.enabled || !config.serviceUrl) {
      res.json({
        ok: false,
        source: 'pyquotex',
        status: !config.enabled ? 'DISABLED' : 'NOT_CONFIGURED',
        liveCatalogue: false,
        realMarkets: requestedType === 'OTC' ? [] : fallbackLists.realMarkets,
        otcMarkets: requestedType === 'REAL' ? [] : fallbackLists.otcMarkets,
        realCount: requestedType === 'OTC' ? 0 : fallbackLists.realMarkets.length,
        otcCount: requestedType === 'REAL' ? 0 : fallbackLists.otcMarkets.length,
        error: !config.enabled
          ? 'PyQuotex is disabled. Showing preserved Real and OTC reference market lists separately.'
          : 'PyQuotex backend service not configured. Showing preserved Real and OTC reference market lists separately.',
      });
      return;
    }

    const qs = requestedType ? `?marketType=${encodeURIComponent(requestedType)}` : '';
    const upstream = await proxyJson(`/api/pyquotex/markets${qs}`);
    if (!upstream.ok) {
      res.json({
        ok: false,
        source: 'pyquotex',
        status: 'SERVICE_UNREACHABLE',
        liveCatalogue: false,
        realMarkets: requestedType === 'OTC' ? [] : fallbackLists.realMarkets,
        otcMarkets: requestedType === 'REAL' ? [] : fallbackLists.otcMarkets,
        realCount: requestedType === 'OTC' ? 0 : fallbackLists.realMarkets.length,
        otcCount: requestedType === 'REAL' ? 0 : fallbackLists.otcMarkets.length,
        error: upstream.error,
      });
      return;
    }

    const upstreamData = upstream.data;
    if (!upstreamData.ok) {
      res.json({
        ...upstreamData,
        liveCatalogue: false,
        realMarkets: requestedType === 'OTC' ? [] : fallbackLists.realMarkets,
        otcMarkets: requestedType === 'REAL' ? [] : fallbackLists.otcMarkets,
        realCount: requestedType === 'OTC' ? 0 : fallbackLists.realMarkets.length,
        otcCount: requestedType === 'REAL' ? 0 : fallbackLists.otcMarkets.length,
      });
      return;
    }

    res.json({ ...upstreamData, liveCatalogue: true });
  });

  app.get('/api/pyquotex/candles', async (req: Request, res: Response) => {
    const symbol = typeof req.query.symbol === 'string' ? req.query.symbol : '';
    const marketType = parseMarketType(req.query.marketType);
    if (!marketType) {
      res.status(400).json({ ok: false, error: 'marketType query parameter must be REAL or OTC.' });
      return;
    }
    const check = validatePyQuotexSymbolAndCategory(symbol, marketType);
    if (!check.ok) {
      res.status(400).json({ ok: false, error: check.error });
      return;
    }
    const period = parsePeriod(req.query.period);
    if (!isValidPyQuotexPeriod(Number(req.query.period ?? 60))) {
      res.status(400).json({
        ok: false,
        error: `Invalid period. Supported seconds: ${PYQUOTEX_SUPPORTED_PERIODS.join(', ')}.`,
      });
      return;
    }
    const limit = parseLimit(req.query.limit);

    if (!config.enabled || !config.serviceUrl) {
      res.json({
        ok: false,
        source: 'pyquotex',
        symbol: check.symbol,
        marketType: check.marketType,
        period,
        qualityStatus: !config.enabled ? 'DISABLED' : 'SERVICE_UNREACHABLE',
        candles: [],
        candleCount: 0,
        error: !config.enabled
          ? 'PyQuotex connector is disabled.'
          : 'PYQUOTEX_SERVICE_URL is not configured.',
      });
      return;
    }

    const explicitNoBackfill = req.query.backfill === '0' || req.query.backfill === 'false';
    const forceFresh = req.query.fresh === '1' || req.query.fresh === 'true';
    const allowBackfill = !forceFresh && !explicitNoBackfill;
    const highPriority = req.query.priority === 'high';
    const fast = req.query.fast === '1' || req.query.fast === 'true';
    const targetForPeriod = getTargetCandlesForPeriod(period);
    const upstream = await fetchMergedCandles(
      check.symbol,
      check.marketType,
      period,
      forceFresh ? Math.max(limit, 20) : Math.max(limit, targetForPeriod),
      { allowBackfill, forceFresh, highPriority, fast }
    );
    if (!upstream.ok) {
      res.json({
        ok: false,
        source: 'pyquotex',
        symbol: check.symbol,
        marketType: check.marketType,
        period,
        qualityStatus: 'SERVICE_UNREACHABLE',
        candles: [],
        candleCount: 0,
        error: upstream.error,
      });
      return;
    }

    // For higher timeframes (5m/15m/30m/1h/4h), if upstream returned fewer than 20 bars,
    // supplement cleanly from validated 1m OHLC aggregation (never fabricating bars).
    let responsePayload = upstream.data;
    const upstreamCandles = Array.isArray(responsePayload.candles)
      ? (responsePayload.candles as ReturnType<typeof normalizePyQuotexCandles>)
      : [];
    if (period > 60 && upstreamCandles.length < 20) {
      let m1Entry = historyCache.get(`${check.symbol}:${check.marketType}:60`);
      if ((!m1Entry || m1Entry.candles.length < 120) && !forceFresh) {
        await fetchMergedCandles(check.symbol, check.marketType, 60, TARGET_CHART_CANDLES, {
          allowBackfill: true,
          highPriority,
          fast: false,
        });
        m1Entry = historyCache.get(`${check.symbol}:${check.marketType}:60`);
      }
      if (m1Entry && m1Entry.candles.length >= 10) {
        const recvMs =
          typeof responsePayload.receivedAtTimestamp === 'number'
            ? responsePayload.receivedAtTimestamp
            : m1Entry.updatedAtMs;
        const nowSec = Math.floor(recvMs / 1000);
        const aggregated = aggregateCandlesToTimeframe(m1Entry.candles, period, nowSec).map((bar) => ({
          time: bar.time,
          candleStartTimestamp: bar.time,
          open: bar.open,
          high: bar.high,
          low: bar.low,
          close: bar.close,
          volume: null,
          period,
          complete: bar.complete,
          latestPrice: bar.close,
          sourceTimestamp: bar.time,
          receivedAtTimestamp: recvMs,
          openSource: 'BROKER' as const,
        }));
        const combinedHtf = mergePyQuotexCandles(aggregated, upstreamCandles, period, {
          nowSec,
          limit: MAX_CACHED_CANDLES,
        });
        if (combinedHtf.length > upstreamCandles.length) {
          responsePayload = buildMergedPayload(
            check.symbol,
            check.marketType,
            period,
            combinedHtf.slice(-Math.max(limit, 1)),
            { ...responsePayload, ok: true },
            recvMs,
            upstreamCandles.length
          ).data;
        }
      }
    }

    if (period === 60 && allowBackfill && (highPriority || !fast)) {
      enqueueHtfWarmup(check.symbol, check.marketType, 60, highPriority);
    }

    const finalPayloadCandles = Array.isArray(responsePayload.candles)
      ? (responsePayload.candles as ReturnType<typeof normalizePyQuotexCandles>)
      : upstreamCandles;
    if (finalPayloadCandles.length > 0) {
      const mtfRecvMs =
        typeof responsePayload.receivedAtTimestamp === 'number'
          ? responsePayload.receivedAtTimestamp
          : Date.now();
      const mtfNowSec = Math.floor(mtfRecvMs / 1000);
      const m1Cached = historyCache.get(`${check.symbol}:${check.marketType}:60`);
      const m1Override =
        period === 60 && m1Cached && m1Cached.candles.length > finalPayloadCandles.length
          ? m1Cached.candles.map((c) => ({
              time: c.time,
              open: c.open,
              high: c.high,
              low: c.low,
              close: c.close,
              complete: c.complete,
            }))
          : undefined;
      const simpleBaseCandles = finalPayloadCandles.map((c) => ({
        time: c.time,
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
        complete: c.complete,
      }));
      const mtf = resolveMultiTimeframeCandles(
        check.symbol,
        check.marketType,
        simpleBaseCandles,
        period,
        mtfNowSec,
        mtfRecvMs,
        false,
        m1Override
      );
      responsePayload = {
        ...responsePayload,
        mtfStatus: mtf.mtfStatus,
        mtfSummary: mtf.mtfSummary,
      };
    }

    res.json(responsePayload);
  });

  function resolveMultiTimeframeCandles(
    symbol: string,
    marketType: PyQuotexMarketType,
    baseCandles: Candle[],
    basePeriod: number,
    nowSec: number,
    recvMs: number,
    enqueueWarmup = true,
    fullM1CandlesOverride?: Candle[]
  ) {
    if (enqueueWarmup) {
      enqueueHtfWarmup(symbol, marketType, basePeriod);
    }

    const toSimple = (c: { time: number; open: number; high: number; low: number; close: number; complete: boolean }): Candle => ({
      time: c.time,
      open: c.open,
      high: c.high,
      low: c.low,
      close: c.close,
      complete: c.complete,
    });

    const m1Cache = historyCache.get(`${symbol}:${marketType}:60`);
    const overrideM1 =
      fullM1CandlesOverride && fullM1CandlesOverride.length >= baseCandles.length
        ? fullM1CandlesOverride
        : null;
    const m1Candles: Candle[] =
      overrideM1
        ? overrideM1
        : basePeriod === 60
        ? m1Cache && m1Cache.candles.length > baseCandles.length
          ? m1Cache.candles.map(toSimple)
          : baseCandles
        : m1Cache && m1Cache.candles.length > 0
        ? m1Cache.candles.map(toSimple)
        : [];
    const m1UpdatedAtMs =
      basePeriod === 60 ? recvMs : (m1Cache?.updatedAtMs ?? null);

    const resolvedMap: Record<'m1' | 'm5' | 'm15' | 'm30' | 'h1' | 'h4', Candle[]> = {
      m1: m1Candles,
      m5: [],
      m15: [],
      m30: [],
      h1: [],
      h4: [],
    };
    const mtfStatus: MtfTimeframeStatus[] = [];

    for (const spec of MTF_TIMEFRAME_SPECS) {
      if (spec.period === 60) {
        const trend = m1Candles.length >= 10 ? determineTrend(m1Candles) : 'RANGING';
        mtfStatus.push({
          key: spec.key,
          period: spec.period,
          label: spec.label,
          candleCount: m1Candles.length,
          targetCandles: spec.targetCandles,
          source: m1Candles.length > 0 ? 'PYQUOTEX_LIVE' : 'WARMING',
          trend,
          sufficientForTrend: m1Candles.length >= 10,
          updatedAtMs: m1UpdatedAtMs,
        });
        continue;
      }

      if (spec.period === basePeriod) {
        resolvedMap[spec.key] = baseCandles;
        const trend = baseCandles.length >= 10 ? determineTrend(baseCandles) : 'RANGING';
        mtfStatus.push({
          key: spec.key,
          period: spec.period,
          label: spec.label,
          candleCount: baseCandles.length,
          targetCandles: spec.targetCandles,
          source: baseCandles.length > 0 ? 'PYQUOTEX_LIVE' : 'WARMING',
          trend,
          sufficientForTrend: baseCandles.length >= 10,
          updatedAtMs: recvMs,
        });
        continue;
      }

      const cached = historyCache.get(`${symbol}:${marketType}:${spec.period}`);
      const upstreamCandles = cached ? cached.candles.map(toSimple) : [];
      const resampledCandles =
        m1Candles.length > 0 ? aggregateCandlesToTimeframe(m1Candles, spec.period, nowSec) : [];

      const picked = selectBestMtfCandles({
        upstreamCandles,
        upstreamUpdatedAtMs: cached?.updatedAtMs ?? null,
        resampledCandles,
        resampledUpdatedAtMs: m1UpdatedAtMs,
        minTrendBars: 10,
      });

      resolvedMap[spec.key] = picked.candles;
      const trend = picked.candles.length >= 10 ? determineTrend(picked.candles) : 'RANGING';
      mtfStatus.push({
        key: spec.key,
        period: spec.period,
        label: spec.label,
        candleCount: picked.candles.length,
        targetCandles: spec.targetCandles,
        source: picked.source,
        trend,
        sufficientForTrend: picked.candles.length >= 10,
        updatedAtMs: picked.updatedAtMs,
      });
    }

    const candlesByTf = buildMultiTimeframeFromValidated(
      resolvedMap.m1.length > 0 ? resolvedMap.m1 : baseCandles,
      {
        m5: resolvedMap.m5,
        m15: resolvedMap.m15,
        m30: resolvedMap.m30,
        h1: resolvedMap.h1,
        h4: resolvedMap.h4,
      }
    );

    const trends: Record<'1m' | '5m' | '15m' | '30m' | '1h' | '4h', TrendState> = {
      '1m': mtfStatus.find((s) => s.key === 'm1')?.trend ?? 'RANGING',
      '5m': mtfStatus.find((s) => s.key === 'm5')?.trend ?? 'RANGING',
      '15m': mtfStatus.find((s) => s.key === 'm15')?.trend ?? 'RANGING',
      '30m': mtfStatus.find((s) => s.key === 'm30')?.trend ?? 'RANGING',
      '1h': mtfStatus.find((s) => s.key === 'h1')?.trend ?? 'RANGING',
      '4h': mtfStatus.find((s) => s.key === 'h4')?.trend ?? 'RANGING',
    };

    const blueprintTrends: Partial<Record<'1m' | '5m' | '15m' | '30m' | '1h' | '4h', TrendState>> = {};
    for (const s of mtfStatus) {
      if (s.sufficientForTrend) {
        blueprintTrends[s.label] = s.trend;
      }
    }

    const mtfSummary = {
      totalTimeframes: MTF_TIMEFRAME_SPECS.length,
      liveCount: mtfStatus.filter((s) => s.source === 'PYQUOTEX_LIVE').length,
      resampledCount: mtfStatus.filter((s) => s.source === 'RESAMPLED_1M').length,
      warmingCount: mtfStatus.filter((s) => s.source === 'WARMING').length,
      readyForTrendCount: mtfStatus.filter((s) => s.sufficientForTrend).length,
    };

    return {
      candlesByTf,
      higherTimeframeCandles: {
        m5: resolvedMap.m5,
        m15: resolvedMap.m15,
        m30: resolvedMap.m30,
        h1: resolvedMap.h1,
        h4: resolvedMap.h4,
      },
      trends,
      blueprintTrends,
      mtfStatus,
      mtfSummary,
    };
  }

  app.get('/api/pyquotex/price', async (req: Request, res: Response) => {
    const symbol = typeof req.query.symbol === 'string' ? req.query.symbol : '';
    const marketType = parseMarketType(req.query.marketType);
    if (!marketType) {
      res.status(400).json({ ok: false, error: 'marketType must be REAL or OTC.' });
      return;
    }
    const check = validatePyQuotexSymbolAndCategory(symbol, marketType);
    if (!check.ok) {
      res.status(400).json({ ok: false, error: check.error });
      return;
    }
    const period = parsePeriod(req.query.period);

    if (!config.enabled || !config.serviceUrl) {
      res.json({
        ok: false,
        source: 'pyquotex',
        symbol: check.symbol,
        marketType: check.marketType,
        error: !config.enabled ? 'PyQuotex connector is disabled.' : 'PyQuotex service is not configured.',
      });
      return;
    }

    const qs = new URLSearchParams({
      symbol: check.symbol,
      marketType: check.marketType,
      period: String(period),
    });
    const upstream = await proxyJson(`/api/pyquotex/price?${qs.toString()}`);
    if (!upstream.ok) {
      res.json({ ok: false, source: 'pyquotex', symbol: check.symbol, error: upstream.error });
      return;
    }
    res.json(upstream.data);
  });

  app.get('/api/pyquotex/sentiment', async (req: Request, res: Response) => {
    const symbol = typeof req.query.symbol === 'string' ? req.query.symbol : '';
    const marketType = parseMarketType(req.query.marketType);
    if (!marketType) {
      res.status(400).json({ ok: false, error: 'marketType must be REAL or OTC.' });
      return;
    }
    const check = validatePyQuotexSymbolAndCategory(symbol, marketType);
    if (!check.ok) {
      res.status(400).json({ ok: false, error: check.error });
      return;
    }
    const period = parsePeriod(req.query.period);

    if (!config.enabled || !config.serviceUrl) {
      res.json({
        ok: false,
        source: 'pyquotex',
        symbol: check.symbol,
        marketType: check.marketType,
        isExchangeVolume: false,
        error: !config.enabled ? 'PyQuotex connector is disabled.' : 'PyQuotex service is not configured.',
      });
      return;
    }

    const qs = new URLSearchParams({
      symbol: check.symbol,
      marketType: check.marketType,
      period: String(period),
    });
    const upstream = await proxyJson(`/api/pyquotex/sentiment?${qs.toString()}`);
    if (!upstream.ok) {
      res.json({
        ok: false,
        source: 'pyquotex',
        symbol: check.symbol,
        isExchangeVolume: false,
        error: upstream.error,
      });
      return;
    }
    res.json(upstream.data);
  });

  // Read-only verification route: feeds ONLY validated PyQuotex candles into unmodified analyzeOtcMarket()
  app.get('/api/pyquotex/analyze-preview', async (req: Request, res: Response) => {
    const symbol = typeof req.query.symbol === 'string' ? req.query.symbol : '';
    const marketType = parseMarketType(req.query.marketType);
    if (!marketType) {
      res.status(400).json({ ok: false, error: 'marketType must be REAL or OTC.' });
      return;
    }
    const check = validatePyQuotexSymbolAndCategory(symbol, marketType);
    if (!check.ok) {
      res.status(400).json({ ok: false, error: check.error });
      return;
    }
    if (!config.enabled || !config.serviceUrl) {
      res.json({
        ok: false,
        engineBlocked: true,
        qualityStatus: !config.enabled ? 'DISABLED' : 'SERVICE_UNREACHABLE',
        error: 'Analysis refused: PyQuotex live feed is disabled or service is unreachable.',
      });
      return;
    }

    const period = parsePeriod(req.query.period);
    const minConfidenceRaw = Number(req.query.minConfidence ?? 68);
    const minConfidence = Number.isFinite(minConfidenceRaw)
      ? Math.max(50, Math.min(95, Math.floor(minConfidenceRaw)))
      : 68;
    const isWarmup = req.query.warmup === '1' || req.query.warmup === 'true';
    if (isWarmup) {
      lastWarmupAtMs = Date.now();
    }

    const previewCacheKey = `${check.symbol}:${check.marketType}:${period}`;
    const upstream = await fetchMergedCandles(check.symbol, check.marketType, period, 200, {
      maxAgeMs: isWarmup ? 45_000 : PREVIEW_CACHE_TTL_MS,
      preferTipOverHistory: !isWarmup,
      preferFastWarmup: isWarmup,
      highPriority: isWarmup,
      allowBackfill: true,
      historyTimeoutMs: isWarmup ? 12_000 : 15_000,
    });
    const historyAttempted = historyInitialTried.has(previewCacheKey) || (isWarmup && upstream.ok);
    const historyPlateaued = Date.now() < (historyPlateauUntil.get(previewCacheKey) ?? 0);
    if (!upstream.ok) {
      res.json({
        ok: false,
        engineBlocked: true,
        historyAttempted,
        historyPlateaued,
        qualityStatus: 'SERVICE_UNREACHABLE',
        error: upstream.error,
      });
      return;
    }

    const rawCandles = Array.isArray(upstream.data.candles) ? upstream.data.candles : [];
    const normalized = normalizePyQuotexCandles(rawCandles, period);
    const recvMs =
      typeof upstream.data.receivedAtTimestamp === 'number'
        ? upstream.data.receivedAtTimestamp
        : Date.now();
    const nowSec = Math.floor(recvMs / 1000);

    const upstreamVal = upstream.data.validation as
      | { checks?: Record<string, unknown> }
      | undefined;
    let analysisCandles = normalized;
    let converted = toEngineCandlesFromPyQuotex({
      symbol: check.symbol,
      marketType: check.marketType,
      period,
      candles: analysisCandles,
      connectionActive: Boolean(upstream.data.ok),
      realtimeActive: Boolean(upstreamVal?.checks?.realtimeUpdatesArriving),
      lastRealtimeAtMs: recvMs,
      nowSec,
    });

    // If older historical bars contain a gap, extract the latest strictly contiguous gap-free tail (>=10 bars)
    if (!converted.ok && converted.validation.qualityStatus === 'INCOMPLETE_GAPS' && normalized.length >= 10) {
      let tailStart = normalized.length - 1;
      while (
        tailStart > 0 &&
        normalized[tailStart].time - normalized[tailStart - 1].time === period
      ) {
        tailStart -= 1;
      }
      const contiguousTail = normalized.slice(tailStart);
      if (contiguousTail.length >= 10) {
        const tailConverted = toEngineCandlesFromPyQuotex({
          symbol: check.symbol,
          marketType: check.marketType,
          period,
          candles: contiguousTail,
          connectionActive: Boolean(upstream.data.ok),
          realtimeActive: Boolean(upstreamVal?.checks?.realtimeUpdatesArriving),
          lastRealtimeAtMs: recvMs,
          nowSec,
        });
        if (tailConverted.ok) {
          analysisCandles = contiguousTail;
          converted = tailConverted;
        }
      }
    }

    const fullNormalizedCandles: Candle[] = normalized.map((c) => ({
      time: c.time,
      open: c.open,
      high: c.high,
      low: c.low,
      close: c.close,
      complete: c.complete,
    }));
    const fullCandlesForAnalysis =
      converted.ok && normalized.length > analysisCandles.length
        ? normalized
        : analysisCandles;
    const blueprintCandles: Candle[] =
      converted.ok && fullNormalizedCandles.length > converted.candles.length
        ? fullNormalizedCandles
        : converted.candles;
    const structure = analyzeMarketStructure(fullCandlesForAnalysis, { swingSpan: 2 });

    if (!converted.ok) {
      const blockedSignal = evaluatePyQuotexSignal({
        validation: converted.validation,
        analysis: null,
        structure,
        latestPrice: normalized.length ? normalized[normalized.length - 1].close : null,
        period,
        nowSec,
        minConfidence,
      });
      res.json({
        ok: false,
        engineBlocked: true,
        candleCount: normalized.length,
        historyAttempted,
        historyPlateaued,
        qualityStatus: converted.validation.qualityStatus,
        validation: converted.validation,
        structure,
        signal: blockedSignal,
        error: 'Existing AI engine refused input because PyQuotex data failed validation.',
      });
      return;
    }

    // Use full validated 1m history for MTF status & HTF resampling without queuing 25+ background HTF jobs during scans
    const mtf = resolveMultiTimeframeCandles(
      check.symbol,
      check.marketType,
      converted.candles,
      period,
      nowSec,
      recvMs,
      false,
      period === 60 ? fullNormalizedCandles : undefined
    );

    const card = analyzeOtcMarket({
      symbolInfo: toPyQuotexSymbolInfo(check.symbol, check.marketType, fullCandlesForAnalysis, 85),
      candlesByTf: mtf.candlesByTf,
      delayedMinutes: 0,
      minConfidenceScore: minConfidence,
      minPayoutPct: 65,
      streamConnected: true,
      nowMs: recvMs,
    });

    const analysisSummary: EngineAnalysisSummary = {
      symbol: card.symbol,
      name: card.name,
      bias: card.bias,
      confidenceScore: card.confidenceScore,
      validForSignal: card.validForSignal,
      rejectionReason: card.rejectionReason,
      setupType: card.setupType ?? 'NEUTRAL',
      marketRegime: card.marketRegime,
      candlePsychology: card.candlePsychology,
      strategyCount: card.strategies.length,
      confirmingStrategies: card.confirmingStrategies.slice(0, 6),
      contradictions: card.contradictions.slice(0, 4),
      lastCandleTime: card.lastCandleTime,
      trends: card.trends,
      supportResistanceCondition: card.supportResistanceCondition,
      indicators: {
        rsi9: card.indicators.rsi9,
        ema6: card.indicators.ema6,
        ema18: card.indicators.ema18,
        ema21: card.indicators.ema21,
        macdHistogram: card.indicators.macdHistogram,
        atr14: card.indicators.atr14,
        candlePatternName: card.indicators.candlePattern.name,
      },
    };

    const signal = evaluatePyQuotexSignal({
      validation: converted.validation,
      analysis: analysisSummary,
      structure,
      latestPrice: converted.candles[converted.candles.length - 1]?.close ?? null,
      period,
      nowSec,
      minConfidence,
    });

    const patternSignal = evaluateEnhancedOtcConfluence({
      candles1m: converted.candles,
      trends: {
        '1m': card.trends.m1,
        '5m': card.trends.m5,
        '15m': card.trends.m15,
        '30m': card.trends.m30,
        '1h': card.trends.h1,
        '4h': card.trends.h4,
      },
      structure,
    });

    const proposedForBlueprint: 'CALL' | 'PUT' | 'WAIT' =
      patternSignal && !patternSignal.blockedByTrap && patternSignal.sequenceMatched && patternSignal.direction !== 'NEUTRAL'
        ? patternSignal.direction === 'UP'
          ? 'CALL'
          : 'PUT'
        : card.bias === 'UP'
        ? 'CALL'
        : card.bias === 'DOWN'
        ? 'PUT'
        : patternSignal && !patternSignal.blockedByTrap && patternSignal.direction !== 'NEUTRAL'
        ? patternSignal.direction === 'UP'
          ? 'CALL'
          : 'PUT'
        : 'WAIT';

    const payoutQuery = Number(req.query.payout ?? 80);
    const blueprint = evaluateOtcBlueprintSnapshot({
      candles: blueprintCandles,
      periodSec: period,
      cutoffSec: nowSec,
      payoutPct: Number.isFinite(payoutQuery) && payoutQuery > 0 ? payoutQuery : 80,
      proposedDirection: proposedForBlueprint,
      structure,
      trends: mtf.blueprintTrends,
      rsiValue: card.indicators.rsi9,
    });

    const latestBar = converted.candles[converted.candles.length - 1];
    const prevBar = converted.candles.length >= 2 ? converted.candles[converted.candles.length - 2] : undefined;
    const latestClose = latestBar?.close ?? null;
    res.json({
      ok: true,
      engineBlocked: false,
      engineModified: false,
      candleCount: Math.max(converted.candles.length, fullNormalizedCandles.length),
      historyAttempted,
      historyPlateaued,
      currentPrice: latestClose,
      latestCandleOpen: latestBar?.open ?? null,
      previousCandleClose: prevBar?.close ?? null,
      period,
      validation: converted.validation,
      structure,
      signal,
      analysis: analysisSummary,
      patternSignal,
      blueprint,
      mtfStatus: mtf.mtfStatus,
      mtfSummary: mtf.mtfSummary,
    });
  });

  // Strict 27-point institutional evaluation route returning exact JSON schema (CALL / PUT / NO_TRADE)
  app.get('/api/pyquotex/evaluate', async (req: Request, res: Response) => {
    const symbol = typeof req.query.symbol === 'string' ? req.query.symbol.trim() : '';
    const marketType = parseMarketType(req.query.marketType ?? 'OTC') ?? 'OTC';
    const period = parsePeriod(req.query.period);
    const expiryRaw = Number(req.query.expirySeconds ?? period);
    const expirySeconds = Number.isFinite(expiryRaw) && expiryRaw >= 30 && expiryRaw <= 14400 ? Math.floor(expiryRaw) : period;
    const payoutRaw = req.query.payout !== undefined ? Number(req.query.payout) : null;
    const payoutPct = payoutRaw !== null && Number.isFinite(payoutRaw) && payoutRaw > 0 ? payoutRaw : null;
    const strictLive = String(req.query.strict ?? '0') === '1' || String(req.query.strict ?? '').toLowerCase() === 'true';
    const minScoreRaw = Number(req.query.minScore ?? 85);
    const minEvidenceScore = Number.isFinite(minScoreRaw) ? Math.max(50, Math.min(98, Math.floor(minScoreRaw))) : 85;
    const uid = typeof req.query.uid === 'string' ? req.query.uid.trim() : undefined;
    const aiKnowledge = getSharedAiKnowledgeSnapshot(uid);
    const nowMs = Date.now();

    const check = validatePyQuotexSymbolAndCategory(symbol, marketType);
    if (!check.ok || !config.enabled || !config.serviceUrl) {
      res.json(
        evaluateOtcSignalContract({
          asset: symbol || null,
          marketType,
          marketActive: false,
          candles: [],
          periodSec: period,
          expirySeconds,
          serverNowMs: nowMs,
          payoutPct,
          aiKnowledge,
          minEvidenceScore,
          strictLiveMode: strictLive,
        })
      );
      return;
    }

    const upstream = await fetchMergedCandles(check.symbol, check.marketType, period, 200, {
      maxAgeMs: PREVIEW_CACHE_TTL_MS,
      preferTipOverHistory: true,
      allowBackfill: true,
      historyTimeoutMs: 16_000,
    });

    if (!upstream.ok) {
      res.json(
        evaluateOtcSignalContract({
          asset: check.symbol,
          marketType: check.marketType,
          marketActive: false,
          candles: [],
          periodSec: period,
          expirySeconds,
          serverNowMs: nowMs,
          payoutPct,
          aiKnowledge,
          minEvidenceScore,
          strictLiveMode: strictLive,
        })
      );
      return;
    }

    const rawCandles = Array.isArray(upstream.data.candles) ? upstream.data.candles : [];
    const normalized = normalizePyQuotexCandles(rawCandles, period);
    const recvMs =
      typeof upstream.data.receivedAtTimestamp === 'number'
        ? upstream.data.receivedAtTimestamp
        : nowMs;
    const latencyMs = Math.max(0, nowMs - recvMs);

    const nowSec = Math.floor(nowMs / 1000);
    const engineCandles = normalized.map((c) => ({
      time: c.time,
      open: c.open,
      high: c.high,
      low: c.low,
      close: c.close,
      complete: c.time + period <= nowSec,
    }));

    const mtf = resolveMultiTimeframeCandles(
      check.symbol,
      check.marketType,
      engineCandles,
      period,
      nowSec,
      recvMs,
      true
    );

    const evaluation = evaluateOtcSignalContract({
      asset: check.symbol,
      marketType: check.marketType,
      marketActive: Boolean(upstream.data.ok),
      candles: engineCandles,
      higherTimeframeCandles: mtf.higherTimeframeCandles,
      periodSec: period,
      expirySeconds,
      serverNowMs: nowMs,
      dataLatencyMs: latencyMs,
      payoutPct,
      aiKnowledge,
      minEvidenceScore,
      strictLiveMode: strictLive,
    });

    res.json(evaluation);
  });

  app.post('/api/pyquotex/session-cleanup', async (req: Request, res: Response) => {
    if (!isSameOrigin(req)) {
      res.status(403).json({ ok: false, error: 'Cross-origin request rejected.' });
      return;
    }
    // Preserve warm server and shared Render caches across reloads, mobile backgrounding, and Preview/Published switches
    res.json({ ok: true, clearedKeys: 0, preservedSharedCache: true });
  });

  app.post('/api/pyquotex/reconnect', async (req: Request, res: Response) => {
    if (!isSameOrigin(req)) {
      res.status(403).json({ ok: false, error: 'Cross-origin request rejected.' });
      return;
    }
    if (!config.enabled || !config.serviceUrl) {
      res.status(503).json({ ok: false, error: 'PyQuotex connector is disabled or not configured.' });
      return;
    }
    const upstream = await proxyJson('/api/pyquotex/reconnect', { method: 'POST' });
    if (!upstream.ok) {
      res.status(upstream.status).json({ ok: false, error: upstream.error });
      return;
    }
    res.json({ ok: true, ...upstream.data });
  });

  app.post('/api/pyquotex/auth/otp', async (req: Request, res: Response) => {
    if (!isSameOrigin(req)) {
      res.status(403).json({ ok: false, error: 'Cross-origin request rejected.' });
      return;
    }
    const code = typeof req.body?.code === 'string' ? req.body.code.trim() : '';
    if (!code || code.length < 4 || code.length > 12 || !/^[A-Za-z0-9]+$/.test(code)) {
      res.status(400).json({ ok: false, error: 'Enter a valid 4–12 character OTP code.' });
      return;
    }
    if (!config.enabled || !config.serviceUrl) {
      res.status(503).json({ ok: false, error: 'PyQuotex service is not enabled or configured.' });
      return;
    }
    const upstream = await proxyJson('/api/pyquotex/auth/otp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code }),
    });
    if (!upstream.ok) {
      res.status(upstream.status).json({ ok: false, error: upstream.error });
      return;
    }
    res.json(upstream.data);
  });

  // Register isolated multi-market 5-second pre-entry Sniper Engine reusing live PyQuotex feeds
  registerPyQuotexSniper(app, {
    isEnabled: () => config.enabled,
    isConfigured: () => Boolean(config.serviceUrl),
    fetchMarkets: async () => {
      const upstream = await proxyJson('/api/pyquotex/markets');
      if (!upstream.ok || !upstream.data.ok) {
        const errText = !upstream.ok
          ? upstream.error
          : typeof upstream.data.error === 'string'
          ? upstream.data.error
          : 'Live Quotex market catalogue unavailable.';
        return { ok: false, realMarkets: [], otcMarkets: [], error: errText };
      }
      return {
        ok: true,
        realMarkets: Array.isArray(upstream.data.realMarkets)
          ? (upstream.data.realMarkets as PyQuotexMarketItem[])
          : [],
        otcMarkets: Array.isArray(upstream.data.otcMarkets)
          ? (upstream.data.otcMarkets as PyQuotexMarketItem[])
          : [],
      };
    },
    fetchCandles: async (symbol, marketType, period, limit) => {
      // Yield the single-flight Render candle lock whenever the main dashboard Auto AI scan or chart view is actively fetching
      if (Date.now() - lastForegroundFetchAtMs < 10_000) {
        return { ok: false, error: 'Yielded to active dashboard scan.' };
      }
      const res = await fetchMergedCandles(symbol, marketType, period, Math.min(limit, 200));
      if (!res.ok) return { ok: false, error: res.error };
      return { ok: true, data: res.data };
    },
    isSameOrigin,
  });

  // Register strictly OTC-only Advanced AI Analysis & 5-Strategy Quant Engine (read-only)
  registerOtcQuantRoutes(app, {
    isEnabled: () => config.enabled,
    isConfigured: () => Boolean(config.serviceUrl),
    fetchCandles: async (symbol, marketType, period, limit) => {
      const res = await fetchMergedCandles(symbol, marketType, period, limit);
      if (!res.ok) return { ok: false, error: res.error };
      return { ok: true, data: res.data };
    },
  });

  // WebSocket bridge: /ws/pyquotex/market on Express HTTP server
  const wss = new WebSocketServer({ noServer: true });

  httpServer.on('upgrade', (request: IncomingMessage, socket: Duplex, head: Buffer) => {
    let url: URL;
    try {
      url = new URL(request.url ?? '', `http://${request.headers.host ?? 'localhost'}`);
    } catch {
      return;
    }
    if (url.pathname !== '/ws/pyquotex/market') {
      return; // Leave all other upgrade paths untouched
    }

    wss.handleUpgrade(request, socket, head, (clientWs) => {
      const symbol = url.searchParams.get('symbol') ?? '';
      const marketType = parseMarketType(url.searchParams.get('marketType'));
      const period = parsePeriod(url.searchParams.get('period'));

      if (!marketType) {
        clientWs.send(JSON.stringify({ type: 'error', error: 'marketType must be REAL or OTC.' }));
        clientWs.close(1003, 'Invalid marketType');
        return;
      }
      const check = validatePyQuotexSymbolAndCategory(symbol, marketType);
      if (!check.ok) {
        clientWs.send(JSON.stringify({ type: 'error', error: check.error }));
        clientWs.close(1003, 'Invalid symbol');
        return;
      }

      if (!config.enabled || !config.serviceUrl) {
        clientWs.send(
          JSON.stringify({
            type: 'status',
            source: 'pyquotex',
            connected: false,
            status: !config.enabled ? 'DISABLED' : 'NOT_CONFIGURED',
            error: !config.enabled
              ? 'PyQuotex connector is disabled.'
              : 'PYQUOTEX_SERVICE_URL is not configured.',
            timestamp: Date.now(),
          })
        );
        clientWs.close(1000, 'Unavailable');
        return;
      }

      const wsBase = toWsBaseUrl(config.serviceUrl);
      const qs = new URLSearchParams({
        symbol: check.symbol,
        marketType: check.marketType,
        period: String(period),
      });
      const headers: Record<string, string> = {};
      if (config.apiToken) {
        headers.Authorization = `Bearer ${config.apiToken}`;
      }

      let clientClosed = false;
      let retryTimer: NodeJS.Timeout | null = null;
      let retryDelayMs = 2000;
      let currentUpstream: WebSocket | null = null;

      const sendSafe = (payload: Record<string, unknown>) => {
        if (clientWs.readyState === WebSocket.OPEN) {
          clientWs.send(JSON.stringify(payload));
        }
      };

      const connectUpstream = () => {
        if (clientClosed || clientWs.readyState !== WebSocket.OPEN) return;
        const upstreamWs = new WebSocket(`${wsBase}/ws/pyquotex/market?${qs.toString()}`, { headers });
        currentUpstream = upstreamWs;

        upstreamWs.on('open', () => {
          retryDelayMs = 2000;
        });

        upstreamWs.on('message', (payload) => {
          if (clientWs.readyState === WebSocket.OPEN) {
            clientWs.send(payload.toString());
          }
        });

        upstreamWs.on('error', () => {
          sendSafe({
            type: 'status',
            source: 'pyquotex',
            connected: false,
            status: 'RECONNECTING',
            error: 'PyQuotex Python WebSocket interrupted. Reconnecting automatically...',
            timestamp: Date.now(),
          });
        });

        upstreamWs.on('close', (code) => {
          currentUpstream = null;
          if (clientClosed || clientWs.readyState !== WebSocket.OPEN) return;
          if (code === 1008 || code === 1003) {
            sendSafe({
              type: 'status',
              source: 'pyquotex',
              connected: false,
              status: code === 1008 ? 'TOKEN_AUTH_FAILED' : 'INVALID_PARAMS',
              error:
                code === 1008
                  ? 'WebSocket rejected: verify PYQUOTEX_API_TOKEN matches on both services.'
                  : 'WebSocket rejected: invalid market symbol or category.',
              timestamp: Date.now(),
            });
            clientWs.close(code, 'Rejected');
            return;
          }
          retryTimer = setTimeout(connectUpstream, retryDelayMs);
          retryDelayMs = Math.min(Math.floor(retryDelayMs * 1.5), 30_000);
        });
      };

      connectUpstream();

      clientWs.on('close', () => {
        clientClosed = true;
        if (retryTimer) {
          clearTimeout(retryTimer);
          retryTimer = null;
        }
        if (
          currentUpstream &&
          (currentUpstream.readyState === WebSocket.OPEN ||
            currentUpstream.readyState === WebSocket.CONNECTING)
        ) {
          currentUpstream.close();
        }
      });
    });
  });
}
