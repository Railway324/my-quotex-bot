import React from 'react';
import type { PerformanceSummary } from '../engine/types';

interface PerformancePanelProps {
  allTime: PerformanceSummary;
}

export const PerformancePanel: React.FC<PerformancePanelProps> = ({ allTime }) => {
  const netUsd = allTime.netSimulatedPnl;
  const netSign = netUsd > 0 ? '+' : netUsd < 0 ? '-' : '';
  const netFormatted = `${netSign}$${Math.abs(netUsd).toFixed(2)}`;

  const stats = [
    {
      label: 'Total Wins',
      value: allTime.totalWins,
      color: 'text-[#16C784]',
      border: 'border-[#16C784]/35 bg-gradient-to-b from-[#0C1D20] to-[#08101C]',
      testId: 'total-wins-kpi',
    },
    {
      label: 'Total Losses',
      value: allTime.totalLosses,
      color: 'text-[#EA3943]',
      border: 'border-[#EA3943]/35 bg-gradient-to-b from-[#1F101A] to-[#08101C]',
      testId: 'total-losses-kpi',
    },
    {
      label: 'Direct / MTG Wins',
      value: `${allTime.directWins} / ${allTime.mtgWins}`,
      color: 'text-cyan-300',
      border: 'border-cyan-500/35 bg-gradient-to-b from-[#0C1B2D] to-[#08101C]',
      testId: 'direct-mtg-kpi',
    },
    {
      label: 'Win Rate',
      value: `${allTime.overallCycleWinRate}%`,
      color: 'text-[#F5B82E]',
      border: 'border-[#F5B82E]/35 bg-gradient-to-b from-[#1D1810] to-[#08101C]',
      testId: 'win-rate-kpi',
    },
    {
      label: 'Net Profit ($1/Trade)',
      value: netFormatted,
      color: netUsd >= 0 ? 'text-[#16C784]' : 'text-[#EA3943]',
      border:
        netUsd >= 0
          ? 'border-[#16C784]/35 bg-gradient-to-b from-[#0B1E1A] to-[#08101C]'
          : 'border-[#EA3943]/35 bg-gradient-to-b from-[#1F101A] to-[#08101C]',
      testId: 'net-profit-usd',
    },
  ];

  return (
    <section aria-label="Trade Summary" className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
      {stats.map((item) => (
        <div
          key={item.label}
          data-testid={item.testId}
          className={`rounded-2xl border p-4 shadow-md shadow-black/25 ${item.border}`}
        >
          <div className="text-xs font-medium text-slate-300">{item.label}</div>
          <div className={`mt-1 text-2xl font-mono font-extrabold tabular-nums ${item.color}`}>
            {item.value}
          </div>
        </div>
      ))}
    </section>
  );
};

