import { isMarketLocked } from './qxCatalog.ts';
import type { QxSymbolInfo } from './types.ts';

export interface ConfiguredOtcFeedKey {
  keyId: string;
  envName: string;
  apiKey: string;
}

export interface AccountQuotaEntry {
  freePlanLimitReached: boolean;
  unlockedSymbols: string[];
  probedToday: boolean;
  isPro?: boolean;
  invalid?: boolean;
}

export type AccountQuotaMap = Record<string, AccountQuotaEntry>;

const PLACEHOLDER_RE = /^(MY_|YOUR_|REPLACE|EXAMPLE|TEST_KEY)/i;

/**
 * Computes a deterministic, non-reversible identifier for an API key
 * so quota state can be persisted on disk without storing secrets.
 */
export function fingerprintApiKey(apiKey: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < apiKey.length; i++) {
    const ch = apiKey.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= ch + ((i + 1) * 31);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  const p1 = (h1 >>> 0).toString(16).padStart(8, '0');
  const p2 = (h2 >>> 0).toString(16).padStart(8, '0');
  return `k_${p1}${p2}`;
}

function normalizeCandidateKey(raw: string | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim().replace(/^["']|["']$/g, '').trim();
  if (!trimmed || PLACEHOLDER_RE.test(trimmed)) return null;
  return trimmed;
}

/**
 * Collects primary OTCFEED_API_KEY plus additional accounts
 * OTCFEED_API_KEY_2 .. OTCFEED_API_KEY_10 and optional comma-separated OTCFEED_API_KEYS.
 */
export function collectConfiguredOtcFeedKeys(
  env: Record<string, string | undefined>
): ConfiguredOtcFeedKey[] {
  const orderedSlots: Array<{ envName: string; raw?: string }> = [
    { envName: 'OTCFEED_API_KEY', raw: env.OTCFEED_API_KEY },
  ];

  for (let idx = 2; idx <= 10; idx++) {
    const envName = `OTCFEED_API_KEY_${idx}`;
    if (env[envName]) {
      orderedSlots.push({ envName, raw: env[envName] });
    }
  }

  if (env.OTCFEED_API_KEYS) {
    const parts = env.OTCFEED_API_KEYS.split(/[\n,;]+/);
    parts.forEach((part, idx) => {
      orderedSlots.push({ envName: `OTCFEED_API_KEYS[${idx + 1}]`, raw: part });
    });
  }

  const seenKeys = new Set<string>();
  const result: ConfiguredOtcFeedKey[] = [];

  for (const slot of orderedSlots) {
    const clean = normalizeCandidateKey(slot.raw);
    if (!clean || seenKeys.has(clean)) continue;
    seenKeys.add(clean);
    result.push({
      keyId: fingerprintApiKey(clean),
      envName: slot.envName,
      apiKey: clean,
    });
  }

  return result;
}

export function pruneInactiveAccountQuotas(
  accountQuotas: AccountQuotaMap,
  activeKeyIds: readonly string[]
): AccountQuotaMap {
  if (activeKeyIds.length === 0) return { ...accountQuotas };
  const activeSet = new Set(activeKeyIds);
  const pruned: AccountQuotaMap = {};
  for (const [keyId, entry] of Object.entries(accountQuotas)) {
    if (activeSet.has(keyId)) {
      pruned[keyId] = entry;
    }
  }
  return pruned;
}

export function getCombinedUnlockedSymbols(
  accountQuotas: AccountQuotaMap,
  activeKeyIds: readonly string[],
  legacyUnlocked: readonly string[] = []
): string[] {
  const activeSet = new Set(activeKeyIds);
  const union = new Set<string>();

  for (const [keyId, entry] of Object.entries(accountQuotas)) {
    if (activeSet.size > 0 && !activeSet.has(keyId)) continue;
    if (entry.invalid) continue;
    for (const sym of entry.unlockedSymbols) {
      union.add(sym);
    }
  }

  if (union.size === 0 && activeKeyIds.length <= 1) {
    for (const sym of legacyUnlocked) {
      union.add(sym);
    }
  }

  return Array.from(union);
}

/**
 * Returns true when all valid (non-invalid) non-Pro keys have hit their 5/day limit.
 */
export function isPoolGloballyLimited(
  accountQuotas: AccountQuotaMap,
  activeKeys: readonly ConfiguredOtcFeedKey[]
): boolean {
  if (activeKeys.length === 0) return false;
  const validKeys = activeKeys.filter((k) => !accountQuotas[k.keyId]?.invalid);
  if (validKeys.length === 0) return true;
  if (validKeys.some((k) => Boolean(accountQuotas[k.keyId]?.isPro))) return false;
  return validKeys.every((k) => Boolean(accountQuotas[k.keyId]?.freePlanLimitReached));
}

/**
 * Determines whether un-unlocked markets must remain LOCKED in the terminal UI & engine:
 * - False if no keys configured (unauthenticated preview mode) or if any valid key is Pro.
 * - True whenever all valid keys hit 5/day limit, discovery is still inspecting keys,
 *   or some Free keys are already limited/unlocked while others haven't confirmed Pro/unlimited.
 */
export function shouldLockUnopenedMarkets(
  accountQuotas: AccountQuotaMap,
  activeKeys: readonly ConfiguredOtcFeedKey[],
  discoveryInProgress = false
): boolean {
  if (activeKeys.length === 0) return false;

  const validKeys = activeKeys.filter((k) => !accountQuotas[k.keyId]?.invalid);
  if (validKeys.length === 0) return true;

  if (validKeys.some((k) => Boolean(accountQuotas[k.keyId]?.isPro))) {
    return false;
  }

  if (validKeys.every((k) => Boolean(accountQuotas[k.keyId]?.freePlanLimitReached))) {
    return true;
  }

  if (discoveryInProgress) {
    return true;
  }

  // On Free-plan accounts, keep non-unlocked markets locked unless every valid key explicitly
  // confirmed spare quota (`probedToday && !freePlanLimitReached`).
  const allConfirmedSpareQuota = validKeys.every((k) => {
    const e = accountQuotas[k.keyId];
    return Boolean(e?.probedToday && !e.freePlanLimitReached);
  });
  return !allConfirmedSpareQuota;
}

/**
 * Picks the best OTCFeed API account for fetching/streaming a symbol:
 * 1) Any valid configured account that has ALREADY unlocked `symbol` today
 *    (if multiple accounts share the same market, pick the least-loaded valid owner).
 * 2) Otherwise, a valid account not yet at its 5/day limit with the fewest unlocked symbols so far.
 */
export function pickAccountForSymbol(
  accountQuotas: AccountQuotaMap,
  activeKeys: readonly ConfiguredOtcFeedKey[],
  symbol: string,
  excludedKeyIds: ReadonlySet<string> = new Set()
): ConfiguredOtcFeedKey | null {
  if (activeKeys.length === 0) return null;

  const owningKeys = activeKeys
    .filter((key) => {
      if (excludedKeyIds.has(key.keyId)) return false;
      const entry = accountQuotas[key.keyId];
      if (!entry || entry.invalid) return false;
      return entry.unlockedSymbols.includes(symbol);
    })
    .sort((a, b) => {
      const aCount = accountQuotas[a.keyId]?.unlockedSymbols.length ?? 0;
      const bCount = accountQuotas[b.keyId]?.unlockedSymbols.length ?? 0;
      return aCount - bCount;
    });

  if (owningKeys.length > 0) {
    return owningKeys[0];
  }

  const available = activeKeys
    .filter((key) => {
      if (excludedKeyIds.has(key.keyId)) return false;
      const entry = accountQuotas[key.keyId];
      if (entry?.invalid) return false;
      return !entry?.freePlanLimitReached;
    })
    .sort((a, b) => {
      const aCount = accountQuotas[a.keyId]?.unlockedSymbols.length ?? 0;
      const bCount = accountQuotas[b.keyId]?.unlockedSymbols.length ?? 0;
      return aCount - bCount;
    });

  return available[0] ?? null;
}

/**
 * Merges signal-ready unlocked open markets across all accounts into the active selection,
 * preserving user order and removing any closed/locked entries.
 */
export function mergeUnlockedOpenMarkets(
  currentSelection: readonly string[],
  availableMarkets: readonly QxSymbolInfo[],
  unlockedSymbols: readonly string[],
  freePlanLimitReached: boolean,
  minPayoutPct: number,
  autoAddSymbols: readonly string[] = unlockedSymbols
): string[] {
  const marketMap = new Map(availableMarkets.map((m) => [m.symbol, m]));
  const unlockedSet = new Set(unlockedSymbols);

  const kept = currentSelection.filter((sym) => {
    const info = marketMap.get(sym);
    return Boolean(info && !isMarketLocked(info, freePlanLimitReached, unlockedSet, minPayoutPct));
  });

  const resultSet = new Set<string>(kept);
  for (const sym of autoAddSymbols) {
    const info = marketMap.get(sym);
    if (!info) continue;
    if (isMarketLocked(info, freePlanLimitReached, unlockedSet, minPayoutPct)) continue;
    resultSet.add(sym);
  }

  return Array.from(resultSet);
}
