import React, { useState } from 'react';
import { formatDhakaTime } from '../engine/timingAndSettlement';
import type { MarketBacktestResult } from '../engine/backtester';

interface BacktestResponse {
  ok?: boolean;
  results?: MarketBacktestResult[];
  aggregate?: {
    totalTrades: number;
    directWins: number;
    mtgWins: number;
    losses: number;
    draws: number;
    directWinRate: number;
    cycleWinRate: number;
    netSimulatedPnl: number;
  };
  error?: string;
}

interface BacktestPanelProps {
  focusedSymbol: string;
  focusedName: string;
  selectedCount: number;
}

export const BacktestPanel: React.FC<BacktestPanelProps> = ({
  focusedSymbol,
  focusedName,
  selectedCount,
}) => {
  const [loading, setLoading] = useState(false);
  const [report, setReport] = useState<BacktestResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showTrades, setShowTrades] = useState(false);

  const runBacktest = async (mode: 'focused' | 'selected') => {
    setLoading(true);
    setError(null);
    try {
      const url =
        mode === 'focused' && focusedSymbol
          ? `/api/backtest?symbol=${encodeURIComponent(focusedSymbol)}`
          : '/api/backtest';
      const res = await fetch(url);
      const data = (await res.json()) as BacktestResponse;
      if (!res.ok || !data.ok) {
        throw new Error(data.error ?? 'Backtest failed');
      }
      setReport(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Backtest failed');
    } finally {
      setLoading(false);
    }
  };

  const agg = report?.aggregate;
  const results = report?.results ?? [];
  const allRecentTrades = results
    .flatMap((r) => r.recentTrades)
    .sort((a, b) => b.entryTime - a.entryTime)
    .slice(0, 12);

  return (
    <section
      aria-label="Signal Accuracy Backtest"
      className="rounded-2xl border border-slate-800/90 bg-gradient-to-b from-[#0C1526] to-[#080F1D] p-4 shadow-lg shadow-black/30"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="font-display text-base font-extrabold tracking-wide uppercase bg-gradient-to-r from-[#F5B82E] via-amber-300 to-orange-400 bg-clip-text text-transparent">
              Strategy Accuracy Backtest
            </h2>
            <span className="rounded-md bg-cyan-500/15 border border-cyan-400/30 px-2 py-0.5 text-[11px] font-mono font-semibold text-cyan-300">
              Walk-Forward OTCFeed 1M
            </span>
          </div>
          <p className="text-xs sm:text-[13px] text-slate-300 mt-1">
            Verify Direct &amp; 1-Step MTG win rate on real OTCFeed historical 1m candles (no lookahead).
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={loading || !focusedSymbol}
            onClick={() => void runBacktest('focused')}
            className="min-h-[40px] px-4 rounded-xl bg-gradient-to-r from-cyan-500 to-blue-600 hover:from-cyan-400 hover:to-blue-500 text-white font-display text-xs font-extrabold tracking-wide shadow-md shadow-cyan-950/50 transition-all whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
          >
            {loading ? 'Testing...' : `Backtest ${focusedName}`}
          </button>
          {selectedCount > 0 && (
            <button
              type="button"
              disabled={loading}
              onClick={() => void runBacktest('selected')}
              className="min-h-[40px] px-4 rounded-xl bg-gradient-to-r from-[#F5B82E] via-amber-400 to-orange-500 hover:brightness-110 text-slate-950 font-display text-xs font-extrabold tracking-wide shadow-md shadow-amber-950/50 transition-all whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
            >
              {loading ? 'Running...' : `Backtest Selected (${selectedCount})`}
            </button>
          )}
        </div>
      </div>

      {error && (
        <div className="mt-3 rounded-lg border border-[#EA3943]/40 bg-[#EA3943]/10 px-3 py-2 text-xs text-red-300">
          {error}
        </div>
      )}

      {agg && (
        <div className="mt-4 space-y-3 pt-3 border-t border-slate-800/80">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
            <div className="rounded-xl bg-[#060B15] border border-slate-800/90 p-3">
              <div className="text-[11px] text-slate-400">Cycle Win Rate (MTG)</div>
              <div className="mt-1 text-xl font-mono font-extrabold text-[#16C784] tabular-nums">
                {agg.cycleWinRate}%
              </div>
            </div>
            <div className="rounded-xl bg-[#060B15] border border-slate-800/90 p-3">
              <div className="text-[11px] text-slate-400">Direct 1M Win Rate</div>
              <div className="mt-1 text-xl font-mono font-extrabold text-cyan-400 tabular-nums">
                {agg.directWinRate}%
              </div>
            </div>
            <div className="rounded-xl bg-[#060B15] border border-slate-800/90 p-3">
              <div className="text-[11px] text-slate-400">Wins / Losses ({agg.totalTrades} trades)</div>
              <div className="mt-1 text-xl font-mono font-extrabold text-white tabular-nums">
                <span className="text-[#16C784]">{agg.directWins + agg.mtgWins}</span>
                <span className="text-slate-600 mx-1">/</span>
                <span className="text-[#EA3943]">{agg.losses}</span>
              </div>
            </div>
            <div className="rounded-xl bg-[#060B15] border border-slate-800/90 p-3">
              <div className="text-[11px] text-slate-400">Simulated Net P/L</div>
              <div
                className={`mt-1 text-xl font-mono font-extrabold tabular-nums ${
                  agg.netSimulatedPnl >= 0 ? 'text-[#16C784]' : 'text-[#EA3943]'
                }`}
              >
                {agg.netSimulatedPnl >= 0 ? '+' : ''}
                {agg.netSimulatedPnl.toFixed(2)}u
              </div>
            </div>
          </div>

          {/* Per-Market Summary Rows */}
          <div className="space-y-1.5">
            {results.map((r) => (
              <div
                key={r.symbol}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-[#060B15]/80 border border-slate-800/70 px-3 py-2 text-xs"
              >
                <div className="font-semibold text-white">
                  {r.marketName}{' '}
                  <span className="text-slate-500 font-mono font-normal">
                    ({r.barsTested > 0 ? `${r.barsTested} bars` : 'Blocked'})
                  </span>
                </div>
                {r.error ? (
                  <span className="text-amber-300 text-[11px]">{r.error}</span>
                ) : (
                  <div className="flex items-center gap-3 font-mono tabular-nums text-[11px]">
                    <span className="text-slate-400">{r.totalTrades} trades</span>
                    <span className="text-cyan-400">Direct {r.directWinRate}%</span>
                    <span className="font-bold text-[#16C784]">MTG {r.cycleWinRate}%</span>
                  </div>
                )}
              </div>
            ))}
          </div>

          {allRecentTrades.length > 0 && (
            <div>
              <button
                type="button"
                onClick={() => setShowTrades((v) => !v)}
                className="text-xs font-semibold text-cyan-400 hover:text-cyan-300 underline cursor-pointer"
              >
                {showTrades ? 'Hide Sample Backtest Trades' : `View Last ${allRecentTrades.length} Backtest Trades`}
              </button>
              {showTrades && (
                <div className="mt-2 overflow-x-auto rounded-lg border border-slate-800/80">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-[#060B15] text-slate-400 border-b border-slate-800">
                      <tr>
                        <th className="py-1.5 px-2.5 font-medium">Time (UTC+6)</th>
                        <th className="py-1.5 px-2.5 font-medium">Market</th>
                        <th className="py-1.5 px-2.5 font-medium">Dir</th>
                        <th className="py-1.5 px-2.5 font-medium">Direct</th>
                        <th className="py-1.5 px-2.5 font-medium">MTG</th>
                        <th className="py-1.5 px-2.5 font-medium text-right">Result</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/70 font-mono tabular-nums">
                      {allRecentTrades.map((t, idx) => (
                        <tr key={`${t.symbol}-${t.entryTime}-${idx}`}>
                          <td className="py-1.5 px-2.5 text-slate-300">
                            {formatDhakaTime(t.entryTime * 1000, true)}
                          </td>
                          <td className="py-1.5 px-2.5 font-sans font-medium text-white">
                            {t.marketName}
                          </td>
                          <td
                            className={`py-1.5 px-2.5 font-bold ${
                              t.direction === 'UP' ? 'text-[#16C784]' : 'text-[#EA3943]'
                            }`}
                          >
                            {t.direction}
                          </td>
                          <td className="py-1.5 px-2.5 text-slate-300">{t.directOutcome}</td>
                          <td className="py-1.5 px-2.5 text-slate-300">{t.mtgOutcome}</td>
                          <td
                            className={`py-1.5 px-2.5 text-right font-bold ${
                              t.finalOutcome === 'DIRECT_WIN' || t.finalOutcome === 'MTG_WIN'
                                ? 'text-[#16C784]'
                                : 'text-[#EA3943]'
                            }`}
                          >
                            {t.finalOutcome === 'DIRECT_WIN'
                              ? 'WIN'
                              : t.finalOutcome === 'MTG_WIN'
                              ? 'WIN (MTG)'
                              : t.finalOutcome}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
};
