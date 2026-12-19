import type { MarketCategory, QxSymbolInfo } from './types.ts';

export interface ApprovedQxEntry {
  displayName: string; // Always includes (OTC)
  category: MarketCategory;
  expectedSymbol: string;
}

export const APPROVED_QX_CATALOGUE: readonly ApprovedQxEntry[] = [
  // Currencies (41)
  { displayName: 'AUD/NZD (OTC)', category: 'Currency', expectedSymbol: 'AUDNZD_otc' },
  { displayName: 'AUD/CAD (OTC)', category: 'Currency', expectedSymbol: 'AUDCAD_otc' },
  { displayName: 'AUD/CHF (OTC)', category: 'Currency', expectedSymbol: 'AUDCHF_otc' },
  { displayName: 'AUD/JPY (OTC)', category: 'Currency', expectedSymbol: 'AUDJPY_otc' },
  { displayName: 'AUD/USD (OTC)', category: 'Currency', expectedSymbol: 'AUDUSD_otc' },
  { displayName: 'BRL/USD (OTC)', category: 'Currency', expectedSymbol: 'BRLUSD_otc' },
  { displayName: 'CAD/CHF (OTC)', category: 'Currency', expectedSymbol: 'CADCHF_otc' },
  { displayName: 'CAD/JPY (OTC)', category: 'Currency', expectedSymbol: 'CADJPY_otc' },
  { displayName: 'CHF/JPY (OTC)', category: 'Currency', expectedSymbol: 'CHFJPY_otc' },
  { displayName: 'EUR/AUD (OTC)', category: 'Currency', expectedSymbol: 'EURAUD_otc' },
  { displayName: 'EUR/CAD (OTC)', category: 'Currency', expectedSymbol: 'EURCAD_otc' },
  { displayName: 'EUR/CHF (OTC)', category: 'Currency', expectedSymbol: 'EURCHF_otc' },
  { displayName: 'EUR/GBP (OTC)', category: 'Currency', expectedSymbol: 'EURGBP_otc' },
  { displayName: 'EUR/JPY (OTC)', category: 'Currency', expectedSymbol: 'EURJPY_otc' },
  { displayName: 'EUR/NZD (OTC)', category: 'Currency', expectedSymbol: 'EURNZD_otc' },
  { displayName: 'EUR/USD (OTC)', category: 'Currency', expectedSymbol: 'EURUSD_otc' },
  { displayName: 'GBP/AUD (OTC)', category: 'Currency', expectedSymbol: 'GBPAUD_otc' },
  { displayName: 'GBP/CAD (OTC)', category: 'Currency', expectedSymbol: 'GBPCAD_otc' },
  { displayName: 'GBP/CHF (OTC)', category: 'Currency', expectedSymbol: 'GBPCHF_otc' },
  { displayName: 'GBP/JPY (OTC)', category: 'Currency', expectedSymbol: 'GBPJPY_otc' },
  { displayName: 'GBP/NZD (OTC)', category: 'Currency', expectedSymbol: 'GBPNZD_otc' },
  { displayName: 'GBP/USD (OTC)', category: 'Currency', expectedSymbol: 'GBPUSD_otc' },
  { displayName: 'NZD/CAD (OTC)', category: 'Currency', expectedSymbol: 'NZDCAD_otc' },
  { displayName: 'NZD/CHF (OTC)', category: 'Currency', expectedSymbol: 'NZDCHF_otc' },
  { displayName: 'NZD/JPY (OTC)', category: 'Currency', expectedSymbol: 'NZDJPY_otc' },
  { displayName: 'NZD/USD (OTC)', category: 'Currency', expectedSymbol: 'NZDUSD_otc' },
  { displayName: 'USD/ARS (OTC)', category: 'Currency', expectedSymbol: 'USDARS_otc' },
  { displayName: 'USD/BDT (OTC)', category: 'Currency', expectedSymbol: 'USDBDT_otc' },
  { displayName: 'USD/CAD (OTC)', category: 'Currency', expectedSymbol: 'USDCAD_otc' },
  { displayName: 'USD/CHF (OTC)', category: 'Currency', expectedSymbol: 'USDCHF_otc' },
  { displayName: 'USD/COP (OTC)', category: 'Currency', expectedSymbol: 'USDCOP_otc' },
  { displayName: 'USD/DZD (OTC)', category: 'Currency', expectedSymbol: 'USDDZD_otc' },
  { displayName: 'USD/EGP (OTC)', category: 'Currency', expectedSymbol: 'USDEGP_otc' },
  { displayName: 'USD/IDR (OTC)', category: 'Currency', expectedSymbol: 'USDIDR_otc' },
  { displayName: 'USD/INR (OTC)', category: 'Currency', expectedSymbol: 'USDINR_otc' },
  { displayName: 'USD/JPY (OTC)', category: 'Currency', expectedSymbol: 'USDJPY_otc' },
  { displayName: 'USD/MXN (OTC)', category: 'Currency', expectedSymbol: 'USDMXN_otc' },
  { displayName: 'USD/NGN (OTC)', category: 'Currency', expectedSymbol: 'USDNGN_otc' },
  { displayName: 'USD/PHP (OTC)', category: 'Currency', expectedSymbol: 'USDPHP_otc' },
  { displayName: 'USD/PKR (OTC)', category: 'Currency', expectedSymbol: 'USDPKR_otc' },
  { displayName: 'USD/ZAR (OTC)', category: 'Currency', expectedSymbol: 'USDZAR_otc' },

  // Cryptocurrencies (17)
  { displayName: 'Avalanche (OTC)', category: 'Cryptocurrency', expectedSymbol: 'AVAUSD_otc' },
  { displayName: 'Axie Infinity (OTC)', category: 'Cryptocurrency', expectedSymbol: 'AXSUSD_otc' },
  { displayName: 'Bitcoin (OTC)', category: 'Cryptocurrency', expectedSymbol: 'BTCUSD_otc' },
  { displayName: 'Bitcoin Cash (OTC)', category: 'Cryptocurrency', expectedSymbol: 'BCHUSD_otc' },
  { displayName: 'BNB (OTC)', category: 'Cryptocurrency', expectedSymbol: 'BNBUSD_otc' },
  { displayName: 'Chainlink (OTC)', category: 'Cryptocurrency', expectedSymbol: 'LINUSD_otc' },
  { displayName: 'Cosmos (OTC)', category: 'Cryptocurrency', expectedSymbol: 'ATOUSD_otc' },
  { displayName: 'Dash (OTC)', category: 'Cryptocurrency', expectedSymbol: 'DASUSD_otc' },
  { displayName: 'Ethereum (OTC)', category: 'Cryptocurrency', expectedSymbol: 'ETHUSD_otc' },
  { displayName: 'Ethereum Classic (OTC)', category: 'Cryptocurrency', expectedSymbol: 'ETCUSD_otc' },
  { displayName: 'Litecoin (OTC)', category: 'Cryptocurrency', expectedSymbol: 'LTCUSD_otc' },
  { displayName: 'Polkadot (OTC)', category: 'Cryptocurrency', expectedSymbol: 'DOTUSD_otc' },
  { displayName: 'Ripple (OTC)', category: 'Cryptocurrency', expectedSymbol: 'XRPUSD_otc' },
  { displayName: 'Solana (OTC)', category: 'Cryptocurrency', expectedSymbol: 'SOLUSD_otc' },
  { displayName: 'Toncoin (OTC)', category: 'Cryptocurrency', expectedSymbol: 'TONUSD_otc' },
  { displayName: 'Trump (OTC)', category: 'Cryptocurrency', expectedSymbol: 'TRUUSD_otc' },
  { displayName: 'Zcash (OTC)', category: 'Cryptocurrency', expectedSymbol: 'ZECUSD_otc' },

  // Commodities (4)
  { displayName: 'Gold (OTC)', category: 'Commodity', expectedSymbol: 'XAUUSD_otc' },
  { displayName: 'Silver (OTC)', category: 'Commodity', expectedSymbol: 'XAGUSD_otc' },
  { displayName: 'UK Brent (OTC)', category: 'Commodity', expectedSymbol: 'UKBrent_otc' },
  { displayName: 'US Crude (OTC)', category: 'Commodity', expectedSymbol: 'USCrude_otc' },
] as const;

export const DAILY_PREFERRED_UNLOCK_SYMBOLS: readonly string[] = [
  'BRLUSD_otc',
  'USDNGN_otc',
  'USDARS_otc',
  'USDINR_otc',
  'USDBDT_otc',
  'NZDJPY_otc',
  'USDDZD_otc',
  'USDMXN_otc',
  'USDCOP_otc',
  'USDPHP_otc',
  'USDIDR_otc',
  'USDPKR_otc',
] as const;

export const DEFAULT_SIX_SYMBOLS = DAILY_PREFERRED_UNLOCK_SYMBOLS.slice(0, 6);

export interface RawOtcFeedSymbol {
  symbol: string;
  name?: string;
  market?: string;
  broker?: string;
  first?: number;
  last?: number;
  bars_1m?: number;
  live?: boolean;
  payout?: {
    value?: number;
    active?: boolean;
    at?: number;
  } | null;
}

const CATALOG_BY_NAME = new Map<string, ApprovedQxEntry>(
  APPROVED_QX_CATALOGUE.map((item) => [item.displayName.toLowerCase(), item])
);

const CATALOG_BY_SYMBOL = new Map<string, ApprovedQxEntry>(
  APPROVED_QX_CATALOGUE.map((item) => [item.expectedSymbol.toLowerCase(), item])
);

export function ensureOtcLabel(name: string): string {
  const trimmed = name.trim();
  return /\(OTC\)$/i.test(trimmed) ? trimmed : `${trimmed} (OTC)`;
}

/**
 * Parses OTCFeed Free-plan limit message ("Free plan: 5 charts a day. Today you opened: ...")
 * and returns matching approved Quotex OTC symbol IDs.
 */
export function parseOpenedChartsNotice(
  message: string,
  available: QxSymbolInfo[] = []
): string[] {
  const match = message.match(/Today you opened:\s*(.+?)(?:\.\s*Upgrade|$)/i);
  if (!match) return [];

  const names = match[1]
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  const byName = new Map<string, string>();
  for (const item of APPROVED_QX_CATALOGUE) {
    byName.set(item.displayName.toLowerCase(), item.expectedSymbol);
  }
  // Support common inverted slash notation (e.g. "USD/BRL (OTC)" -> BRLUSD_otc)
  byName.set('usd/brl (otc)', 'BRLUSD_otc');
  for (const item of available) {
    byName.set(item.name.toLowerCase(), item.symbol);
  }

  const matched: string[] = [];
  for (const rawName of names) {
    const exact = byName.get(rawName.toLowerCase());
    if (exact && !matched.includes(exact)) {
      matched.push(exact);
    }
  }
  return matched;
}

/**
 * Orders open, payout-qualified markets for daily OTCFeed slot unlocking:
 * 1) User's 12 daily preferred OTC pairs in exact priority order (when live & >= minPayoutPct)
 * 2) Remaining open >= minPayoutPct markets sorted by highest payout descending.
 */
export function prioritizeDailyUnlockCandidates(
  available: readonly QxSymbolInfo[],
  minPayoutPct = 65,
  preferredSymbols: readonly string[] = DAILY_PREFERRED_UNLOCK_SYMBOLS
): string[] {
  const tradable = available.filter(
    (m) => m.live && m.payoutActive && m.payout >= minPayoutPct
  );
  const tradableSet = new Set(tradable.map((m) => m.symbol));

  const preferredOpen = preferredSymbols.filter((sym) => tradableSet.has(sym));
  const preferredSet = new Set(preferredOpen);

  const fallbackOpen = tradable
    .filter((m) => !preferredSet.has(m.symbol))
    .slice()
    .sort((a, b) => {
      if (b.payout !== a.payout) return b.payout - a.payout;
      return a.name.localeCompare(b.name);
    })
    .map((m) => m.symbol);

  return [...preferredOpen, ...fallbackOpen];
}

/**
 * Strictly filters OTCFeed /v1/symbols output to ONLY approved Quotex (broker === 'quotex',
 * market === 'otc', non-PO) instruments present in the supplied QX catalogue.
 */
export function filterApprovedQxSymbols(rawSymbols: RawOtcFeedSymbol[]): QxSymbolInfo[] {
  const matched: QxSymbolInfo[] = [];
  const seen = new Set<string>();

  for (const item of rawSymbols) {
    if (!item || typeof item.symbol !== 'string') continue;
    // Reject Pocket Option or non-Quotex or non-OTC symbols immediately
    if (item.symbol.toLowerCase().startsWith('po.')) continue;
    if (item.broker && item.broker.toLowerCase() !== 'quotex') continue;
    if (item.market && item.market.toLowerCase() !== 'otc') continue;
    if (!item.symbol.toLowerCase().endsWith('_otc')) continue;

    const bySym = CATALOG_BY_SYMBOL.get(item.symbol.toLowerCase());
    const normalizedName = item.name ? ensureOtcLabel(item.name) : '';
    const byName = normalizedName ? CATALOG_BY_NAME.get(normalizedName.toLowerCase()) : undefined;
    const entry = bySym ?? byName;

    if (!entry) continue;
    if (seen.has(item.symbol)) continue;
    seen.add(item.symbol);

    matched.push({
      symbol: item.symbol,
      name: entry.displayName,
      category: entry.category,
      live: Boolean(item.live),
      payout: typeof item.payout?.value === 'number' ? item.payout.value : 0,
      payoutActive: Boolean(item.payout?.active),
      payoutUpdatedAt: typeof item.payout?.at === 'number' ? item.payout.at : null,
      bars1m: typeof item.bars_1m === 'number' ? item.bars_1m : 0,
      firstTime: typeof item.first === 'number' ? item.first : null,
      lastTime: typeof item.last === 'number' ? item.last : null,
    });
  }

  // Sort live markets first, then highest payout first, then alphabetically
  return matched.sort((a, b) => {
    if (a.live !== b.live) return a.live ? -1 : 1;
    if (b.payout !== a.payout) return b.payout - a.payout;
    return a.name.localeCompare(b.name);
  });
}

export function pickDefaultSixSymbols(
  available: QxSymbolInfo[],
  unlockedSymbols: string[] = [],
  minPayoutPct = 65,
  freePlanLimitReached = false,
  targetCapacity = 6
): string[] {
  const unlockedSet = new Set(unlockedSymbols);
  const tradable = available.filter(
    (s) => !isMarketLocked(s, freePlanLimitReached, unlockedSet, minPayoutPct)
  );
  const tradableSet = new Set(tradable.map((s) => s.symbol));

  const unlockedLive = unlockedSymbols.filter((sym) => tradableSet.has(sym));
  if (freePlanLimitReached) {
    return unlockedLive;
  }

  if (unlockedLive.length >= 2) {
    const cap =
      targetCapacity > 6
        ? Math.max(unlockedLive.length, Math.min(20, targetCapacity))
        : Math.min(5, Math.max(unlockedLive.length, 4));
    const liveFill = tradable
      .filter((s) => !unlockedLive.includes(s.symbol))
      .map((s) => s.symbol);
    return [...unlockedLive, ...liveFill].slice(0, cap);
  }

  const singleCap = Math.min(20, Math.max(1, targetCapacity));
  const preferred = DEFAULT_SIX_SYMBOLS.filter((sym) => tradableSet.has(sym));
  if (preferred.length >= singleCap) return preferred.slice(0, singleCap);

  const liveFill = tradable
    .filter((s) => !preferred.includes(s.symbol as (typeof DEFAULT_SIX_SYMBOLS)[number]))
    .map((s) => s.symbol);

  return [...preferred, ...liveFill].slice(0, singleCap);
}

export function isMarketLocked(
  market: QxSymbolInfo,
  freePlanLimitReached: boolean,
  unlockedSet: ReadonlySet<string>,
  minPayoutPct = 65
): boolean {
  if (!market.live || !market.payoutActive) return true;
  if (market.payout < minPayoutPct) return true;
  if (freePlanLimitReached && market.sourceProvider !== 'biquote' && !unlockedSet.has(market.symbol)) {
    return true;
  }
  return false;
}

export function sortMarketsOpenFirst(
  markets: QxSymbolInfo[],
  freePlanLimitReached = false,
  unlockedSymbols: readonly string[] = [],
  minPayoutPct = 65
): QxSymbolInfo[] {
  const unlockedSet = new Set(unlockedSymbols);
  return markets.slice().sort((a, b) => {
    const aLocked = isMarketLocked(a, freePlanLimitReached, unlockedSet, minPayoutPct);
    const bLocked = isMarketLocked(b, freePlanLimitReached, unlockedSet, minPayoutPct);
    if (aLocked !== bLocked) return aLocked ? 1 : -1;
    if (a.live !== b.live) return a.live ? -1 : 1;
    if (b.payout !== a.payout) return b.payout - a.payout;
    return a.name.localeCompare(b.name);
  });
}
