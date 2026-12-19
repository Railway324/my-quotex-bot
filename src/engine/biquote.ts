import type { Candle, QxSymbolInfo } from './types.ts';

export const BIQUOTE_PRIORITY_FOREX_SYMBOLS = [
  'USDJPY',
  'EURJPY',
  'EURUSD',
  'EURGBP',
  'AUDUSD',
  'GBPUSD',
] as const;

export const BIQUOTE_DEFAULT_FX_PAYOUT = 85;
export const BIQUOTE_MAX_LIVE_TICK_AGE_SEC = 180;
export const BIQUOTE_OHLC_HISTORY_LIMIT = 300;
export const BIQUOTE_MIN_VALID_UTC_MS = Date.UTC(2020, 0, 1);

const CANONICAL_FOREX_RE = /^[A-Z]{6}$/;

export interface BiquoteRawSymbol {
  name?: string;
  description?: string;
  exchange?: string;
  type?: string;
  digits?: number;
  tickSize?: number;
  source?: string;
  isActive?: boolean;
  hasData?: boolean;
}

export interface BiquoteRawActive {
  name?: string;
  description?: string;
  type?: string;
  exchange?: string;
  source?: string;
}

export interface BiquoteRawTick {
  symbol?: string;
  description?: string;
  bid?: number;
  ask?: number;
  mid?: number;
  spread?: number;
  last?: number;
  volume?: number;
  high?: number;
  low?: number;
  direction?: string;
  dayDiffPercent?: number;
  timestamp?: string | number;
  time?: string;
  source?: string;
  exchange?: string;
  stale?: boolean;
  quoteAgeSeconds?: number;
  marketState?: string;
  lastQuoteAt?: string;
}

export interface BiquoteRawOhlcBar {
  openTime?: string | number;
  open?: number;
  high?: number;
  low?: number;
  close?: number;
  volume?: number;
  tickVolume?: number;
  isOpen?: boolean;
  backfilled?: boolean;
}

export interface BiquoteTick {
  symbol: string;
  bid: number;
  ask: number;
  mid: number;
  spread: number;
  direction: string;
  timestampIso: string;
  timestampMs: number;
  timestampSec: number;
  receivedAtMs: number;
  source: string;
  marketState: string;
  quoteAgeSeconds: number;
  staleFlag: boolean;
  isStale: boolean;
}

export type BiquoteConnectionState =
  | 'CONNECTED'
  | 'CONNECTING'
  | 'RECONNECTING'
  | 'OFFLINE';

export function formatBiquotePairName(symbol: string): string {
  const clean = symbol.trim().toUpperCase();
  if (CANONICAL_FOREX_RE.test(clean)) {
    return `${clean.slice(0, 3)}/${clean.slice(3, 6)}`;
  }
  return clean;
}

export function normalizeAndValidateBiquoteSymbol(
  rawSymbol: unknown,
  supportedSet?: ReadonlySet<string>
): string | null {
  if (typeof rawSymbol !== 'string') return null;
  const clean = rawSymbol.trim().toUpperCase();
  if (!CANONICAL_FOREX_RE.test(clean)) return null;
  if (supportedSet && !supportedSet.has(clean)) return null;
  return clean;
}

export function filterSupportedForexSymbols(
  rawSymbols: readonly BiquoteRawSymbol[],
  rawActive: readonly BiquoteRawActive[] = []
): BiquoteRawSymbol[] {
  const activeSet = new Set<string>();
  for (const item of rawActive) {
    if (typeof item?.name !== 'string') continue;
    if (item.type && item.type.toLowerCase() !== 'forex') continue;
    const clean = item.name.trim().toUpperCase();
    if (CANONICAL_FOREX_RE.test(clean)) {
      activeSet.add(clean);
    }
  }

  const priorityRank = new Map<string, number>(
    BIQUOTE_PRIORITY_FOREX_SYMBOLS.map((sym, idx) => [sym, idx])
  );

  const bySymbol = new Map<string, BiquoteRawSymbol>();
  for (const item of rawSymbols) {
    if (!item || typeof item.name !== 'string') continue;
    if (item.type?.toLowerCase() !== 'forex') continue;
    if (!item.isActive || !item.hasData) continue;

    const clean = item.name.trim().toUpperCase();
    if (!CANONICAL_FOREX_RE.test(clean)) continue;
    if (activeSet.size > 0 && !activeSet.has(clean) && !priorityRank.has(clean)) continue;
    if (!bySymbol.has(clean)) {
      bySymbol.set(clean, { ...item, name: clean });
    }
  }

  return Array.from(bySymbol.values()).sort((a, b) => {
    const ra = priorityRank.get(a.name ?? '') ?? Number.MAX_SAFE_INTEGER;
    const rb = priorityRank.get(b.name ?? '') ?? Number.MAX_SAFE_INTEGER;
    if (ra !== rb) return ra - rb;
    return (a.name ?? '').localeCompare(b.name ?? '');
  });
}

/**
 * Strictly parses UTC timestamps from Biquote API (ISO 8601 UTC or numeric Unix ms/sec).
 * Rejects MetaTrader dot-delimited strings and invalid/skewed dates.
 */
export function parseBiquoteUtcMs(rawTs: unknown, nowMs = Date.now()): number | null {
  let ms: number | null = null;
  if (typeof rawTs === 'number' && Number.isFinite(rawTs)) {
    ms = rawTs > 1e12 ? rawTs : rawTs * 1000;
  } else if (typeof rawTs === 'string') {
    const trimmed = rawTs.trim();
    if (!trimmed) return null;
    // Enforce ISO 8601 date-time with T separator (avoid MetaTrader YYYY.MM.DD local ambiguity)
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/.test(trimmed)) {
      return null;
    }
    const iso = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(trimmed) ? trimmed : `${trimmed}Z`;
    const parsed = Date.parse(iso);
    if (!Number.isFinite(parsed)) return null;
    ms = parsed;
  }
  if (ms === null || !Number.isFinite(ms)) return null;
  if (ms < BIQUOTE_MIN_VALID_UTC_MS) return null;
  // Reject bogus far-future timestamps (> 5 minutes ahead of clock)
  if (ms > nowMs + 5 * 60_000) return null;
  return ms;
}

export function isTickStale(
  tick: Pick<
    BiquoteTick,
    'staleFlag' | 'marketState' | 'quoteAgeSeconds' | 'timestampMs' | 'receivedAtMs'
  > | null,
  nowMs = Date.now(),
  maxAgeSec = BIQUOTE_MAX_LIVE_TICK_AGE_SEC
): boolean {
  if (!tick) return true;
  if (tick.staleFlag) return true;
  if (tick.marketState && tick.marketState.toLowerCase() !== 'open') return true;
  if (tick.quoteAgeSeconds > maxAgeSec) return true;
  const ageFromTsSec = (nowMs - tick.timestampMs) / 1000;
  if (ageFromTsSec > maxAgeSec) return true;
  const ageFromReceiveSec = (nowMs - tick.receivedAtMs) / 1000;
  if (ageFromReceiveSec > maxAgeSec) return true;
  return false;
}

export function normalizeBiquoteTick(
  raw: BiquoteRawTick | null | undefined,
  nowMs = Date.now(),
  supportedSet?: ReadonlySet<string>,
  maxAgeSec = BIQUOTE_MAX_LIVE_TICK_AGE_SEC
): BiquoteTick | null {
  if (!raw || typeof raw !== 'object') return null;
  const symbol = normalizeAndValidateBiquoteSymbol(raw.symbol, supportedSet);
  if (!symbol) return null;

  const bid = Number(raw.bid);
  const ask = Number(raw.ask);
  if (!Number.isFinite(bid) || !Number.isFinite(ask) || bid <= 0 || ask <= 0) {
    return null;
  }
  if (ask < bid - Math.max(bid * 0.02, 1e-6)) {
    return null;
  }

  const rawMid = Number(raw.mid);
  const mid = Number.isFinite(rawMid) && rawMid > 0 ? rawMid : (bid + ask) / 2;
  const rawSpread = Number(raw.spread);
  const spread =
    Number.isFinite(rawSpread) && rawSpread >= 0
      ? rawSpread
      : Math.max(0, Number((ask - bid).toFixed(6)));

  const timestampMs = parseBiquoteUtcMs(raw.timestamp, nowMs);
  if (timestampMs === null) return null;

  const timestampSec = Math.floor(timestampMs / 1000);
  const marketState =
    typeof raw.marketState === 'string' && raw.marketState.trim()
      ? raw.marketState.trim().toLowerCase()
      : 'open';
  const serverAge =
    typeof raw.quoteAgeSeconds === 'number' && Number.isFinite(raw.quoteAgeSeconds)
      ? Math.max(0, raw.quoteAgeSeconds)
      : Math.max(0, Math.round((nowMs - timestampMs) / 1000));
  const staleFlag = Boolean(raw.stale);

  const normalized: BiquoteTick = {
    symbol,
    bid,
    ask,
    mid,
    spread,
    direction: typeof raw.direction === 'string' ? raw.direction.toUpperCase() : 'FLAT',
    timestampIso: new Date(timestampMs).toISOString(),
    timestampMs,
    timestampSec,
    receivedAtMs: nowMs,
    source: typeof raw.source === 'string' ? raw.source : 'Biquote',
    marketState,
    quoteAgeSeconds: serverAge,
    staleFlag,
    isStale: false,
  };

  normalized.isStale = isTickStale(normalized, nowMs, maxAgeSec);
  return normalized;
}

/**
 * Normalizes Biquote /api/{symbol}/ohlc bars into strictly ascending UTC Candle[]
 * keyed by integer Unix seconds, validating prices & preserving isOpen completeness.
 */
export function normalizeBiquoteOhlcBars(
  rawBars: readonly BiquoteRawOhlcBar[] | null | undefined,
  nowMs = Date.now()
): Candle[] {
  if (!Array.isArray(rawBars) || rawBars.length === 0) return [];
  const byMinute = new Map<number, Candle>();

  for (const bar of rawBars) {
    if (!bar || typeof bar !== 'object') continue;
    const ms = parseBiquoteUtcMs(bar.openTime, nowMs);
    if (ms === null) continue;

    const timeSec = Math.floor(ms / 60_000) * 60;
    const open = Number(bar.open);
    const high = Number(bar.high);
    const low = Number(bar.low);
    const close = Number(bar.close);
    if (
      !Number.isFinite(open) ||
      !Number.isFinite(high) ||
      !Number.isFinite(low) ||
      !Number.isFinite(close) ||
      open <= 0 ||
      high <= 0 ||
      low <= 0 ||
      close <= 0
    ) {
      continue;
    }

    const safeHigh = Math.max(high, open, close);
    const safeLow = Math.min(low, open, close);
    const complete = bar.isOpen === undefined ? true : !Boolean(bar.isOpen);

    byMinute.set(timeSec, {
      time: timeSec,
      open,
      high: safeHigh,
      low: safeLow,
      close,
      complete,
    });
  }

  return Array.from(byMinute.values()).sort((a, b) => a.time - b.time);
}

/**
 * Applies a validated live Biquote ReceiveTick (Mid price + UTC Timestamp) onto the
 * 1m candle series. Strictly ignores stale or out-of-order historical ticks so missing
 * or stale ticks never fabricate false live bars.
 */
export function applyBiquoteTickToCandles(
  candles1m: readonly Candle[],
  tick: BiquoteTick,
  nowMs = Date.now(),
  maxBars = 1500
): Candle[] {
  if (isTickStale(tick, nowMs)) {
    return candles1m.slice();
  }

  const barTimeSec = Math.floor(tick.timestampSec / 60) * 60;
  const price = tick.mid;
  if (!Number.isFinite(price) || price <= 0) {
    return candles1m.slice();
  }

  if (candles1m.length === 0) {
    return [
      {
        time: barTimeSec,
        open: price,
        high: price,
        low: price,
        close: price,
        complete: false,
      },
    ];
  }

  const out = candles1m.map((c) => ({ ...c }));
  const last = out[out.length - 1];

  // Reject delayed/out-of-order ticks older than current forming bar
  if (barTimeSec < last.time) {
    return out;
  }

  if (barTimeSec === last.time) {
    last.high = Math.max(last.high, price);
    last.low = Math.min(last.low, price);
    last.close = price;
    last.complete = false;
  } else {
    last.complete = true;
    out.push({
      time: barTimeSec,
      open: price,
      high: price,
      low: price,
      close: price,
      complete: false,
    });
    if (out.length > maxBars) {
      out.splice(0, out.length - maxBars);
    }
  }

  return out;
}

export function toBiquoteQxSymbolInfo(
  rawSym: BiquoteRawSymbol,
  tick: BiquoteTick | null,
  candles1m: readonly Candle[],
  connectionState: BiquoteConnectionState,
  nowMs = Date.now(),
  payoutPct = BIQUOTE_DEFAULT_FX_PAYOUT
): QxSymbolInfo {
  const symbol = (rawSym.name ?? '').trim().toUpperCase();
  const stale =
    connectionState === 'OFFLINE' ||
    !tick ||
    isTickStale(tick, nowMs, BIQUOTE_MAX_LIVE_TICK_AGE_SEC);
  const isLive = Boolean(rawSym.isActive && rawSym.hasData && !stale);
  const firstTime = candles1m.length > 0 ? candles1m[0].time : null;
  const lastTime = candles1m.length > 0 ? candles1m[candles1m.length - 1].time : null;

  return {
    symbol,
    name: formatBiquotePairName(symbol),
    category: 'Currency',
    live: isLive,
    payout: payoutPct,
    payoutActive: isLive,
    payoutUpdatedAt: tick ? tick.timestampSec : null,
    bars1m: candles1m.length,
    firstTime,
    lastTime,
    sourceProvider: 'biquote',
    bid: tick?.bid ?? null,
    ask: tick?.ask ?? null,
    spread: tick?.spread ?? null,
    quoteAgeSeconds: tick
      ? Math.max(tick.quoteAgeSeconds, Math.max(0, Math.round((nowMs - tick.timestampMs) / 1000)))
      : null,
    marketState: connectionState === 'OFFLINE' ? 'offline' : tick?.marketState ?? 'unknown',
    stale,
    lastTickAt: tick?.receivedAtMs ?? null,
  };
}
