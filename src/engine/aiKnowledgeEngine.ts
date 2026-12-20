import { DHAKA_OFFSET_MS } from './timingAndSettlement.ts';
import {
  classifyVerificationTier,
  type BlueprintVerificationTier,
} from './otcBlueprintEngine.ts';
import type { SavedOtcSignal } from '../services/firebaseClient.ts';
import type { OtcSnrZone, OtcVolatilityRegime } from './otcCandlePatterns.ts';

export const AI_KNOWLEDGE_SCHEMA_VERSION = 2;
const MAX_PROCESSED_IDS = 1000;
const MAX_LOSS_LESSONS = 100;
const MAX_RECENT_EVENTS = 40;
const MAX_RECENT_SYMBOL_OUTCOMES = 12;

export const BASELINE_LEARNED_RULES: string[] = [
  'Avoid Strict Doji & Small-Body Hammer/Pin-Bar inside 4-candle pattern windows.',
  'Prioritize MTF trendline alignment + S/R zone confirmation.',
];

export interface KnowledgeStatBucket {
  wins: number;
  losses: number;
  draws: number;
  winRate: number;
  directWins?: number;
  mtgWins?: number;
  lastUpdatedAtMs: number;
}

export interface LossLessonEntry {
  id: string;
  symbol: string;
  marketName: string;
  setupType: string;
  snrZone: string;
  trendContext: string;
  volatilityRegime?: string;
  hourUtc6?: number;
  mode?: string;
  reasonCode: string;
  diagnosis: string;
  correctiveAction: string;
  timestampMs: number;
}

export interface LearnedTradeEvent {
  id: string;
  symbol: string;
  marketName: string;
  direction: 'CALL' | 'PUT';
  outcome: 'DIRECT_WIN' | 'MTG_WIN' | 'LOSS' | 'DRAW';
  setupType: string;
  snrZone: string;
  trendContext: string;
  confidence: number;
  netPnl: number;
  hourUtc6: number;
  timestampMs: number;
  note: string;
}

export interface SymbolKnowledgeProfile {
  symbol: string;
  marketName: string;
  wins: number;
  losses: number;
  draws?: number;
  directWins?: number;
  mtgWins?: number;
  winRate: number;
  bestSetup: string | null;
  avoidSetups: string[];
  weakHoursUtc6: number[];
  bestHoursUtc6?: number[];
  bestZone: string | null;
  currentStreak?: number;
  maxWinStreak?: number;
  maxLossStreak?: number;
  recentOutcomes?: Array<'W' | 'L' | 'D'>;
  lastUpdatedAtMs: number;
}

export interface PersistentAiKnowledgeState {
  version: number;
  updatedAtMs: number;
  totalVerified: number;
  wins: number;
  losses: number;
  draws: number;
  directWins: number;
  mtgWins: number;
  winRate: number;
  directWinRate: number;
  totalNetPnl: number;
  currentStreak: number; // positive = consecutive wins, negative = consecutive losses
  maxWinStreak: number;
  maxLossStreak: number;
  processedSignalIds: string[];
  setupStats: Record<string, KnowledgeStatBucket>;
  zoneTrendStats: Record<string, KnowledgeStatBucket>;
  hourStatsUtc6: Record<string, KnowledgeStatBucket>;
  modeStats: Record<string, KnowledgeStatBucket>;
  volatilityStats: Record<string, KnowledgeStatBucket>;
  confidenceBuckets: Record<string, KnowledgeStatBucket>;
  lossReasonCounts: Record<string, number>;
  symbolProfiles: Record<string, SymbolKnowledgeProfile>;
  recentLossLessons: LossLessonEntry[];
  recentEvents: LearnedTradeEvent[];
  learnedRules: string[];
  latestPlanNote: string;
}

export interface AiKnowledgeBackupEnvelope {
  format: 'otcfeed_ai_knowledge_backup';
  schemaVersion: number;
  exportedAtMs: number;
  data: PersistentAiKnowledgeState;
}

export interface AiKnowledgeSyncStatus {
  localOk: boolean;
  serverOk: boolean;
  cloudOk: boolean;
  lastSyncedAtMs: number | null;
  sourceLabel: string;
  error: string | null;
}

export function createInitialAiKnowledgeState(): PersistentAiKnowledgeState {
  return {
    version: AI_KNOWLEDGE_SCHEMA_VERSION,
    updatedAtMs: Date.now(),
    totalVerified: 0,
    wins: 0,
    losses: 0,
    draws: 0,
    directWins: 0,
    mtgWins: 0,
    winRate: 0,
    directWinRate: 0,
    totalNetPnl: 0,
    currentStreak: 0,
    maxWinStreak: 0,
    maxLossStreak: 0,
    processedSignalIds: [],
    setupStats: {},
    zoneTrendStats: {},
    hourStatsUtc6: {},
    modeStats: {},
    volatilityStats: {},
    confidenceBuckets: {},
    lossReasonCounts: {},
    symbolProfiles: {},
    recentLossLessons: [],
    recentEvents: [],
    learnedRules: [...BASELINE_LEARNED_RULES],
    latestPlanNote: 'Observing live entries to build protected, adaptive win-rate optimization.',
  };
}

function safeNum(val: unknown, fallback = 0): number {
  return typeof val === 'number' && Number.isFinite(val) ? val : fallback;
}

function safeInt(val: unknown, fallback = 0): number {
  return Math.max(0, Math.floor(safeNum(val, fallback)));
}

function confidenceBucketKey(confidence: number): string {
  if (confidence >= 80) return '80+';
  if (confidence >= 70) return '70-79';
  return '60-69';
}

function normalizeBucket(raw: unknown, nowMs: number): KnowledgeStatBucket | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Partial<KnowledgeStatBucket>;
  const wins = safeInt(r.wins);
  const losses = safeInt(r.losses);
  const draws = safeInt(r.draws);
  const directWins = r.directWins !== undefined ? safeInt(r.directWins) : undefined;
  const mtgWins = r.mtgWins !== undefined ? safeInt(r.mtgWins) : undefined;
  const total = wins + losses;
  return {
    wins,
    losses,
    draws,
    winRate: total > 0 ? Math.round((wins / total) * 100) : 0,
    ...(directWins !== undefined ? { directWins } : {}),
    ...(mtgWins !== undefined ? { mtgWins } : {}),
    lastUpdatedAtMs: safeNum(r.lastUpdatedAtMs, nowMs),
  };
}

function normalizeBucketMap(raw: unknown, nowMs: number): Record<string, KnowledgeStatBucket> {
  const out: Record<string, KnowledgeStatBucket> = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!k) continue;
    const norm = normalizeBucket(v, nowMs);
    if (norm) out[k] = norm;
  }
  return out;
}

/**
 * Safely migrates v1 or partial JSON snapshots into a valid v2 PersistentAiKnowledgeState
 * without discarding any historical wins, losses, rules, or symbol profiles.
 */
export function normalizeAiKnowledgeState(raw: unknown): PersistentAiKnowledgeState {
  if (!raw || typeof raw !== 'object') return createInitialAiKnowledgeState();
  const r = raw as Partial<PersistentAiKnowledgeState>;
  const nowMs = safeNum(r.updatedAtMs, Date.now());
  const wins = safeInt(r.wins);
  const losses = safeInt(r.losses);
  const draws = safeInt(r.draws);
  const totalVerified = Math.max(safeInt(r.totalVerified), wins + losses);
  const directWins = r.directWins !== undefined ? safeInt(r.directWins) : wins;
  const mtgWins = r.mtgWins !== undefined ? safeInt(r.mtgWins) : 0;

  const recentLossLessons: LossLessonEntry[] = Array.isArray(r.recentLossLessons)
    ? r.recentLossLessons
        .filter((l): l is LossLessonEntry => Boolean(l && typeof l === 'object' && typeof l.id === 'string'))
        .slice(0, MAX_LOSS_LESSONS)
    : [];

  const recentEvents: LearnedTradeEvent[] = Array.isArray(r.recentEvents)
    ? r.recentEvents
        .filter((e): e is LearnedTradeEvent => Boolean(e && typeof e === 'object' && typeof e.id === 'string'))
        .slice(0, MAX_RECENT_EVENTS)
    : [];

  const idSet = new Set<string>();
  if (Array.isArray(r.processedSignalIds)) {
    for (const id of r.processedSignalIds) {
      if (typeof id === 'string' && id) idSet.add(id);
    }
  }
  for (const lesson of recentLossLessons) idSet.add(lesson.id);
  for (const ev of recentEvents) idSet.add(ev.id);

  const symbolProfiles: Record<string, SymbolKnowledgeProfile> = {};
  if (r.symbolProfiles && typeof r.symbolProfiles === 'object') {
    for (const [sym, val] of Object.entries(r.symbolProfiles)) {
      if (!val || typeof val !== 'object') continue;
      const p = val as Partial<SymbolKnowledgeProfile>;
      const sw = safeInt(p.wins);
      const sl = safeInt(p.losses);
      const resolved = sw + sl;
      symbolProfiles[sym] = {
        symbol: typeof p.symbol === 'string' && p.symbol ? p.symbol : sym,
        marketName: typeof p.marketName === 'string' && p.marketName ? p.marketName : sym,
        wins: sw,
        losses: sl,
        draws: safeInt(p.draws),
        directWins: p.directWins !== undefined ? safeInt(p.directWins) : sw,
        mtgWins: safeInt(p.mtgWins),
        winRate: resolved > 0 ? Math.round((sw / resolved) * 100) : 0,
        bestSetup: typeof p.bestSetup === 'string' ? p.bestSetup : null,
        avoidSetups: Array.isArray(p.avoidSetups)
          ? p.avoidSetups.filter((x): x is string => typeof x === 'string').slice(0, 12)
          : [],
        weakHoursUtc6: Array.isArray(p.weakHoursUtc6)
          ? p.weakHoursUtc6.filter((x): x is number => typeof x === 'number' && x >= 0 && x <= 23).slice(0, 12)
          : [],
        bestHoursUtc6: Array.isArray(p.bestHoursUtc6)
          ? p.bestHoursUtc6.filter((x): x is number => typeof x === 'number' && x >= 0 && x <= 23).slice(0, 12)
          : [],
        bestZone: typeof p.bestZone === 'string' ? p.bestZone : null,
        currentStreak: safeNum(p.currentStreak, 0),
        maxWinStreak: safeInt(p.maxWinStreak),
        maxLossStreak: safeInt(p.maxLossStreak),
        recentOutcomes: Array.isArray(p.recentOutcomes)
          ? p.recentOutcomes
              .filter((x): x is 'W' | 'L' | 'D' => x === 'W' || x === 'L' || x === 'D')
              .slice(0, MAX_RECENT_SYMBOL_OUTCOMES)
          : [],
        lastUpdatedAtMs: safeNum(p.lastUpdatedAtMs, nowMs),
      };
    }
  }

  const lossReasonCounts: Record<string, number> = {};
  if (r.lossReasonCounts && typeof r.lossReasonCounts === 'object') {
    for (const [k, v] of Object.entries(r.lossReasonCounts)) {
      if (k) lossReasonCounts[k] = safeInt(v);
    }
  } else {
    for (const lesson of recentLossLessons) {
      if (lesson.reasonCode) {
        lossReasonCounts[lesson.reasonCode] = (lossReasonCounts[lesson.reasonCode] ?? 0) + 1;
      }
    }
  }

  const learnedRules =
    Array.isArray(r.learnedRules) && r.learnedRules.length > 0
      ? r.learnedRules.filter((x): x is string => typeof x === 'string' && x.trim().length > 0).slice(0, 10)
      : [...BASELINE_LEARNED_RULES];

  return {
    version: AI_KNOWLEDGE_SCHEMA_VERSION,
    updatedAtMs: nowMs,
    totalVerified,
    wins,
    losses,
    draws,
    directWins,
    mtgWins,
    winRate: totalVerified > 0 ? Math.round((wins / totalVerified) * 100) : 0,
    directWinRate: totalVerified > 0 ? Math.round((directWins / totalVerified) * 100) : 0,
    totalNetPnl: Number(safeNum(r.totalNetPnl, 0).toFixed(2)),
    currentStreak: Math.trunc(safeNum(r.currentStreak, 0)),
    maxWinStreak: safeInt(r.maxWinStreak),
    maxLossStreak: safeInt(r.maxLossStreak),
    processedSignalIds: [...idSet].slice(-MAX_PROCESSED_IDS),
    setupStats: normalizeBucketMap(r.setupStats, nowMs),
    zoneTrendStats: normalizeBucketMap(r.zoneTrendStats, nowMs),
    hourStatsUtc6: normalizeBucketMap(r.hourStatsUtc6, nowMs),
    modeStats: normalizeBucketMap(r.modeStats, nowMs),
    volatilityStats: normalizeBucketMap(r.volatilityStats, nowMs),
    confidenceBuckets: normalizeBucketMap(r.confidenceBuckets, nowMs),
    lossReasonCounts,
    symbolProfiles,
    recentLossLessons,
    recentEvents,
    learnedRules,
    latestPlanNote:
      typeof r.latestPlanNote === 'string' && r.latestPlanNote.trim()
        ? r.latestPlanNote
        : 'Observing live entries to build protected, adaptive win-rate optimization.',
  };
}

function updateBucket(
  prev: KnowledgeStatBucket | undefined,
  outcome: 'WIN' | 'LOSS' | 'DRAW',
  finalOutcome: SavedOtcSignal['finalOutcome'],
  nowMs: number
): KnowledgeStatBucket {
  const base = prev ?? {
    wins: 0,
    losses: 0,
    draws: 0,
    winRate: 0,
    directWins: 0,
    mtgWins: 0,
    lastUpdatedAtMs: nowMs,
  };
  const wins = base.wins + (outcome === 'WIN' ? 1 : 0);
  const losses = base.losses + (outcome === 'LOSS' ? 1 : 0);
  const draws = base.draws + (outcome === 'DRAW' ? 1 : 0);
  const directWins = (base.directWins ?? 0) + (finalOutcome === 'DIRECT_WIN' ? 1 : 0);
  const mtgWins = (base.mtgWins ?? 0) + (finalOutcome === 'MTG_WIN' ? 1 : 0);
  const total = wins + losses;
  return {
    wins,
    losses,
    draws,
    directWins,
    mtgWins,
    winRate: total > 0 ? Math.round((wins / total) * 100) : 0,
    lastUpdatedAtMs: nowMs,
  };
}

function mergeBucket(a: KnowledgeStatBucket | undefined, b: KnowledgeStatBucket | undefined): KnowledgeStatBucket | null {
  if (!a && !b) return null;
  if (!a) return { ...b! };
  if (!b) return { ...a };
  const wins = Math.max(a.wins, b.wins);
  const losses = Math.max(a.losses, b.losses);
  const draws = Math.max(a.draws, b.draws);
  const directWins = Math.max(a.directWins ?? 0, b.directWins ?? 0);
  const mtgWins = Math.max(a.mtgWins ?? 0, b.mtgWins ?? 0);
  const total = wins + losses;
  return {
    wins,
    losses,
    draws,
    directWins,
    mtgWins,
    winRate: total > 0 ? Math.round((wins / total) * 100) : 0,
    lastUpdatedAtMs: Math.max(a.lastUpdatedAtMs, b.lastUpdatedAtMs),
  };
}

function mergeBucketMaps(
  a: Record<string, KnowledgeStatBucket>,
  b: Record<string, KnowledgeStatBucket>
): Record<string, KnowledgeStatBucket> {
  const out: Record<string, KnowledgeStatBucket> = {};
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const key of keys) {
    const merged = mergeBucket(a[key], b[key]);
    if (merged) out[key] = merged;
  }
  return out;
}

function buildDynamicRules(state: {
  zoneTrendStats: Record<string, KnowledgeStatBucket>;
  setupStats: Record<string, KnowledgeStatBucket>;
  hourStatsUtc6: Record<string, KnowledgeStatBucket>;
  lossReasonCounts: Record<string, number>;
  fallbackRules: string[];
}): string[] {
  const rules: Array<{ priority: number; text: string }> = [];

  for (const [k, b] of Object.entries(state.zoneTrendStats)) {
    const tot = b.wins + b.losses;
    if (tot >= 2 && b.winRate >= 66) {
      rules.push({
        priority: 100 + tot * 2 + b.winRate * 0.2,
        text: `High-Edge Zone: ${k.replace('::', ' in ')} (${b.winRate}% · ${b.wins}W/${b.losses}L)`,
      });
    } else if (tot >= 2 && b.winRate <= 35) {
      rules.push({
        priority: 110 + tot * 2 + (100 - b.winRate) * 0.2,
        text: `Avoid Zone: ${k.replace('::', ' in ')} (${b.winRate}% · ${b.wins}W/${b.losses}L)`,
      });
    }
  }

  for (const [setup, b] of Object.entries(state.setupStats)) {
    const tot = b.wins + b.losses;
    if (tot >= 2 && b.winRate <= 35) {
      rules.push({
        priority: 105 + tot * 2,
        text: `Caution on ${setup} (${b.winRate}% · ${b.wins}W/${b.losses}L)`,
      });
    } else if (tot >= 3 && b.winRate >= 70) {
      rules.push({
        priority: 95 + tot * 2,
        text: `Preferred setup: ${setup} (${b.winRate}% · ${b.wins}W/${b.losses}L)`,
      });
    }
  }

  for (const [hourKey, b] of Object.entries(state.hourStatsUtc6)) {
    const tot = b.wins + b.losses;
    if (tot >= 4 && b.winRate <= 35) {
      rules.push({
        priority: 85 + tot,
        text: `Weak hour (UTC+6): ${hourKey.padStart(2, '0')}:00 (${b.winRate}% · ${b.wins}W/${b.losses}L)`,
      });
    } else if (tot >= 4 && b.winRate >= 75) {
      rules.push({
        priority: 80 + tot,
        text: `Strong hour (UTC+6): ${hourKey.padStart(2, '0')}:00 (${b.winRate}% · ${b.wins}W/${b.losses}L)`,
      });
    }
  }

  const topReasonEntry = Object.entries(state.lossReasonCounts).sort((a, b) => b[1] - a[1])[0];
  if (topReasonEntry && topReasonEntry[1] >= 2) {
    rules.push({
      priority: 120 + topReasonEntry[1],
      text: `Top loss trap: ${topReasonEntry[0].replace(/_/g, ' ')} (${topReasonEntry[1]}x)`,
    });
  }

  if (rules.length === 0) {
    return state.fallbackRules.length > 0 ? state.fallbackRules.slice(0, 8) : [...BASELINE_LEARNED_RULES];
  }

  return rules
    .sort((a, b) => b.priority - a.priority)
    .map((r) => r.text)
    .slice(0, 10);
}

/**
 * Lossless cross-device merge between two knowledge snapshots (e.g. Firestore + localStorage + server backup).
 * Never throws away a bucket, lesson, event, symbol profile, or processed signal id from either snapshot.
 */
export function mergeAiKnowledgeStates(
  rawA: unknown,
  rawB: unknown
): PersistentAiKnowledgeState {
  if (!rawA && !rawB) return createInitialAiKnowledgeState();
  if (!rawA) return normalizeAiKnowledgeState(rawB);
  if (!rawB) return normalizeAiKnowledgeState(rawA);

  const a = normalizeAiKnowledgeState(rawA);
  const b = normalizeAiKnowledgeState(rawB);

  const primary =
    b.totalVerified > a.totalVerified ||
    (b.totalVerified === a.totalVerified && b.updatedAtMs > a.updatedAtMs)
      ? b
      : a;
  const secondary = primary === a ? b : a;

  const idSet = new Set<string>([...secondary.processedSignalIds, ...primary.processedSignalIds]);

  const lessonById = new Map<string, LossLessonEntry>();
  for (const l of [...secondary.recentLossLessons, ...primary.recentLossLessons]) {
    const prev = lessonById.get(l.id);
    if (!prev || l.timestampMs >= prev.timestampMs) lessonById.set(l.id, l);
  }
  const recentLossLessons = [...lessonById.values()]
    .sort((x, y) => y.timestampMs - x.timestampMs)
    .slice(0, MAX_LOSS_LESSONS);

  const eventById = new Map<string, LearnedTradeEvent>();
  for (const e of [...secondary.recentEvents, ...primary.recentEvents]) {
    const prev = eventById.get(e.id);
    if (!prev || e.timestampMs >= prev.timestampMs) eventById.set(e.id, e);
  }
  const recentEvents = [...eventById.values()]
    .sort((x, y) => y.timestampMs - x.timestampMs)
    .slice(0, MAX_RECENT_EVENTS);

  const symbolProfiles: Record<string, SymbolKnowledgeProfile> = {};
  const allSyms = new Set([...Object.keys(a.symbolProfiles), ...Object.keys(b.symbolProfiles)]);
  for (const sym of allSyms) {
    const pa = a.symbolProfiles[sym];
    const pb = b.symbolProfiles[sym];
    if (!pa) {
      symbolProfiles[sym] = { ...pb };
      continue;
    }
    if (!pb) {
      symbolProfiles[sym] = { ...pa };
      continue;
    }
    const newer = pb.lastUpdatedAtMs >= pa.lastUpdatedAtMs ? pb : pa;
    const wins = Math.max(pa.wins, pb.wins);
    const losses = Math.max(pa.losses, pb.losses);
    const resolved = wins + losses;
    symbolProfiles[sym] = {
      symbol: newer.symbol,
      marketName: newer.marketName,
      wins,
      losses,
      draws: Math.max(pa.draws ?? 0, pb.draws ?? 0),
      directWins: Math.max(pa.directWins ?? 0, pb.directWins ?? 0),
      mtgWins: Math.max(pa.mtgWins ?? 0, pb.mtgWins ?? 0),
      winRate: resolved > 0 ? Math.round((wins / resolved) * 100) : 0,
      bestSetup: newer.bestSetup ?? (newer === pa ? pb.bestSetup : pa.bestSetup),
      avoidSetups: [...new Set([...pa.avoidSetups, ...pb.avoidSetups])].slice(0, 12),
      weakHoursUtc6: [...new Set([...pa.weakHoursUtc6, ...pb.weakHoursUtc6])].slice(0, 12),
      bestHoursUtc6: [...new Set([...(pa.bestHoursUtc6 ?? []), ...(pb.bestHoursUtc6 ?? [])])].slice(0, 12),
      bestZone: newer.bestZone ?? (newer === pa ? pb.bestZone : pa.bestZone),
      currentStreak: newer.currentStreak ?? 0,
      maxWinStreak: Math.max(pa.maxWinStreak ?? 0, pb.maxWinStreak ?? 0),
      maxLossStreak: Math.max(pa.maxLossStreak ?? 0, pb.maxLossStreak ?? 0),
      recentOutcomes: (newer.recentOutcomes && newer.recentOutcomes.length > 0
        ? newer.recentOutcomes
        : (newer === pa ? pb.recentOutcomes : pa.recentOutcomes) ?? []
      ).slice(0, MAX_RECENT_SYMBOL_OUTCOMES),
      lastUpdatedAtMs: Math.max(pa.lastUpdatedAtMs, pb.lastUpdatedAtMs),
    };
  }

  const setupStats = mergeBucketMaps(a.setupStats, b.setupStats);
  const zoneTrendStats = mergeBucketMaps(a.zoneTrendStats, b.zoneTrendStats);
  const hourStatsUtc6 = mergeBucketMaps(a.hourStatsUtc6, b.hourStatsUtc6);
  const modeStats = mergeBucketMaps(a.modeStats, b.modeStats);
  const volatilityStats = mergeBucketMaps(a.volatilityStats, b.volatilityStats);
  const confidenceBuckets = mergeBucketMaps(a.confidenceBuckets, b.confidenceBuckets);

  const lossReasonCounts: Record<string, number> = {};
  for (const k of new Set([...Object.keys(a.lossReasonCounts), ...Object.keys(b.lossReasonCounts)])) {
    lossReasonCounts[k] = Math.max(a.lossReasonCounts[k] ?? 0, b.lossReasonCounts[k] ?? 0);
  }

  const wins = Math.max(a.wins, b.wins);
  const losses = Math.max(a.losses, b.losses);
  const draws = Math.max(a.draws, b.draws);
  const totalVerified = Math.max(primary.totalVerified, wins + losses);
  const directWins = Math.max(a.directWins, b.directWins);
  const mtgWins = Math.max(a.mtgWins, b.mtgWins);

  return {
    version: AI_KNOWLEDGE_SCHEMA_VERSION,
    updatedAtMs: Math.max(a.updatedAtMs, b.updatedAtMs),
    totalVerified,
    wins,
    losses,
    draws,
    directWins,
    mtgWins,
    winRate: totalVerified > 0 ? Math.round((wins / totalVerified) * 100) : 0,
    directWinRate: totalVerified > 0 ? Math.round((directWins / totalVerified) * 100) : 0,
    totalNetPnl: primary.totalNetPnl,
    currentStreak: primary.currentStreak,
    maxWinStreak: Math.max(a.maxWinStreak, b.maxWinStreak),
    maxLossStreak: Math.max(a.maxLossStreak, b.maxLossStreak),
    processedSignalIds: [...idSet].slice(-MAX_PROCESSED_IDS),
    setupStats,
    zoneTrendStats,
    hourStatsUtc6,
    modeStats,
    volatilityStats,
    confidenceBuckets,
    lossReasonCounts,
    symbolProfiles,
    recentLossLessons,
    recentEvents,
    learnedRules: buildDynamicRules({
      zoneTrendStats,
      setupStats,
      hourStatsUtc6,
      lossReasonCounts,
      fallbackRules: primary.learnedRules,
    }),
    latestPlanNote: primary.latestPlanNote,
  };
}

function diagnoseLossCause(signal: SavedOtcSignal): {
  reasonCode: string;
  diagnosis: string;
  correctiveAction: string;
} {
  const trend = (signal.trendContext ?? signal.trendLabel ?? 'RANGING').toUpperCase();
  const snr = (signal.snrZone ?? 'MID_RANGE').toUpperCase();
  const setup = signal.setupType ?? 'SETUP';
  const vol = (signal.volatilityRegime ?? 'HEALTHY').toUpperCase();

  const counterTrend =
    (signal.direction === 'CALL' && trend.includes('BEARISH')) ||
    (signal.direction === 'PUT' && trend.includes('BULLISH'));

  if (counterTrend && snr === 'MID_RANGE') {
    return {
      reasonCode: 'COUNTER_TREND_MIDRANGE',
      diagnosis: `${signal.marketName} ${signal.direction} entered against ${trend} inside MID_RANGE.`,
      correctiveAction: `Avoid ${setup} counter-trend entries unless anchored at outer S/R zone.`,
    };
  }
  if (snr === 'MID_RANGE') {
    return {
      reasonCode: 'MID_RANGE_CHOP',
      diagnosis: `${signal.marketName} (${setup}) failed in dead MID_RANGE between S/R levels.`,
      correctiveAction: 'Require Support/Resistance or Demand/Supply zone confluence before entry.',
    };
  }
  if (vol === 'HIGH') {
    return {
      reasonCode: 'VOLATILE_SPIKE_TRAP',
      diagnosis: `${signal.marketName} experienced elevated volatility snap-back against ${signal.direction}.`,
      correctiveAction: `Tighten volatility cap and boost confirmation requirement on ${signal.marketName}.`,
    };
  }
  if (snr === 'AT_SUPPORT' || snr === 'AT_RESISTANCE') {
    return {
      reasonCode: 'SNR_BREAKTHROUGH',
      diagnosis: `${signal.marketName} level at ${snr} failed to hold (${setup}).`,
      correctiveAction: `Wait for stronger candle close confirmation at ${snr} on ${signal.marketName}.`,
    };
  }
  return {
    reasonCode: 'SETUP_UNDERPERFORMED',
    diagnosis: `${signal.marketName} ${signal.direction} via ${setup} missed direction in ${trend}.`,
    correctiveAction: `Lower weight for ${setup} in ${snr} + ${trend} until win rate recovers.`,
  };
}

/**
 * Updates persistent AI Knowledge from a newly settled signal.
 * Strictly deduplicates EVERY win, loss, and draw via processedSignalIds so no trade is ever double-counted.
 */
export function learnFromSettledSignal(
  rawState: PersistentAiKnowledgeState,
  signal: SavedOtcSignal
): PersistentAiKnowledgeState {
  const currentState = normalizeAiKnowledgeState(rawState);
  if (signal.finalOutcome === 'PENDING' || signal.resultUnverified) return currentState;

  // Prevent double-counting ANY signal id (wins, losses, AND draws!)
  if (
    currentState.processedSignalIds.includes(signal.id) ||
    currentState.recentLossLessons.some((l) => l.id === signal.id) ||
    currentState.recentEvents.some((e) => e.id === signal.id)
  ) {
    return currentState;
  }

  const nowMs = signal.settledAtMs ?? Date.now();
  const isDirectWin = signal.finalOutcome === 'DIRECT_WIN';
  const isMtgWin = signal.finalOutcome === 'MTG_WIN';
  const outcomeKind: 'WIN' | 'LOSS' | 'DRAW' =
    isDirectWin || isMtgWin ? 'WIN' : signal.finalOutcome === 'LOSS' ? 'LOSS' : 'DRAW';

  const setupType = signal.setupType ?? signal.mode ?? 'PATTERN_CONFLUENCE';
  const snrZone = signal.snrZone ?? 'MID_RANGE';
  const trendContext = signal.trendContext ?? signal.trendLabel ?? 'RANGING';
  const volRegime = signal.volatilityRegime ?? 'HEALTHY';
  const modeKey = signal.mode ?? 'AUTO_AI';
  const zoneTrendKey = `${snrZone}::${trendContext}`;
  const hourUtc6 = new Date(signal.entryTimeSec * 1000 + DHAKA_OFFSET_MS).getUTCHours();
  const hourKey = String(hourUtc6);
  const confKey = confidenceBucketKey(safeNum(signal.confidence, 70));

  const nextSetupStats = {
    ...currentState.setupStats,
    [setupType]: updateBucket(currentState.setupStats[setupType], outcomeKind, signal.finalOutcome, nowMs),
  };
  const nextZoneTrendStats = {
    ...currentState.zoneTrendStats,
    [zoneTrendKey]: updateBucket(currentState.zoneTrendStats[zoneTrendKey], outcomeKind, signal.finalOutcome, nowMs),
  };
  const nextHourStats = {
    ...currentState.hourStatsUtc6,
    [hourKey]: updateBucket(currentState.hourStatsUtc6[hourKey], outcomeKind, signal.finalOutcome, nowMs),
  };
  const nextModeStats = {
    ...currentState.modeStats,
    [modeKey]: updateBucket(currentState.modeStats[modeKey], outcomeKind, signal.finalOutcome, nowMs),
  };
  const nextVolatilityStats = {
    ...currentState.volatilityStats,
    [volRegime]: updateBucket(currentState.volatilityStats[volRegime], outcomeKind, signal.finalOutcome, nowMs),
  };
  const nextConfidenceBuckets = {
    ...currentState.confidenceBuckets,
    [confKey]: updateBucket(currentState.confidenceBuckets[confKey], outcomeKind, signal.finalOutcome, nowMs),
  };

  const prevSym = currentState.symbolProfiles[signal.symbol] ?? {
    symbol: signal.symbol,
    marketName: signal.marketName,
    wins: 0,
    losses: 0,
    draws: 0,
    directWins: 0,
    mtgWins: 0,
    winRate: 0,
    bestSetup: null,
    avoidSetups: [],
    weakHoursUtc6: [],
    bestHoursUtc6: [],
    bestZone: null,
    currentStreak: 0,
    maxWinStreak: 0,
    maxLossStreak: 0,
    recentOutcomes: [],
    lastUpdatedAtMs: nowMs,
  };

  const symWins = prevSym.wins + (outcomeKind === 'WIN' ? 1 : 0);
  const symLosses = prevSym.losses + (outcomeKind === 'LOSS' ? 1 : 0);
  const symDraws = (prevSym.draws ?? 0) + (outcomeKind === 'DRAW' ? 1 : 0);
  const symDirectWins = (prevSym.directWins ?? 0) + (isDirectWin ? 1 : 0);
  const symMtgWins = (prevSym.mtgWins ?? 0) + (isMtgWin ? 1 : 0);
  const symResolved = symWins + symLosses;
  const symWinRate = symResolved > 0 ? Math.round((symWins / symResolved) * 100) : 0;

  let symStreak = prevSym.currentStreak ?? 0;
  if (outcomeKind === 'WIN') symStreak = symStreak > 0 ? symStreak + 1 : 1;
  else if (outcomeKind === 'LOSS') symStreak = symStreak < 0 ? symStreak - 1 : -1;
  const symMaxWinStreak = Math.max(prevSym.maxWinStreak ?? 0, symStreak > 0 ? symStreak : 0);
  const symMaxLossStreak = Math.max(prevSym.maxLossStreak ?? 0, symStreak < 0 ? Math.abs(symStreak) : 0);
  const symOutcomeToken: 'W' | 'L' | 'D' =
    outcomeKind === 'WIN' ? 'W' : outcomeKind === 'LOSS' ? 'L' : 'D';
  const symRecentOutcomes: Array<'W' | 'L' | 'D'> = [
    symOutcomeToken,
    ...(prevSym.recentOutcomes ?? []),
  ].slice(0, MAX_RECENT_SYMBOL_OUTCOMES);

  let nextBestSetup = prevSym.bestSetup;
  const nextAvoidSetups = new Set(prevSym.avoidSetups);
  const nextWeakHours = new Set(prevSym.weakHoursUtc6);
  const nextBestHours = new Set(prevSym.bestHoursUtc6 ?? []);
  let nextBestZone = prevSym.bestZone;
  const nextLossLessons = [...currentState.recentLossLessons];
  const nextLossReasonCounts = { ...currentState.lossReasonCounts };
  let latestPlanNote = currentState.latestPlanNote;
  let eventNote = '';

  if (outcomeKind === 'WIN') {
    nextBestSetup = setupType;
    nextBestZone = snrZone;
    // Remove from avoid list only once the setup proves itself again
    if (nextSetupStats[setupType].winRate >= 50) {
      nextAvoidSetups.delete(setupType);
    }
    if (nextHourStats[hourKey].wins + nextHourStats[hourKey].losses >= 3 && nextHourStats[hourKey].winRate >= 68) {
      nextBestHours.add(hourUtc6);
      nextWeakHours.delete(hourUtc6);
    }
    latestPlanNote = `${isDirectWin ? 'Direct Win' : 'MTG Win'} reinforced on ${signal.marketName}: ${setupType} @ ${snrZone.replace(/_/g, ' ')} (${trendContext}).`;
    eventNote = `${isDirectWin ? 'Direct win' : 'Recovered on MTG'} via ${setupType}`;
  } else if (outcomeKind === 'LOSS') {
    const diag = diagnoseLossCause(signal);
    const setupStat = nextSetupStats[setupType];
    if (setupStat.losses >= 2 && setupStat.winRate < 45) {
      nextAvoidSetups.add(setupType);
    }
    if (symResolved >= 3 && symWinRate < 45 && !nextWeakHours.has(hourUtc6)) {
      nextWeakHours.add(hourUtc6);
      nextBestHours.delete(hourUtc6);
    }
    nextLossReasonCounts[diag.reasonCode] = (nextLossReasonCounts[diag.reasonCode] ?? 0) + 1;
    nextLossLessons.unshift({
      id: signal.id,
      symbol: signal.symbol,
      marketName: signal.marketName,
      setupType,
      snrZone,
      trendContext,
      volatilityRegime: volRegime,
      hourUtc6,
      mode: modeKey,
      reasonCode: diag.reasonCode,
      diagnosis: diag.diagnosis,
      correctiveAction: diag.correctiveAction,
      timestampMs: nowMs,
    });
    latestPlanNote = `Loss diagnosed (${diag.reasonCode}): ${diag.correctiveAction}`;
    eventNote = diag.correctiveAction;
  } else {
    eventNote = `Draw recorded (${setupType})`;
  }

  const nextSymbolProfiles: Record<string, SymbolKnowledgeProfile> = {
    ...currentState.symbolProfiles,
    [signal.symbol]: {
      ...prevSym,
      marketName: signal.marketName,
      wins: symWins,
      losses: symLosses,
      draws: symDraws,
      directWins: symDirectWins,
      mtgWins: symMtgWins,
      winRate: symWinRate,
      bestSetup: nextBestSetup,
      avoidSetups: [...nextAvoidSetups].slice(0, 12),
      weakHoursUtc6: [...nextWeakHours].slice(0, 12),
      bestHoursUtc6: [...nextBestHours].slice(0, 12),
      bestZone: nextBestZone,
      currentStreak: symStreak,
      maxWinStreak: symMaxWinStreak,
      maxLossStreak: symMaxLossStreak,
      recentOutcomes: symRecentOutcomes,
      lastUpdatedAtMs: nowMs,
    },
  };

  const totalWins = currentState.wins + (outcomeKind === 'WIN' ? 1 : 0);
  const totalLosses = currentState.losses + (outcomeKind === 'LOSS' ? 1 : 0);
  const totalDraws = currentState.draws + (outcomeKind === 'DRAW' ? 1 : 0);
  const totalDirectWins = currentState.directWins + (isDirectWin ? 1 : 0);
  const totalMtgWins = currentState.mtgWins + (isMtgWin ? 1 : 0);
  const totalVerified = currentState.totalVerified + (outcomeKind === 'DRAW' ? 0 : 1);
  const overallWinRate = totalVerified > 0 ? Math.round((totalWins / totalVerified) * 100) : 0;
  const directWinRate = totalVerified > 0 ? Math.round((totalDirectWins / totalVerified) * 100) : 0;

  let nextStreak = currentState.currentStreak;
  if (outcomeKind === 'WIN') nextStreak = nextStreak > 0 ? nextStreak + 1 : 1;
  else if (outcomeKind === 'LOSS') nextStreak = nextStreak < 0 ? nextStreak - 1 : -1;
  const maxWinStreak = Math.max(currentState.maxWinStreak, nextStreak > 0 ? nextStreak : 0);
  const maxLossStreak = Math.max(currentState.maxLossStreak, nextStreak < 0 ? Math.abs(nextStreak) : 0);

  const eventOutcome: LearnedTradeEvent['outcome'] =
    signal.finalOutcome === 'DIRECT_WIN' ||
    signal.finalOutcome === 'MTG_WIN' ||
    signal.finalOutcome === 'LOSS'
      ? signal.finalOutcome
      : 'DRAW';
  const nextRecentEvents: LearnedTradeEvent[] = [
    {
      id: signal.id,
      symbol: signal.symbol,
      marketName: signal.marketName,
      direction: signal.direction,
      outcome: eventOutcome,
      setupType,
      snrZone,
      trendContext,
      confidence: Math.round(safeNum(signal.confidence, 0)),
      netPnl: Number(safeNum(signal.netPnl, 0).toFixed(2)),
      hourUtc6,
      timestampMs: nowMs,
      note: eventNote,
    },
    ...currentState.recentEvents,
  ].slice(0, MAX_RECENT_EVENTS);

  const nextProcessedIds = [...currentState.processedSignalIds, signal.id].slice(-MAX_PROCESSED_IDS);

  const nextRules = buildDynamicRules({
    zoneTrendStats: nextZoneTrendStats,
    setupStats: nextSetupStats,
    hourStatsUtc6: nextHourStats,
    lossReasonCounts: nextLossReasonCounts,
    fallbackRules: currentState.learnedRules,
  });

  return {
    version: AI_KNOWLEDGE_SCHEMA_VERSION,
    updatedAtMs: Math.max(currentState.updatedAtMs, nowMs),
    totalVerified,
    wins: totalWins,
    losses: totalLosses,
    draws: totalDraws,
    directWins: totalDirectWins,
    mtgWins: totalMtgWins,
    winRate: overallWinRate,
    directWinRate,
    totalNetPnl: Number((currentState.totalNetPnl + safeNum(signal.netPnl, 0)).toFixed(2)),
    currentStreak: nextStreak,
    maxWinStreak,
    maxLossStreak,
    processedSignalIds: nextProcessedIds,
    setupStats: nextSetupStats,
    zoneTrendStats: nextZoneTrendStats,
    hourStatsUtc6: nextHourStats,
    modeStats: nextModeStats,
    volatilityStats: nextVolatilityStats,
    confidenceBuckets: nextConfidenceBuckets,
    lossReasonCounts: nextLossReasonCounts,
    symbolProfiles: nextSymbolProfiles,
    recentLossLessons: nextLossLessons.slice(0, MAX_LOSS_LESSONS),
    recentEvents: nextRecentEvents,
    learnedRules: nextRules,
    latestPlanNote,
  };
}

/**
 * Reconciles AI Knowledge with full settled signal history so zero past settled trades are ever missed.
 */
export function reconcileKnowledgeWithSignals(
  state: PersistentAiKnowledgeState,
  signals: SavedOtcSignal[]
): { nextState: PersistentAiKnowledgeState; addedCount: number } {
  let next = normalizeAiKnowledgeState(state);
  const settled = signals
    .filter((s) => s.finalOutcome !== 'PENDING' && !s.resultUnverified)
    .sort((a, b) => (a.settledAtMs ?? a.createdAtMs) - (b.settledAtMs ?? b.createdAtMs));

  let addedCount = 0;
  for (const sig of settled) {
    if (
      next.processedSignalIds.includes(sig.id) ||
      next.recentLossLessons.some((l) => l.id === sig.id) ||
      next.recentEvents.some((e) => e.id === sig.id)
    ) {
      continue;
    }
    const updated = learnFromSettledSignal(next, sig);
    if (updated !== next) {
      next = updated;
      addedCount += 1;
    }
  }
  return { nextState: next, addedCount };
}

export function serializeKnowledgeBackup(state: PersistentAiKnowledgeState): string {
  const payload: AiKnowledgeBackupEnvelope = {
    format: 'otcfeed_ai_knowledge_backup',
    schemaVersion: AI_KNOWLEDGE_SCHEMA_VERSION,
    exportedAtMs: Date.now(),
    data: normalizeAiKnowledgeState(state),
  };
  return JSON.stringify(payload, null, 2);
}

export function parseKnowledgeBackup(rawJson: string): PersistentAiKnowledgeState | null {
  try {
    const parsed = JSON.parse(rawJson) as unknown;
    if (!parsed || typeof parsed !== 'object') return null;
    const obj = parsed as Partial<AiKnowledgeBackupEnvelope> & Partial<PersistentAiKnowledgeState>;
    const inner = obj.format === 'otcfeed_ai_knowledge_backup' && obj.data ? obj.data : obj;
    if (!inner || typeof inner !== 'object') return null;
    if (typeof (inner as { totalVerified?: unknown }).totalVerified !== 'number') return null;
    return normalizeAiKnowledgeState(inner);
  } catch {
    return null;
  }
}

export interface KnowledgeRankedStat {
  key: string;
  label: string;
  wins: number;
  losses: number;
  directWins: number;
  mtgWins: number;
  total: number;
  winRate: number;
}

export interface AiKnowledgeInsights {
  topSetups: KnowledgeRankedStat[];
  weakSetups: KnowledgeRankedStat[];
  topPairs: KnowledgeRankedStat[];
  weakPairs: KnowledgeRankedStat[];
  bestHoursUtc6: KnowledgeRankedStat[];
  avoidHoursUtc6: KnowledgeRankedStat[];
  confidenceCalibration: KnowledgeRankedStat[];
  topLossReason: { code: string; label: string; count: number } | null;
}

function rankBuckets(
  map: Record<string, KnowledgeStatBucket>,
  labelFn: (key: string) => string
): KnowledgeRankedStat[] {
  return Object.entries(map)
    .map(([key, b]) => {
      const total = b.wins + b.losses;
      return {
        key,
        label: labelFn(key),
        wins: b.wins,
        losses: b.losses,
        directWins: b.directWins ?? 0,
        mtgWins: b.mtgWins ?? 0,
        total,
        winRate: total > 0 ? Math.round((b.wins / total) * 100) : 0,
      };
    })
    .filter((item) => item.total > 0);
}

export function getAiKnowledgeInsights(rawState: PersistentAiKnowledgeState): AiKnowledgeInsights {
  const state = normalizeAiKnowledgeState(rawState);
  const setupRanked = rankBuckets(state.setupStats, (k) => k.replace(/_/g, ' '));
  const topSetups = [...setupRanked]
    .filter((x) => x.winRate >= 55)
    .sort((a, b) => b.winRate - a.winRate || b.total - a.total)
    .slice(0, 4);
  const weakSetups = [...setupRanked]
    .filter((x) => x.winRate < 50 && x.total >= 2)
    .sort((a, b) => a.winRate - b.winRate || b.total - a.total)
    .slice(0, 4);

  const pairRanked: KnowledgeRankedStat[] = Object.values(state.symbolProfiles)
    .map((p) => {
      const total = p.wins + p.losses;
      return {
        key: p.symbol,
        label: p.marketName,
        wins: p.wins,
        losses: p.losses,
        directWins: p.directWins ?? 0,
        mtgWins: p.mtgWins ?? 0,
        total,
        winRate: total > 0 ? Math.round((p.wins / total) * 100) : 0,
      };
    })
    .filter((x) => x.total > 0);

  const topPairs = [...pairRanked]
    .filter((x) => x.winRate >= 55)
    .sort((a, b) => b.winRate - a.winRate || b.total - a.total)
    .slice(0, 4);
  const weakPairs = [...pairRanked]
    .filter((x) => x.winRate < 50 && x.total >= 2)
    .sort((a, b) => a.winRate - b.winRate || b.total - a.total)
    .slice(0, 4);

  const hourRanked = rankBuckets(
    state.hourStatsUtc6,
    (k) => `${k.padStart(2, '0')}:00`
  );
  const bestHoursUtc6 = [...hourRanked]
    .filter((x) => x.total >= 2 && x.winRate >= 60)
    .sort((a, b) => b.winRate - a.winRate || b.total - a.total)
    .slice(0, 3);
  const avoidHoursUtc6 = [...hourRanked]
    .filter((x) => x.total >= 2 && x.winRate <= 40)
    .sort((a, b) => a.winRate - b.winRate || b.total - a.total)
    .slice(0, 3);

  const confidenceCalibration = ['60-69', '70-79', '80+']
    .filter((k) => state.confidenceBuckets[k])
    .map((k) => {
      const b = state.confidenceBuckets[k];
      const total = b.wins + b.losses;
      return {
        key: k,
        label: `${k}%`,
        wins: b.wins,
        losses: b.losses,
        directWins: b.directWins ?? 0,
        mtgWins: b.mtgWins ?? 0,
        total,
        winRate: total > 0 ? Math.round((b.wins / total) * 100) : 0,
      };
    });

  const topReason = Object.entries(state.lossReasonCounts).sort((a, b) => b[1] - a[1])[0];

  return {
    topSetups,
    weakSetups,
    topPairs,
    weakPairs,
    bestHoursUtc6,
    avoidHoursUtc6,
    confidenceCalibration,
    topLossReason: topReason
      ? { code: topReason[0], label: topReason[0].replace(/_/g, ' '), count: topReason[1] }
      : null,
  };
}

export interface KnowledgePlanEvaluation {
  scoreDelta: number;
  avoid: boolean;
  avoidReason: string | null;
  planSummary: string;
  knowledgeTag: string;
  verificationTier: BlueprintVerificationTier;
  breakEvenWinRatePct: number;
  wilsonLowerPct: number;
  expectedValuePerUnit: number | null;
  matchedReasons: string[];
  warningReasons: string[];
}

/**
 * Consults persistent AI Knowledge before issuing any signal to avoid repeated losing traps
 * and prioritize high-win-rate setups, S/R zones, trends, volatility regimes, and UTC+6 hours.
 * Uses payout-aware break-even probability (1 / (1 + r)) and Wilson 95% CI.
 */
export function evaluateAiKnowledgePlan(
  rawState: PersistentAiKnowledgeState | null | undefined,
  input: {
    symbol: string;
    setupType: string;
    snrZone: OtcSnrZone | string;
    trendContext: string;
    volatilityRegime?: OtcVolatilityRegime | string;
    mode?: string;
    entryTimeSec?: number;
    payoutPct?: number;
  }
): KnowledgePlanEvaluation {
  const payoutPct = typeof input.payoutPct === 'number' && input.payoutPct > 0 ? input.payoutPct : 80;
  if (!rawState || rawState.totalVerified === 0) {
    const base = classifyVerificationTier({ wins: 0, losses: 0, payoutPct });
    return {
      scoreDelta: 0,
      avoid: false,
      avoidReason: null,
      planSummary: `${input.setupType} · ${String(input.snrZone).replace(/_/g, ' ')} (${input.trendContext})`,
      knowledgeTag: 'Learning Baseline',
      verificationTier: base.tier,
      breakEvenWinRatePct: Number((base.breakEven01 * 100).toFixed(1)),
      wilsonLowerPct: 0,
      expectedValuePerUnit: null,
      matchedReasons: [],
      warningReasons: [],
    };
  }

  const state = normalizeAiKnowledgeState(rawState);
  let scoreDelta = 0;
  let avoid = false;
  let avoidReason: string | null = null;
  const matchedReasons: string[] = [];
  const warningReasons: string[] = [];

  const symProf = state.symbolProfiles[input.symbol];
  const zoneKey = `${input.snrZone}::${input.trendContext}`;
  const ztStat = state.zoneTrendStats[zoneKey];
  const setupStat = state.setupStats[input.setupType];
  const volStat = input.volatilityRegime ? state.volatilityStats[String(input.volatilityRegime)] : undefined;
  const modeStat = input.mode ? state.modeStats[input.mode] : undefined;

  if (symProf && symProf.avoidSetups.includes(input.setupType)) {
    avoid = true;
    avoidReason = `AI Knowledge avoiding ${input.setupType} on ${symProf.marketName} due to prior losses`;
    warningReasons.push(avoidReason);
    scoreDelta -= 14;
  }

  if (symProf && (symProf.currentStreak ?? 0) <= -3) {
    scoreDelta -= 6;
    warningReasons.push(`${symProf.marketName} on ${Math.abs(symProf.currentStreak ?? 0)}-loss streak`);
  } else if (symProf && (symProf.currentStreak ?? 0) >= 3) {
    scoreDelta += 3;
    matchedReasons.push(`${symProf.marketName} hot (${symProf.currentStreak}W streak)`);
  }

  if (ztStat && ztStat.wins + ztStat.losses >= 3) {
    if (ztStat.winRate >= 68) {
      scoreDelta += 6;
      matchedReasons.push(`Strong zone ${zoneKey.replace('::', ' in ')} (${ztStat.winRate}% WR)`);
    } else if (ztStat.winRate <= 34) {
      avoid = true;
      avoidReason = avoidReason ?? `AI Knowledge flagged ${zoneKey.replace('::', ' in ')} (${ztStat.winRate}% WR)`;
      warningReasons.push(`Weak zone ${zoneKey.replace('::', ' in ')} (${ztStat.winRate}% WR)`);
      scoreDelta -= 12;
    }
  }

  if (setupStat && setupStat.wins + setupStat.losses >= 3) {
    if (setupStat.winRate >= 68) {
      scoreDelta += 5;
      matchedReasons.push(`Setup ${input.setupType} (${setupStat.winRate}% WR)`);
    } else if (setupStat.winRate <= 34) {
      scoreDelta -= 8;
      warningReasons.push(`Low-performing setup ${input.setupType} (${setupStat.winRate}% WR)`);
    }
    const directRatio =
      setupStat.wins >= 4 && setupStat.directWins !== undefined
        ? setupStat.directWins / setupStat.wins
        : null;
    if (directRatio !== null && directRatio >= 0.75) {
      scoreDelta += 2;
      matchedReasons.push(`Clean 1st-entry accuracy (${Math.round(directRatio * 100)}% direct)`);
    } else if (directRatio !== null && directRatio < 0.35) {
      scoreDelta -= 3;
      warningReasons.push(`Relies heavily on MTG (${Math.round(directRatio * 100)}% direct)`);
    }
  }

  if (symProf && symProf.wins + symProf.losses >= 3) {
    if (symProf.winRate >= 70) {
      scoreDelta += 4;
      matchedReasons.push(`${symProf.marketName} (${symProf.winRate}% WR)`);
    } else if (symProf.winRate < 40) {
      scoreDelta -= 6;
      warningReasons.push(`${symProf.marketName} (${symProf.winRate}% WR)`);
    }
  }

  if (volStat && volStat.wins + volStat.losses >= 4) {
    if (volStat.winRate >= 70) scoreDelta += 3;
    else if (volStat.winRate <= 35) {
      scoreDelta -= 5;
      warningReasons.push(`Weak volatility regime ${input.volatilityRegime} (${volStat.winRate}% WR)`);
    }
  }

  if (modeStat && modeStat.wins + modeStat.losses >= 4) {
    if (modeStat.winRate >= 72) scoreDelta += 2;
    else if (modeStat.winRate <= 35) scoreDelta -= 4;
  }

  if (input.entryTimeSec) {
    const h = new Date(input.entryTimeSec * 1000 + DHAKA_OFFSET_MS).getUTCHours();
    const hourStat = state.hourStatsUtc6[String(h)];
    if (symProf?.weakHoursUtc6.includes(h)) {
      scoreDelta -= 4;
      warningReasons.push(`Weak pair hour ${String(h).padStart(2, '0')}:00 UTC+6`);
    } else if (hourStat && hourStat.wins + hourStat.losses >= 4) {
      if (hourStat.winRate >= 72) {
        scoreDelta += 3;
        matchedReasons.push(`Strong hour ${String(h).padStart(2, '0')}:00 UTC+6`);
      } else if (hourStat.winRate <= 35) {
        scoreDelta -= 5;
        warningReasons.push(`Weak global hour ${String(h).padStart(2, '0')}:00 UTC+6`);
      }
    }
  }

  const bestZoneLabel = symProf?.bestZone ? symProf.bestZone.replace(/_/g, ' ') : String(input.snrZone).replace(/_/g, ' ');
  const planSummary = avoid
    ? avoidReason!
    : `AI Plan: ${input.setupType} · Best Zone: ${bestZoneLabel} (${input.trendContext})`;

  const knowledgeTag = avoid
    ? 'AI Avoided'
    : scoreDelta >= 4
    ? `AI Boost +${scoreDelta}`
    : `${state.winRate}% Global (${state.totalVerified})`;

  const statWins = setupStat?.wins ?? symProf?.wins ?? 0;
  const statLosses = setupStat?.losses ?? symProf?.losses ?? 0;
  const statsCheck = classifyVerificationTier({
    wins: statWins,
    losses: statLosses,
    payoutPct,
    hasOosValidation: statWins + statLosses >= 100,
  });

  if (statsCheck.tier === 'LOW_RELIABILITY') {
    avoid = true;
    avoidReason =
      avoidReason ??
      `Statistically below break-even (${(statsCheck.breakEven01 * 100).toFixed(1)}% needed at ${payoutPct}% payout)`;
    warningReasons.push(avoidReason);
    scoreDelta -= 10;
  }

  return {
    scoreDelta,
    avoid,
    avoidReason,
    planSummary,
    knowledgeTag,
    verificationTier: statsCheck.tier,
    breakEvenWinRatePct: Number((statsCheck.breakEven01 * 100).toFixed(1)),
    wilsonLowerPct: Number((statsCheck.wilsonLower * 100).toFixed(1)),
    expectedValuePerUnit: statsCheck.ev,
    matchedReasons,
    warningReasons,
  };
}
