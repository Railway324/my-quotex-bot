import React, { useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  Clock,
  Coins,
  Target,
  Trash2,
  XCircle,
} from 'lucide-react';
import { formatUtc6 } from '../../engine/pyquotex';
import {
  formatSymbolPrice,
  summarizeAccountPerformance,
} from '../../engine/otcAnalysisScheduler';
import type { SharedViewContext } from './types';

type HistoryRange = 'all' | 'today' | '7d' | '30d';

export function HistoryView({ ctx }: { ctx: SharedViewContext }) {
  const {
    copy,
    signals,
    onSelectPairForChart,
    onClearHistory,
    syncState,
    syncError,
    onRetrySync,
  } = ctx;

  const [range, setRange] = useState<HistoryRange>('all');

  const filteredSignals = useMemo(() => {
    const now = Date.now();
    if (range === 'all') return signals;
    if (range === 'today') {
      const utc6Offset = 6 * 3600 * 1000;
      const todayKey = new Date(now + utc6Offset).toISOString().slice(0, 10);
      return signals.filter(
        (s) => new Date(s.createdAtMs + utc6Offset).toISOString().slice(0, 10) === todayKey
      );
    }
    const cutoff = range === '7d' ? now - 7 * 86_400_000 : now - 30 * 86_400_000;
    return signals.filter((s) => s.createdAtMs >= cutoff);
  }, [signals, range]);

  const summary = useMemo(
    () => summarizeAccountPerformance(filteredSignals),
    [filteredSignals]
  );

  return (
    <div className="space-y-4">
      {/* Header matching Reference 3 */}
      <header className="sticky top-0 z-30 -mx-3 sm:-mx-6 px-3 sm:px-6 h-12 sm:h-14 flex items-center justify-between gap-3 bg-[#050912]/90 backdrop-blur-md border-b border-slate-800/70">
        <div className="flex items-center gap-2.5 min-w-0">
          <span className="w-8 h-8 rounded-full bg-emerald-500/15 border border-emerald-500/35 flex items-center justify-center text-[#16C784] shrink-0">
            <Clock className="w-4 h-4" />
          </span>
          <div className="min-w-0 leading-tight">
            <div className="font-display text-base sm:text-lg font-extrabold text-white truncate">
              {copy.signalHistory}
            </div>
            <div className="text-[11px] text-slate-400 truncate hidden sm:block">
              {copy.signalHistorySub}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <select
            aria-label="History time filter"
            value={range}
            onChange={(e) => setRange(e.target.value as HistoryRange)}
            className="min-h-[36px] rounded-full border border-slate-700/80 bg-[#0B1220] px-3 py-1 text-xs font-semibold text-slate-200 focus:border-[#16C784] focus:outline-none cursor-pointer"
          >
            <option value="all">{copy.filterAll}</option>
            <option value="today">{copy.filterToday}</option>
            <option value="7d">{copy.filter7d}</option>
            <option value="30d">{copy.filter30d}</option>
          </select>

          {signals.length > 0 && (
            <button
              type="button"
              onClick={onClearHistory}
              aria-label={copy.clearHistory}
              className="min-h-[36px] inline-flex items-center gap-1 rounded-full border border-slate-800 bg-[#0B1220] hover:border-rose-500/50 px-3 py-1 text-xs font-semibold text-slate-300 hover:text-rose-300 transition cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">{copy.clearHistory}</span>
            </button>
          )}
        </div>
      </header>

      {syncError && (syncState === 'PERMISSION_DENIED' || syncState === 'ERROR') && (
        <div className="rounded-xl border border-amber-500/35 bg-amber-950/20 px-4 py-2.5 text-xs text-amber-200 flex flex-wrap items-center justify-between gap-2">
          <span>{syncError}</span>
          <button
            type="button"
            onClick={onRetrySync}
            className="rounded-lg border border-amber-400/50 bg-amber-500/15 hover:bg-amber-500/25 px-3 py-1 font-semibold text-amber-100 cursor-pointer whitespace-nowrap"
          >
            {copy.retrySync}
          </button>
        </div>
      )}

      <div
        data-testid="history-knowledge-decoupled-note"
        className="rounded-xl border border-cyan-500/20 bg-cyan-950/15 px-3.5 py-2 text-[11px] text-cyan-200/90"
      >
        {copy.historyDecoupledNote ??
          'AI Knowledge & loss lessons are stored separately from History — clearing History never deletes what the AI learned.'}
      </div>

      {/* 4 Summary Cards matching Reference 3 */}
      <section className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 sm:gap-3.5">
        <div className="rounded-2xl border border-slate-800/90 bg-[#0B1220] p-3.5 flex items-center gap-3">
          <span className="w-9 h-9 rounded-full bg-emerald-500/20 text-[#16C784] flex items-center justify-center shrink-0">
            <CheckCircle2 className="w-5 h-5" />
          </span>
          <div className="min-w-0">
            <div className="text-[11px] text-slate-400 truncate">{copy.totalWins}</div>
            <div className="font-mono text-lg sm:text-xl font-extrabold text-white tabular-nums">
              {summary.wins}
            </div>
          </div>
        </div>

        <div className="rounded-2xl border border-slate-800/90 bg-[#0B1220] p-3.5 flex items-center gap-3">
          <span className="w-9 h-9 rounded-full bg-rose-500/20 text-[#EA3943] flex items-center justify-center shrink-0">
            <XCircle className="w-5 h-5" />
          </span>
          <div className="min-w-0">
            <div className="text-[11px] text-slate-400 truncate">{copy.totalLoss}</div>
            <div className="font-mono text-lg sm:text-xl font-extrabold text-white tabular-nums">
              {summary.losses}
            </div>
          </div>
        </div>

        <div className="rounded-2xl border border-slate-800/90 bg-[#0B1220] p-3.5 flex items-center gap-3">
          <span className="w-9 h-9 rounded-full bg-amber-500/20 text-[#F5B82E] flex items-center justify-center shrink-0">
            <Target className="w-5 h-5" />
          </span>
          <div className="min-w-0">
            <div className="text-[11px] text-slate-400 truncate">{copy.winRateLabel}</div>
            <div className="font-mono text-lg sm:text-xl font-extrabold text-white tabular-nums">
              {summary.winRate}%
            </div>
          </div>
        </div>

        <div className="rounded-2xl border border-slate-800/90 bg-[#0B1220] p-3.5 flex items-center gap-3">
          <span className="w-9 h-9 rounded-full bg-yellow-500/20 text-[#F5B82E] flex items-center justify-center shrink-0">
            <Coins className="w-5 h-5" />
          </span>
          <div className="min-w-0">
            <div className="text-[11px] text-slate-400 truncate">{copy.profitLabel}</div>
            <div
              className={`font-mono text-lg sm:text-xl font-extrabold tabular-nums ${
                summary.netPnl >= 0 ? 'text-[#16C784]' : 'text-[#EA3943]'
              }`}
            >
              {summary.netPnl >= 0 ? '+' : '-'}${Math.abs(summary.netPnl).toFixed(2)}
            </div>
          </div>
        </div>
      </section>

      {/* Stacked Signal List matching Reference 3 */}
      {filteredSignals.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-800 bg-[#0B1220] py-12 px-6 text-center text-xs sm:text-sm text-slate-400">
          {copy.emptyHistory}
        </div>
      ) : (
        <div className="space-y-2.5">
          {filteredSignals.map((s) => {
            const utc6 = formatUtc6(s.entryTimeSec); // YYYY-MM-DD HH:mm:ss
            const dateStr = utc6.slice(0, 10);
            const timeStr = utc6.slice(11, 16);
            const isWin = s.finalOutcome === 'DIRECT_WIN' || s.finalOutcome === 'MTG_WIN';
            const isLoss = s.finalOutcome === 'LOSS';
            const isDraw = s.finalOutcome === 'DRAW';
            const isCall = s.direction === 'CALL';

            return (
              <button
                key={s.id}
                type="button"
                onClick={() => onSelectPairForChart(s.symbol, true)}
                className="w-full rounded-2xl border border-slate-800/90 bg-[#0B1220] hover:border-[#22D3EE]/50 px-3.5 sm:px-4 py-3 text-left transition cursor-pointer grid grid-cols-[auto_1fr_auto] sm:grid-cols-[120px_1fr_110px_90px] items-center gap-3"
              >
                {/* Time & Date */}
                <div className="min-w-0">
                  <div className="font-mono text-xs sm:text-sm font-bold text-white tabular-nums">
                    {timeStr} UTC+6
                  </div>
                  <div className="font-mono text-[11px] text-slate-400 tabular-nums">
                    {dateStr}
                  </div>
                </div>

                {/* BUY/SELL + Pair Name */}
                <div className="flex items-center gap-2.5 min-w-0">
                  <span
                    className={`w-8 h-8 rounded-full flex items-center justify-center shrink-0 ${
                      isCall ? 'bg-emerald-500/20 text-[#16C784]' : 'bg-rose-500/20 text-[#EA3943]'
                    }`}
                  >
                    {isCall ? (
                      <ArrowUp className="w-4.5 h-4.5 stroke-[2.6]" />
                    ) : (
                      <ArrowDown className="w-4.5 h-4.5 stroke-[2.6]" />
                    )}
                  </span>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span
                        className={`text-xs font-extrabold ${
                          isCall ? 'text-[#16C784]' : 'text-[#EA3943]'
                        }`}
                      >
                        {isCall ? copy.buyLabel : copy.sellLabel}
                      </span>
                      <span className="font-mono text-[11px] text-slate-400">
                        {formatSymbolPrice(s.entryPrice, s.symbol)}
                      </span>
                    </div>
                    <div className="text-xs sm:text-sm font-bold text-white truncate">
                      {s.marketName}
                    </div>
                    {isLoss && s.lossBreakdown && (
                      <div className="text-[10px] text-rose-300/85 truncate">
                        {s.lossBreakdown.whatToFix}
                      </div>
                    )}
                  </div>
                </div>

                {/* Result & Mobile PnL */}
                <div className="text-right sm:text-left">
                  <div className="text-[11px] text-slate-400">{copy.resultLabel}</div>
                  <div
                    className={`inline-flex items-center justify-end sm:justify-start gap-1 text-xs font-bold ${
                      isWin
                        ? 'text-[#16C784]'
                        : isLoss
                        ? 'text-[#EA3943]'
                        : isDraw
                        ? 'text-slate-300'
                        : 'text-amber-300'
                    }`}
                  >
                    <span>
                      {s.finalOutcome === 'MTG_WIN'
                        ? copy.mtgWinText
                        : isWin
                        ? copy.winText
                        : isLoss
                        ? copy.lossText
                        : isDraw
                        ? copy.drawText
                        : copy.pendingText}
                    </span>
                    {isWin && <CheckCircle2 className="w-3.5 h-3.5" />}
                    {isLoss && <XCircle className="w-3.5 h-3.5" />}
                  </div>
                  <div
                    className={`sm:hidden font-mono text-xs font-extrabold tabular-nums mt-0.5 ${
                      s.finalOutcome === 'PENDING'
                        ? 'text-slate-400'
                        : s.netPnl > 0
                        ? 'text-[#16C784]'
                        : s.netPnl < 0
                        ? 'text-[#EA3943]'
                        : 'text-slate-300'
                    }`}
                  >
                    {s.finalOutcome === 'PENDING'
                      ? '—'
                      : `${s.netPnl >= 0 ? '+' : '-'}$${Math.abs(s.netPnl).toFixed(2)}`}
                  </div>
                </div>

                {/* Desktop PnL */}
                <div
                  className={`hidden sm:block text-right font-mono text-sm font-extrabold tabular-nums ${
                    s.finalOutcome === 'PENDING'
                      ? 'text-slate-400'
                      : s.netPnl > 0
                      ? 'text-[#16C784]'
                      : s.netPnl < 0
                      ? 'text-[#EA3943]'
                      : 'text-slate-300'
                  }`}
                >
                  {s.finalOutcome === 'PENDING'
                    ? '—'
                    : `${s.netPnl >= 0 ? '+' : '-'}$${Math.abs(s.netPnl).toFixed(2)}`}
                </div>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
