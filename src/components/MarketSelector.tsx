import React, { useMemo, useState } from 'react';
import { BIQUOTE_PRIORITY_FOREX_SYMBOLS } from '../engine/biquote';
import { isMarketLocked, sortMarketsOpenFirst } from '../engine/qxCatalog';
import type { QxSymbolInfo } from '../engine/types';

interface MarketSelectorProps {
  availableMarkets: QxSymbolInfo[];
  selectedSymbols: string[];
  focusedSymbol: string;
  freePlanLimitReached?: boolean;
  unlockedSymbols?: string[];
  accountCount?: number;
  dailyChartCapacity?: number;
  minPayoutPct?: number;
  onUpdateSelection: (symbols: string[]) => void;
  onFocusSymbol: (symbol: string) => void;
  onResetDefaultSix: () => void;
}

type MarketFilter = 'ALL' | 'OPEN_ONLY';

export const MarketSelector: React.FC<MarketSelectorProps> = ({
  availableMarkets,
  selectedSymbols,
  focusedSymbol,
  freePlanLimitReached = false,
  unlockedSymbols = [],
  accountCount = 1,
  dailyChartCapacity = 5,
  minPayoutPct = 65,
  onUpdateSelection,
  onFocusSymbol,
  onResetDefaultSix,
}) => {
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<MarketFilter>('ALL');

  const selectedSet = useMemo(() => new Set(selectedSymbols), [selectedSymbols]);
  const unlockedSet = useMemo(() => new Set(unlockedSymbols), [unlockedSymbols]);

  // Keep signal-capable OPEN markets at the very top (highest payout descending), locked/closed/low-payout below
  const sortedMarkets = useMemo(() => {
    const q = search.trim().toLowerCase();
    const filtered = availableMarkets.filter((m) => {
      if (
        filter === 'OPEN_ONLY' &&
        isMarketLocked(m, freePlanLimitReached, unlockedSet, minPayoutPct)
      ) {
        return false;
      }
      if (q && !m.name.toLowerCase().includes(q) && !m.symbol.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
    return sortMarketsOpenFirst(filtered, freePlanLimitReached, unlockedSymbols, minPayoutPct);
  }, [
    availableMarkets,
    filter,
    search,
    freePlanLimitReached,
    unlockedSymbols,
    unlockedSet,
    minPayoutPct,
  ]);

  const toggleSymbol = (symbol: string) => {
    if (selectedSet.has(symbol)) {
      onUpdateSelection(selectedSymbols.filter((s) => s !== symbol));
    } else {
      onUpdateSelection([...selectedSymbols, symbol]);
    }
  };

  const openMarkets = availableMarkets.filter(
    (m) => !isMarketLocked(m, freePlanLimitReached, unlockedSet, minPayoutPct)
  );
  const openCount = openMarkets.length;
  const unlockedOpenMarkets = openMarkets.filter((m) => unlockedSet.has(m.symbol));
  const unlockedOpenCount = unlockedOpenMarkets.length;
  const priorityFxSet = useMemo(() => new Set<string>(BIQUOTE_PRIORITY_FOREX_SYMBOLS), []);
  const priorityFxOpenMarkets = openMarkets.filter(
    (m) => m.sourceProvider === 'biquote' && priorityFxSet.has(m.symbol)
  );
  const effectiveCap = Math.max(5, dailyChartCapacity || accountCount * 5);

  return (
    <section
      aria-label="OTC Market"
      className="rounded-2xl border border-slate-800/90 bg-gradient-to-b from-[#0C1526] to-[#080F1D] p-4 shadow-lg shadow-black/30"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 pb-3 mb-3 border-b border-slate-800/80">
        <div>
          <div className="flex flex-wrap items-center gap-2.5">
            <h2 className="font-display text-lg font-extrabold tracking-tight bg-gradient-to-r from-[#F5B82E] via-amber-300 to-orange-400 bg-clip-text text-transparent uppercase">
              OTC Market
            </h2>
            <span className="rounded-lg bg-cyan-500/15 border border-cyan-500/30 px-2.5 py-0.5 text-[11px] font-mono font-bold text-cyan-300 tabular-nums">
              {selectedSymbols.length} selected
            </span>
            {accountCount > 1 && (
              <span className="rounded-lg bg-emerald-500/15 border border-emerald-500/30 px-2.5 py-0.5 text-[11px] font-mono font-bold text-emerald-300 tabular-nums">
                {accountCount} Accounts · {effectiveCap} Slots/Day
              </span>
            )}
          </div>
          <p className="text-xs sm:text-[13px] text-slate-300 mt-0.5">
            Signal-ready open markets first (highest payout) · Locked/closed charts disabled · Tap open name for chart
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {selectedSymbols.length > 0 && (
            <button
              type="button"
              onClick={() => onUpdateSelection([])}
              className="min-h-[36px] px-3.5 text-xs font-bold rounded-xl bg-gradient-to-r from-rose-600 to-pink-600 hover:from-rose-500 hover:to-pink-500 text-white shadow-md shadow-rose-950/50 transition-all whitespace-nowrap shrink-0 cursor-pointer"
            >
              Clear
            </button>
          )}
          {priorityFxOpenMarkets.length > 0 && (
            <button
              type="button"
              onClick={() => onUpdateSelection(priorityFxOpenMarkets.map((m) => m.symbol))}
              className="min-h-[36px] px-3.5 text-xs font-extrabold rounded-xl bg-gradient-to-r from-sky-500 to-cyan-400 hover:brightness-110 text-slate-950 shadow-md shadow-sky-950/50 transition-all whitespace-nowrap shrink-0 cursor-pointer"
            >
              Forex ({priorityFxOpenMarkets.length})
            </button>
          )}
          {unlockedOpenCount > 0 && (
            <button
              type="button"
              onClick={() => onUpdateSelection(unlockedOpenMarkets.map((m) => m.symbol))}
              className="min-h-[36px] px-3.5 text-xs font-extrabold rounded-xl bg-gradient-to-r from-[#16C784] to-teal-400 hover:brightness-110 text-slate-950 shadow-md shadow-emerald-950/50 transition-all whitespace-nowrap shrink-0 cursor-pointer"
            >
              Unlocked ({unlockedOpenCount})
            </button>
          )}
          {!freePlanLimitReached && (
            <button
              type="button"
              onClick={onResetDefaultSix}
              className="min-h-[36px] px-4 text-xs font-extrabold rounded-xl bg-gradient-to-r from-violet-500 via-indigo-500 to-cyan-500 hover:brightness-110 text-white shadow-md shadow-indigo-950/50 transition-all whitespace-nowrap shrink-0 cursor-pointer"
            >
              {`Top ${Math.min(effectiveCap, openCount || effectiveCap)} Live`}
            </button>
          )}
        </div>
      </div>

      {freePlanLimitReached && unlockedSymbols.length > 0 ? (
        <div className="mb-3 rounded-xl border border-amber-500/35 bg-gradient-to-r from-amber-500/15 to-orange-500/10 px-3.5 py-2 text-xs text-amber-100 leading-relaxed">
          {accountCount > 1
            ? `${accountCount} OTCFeed accounts pooled (${openCount} open unlocked markets kept at top). Locked or closed markets stay below with charts disabled.`
            : `Only markets where live 1M signals can be taken (${openCount} open) stay at the top. Locked, closed, or low-payout (<${minPayoutPct}%) markets stay below with charts disabled.`}
        </div>
      ) : (
        <div className="mb-3 rounded-xl border border-cyan-500/25 bg-gradient-to-r from-cyan-500/10 to-blue-500/5 px-3.5 py-2 text-xs text-cyan-200 leading-relaxed">
          {accountCount > 1
            ? `${accountCount} OTCFeed accounts active (${unlockedOpenCount} unlocked · ${openCount} open, ${minPayoutPct}%+ payout). Unlocked & open markets stay at the top.`
            : `Markets ready for live signals (${openCount} open, ${minPayoutPct}%+ payout) are sorted at the top. Locked or closed markets stay below and cannot open charts.`}
        </div>
      )}

      {/* Filter & Search Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
        <div className="flex items-center gap-1 rounded-xl bg-[#050912] p-1 border border-slate-800/90">
          <button
            type="button"
            onClick={() => setFilter('ALL')}
            className={`min-h-[34px] px-3.5 text-xs font-extrabold rounded-lg transition-all whitespace-nowrap shrink-0 cursor-pointer ${
              filter === 'ALL'
                ? 'bg-gradient-to-r from-[#F5B82E] to-orange-500 text-slate-950 shadow-md shadow-amber-950/40'
                : 'text-slate-300 hover:text-white hover:bg-slate-800/60'
            }`}
          >
            All ({availableMarkets.length})
          </button>
          <button
            type="button"
            onClick={() => setFilter('OPEN_ONLY')}
            className={`min-h-[34px] px-3.5 text-xs font-extrabold rounded-lg transition-all whitespace-nowrap shrink-0 cursor-pointer ${
              filter === 'OPEN_ONLY'
                ? 'bg-gradient-to-r from-[#16C784] to-teal-400 text-slate-950 shadow-md shadow-emerald-950/40'
                : 'text-slate-300 hover:text-[#16C784] hover:bg-slate-800/60'
            }`}
          >
            Open ({openCount})
          </button>
        </div>

        <div className="w-full sm:w-64">
          <label htmlFor="otc-market-search" className="sr-only">
            Search OTC markets
          </label>
          <input
            id="otc-market-search"
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search OTC market..."
            className="w-full min-h-[36px] px-3 rounded-lg bg-[#050912] border border-slate-800 text-xs text-white placeholder:text-slate-500 focus:outline-none focus:border-[#F5B82E]"
          />
        </div>
      </div>

      {/* Open-First Market Cards (Locked markets strictly disabled for charts & selection) */}
      <div className="max-h-64 overflow-y-auto pr-1 grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-2">
        {sortedMarkets.map((m) => {
          const checked = selectedSet.has(m.symbol);
          const isChartFocused = focusedSymbol === m.symbol;
          const isBiquote = m.sourceProvider === 'biquote';
          const isLocked = isMarketLocked(m, freePlanLimitReached, unlockedSet, minPayoutPct);
          const lockLabel = isBiquote
            ? m.marketState === 'offline'
              ? 'OFFLINE'
              : m.stale
              ? 'STALE'
              : 'CLOSED'
            : !m.live || !m.payoutActive
            ? 'CLOSED'
            : 'LOCKED';

          return (
            <div
              key={m.symbol}
              className={`flex items-center gap-2 rounded-xl p-2.5 border transition-all min-h-[56px] ${
                isLocked
                  ? 'bg-[#050811]/70 border-slate-800/50 text-slate-500 opacity-60'
                  : isChartFocused
                  ? 'bg-[#0D2133] border-cyan-400/90 text-white shadow-md shadow-cyan-950/40'
                  : checked
                  ? 'bg-[#121E33] border-[#F5B82E]/80 text-white shadow-sm shadow-amber-950/20'
                  : 'bg-[#060B15] border-slate-800/80 text-slate-200 hover:border-slate-700 hover:bg-[#0A1120]'
              }`}
            >
              <input
                type="checkbox"
                checked={checked}
                disabled={isLocked && !checked}
                onChange={() => toggleSymbol(m.symbol)}
                aria-label={`Select ${m.name}`}
                className={`h-4 w-4 rounded accent-[#F5B82E] shrink-0 ${
                  isLocked && !checked ? 'cursor-not-allowed opacity-40' : 'cursor-pointer'
                }`}
              />
              <button
                type="button"
                disabled={isLocked}
                onClick={() => onFocusSymbol(m.symbol)}
                title={
                  isLocked
                    ? `${m.name} cannot generate signals (${lockLabel}) — chart disabled`
                    : isBiquote && m.bid && m.ask
                    ? `View ${m.name} Biquote chart (Bid ${m.bid} / Ask ${m.ask})`
                    : `View ${m.name} chart`
                }
                className={`min-w-0 flex-1 text-left focus:outline-none ${
                  isLocked ? 'cursor-not-allowed' : 'cursor-pointer'
                }`}
              >
                <div
                  className={`text-xs font-semibold truncate ${
                    isLocked ? 'text-slate-500' : 'hover:text-cyan-300 transition-colors'
                  }`}
                >
                  {m.name}
                </div>
                <div className="mt-1 flex items-center justify-between gap-1 text-[11px] font-mono tabular-nums">
                  <span className="flex items-center gap-1">
                    <span
                      className={`inline-block w-1.5 h-1.5 rounded-full ${
                        isLocked ? 'bg-slate-600' : isBiquote ? 'bg-cyan-400' : 'bg-[#16C784]'
                      }`}
                    />
                    <span
                      className={
                        isLocked
                          ? 'text-slate-500'
                          : isBiquote
                          ? 'text-cyan-300'
                          : 'text-[#16C784]'
                      }
                    >
                      {isLocked
                        ? lockLabel
                        : isChartFocused
                        ? 'CHART'
                        : isBiquote
                        ? 'FX LIVE'
                        : 'OPEN'}
                    </span>
                  </span>
                  <span
                    className={`font-bold ${
                      isLocked
                        ? 'text-slate-600'
                        : m.payout >= 90
                        ? 'text-[#16C784]'
                        : 'text-[#F5B82E]'
                    }`}
                  >
                    {m.payout}%
                  </span>
                </div>
              </button>
            </div>
          );
        })}
      </div>
    </section>
  );
};
