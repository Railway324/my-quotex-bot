import React from 'react';
import { computeTradeStakeBreakdown, formatDhakaTime } from '../engine/timingAndSettlement';
import type { SignalRecord } from '../engine/types';

interface SignalHistoryTableProps {
  history: SignalRecord[];
}

export const SignalHistoryTable: React.FC<SignalHistoryTableProps> = ({ history }) => {
  return (
    <section
      aria-label="Saved Trade Results"
      data-testid="signal-history-table"
      className="rounded-2xl border border-slate-800/90 bg-gradient-to-b from-[#0C1526] to-[#080F1D] p-4 shadow-lg shadow-black/30"
    >
      <div className="flex items-center justify-between gap-2 pb-3 mb-3 border-b border-slate-800/80">
        <div>
          <h2 className="font-display text-base font-extrabold tracking-wide uppercase bg-gradient-to-r from-[#F5B82E] via-amber-300 to-orange-400 bg-clip-text text-transparent">
            Saved Trade Results
          </h2>
          <p className="text-[11px] text-slate-400 mt-0.5">
            All wins &amp; losses saved with Signal Basis and $1.00/trade Profit, Payout &amp; Loss ledger
          </p>
        </div>
        <span className="rounded-lg bg-slate-900/90 border border-slate-700/80 px-2.5 py-0.5 text-xs font-mono font-semibold text-cyan-300 tabular-nums shrink-0">
          {history.length} Trades
        </span>
      </div>

      {history.length === 0 ? (
        <div className="py-5 text-center text-xs sm:text-sm text-slate-300">
          Completed wins and losses will appear here automatically.
        </div>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-slate-800/90">
          <table className="w-full text-left text-xs">
            <thead className="bg-[#070C17] text-slate-400 border-b border-slate-800">
              <tr>
                <th className="py-2.5 px-3 font-medium">Entry Time</th>
                <th className="py-2.5 px-3 font-medium">Market</th>
                <th className="py-2.5 px-3 font-medium">Signal Basis</th>
                <th className="py-2.5 px-3 font-medium">Direction</th>
                <th className="py-2.5 px-3 font-medium">Direct / MTG</th>
                <th className="py-2.5 px-3 font-medium text-right">$1 Trade (P/L · Payout)</th>
                <th className="py-2.5 px-3 font-medium text-right">Result</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70 bg-[#050912]/60 font-mono tabular-nums">
              {history.map((sig) => {
                const isWin =
                  sig.finalOutcome === 'DIRECT_WIN' || sig.finalOutcome === 'MTG_WIN';
                const resultColor = isWin
                  ? 'text-[#16C784]'
                  : sig.finalOutcome === 'LOSS'
                  ? 'text-[#EA3943]'
                  : 'text-amber-300';

                const resultLabel =
                  sig.finalOutcome === 'DIRECT_WIN'
                    ? 'WIN (Direct)'
                    : sig.finalOutcome === 'MTG_WIN'
                    ? 'WIN (MTG)'
                    : sig.finalOutcome === 'LOSS'
                    ? 'LOSS'
                    : sig.finalOutcome;

                const stake = computeTradeStakeBreakdown(
                  sig.payout,
                  sig.finalOutcome,
                  sig.mtgEnabled,
                  sig.mtgOutcome,
                  sig.stakeUsd ?? 1
                );

                const isSettled =
                  sig.finalOutcome === 'DIRECT_WIN' ||
                  sig.finalOutcome === 'MTG_WIN' ||
                  sig.finalOutcome === 'LOSS' ||
                  sig.finalOutcome === 'DRAW';

                const pnlSign =
                  stake.actualNetPnlUsd > 0 ? '+' : stake.actualNetPnlUsd < 0 ? '-' : '';
                const pnlText = isSettled
                  ? `${pnlSign}$${Math.abs(stake.actualNetPnlUsd).toFixed(2)}`
                  : `+$${stake.directProfitUsd.toFixed(2)} est`;
                const returnText = isSettled
                  ? `Return $${stake.actualReturnUsd.toFixed(2)}`
                  : `Payout $${stake.directReturnUsd.toFixed(2)}`;

                return (
                  <tr key={sig.id} className="hover:bg-slate-900/50 align-top">
                    <td className="py-2.5 px-3 text-slate-200 whitespace-nowrap">
                      {formatDhakaTime(sig.entryTime * 1000)}
                    </td>
                    <td className="py-2.5 px-3 font-sans whitespace-nowrap">
                      <div className="font-semibold text-white">{sig.marketName}</div>
                      <div className="text-[11px] font-mono text-slate-400">{sig.payout}% Payout</div>
                    </td>
                    <td className="py-2.5 px-3 font-sans max-w-xs">
                      <div className="text-[11px] font-mono text-cyan-300 truncate">
                        {sig.strategies.slice(0, 2).join(' · ') || sig.trendContext}
                      </div>
                      <div className="text-[11px] text-slate-300 line-clamp-2 mt-0.5 leading-snug">
                        {sig.aiRationale || `${sig.candleStructure} (${sig.trendContext})`}
                      </div>
                    </td>
                    <td
                      className={`py-2.5 px-3 font-bold whitespace-nowrap ${
                        sig.direction === 'UP' ? 'text-[#16C784]' : 'text-[#EA3943]'
                      }`}
                    >
                      {sig.direction}
                    </td>
                    <td className="py-2.5 px-3 text-slate-300 whitespace-nowrap">
                      <span>{sig.directOutcome}</span>
                      <span className="text-slate-500"> / </span>
                      <span>{sig.mtgOutcome}</span>
                    </td>
                    <td className="py-2.5 px-3 text-right whitespace-nowrap">
                      <div
                        className={`font-bold ${
                          !isSettled
                            ? 'text-slate-300'
                            : stake.actualNetPnlUsd > 0
                            ? 'text-[#16C784]'
                            : stake.actualNetPnlUsd < 0
                            ? 'text-[#EA3943]'
                            : 'text-slate-200'
                        }`}
                      >
                        {pnlText}
                      </div>
                      <div className="text-[11px] text-slate-400">{returnText}</div>
                    </td>
                    <td className={`py-2.5 px-3 text-right font-bold whitespace-nowrap ${resultColor}`}>
                      {resultLabel}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
};

