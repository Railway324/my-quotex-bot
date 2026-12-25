import { APPROVED_QX_CATALOGUE } from './qxCatalog.ts';
import { BIQUOTE_PRIORITY_FOREX_SYMBOLS } from './biquote.ts';
import { determineTrend } from './indicators.ts';
import type { MultiTimeframeCandles } from './strategies.ts';
import type { Candle, MarketCategory, QxSymbolInfo, Timeframe } from './types.ts';

export type PyQuotexMarketType = 'REAL' | 'OTC';

export const PYQUOTEX_TIMEFRAMES: Record<Timeframe, number> = {
  '1m': 60,
  '5m': 300,
  '15m': 900,
  '30m': 1800,
  '1h': 3600,
  '4h': 14400,
};

export const PYQUOTEX_SUPPORTED_PERIODS = [60, 300, 900, 1800, 3600, 14400] as const;

export const PYQUOTEX_PERIOD_TO_TF: Record<number, Timeframe> = {
  60: '1m',
  300: '5m',
  900: '15m',
  1800: '30m',
  3600: '1h',
  14400: '4h',
};

export const PYQUOTEX_MIN_VALID_UTC_SEC = 1577836800; // 2020-01-01T00:00:00Z

export type PyQuotexQualityStatus =
  | 'VALID'
  | 'INCOMPLETE_GAPS'
  | 'STALE'
  | 'INVALID'
  | 'NO_DATA'
  | 'DISCONNECTED'
  | 'DISABLED'
  | 'SERVICE_UNREACHABLE';

export interface PyQuotexNormalizedCandle {
  time: number; // Unix seconds UTC (aligned candle start)
  candleStartTimestamp: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number | null; // Strictly null when unavailable
  period: number; // Seconds (60, 300, 900, 1800, 3600, 14400)
  complete: boolean;
  latestPrice: number;
  sourceTimestamp: number;
  receivedAtTimestamp: number; // Unix ms
  openSource?: 'BROKER' | 'TICK_SYNTHETIC';
}

export interface PyQuotexValidationChecks {
  connectionActive: boolean;
  symbolValid: boolean;
  categorySeparated: boolean;
  timestampsValid: boolean;
  dataFresh: boolean;
  noDuplicates: boolean;
  noMissingIntervals: boolean;
  ohlcConsistent: boolean;
  chronologicalOrder: boolean;
  realtimeUpdatesArriving: boolean;
  periodAligned: boolean;
}

export interface PyQuotexValidationReport {
  valid: boolean;
  qualityStatus: PyQuotexQualityStatus;
  candleCount: number;
  latestCandleTimestamp: number | null;
  checks: PyQuotexValidationChecks;
  issues: string[];
}

export interface PyQuotexSentiment {
  symbol: string;
  marketType: PyQuotexMarketType;
  buyPct: number | null;
  sellPct: number | null;
  isExchangeVolume: false;
  label: string;
  receivedAtTimestamp: number;
  source: 'pyquotex';
}

export interface PyQuotexMarketItem {
  id?: string | number;
  symbol: string;
  name: string;
  marketType: PyQuotexMarketType;
  category?: MarketCategory;
  isOpen: boolean;
  payout1m: number | null;
  payout5m: number | null;
  source: 'pyquotex';
}

export interface PyQuotexDefaultMarketLists {
  realMarkets: PyQuotexMarketItem[];
  otcMarkets: PyQuotexMarketItem[];
}

/**
 * Preserves existing application Real & OTC market lists strictly separated.
 * NEVER mixes OTC symbols into Real Market or vice-versa.
 */
export function getDefaultPyQuotexMarketLists(): PyQuotexDefaultMarketLists {
  const realMarkets: PyQuotexMarketItem[] = BIQUOTE_PRIORITY_FOREX_SYMBOLS.map((symbol) => ({
    symbol,
    name: `${symbol.slice(0, 3)}/${symbol.slice(3, 6)}`,
    marketType: 'REAL',
    category: 'Currency',
    isOpen: false,
    payout1m: null,
    payout5m: null,
    source: 'pyquotex',
  }));

  const otcMarkets: PyQuotexMarketItem[] = APPROVED_QX_CATALOGUE.map((entry) => ({
    symbol: entry.expectedSymbol,
    name: entry.displayName,
    marketType: 'OTC',
    category: entry.category,
    isOpen: false,
    payout1m: null,
    payout5m: null,
    source: 'pyquotex',
  }));

  return { realMarkets, otcMarkets };
}

export function isPyQuotexOtcSymbol(symbol: string): boolean {
  return symbol.trim().toLowerCase().endsWith('_otc');
}

export function classifyPyQuotexMarketType(symbol: string): PyQuotexMarketType {
  return isPyQuotexOtcSymbol(symbol) ? 'OTC' : 'REAL';
}

export function validatePyQuotexSymbolAndCategory(
  symbol: string,
  marketType: PyQuotexMarketType
): { ok: true; symbol: string; marketType: PyQuotexMarketType } | { ok: false; error: string } {
  const cleanSymbol = symbol.trim();
  if (!cleanSymbol || cleanSymbol.length > 32 || !/^[A-Za-z0-9_-]+$/.test(cleanSymbol)) {
    return { ok: false, error: `Invalid symbol format: "${symbol}".` };
  }
  if (marketType !== 'REAL' && marketType !== 'OTC') {
    return { ok: false, error: `Invalid market category: "${String(marketType)}". Must be REAL or OTC.` };
  }
  const actualType = classifyPyQuotexMarketType(cleanSymbol);
  if (actualType !== marketType) {
    return {
      ok: false,
      error: `Category mismatch: "${cleanSymbol}" is ${actualType}, not ${marketType}. Real and OTC markets cannot be mixed.`,
    };
  }
  return { ok: true, symbol: cleanSymbol, marketType };
}

export function isValidPyQuotexPeriod(period: number): boolean {
  return Number.isInteger(period) && (PYQUOTEX_SUPPORTED_PERIODS as readonly number[]).includes(period);
}

function toFiniteNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function toUnixSeconds(value: unknown): number | null {
  const n = toFiniteNumber(value);
  if (n === null || n <= 0) return null;
  const sec = n > 1e12 ? Math.floor(n / 1000) : Math.floor(n);
  return sec >= PYQUOTEX_MIN_VALID_UTC_SEC ? sec : null;
}

function cleanVolume(value: unknown): number | null {
  const n = toFiniteNumber(value);
  if (n === null || n <= 0) return null;
  return n;
}

/**
 * Normalizes raw PyQuotex candle objects or [t, o, c, h, l] arrays.
 * Preserves duplicates/gaps so validatePyQuotexDataset() catches them honestly.
 * Never fabricates missing candles or volume.
 */
export function normalizePyQuotexCandles(
  rawList: unknown[],
  period: number,
  options?: { receivedAtMs?: number; nowSec?: number }
): PyQuotexNormalizedCandle[] {
  if (!isValidPyQuotexPeriod(period)) return [];
  const recvMs = options?.receivedAtMs ?? Date.now();
  const nowSec = options?.nowSec ?? Math.floor(recvMs / 1000);
  const out: PyQuotexNormalizedCandle[] = [];

  for (const item of rawList) {
    let rawTs: unknown = null;
    let sourceTs: number | null = null;
    let o: number | null = null;
    let h: number | null = null;
    let l: number | null = null;
    let c: number | null = null;
    let vol: number | null = null;

    if (Array.isArray(item) && item.length >= 5) {
      // PyQuotex raw websocket array order: [time, open, close, high, low, optionalVolume]
      rawTs = item[0];
      sourceTs = toUnixSeconds(item[0]);
      o = toFiniteNumber(item[1]);
      c = toFiniteNumber(item[2]);
      h = toFiniteNumber(item[3]);
      l = toFiniteNumber(item[4]);
      vol = item.length >= 6 ? cleanVolume(item[5]) : null;
    } else if (item && typeof item === 'object') {
      const rec = item as Record<string, unknown>;
      rawTs = rec.candleStartTimestamp ?? rec.time ?? rec.timestamp ?? rec.at ?? rec.t;
      sourceTs = toUnixSeconds(rec.sourceTimestamp ?? rec.timestamp ?? rec.time ?? rec.at);
      o = toFiniteNumber(rec.open ?? rec.o);
      h = toFiniteNumber(rec.high ?? rec.h);
      l = toFiniteNumber(rec.low ?? rec.l);
      c = toFiniteNumber(rec.close ?? rec.c);
      vol = 'volume' in rec ? cleanVolume(rec.volume) : 'v' in rec ? cleanVolume(rec.v) : null;
    } else {
      continue;
    }

    const parsedTs = toUnixSeconds(rawTs);
    if (
      parsedTs === null ||
      o === null ||
      h === null ||
      l === null ||
      c === null ||
      o <= 0 ||
      h <= 0 ||
      l <= 0 ||
      c <= 0
    ) {
      continue;
    }

    const alignedStart = Math.floor(parsedTs / period) * period;
    out.push({
      time: alignedStart,
      candleStartTimestamp: alignedStart,
      open: o,
      high: h,
      low: l,
      close: c,
      volume: vol,
      period,
      complete: nowSec >= alignedStart + period,
      latestPrice: c,
      sourceTimestamp: sourceTs ?? parsedTs,
      receivedAtTimestamp: recvMs,
      openSource:
        item &&
        typeof item === 'object' &&
        !Array.isArray(item) &&
        (item as Record<string, unknown>).openSource === 'TICK_SYNTHETIC'
          ? 'TICK_SYNTHETIC'
          : 'BROKER',
    });
  }

  return out;
}

export interface ValidatePyQuotexDatasetInput {
  symbol: string;
  marketType: PyQuotexMarketType;
  period: number;
  candles: PyQuotexNormalizedCandle[];
  connectionActive: boolean;
  realtimeActive: boolean;
  lastRealtimeAtMs?: number | null;
  nowSec?: number;
}

export function validatePyQuotexDataset(
  input: ValidatePyQuotexDatasetInput
): PyQuotexValidationReport {
  const nowSec = input.nowSec ?? Math.floor(Date.now() / 1000);
  const issues: string[] = [];

  const symCheck = validatePyQuotexSymbolAndCategory(input.symbol, input.marketType);
  const periodValid = isValidPyQuotexPeriod(input.period);

  if (!symCheck.ok) issues.push(symCheck.error);
  if (!periodValid) issues.push(`Unsupported timeframe period: ${input.period}s.`);
  if (!input.connectionActive) issues.push('PyQuotex connection is not active.');

  let timestampsValid = true;
  let noDuplicates = true;
  let noMissingIntervals = true;
  let ohlcConsistent = true;
  let chronologicalOrder = true;
  let periodAligned = true;

  const seen = new Set<number>();
  let prevTs: number | null = null;
  let duplicateCount = 0;
  let gapCount = 0;
  let badOhlcCount = 0;
  let unalignedCount = 0;

  for (const candle of input.candles) {
    const { time: ts, open: o, high: h, low: l, close: c } = candle;

    if (!Number.isInteger(ts) || ts < PYQUOTEX_MIN_VALID_UTC_SEC || ts > nowSec + input.period * 2) {
      timestampsValid = false;
    }
    if (periodValid && ts % input.period !== 0) {
      periodAligned = false;
      unalignedCount += 1;
    }
    if (seen.has(ts)) {
      noDuplicates = false;
      duplicateCount += 1;
    }
    seen.add(ts);

    if (prevTs !== null) {
      if (ts < prevTs) {
        chronologicalOrder = false;
      } else if (periodValid && ts - prevTs > input.period) {
        noMissingIntervals = false;
        gapCount += 1;
      }
    }
    prevTs = ts;

    if (
      !Number.isFinite(o) ||
      !Number.isFinite(h) ||
      !Number.isFinite(l) ||
      !Number.isFinite(c) ||
      o <= 0 ||
      h <= 0 ||
      l <= 0 ||
      c <= 0 ||
      h < Math.max(o, c) ||
      l > Math.min(o, c) ||
      h < l
    ) {
      ohlcConsistent = false;
      badOhlcCount += 1;
    }
  }

  if (input.candles.length === 0) {
    issues.push('No candle data received.');
  }
  if (!timestampsValid) {
    issues.push('Invalid or out-of-range UTC candle timestamps detected.');
  }
  if (!noDuplicates) {
    issues.push(`Duplicate candle timestamps detected (${duplicateCount}).`);
  }
  if (!chronologicalOrder) {
    issues.push('Candles are not in chronological ascending order.');
  }
  if (!noMissingIntervals) {
    issues.push(`Missing candle intervals detected (${gapCount} gap${gapCount === 1 ? '' : 's'}).`);
  }
  if (!ohlcConsistent) {
    issues.push(`Invalid OHLC bounds on ${badOhlcCount} candle${badOhlcCount === 1 ? '' : 's'}.`);
  }
  if (!periodAligned) {
    issues.push(`Candle timestamps not aligned to ${input.period}s boundaries (${unalignedCount}).`);
  }

  const maxAgeSec = Math.max(input.period * 2 + 30, 150);
  const latestTs = input.candles.length > 0 ? input.candles[input.candles.length - 1].time : null;
  const dataFresh = latestTs !== null && nowSec - latestTs <= maxAgeSec;
  if (input.candles.length > 0 && !dataFresh) {
    issues.push(`Latest candle is stale (${nowSec - (latestTs ?? 0)}s old, max ${maxAgeSec}s).`);
  }

  const realtimeUpdatesArriving =
    input.realtimeActive &&
    typeof input.lastRealtimeAtMs === 'number' &&
    nowSec * 1000 - input.lastRealtimeAtMs <= 90_000;

  let qualityStatus: PyQuotexQualityStatus;
  if (!input.connectionActive) {
    qualityStatus = 'DISCONNECTED';
  } else if (input.candles.length === 0) {
    qualityStatus = 'NO_DATA';
  } else if (!dataFresh) {
    qualityStatus = 'STALE';
  } else if (
    !symCheck.ok ||
    !periodValid ||
    !timestampsValid ||
    !noDuplicates ||
    !chronologicalOrder ||
    !ohlcConsistent ||
    !periodAligned
  ) {
    qualityStatus = 'INVALID';
  } else if (!noMissingIntervals) {
    qualityStatus = 'INCOMPLETE_GAPS';
  } else {
    qualityStatus = 'VALID';
  }

  return {
    valid: qualityStatus === 'VALID',
    qualityStatus,
    candleCount: input.candles.length,
    latestCandleTimestamp: latestTs,
    checks: {
      connectionActive: input.connectionActive,
      symbolValid: symCheck.ok,
      categorySeparated: symCheck.ok,
      timestampsValid: timestampsValid && input.candles.length > 0,
      dataFresh,
      noDuplicates,
      noMissingIntervals,
      ohlcConsistent: ohlcConsistent && input.candles.length > 0,
      chronologicalOrder,
      realtimeUpdatesArriving,
      periodAligned,
    },
    issues,
  };
}

/**
 * Converts ONLY validated PyQuotex candles into the unmodified AI Engine Candle[] format.
 * Refuses to pass stale, invalid, incomplete, or disconnected data into the analysis engine.
 */
export function toEngineCandlesFromPyQuotex(
  input: ValidatePyQuotexDatasetInput
):
  | { ok: true; candles: Candle[]; validation: PyQuotexValidationReport }
  | { ok: false; candles: []; validation: PyQuotexValidationReport } {
  const validation = validatePyQuotexDataset(input);
  if (!validation.valid) {
    return { ok: false, candles: [], validation };
  }
  const candles: Candle[] = input.candles.map((c) => ({
    time: c.time,
    open: c.open,
    high: c.high,
    low: c.low,
    close: c.close,
    complete: c.complete,
  }));
  return { ok: true, candles, validation };
}

export type MtfTimeframeKey = 'm1' | 'm5' | 'm15' | 'm30' | 'h1' | 'h4';
export type MtfTimeframeSource = 'PYQUOTEX_LIVE' | 'RESAMPLED_1M' | 'WARMING';

export interface MtfTimeframeSpec {
  key: MtfTimeframeKey;
  period: number;
  label: '1m' | '5m' | '15m' | '30m' | '1h' | '4h';
  targetCandles: number;
  ttlMs: number;
}

export interface MtfTimeframeStatus {
  key: MtfTimeframeKey;
  period: number;
  label: '1m' | '5m' | '15m' | '30m' | '1h' | '4h';
  candleCount: number;
  targetCandles: number;
  source: MtfTimeframeSource;
  trend: 'BULLISH' | 'BEARISH' | 'RANGING';
  sufficientForTrend: boolean;
  updatedAtMs: number | null;
}

export const MTF_TIMEFRAME_SPECS: readonly MtfTimeframeSpec[] = [
  { key: 'm1', period: 60, label: '1m', targetCandles: 180, ttlMs: 15_000 },
  { key: 'm5', period: 300, label: '5m', targetCandles: 120, ttlMs: 60_000 },
  { key: 'm15', period: 900, label: '15m', targetCandles: 120, ttlMs: 180_000 },
  { key: 'm30', period: 1800, label: '30m', targetCandles: 100, ttlMs: 300_000 },
  { key: 'h1', period: 3600, label: '1h', targetCandles: 100, ttlMs: 600_000 },
  { key: 'h4', period: 14400, label: '4h', targetCandles: 80, ttlMs: 1_200_000 },
] as const;

export const HTF_TIMEFRAME_SPECS: readonly MtfTimeframeSpec[] = MTF_TIMEFRAME_SPECS.filter(
  (s) => s.period > 60
);

export function getMtfSpecByPeriod(period: number): MtfTimeframeSpec | undefined {
  return MTF_TIMEFRAME_SPECS.find((s) => s.period === period);
}

export function getTargetCandlesForPeriod(period: number): number {
  return getMtfSpecByPeriod(period)?.targetCandles ?? 180;
}

/**
 * Deterministically aggregates real lower-timeframe candles into an exact higher timeframe bucket.
 * Never fabricates missing buckets or artificial prices.
 */
export function aggregateCandlesToTimeframe(
  candles: Candle[],
  targetPeriodSec: number,
  nowSec?: number
): Candle[] {
  if (!Array.isArray(candles) || candles.length === 0 || targetPeriodSec <= 0) return [];
  const buckets = new Map<number, Candle>();

  for (const c of candles) {
    if (
      !Number.isFinite(c.time) ||
      !Number.isFinite(c.open) ||
      !Number.isFinite(c.high) ||
      !Number.isFinite(c.low) ||
      !Number.isFinite(c.close)
    ) {
      continue;
    }
    const bucketStart = Math.floor(c.time / targetPeriodSec) * targetPeriodSec;
    const existing = buckets.get(bucketStart);
    if (!existing) {
      buckets.set(bucketStart, {
        time: bucketStart,
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
        complete: nowSec !== undefined ? bucketStart + targetPeriodSec <= nowSec : Boolean(c.complete),
      });
    } else {
      existing.high = Math.max(existing.high, c.high);
      existing.low = Math.min(existing.low, c.low);
      existing.close = c.close;
      existing.complete =
        nowSec !== undefined
          ? bucketStart + targetPeriodSec <= nowSec
          : Boolean(existing.complete && c.complete);
    }
  }

  return Array.from(buckets.values()).sort((a, b) => a.time - b.time);
}

/**
 * Picks the richest real dataset for a higher timeframe:
 * prefers live upstream PyQuotex candles once warmed (>=10 bars or >= resampled depth),
 * otherwise falls back transparently to real 1m-aggregated bars during warm-up.
 */
export function selectBestMtfCandles(args: {
  upstreamCandles: Candle[];
  upstreamUpdatedAtMs: number | null;
  resampledCandles: Candle[];
  resampledUpdatedAtMs: number | null;
  minTrendBars?: number;
}): { candles: Candle[]; source: MtfTimeframeSource; updatedAtMs: number | null } {
  const minBars = args.minTrendBars ?? 10;
  const up = args.upstreamCandles;
  const re = args.resampledCandles;

  if (up.length >= minBars || (up.length > 0 && up.length >= re.length)) {
    return {
      candles: up,
      source: 'PYQUOTEX_LIVE',
      updatedAtMs: args.upstreamUpdatedAtMs,
    };
  }
  if (re.length > 0) {
    return {
      candles: re,
      source: 'RESAMPLED_1M',
      updatedAtMs: args.resampledUpdatedAtMs,
    };
  }
  return { candles: [], source: 'WARMING', updatedAtMs: null };
}

export function buildMultiTimeframeFromValidated(
  m1Candles: Candle[],
  extras?: Partial<Pick<MultiTimeframeCandles, 'm5' | 'm15' | 'm30' | 'h1' | 'h4'>>
): MultiTimeframeCandles {
  return {
    m1: m1Candles,
    m5: extras?.m5 ?? [],
    m15: extras?.m15 ?? [],
    m30: extras?.m30 ?? [],
    h1: extras?.h1 ?? [],
    h4: extras?.h4 ?? [],
  };
}

/**
 * Computes instantaneous MTF statuses directly from already-loaded chart candles
 * so the UI never waits blankly on multi-market scan loops.
 */
export function computeInstantMtfFromCandles(
  candles: Candle[],
  basePeriodSec = 60,
  updatedAtMs = Date.now(),
  nowSec = Math.floor(updatedAtMs / 1000)
): MtfTimeframeStatus[] {
  if (!Array.isArray(candles) || candles.length === 0) return [];
  const baseCandles: Candle[] = candles.map((c) => ({
    time: c.time,
    open: c.open,
    high: c.high,
    low: c.low,
    close: c.close,
    complete: c.complete,
  }));

  return MTF_TIMEFRAME_SPECS.map((spec) => {
    if (spec.period === basePeriodSec) {
      return {
        key: spec.key,
        period: spec.period,
        label: spec.label,
        candleCount: baseCandles.length,
        targetCandles: spec.targetCandles,
        source: 'PYQUOTEX_LIVE',
        trend: baseCandles.length >= 10 ? determineTrend(baseCandles) : 'RANGING',
        sufficientForTrend: baseCandles.length >= 10,
        updatedAtMs,
      };
    }
    if (basePeriodSec === 60 && spec.period > 60) {
      const resampled = aggregateCandlesToTimeframe(baseCandles, spec.period, nowSec);
      return {
        key: spec.key,
        period: spec.period,
        label: spec.label,
        candleCount: resampled.length,
        targetCandles: spec.targetCandles,
        source: resampled.length > 0 ? 'RESAMPLED_1M' : 'WARMING',
        trend: resampled.length >= 10 ? determineTrend(resampled) : 'RANGING',
        sufficientForTrend: resampled.length >= 10,
        updatedAtMs: resampled.length > 0 ? updatedAtMs : null,
      };
    }
    return {
      key: spec.key,
      period: spec.period,
      label: spec.label,
      candleCount: 0,
      targetCandles: spec.targetCandles,
      source: 'WARMING',
      trend: 'RANGING',
      sufficientForTrend: false,
      updatedAtMs: null,
    };
  });
}

const MTF_SOURCE_RANK: Record<MtfTimeframeSource, number> = {
  PYQUOTEX_LIVE: 3,
  RESAMPLED_1M: 2,
  WARMING: 1,
};

/**
 * Merges two MTF status arrays for the same symbol, keeping per-timeframe
 * the richer/fresher dataset (PYQUOTEX_LIVE > RESAMPLED_1M > WARMING).
 */
export function mergePreferFresherMtfStatus(
  primary?: MtfTimeframeStatus[],
  secondary?: MtfTimeframeStatus[]
): MtfTimeframeStatus[] | undefined {
  const hasPrimary = Array.isArray(primary) && primary.length > 0;
  const hasSecondary = Array.isArray(secondary) && secondary.length > 0;
  if (!hasPrimary && !hasSecondary) return undefined;
  if (!hasPrimary) return secondary;
  if (!hasSecondary) return primary;

  const byKeyPrimary = new Map(primary.map((s) => [s.key, s]));
  const byKeySecondary = new Map(secondary.map((s) => [s.key, s]));

  return MTF_TIMEFRAME_SPECS.map((spec) => {
    const a = byKeyPrimary.get(spec.key);
    const b = byKeySecondary.get(spec.key);
    if (!a) return b!;
    if (!b) return a;
    const rankA = MTF_SOURCE_RANK[a.source];
    const rankB = MTF_SOURCE_RANK[b.source];
    if (rankA !== rankB) return rankA > rankB ? a : b;
    if (a.candleCount !== b.candleCount) {
      if (a.candleCount >= 10 && b.candleCount >= 10) {
        return (a.updatedAtMs ?? 0) >= (b.updatedAtMs ?? 0) ? a : b;
      }
      return a.candleCount > b.candleCount ? a : b;
    }
    return (a.updatedAtMs ?? 0) >= (b.updatedAtMs ?? 0) ? a : b;
  });
}

export function toPyQuotexSymbolInfo(
  symbol: string,
  marketType: PyQuotexMarketType,
  candles: Candle[],
  payout = 85
): QxSymbolInfo {
  const cleanName =
    marketType === 'OTC'
      ? `${symbol.replace(/_otc$/i, '')} (OTC)`
      : symbol.length === 6
      ? `${symbol.slice(0, 3)}/${symbol.slice(3, 6)}`
      : symbol;
  return {
    symbol,
    name: cleanName,
    category: 'Currency',
    live: true,
    payout,
    payoutActive: true,
    payoutUpdatedAt: Date.now(),
    bars1m: candles.length,
    firstTime: candles.length > 0 ? candles[0].time : null,
    lastTime: candles.length > 0 ? candles[candles.length - 1].time : null,
    stale: false,
    marketState: 'OPEN',
  };
}

export function formatUtcIso(unixSec: number | null | undefined): string {
  if (!unixSec || !Number.isFinite(unixSec)) return '—';
  const ms = unixSec > 1e12 ? unixSec : unixSec * 1000;
  return new Date(ms).toISOString().replace('T', ' ').slice(0, 19) + ' UTC';
}

export function formatUtc6(unixSecOrMs: number | null | undefined): string {
  if (!unixSecOrMs || !Number.isFinite(unixSecOrMs)) return '—';
  const ms = unixSecOrMs > 1e12 ? unixSecOrMs : unixSecOrMs * 1000;
  const shifted = new Date(ms + 6 * 3600 * 1000);
  return shifted.toISOString().replace('T', ' ').slice(0, 19) + ' UTC+6';
}
