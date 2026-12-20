import React, { useMemo } from 'react';
import { Check, Search } from 'lucide-react';
import {
  AUTO_RESELECT_MARKET_COUNT,
  MIN_PAYOUT_THRESHOLD,
  pickTopEligibleMarkets,
  summarizeMarketStats,
} from '../../engine/otcAnalysisScheduler';
import { ColorSpinner } from './ColorSpinner';
import type { SharedViewContext } from './types';

interface MarketSelectorSectionProps {
  ctx: SharedViewContext;
  id?: string;
  jumpToSignalsOnFocus?: boolean;
  compactHeight?: boolean;
}

export function MarketSelectorSection({
  ctx,
  id = 'markets-section',
  jumpToSignalsOnFocus = false,
  compactHeight = false,
}: MarketSelectorSectionProps) {
  const {
    copy,
    status,
    marketType,
    onChangeMarketType,
    otcMarkets,
    realMarkets,
    selectedSymbols,
    focusedSymbol,
    onSelectPairForChart,
    onToggleMarketSelected,
    onSetSelectedSymbols,
    searchQuery,
    onChangeSearchQuery,
    aiRunning,
    isAnalysisPaused,
    signals,
  } = ctx;

  const activePool = marketType === 'OTC' ? otcMarkets : realMarkets;

  const isEligiblePayout = (payout1m: number | null) =>
    payout1m === null || payout1m >= MIN_PAYOUT_THRESHOLD;

  const visibleMarkets = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return [...activePool]
      .filter((m) => {
        if (!q) return true;
        return m.name.toLowerCase().includes(q) || m.symbol.toLowerCase().includes(q);
      })
      .sort((a, b) => {
        if (a.isOpen !== b.isOpen) return Number(b.isOpen) - Number(a.isOpen);
        return (b.payout1m ?? 0) - (a.payout1m ?? 0);
      });
  }, [activePool, searchQuery]);

  return (
    <section
      id={id}
      data-testid={`${id}-panel`}
      className="rounded-2xl border border-slate-800/90 bg-[#0B1220] p-4 sm:p-5 space-y-3.5"
    >
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
        <div className="space-y-0.5">
          <h2 className="font-display text-base sm:text-lg font-bold text-white">
            {copy.selectMarkets} ({selectedSymbols.length})
          </h2>
          <p className="text-xs text-slate-400">{copy.selectMarketsHint}</p>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <div className="flex items-center rounded-lg border border-slate-800 bg-[#050912] p-0.5">
            <button
              type="button"
              onClick={() => onChangeMarketType('OTC')}
              className={`rounded-md px-3 py-1.5 font-semibold transition cursor-pointer whitespace-nowrap ${
                marketType === 'OTC' ? 'bg-[#F5B82E] text-slate-950' : 'text-slate-400 hover:text-white'
              }`}
            >
              OTC ({otcMarkets.filter((m) => m.isOpen && isEligiblePayout(m.payout1m)).length})
            </button>
            <button
              type="button"
              onClick={() => onChangeMarketType('REAL')}
              className={`rounded-md px-3 py-1.5 font-semibold transition cursor-pointer whitespace-nowrap ${
                marketType === 'REAL' ? 'bg-[#22D3EE] text-slate-950' : 'text-slate-400 hover:text-white'
              }`}
            >
              Real ({realMarkets.filter((m) => m.isOpen && isEligiblePayout(m.payout1m)).length})
            </button>
          </div>

          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => onChangeSearchQuery(e.target.value)}
              placeholder={copy.searchPair}
              className="w-36 sm:w-44 rounded-lg border border-slate-800 bg-[#050912] pl-8 pr-2.5 py-1.5 text-xs text-white placeholder:text-slate-500 focus:border-[#22D3EE] focus:outline-none"
            />
          </div>

          <button
            type="button"
            onClick={() => {
              const open = pickTopEligibleMarkets(
                visibleMarkets,
                AUTO_RESELECT_MARKET_COUNT,
                MIN_PAYOUT_THRESHOLD
              );
              if (open.length > 0) onSetSelectedSymbols(open);
            }}
            className="rounded-lg border border-slate-800 bg-[#050912] hover:border-slate-600 px-2.5 py-1.5 font-medium text-slate-300 cursor-pointer whitespace-nowrap"
          >
            {copy.top8}
          </button>
          <button
            type="button"
            onClick={() => {
              const open = visibleMarkets
                .filter((m) => m.isOpen && isEligiblePayout(m.payout1m))
                .map((m) => m.symbol);
              if (open.length > 0) onSetSelectedSymbols(open);
            }}
            className="rounded-lg border border-slate-800 bg-[#050912] hover:border-slate-600 px-2.5 py-1.5 font-medium text-slate-300 cursor-pointer whitespace-nowrap"
          >
            {copy.selectAll}
          </button>
          <button
            type="button"
            onClick={() => onSetSelectedSymbols([])}
            className="rounded-lg border border-slate-800 bg-[#050912] hover:border-slate-600 px-2.5 py-1.5 font-medium text-slate-400 hover:text-rose-300 cursor-pointer whitespace-nowrap"
          >
            {copy.clear}
          </button>
        </div>
      </div>

      {visibleMarkets.length === 0 ? (
        <div className="rounded-xl border border-slate-800 bg-[#050912] p-6 text-center text-xs text-slate-400">
          {status?.connected
            ? 'No markets match your filter.'
            : 'Loading live market list from PyQuotex service... Open Console to inspect connection status.'}
        </div>
      ) : (
        <div
          className={`grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-2.5 overflow-y-auto pr-1 ${
            compactHeight ? 'max-h-[240px]' : 'max-h-[300px]'
          }`}
        >
          {visibleMarkets.map((m) => {
            const isSelected = selectedSymbols.includes(m.symbol);
            const isFocused = focusedSymbol === m.symbol;
            const lowPayout = m.payout1m !== null && m.payout1m < MIN_PAYOUT_THRESHOLD;
            const canSelect = m.isOpen && !lowPayout;
            const isScanningNow = aiRunning && !isAnalysisPaused && isSelected;
            const isPausedSelected = aiRunning && isAnalysisPaused && isSelected;
            const mStats = summarizeMarketStats(signals, m.symbol);

            return (
              <div
                key={m.symbol}
                className={`rounded-xl border p-3 transition flex flex-col gap-2 ${
                  isFocused
                    ? 'border-[#22D3EE] bg-cyan-500/10'
                    : isSelected
                    ? 'border-emerald-500/45 bg-[#0D1A26]'
                    : lowPayout
                    ? 'border-slate-900 bg-[#04070E] opacity-70'
                    : 'border-slate-800/90 bg-[#050912] hover:border-slate-600'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => onSelectPairForChart(m.symbol, jumpToSignalsOnFocus)}
                    className="text-left text-xs font-bold text-white hover:text-[#22D3EE] transition leading-snug cursor-pointer min-w-0 flex-1"
                  >
                    <div className="truncate">{m.name}</div>
                    <div
                      className={`font-mono text-[11px] font-medium mt-0.5 tabular-nums ${
                        lowPayout ? 'text-amber-400' : 'text-slate-400'
                      }`}
                    >
                      {m.isOpen
                        ? `${m.payout1m ?? '—'}%${lowPayout ? ` (${copy.minPayoutBadge})` : ''}`
                        : 'Closed'}
                    </div>
                  </button>

                  <button
                    type="button"
                    aria-label={`${isSelected ? 'Deselect' : 'Select'} ${m.name}`}
                    aria-pressed={isSelected}
                    disabled={!canSelect}
                    onClick={() => onToggleMarketSelected(m.symbol)}
                    className={`w-5 h-5 rounded-md border flex items-center justify-center shrink-0 transition cursor-pointer disabled:opacity-30 disabled:cursor-not-allowed ${
                      isSelected
                        ? 'bg-[#16C784] border-[#16C784] text-slate-950'
                        : 'border-slate-600 bg-[#050912] hover:border-slate-400'
                    }`}
                  >
                    {isSelected && <Check className="w-3.5 h-3.5 stroke-[3]" />}
                  </button>
                </div>

                <div className="flex items-center justify-between text-[11px] font-mono tabular-nums pt-1 border-t border-slate-800/70 h-5">
                  {isScanningNow ? (
                    <span className="inline-flex items-center gap-1.5 text-[#22D3EE]">
                      <ColorSpinner size="sm" />
                      <span>Active</span>
                    </span>
                  ) : isPausedSelected ? (
                    <span className="inline-flex items-center gap-1.5 text-amber-300">
                      <span className="w-2 h-2 rounded-full bg-[#F5B82E]" />
                      <span>{copy.pausedShort}</span>
                    </span>
                  ) : lowPayout ? (
                    <span className="text-amber-400/90">Auto-off &lt;77%</span>
                  ) : mStats.total > 0 ? (
                    <span className="truncate">
                      <span className="text-[#16C784]">{mStats.wins}W</span>
                      <span className="text-slate-600">·</span>
                      <span className="text-[#EA3943]">{mStats.losses}L</span>
                      <span className="text-slate-600">·</span>
                      <span className="text-slate-300">{mStats.draws}D</span>
                    </span>
                  ) : (
                    <span className="text-slate-500">
                      {isFocused ? 'On Chart' : m.isOpen ? 'Ready' : 'Offline'}
                    </span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
