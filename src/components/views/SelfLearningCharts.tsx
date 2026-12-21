import React from 'react';
import type {
  AiModelVersion,
  AiSignalResult,
  AiSignalSnapshot,
  AiTradeAnalysis,
} from '../../engine/selfLearningTypes';

interface ChartProps {
  snapshots: AiSignalSnapshot[];
  results: AiSignalResult[];
  analyses: AiTradeAnalysis[];
  champion: AiModelVersion | null;
  challenger: AiModelVersion | null;
}

function EmptyChart({ label }: { label: string }) {
  return (
    <div className="h-36 flex items-center justify-center text-[11px] font-mono text-slate-500 border border-dashed border-slate-800 rounded-lg">
      {label}
    </div>
  );
}

export function SelfLearningCharts({
  snapshots,
  results,
  analyses,
  champion,
  challenger,
}: ChartProps) {
  const resById = new Map(results.map((r) => [r.signalId, r]));

  const chrono = snapshots
    .map((snap) => ({ snap, res: resById.get(snap.signalId) }))
    .filter(
      (x): x is { snap: AiSignalSnapshot; res: AiSignalResult } =>
        Boolean(x.res && !x.res.excludedFromTraining && (x.res.status === 'WIN' || x.res.status === 'LOSS'))
    )
    .sort((a, b) => a.snap.entryTimeSec - b.snap.entryTimeSec);

  // Rolling Win Rate & EV & Drawdown series
  const wrSeries: number[] = [];
  const evSeries: number[] = [];
  const ddSeries: number[] = [];
  let cumW = 0;
  let equity = 0;
  let peak = 0;
  chrono.forEach((item, idx) => {
    const won = item.res.status === 'WIN';
    if (won) cumW++;
    const p = cumW / (idx + 1);
    const ratio = (item.snap.payoutPct ?? 80) / 100;
    wrSeries.push(Math.round(p * 1000) / 10);
    evSeries.push(Math.round((p * ratio - (1 - p)) * 1000) / 1000);
    equity += item.res.netPnlUnit ?? (won ? ratio : -1);
    if (equity > peak) peak = equity;
    ddSeries.push(Math.round((peak - equity) * 100) / 100);
  });

  // Groupings
  const byMarket = new Map<string, { w: number; l: number }>();
  const byRegime = new Map<string, { w: number; l: number }>();
  const byStrategy = new Map<string, { w: number; l: number }>();
  for (const item of chrono) {
    const add = (m: Map<string, { w: number; l: number }>, k: string) => {
      const cur = m.get(k) ?? { w: 0, l: 0 };
      if (item.res.status === 'WIN') cur.w++;
      else cur.l++;
      m.set(k, cur);
    };
    add(byMarket, item.snap.marketName || item.snap.symbol);
    add(byRegime, item.snap.marketTrend || 'UNCERTAIN');
    add(byStrategy, item.snap.strategyName || 'AUTO_AI');
  }

  const lossReasons = new Map<string, number>();
  for (const a of analyses) {
    if (a.outcome === 'LOSS') {
      lossReasons.set(a.primaryReasonCode, (lossReasons.get(a.primaryReasonCode) ?? 0) + 1);
    }
  }
  const topLossReasons = [...lossReasons.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6);
  const topMarkets = [...byMarket.entries()]
    .map(([k, v]) => ({ k, ...v, tot: v.w + v.l, wr: Math.round((v.w / (v.w + v.l)) * 100) }))
    .sort((a, b) => b.tot - a.tot)
    .slice(0, 6);
  const topRegimes = [...byRegime.entries()]
    .map(([k, v]) => ({ k, ...v, tot: v.w + v.l, wr: Math.round((v.w / (v.w + v.l)) * 100) }))
    .sort((a, b) => b.tot - a.tot)
    .slice(0, 6);
  const topStrategies = [...byStrategy.entries()]
    .map(([k, v]) => ({ k, ...v, tot: v.w + v.l, wr: Math.round((v.w / (v.w + v.l)) * 100) }))
    .sort((a, b) => b.tot - a.tot)
    .slice(0, 6);

  const renderLineSvg = (values: number[], color: string, yMin: number, yMax: number, zeroLine = false) => {
    if (values.length < 2) return <EmptyChart label="Need ≥2 verified trades" />;
    const w = 360;
    const h = 120;
    const pad = 12;
    const span = Math.max(0.001, yMax - yMin);
    const pts = values
      .map((v, i) => {
        const x = pad + (i / (values.length - 1)) * (w - pad * 2);
        const y = h - pad - ((Math.max(yMin, Math.min(yMax, v)) - yMin) / span) * (h - pad * 2);
        return `${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(' ');
    const zeroY = h - pad - ((0 - yMin) / span) * (h - pad * 2);
    return (
      <svg viewBox={`0 0 ${w} ${h}`} className="w-full h-36" role="img" aria-label="Performance trend chart">
        <line x1={pad} y1={h - pad} x2={w - pad} y2={h - pad} stroke="#1E293B" strokeWidth="1" />
        {zeroLine && zeroY >= pad && zeroY <= h - pad && (
          <line x1={pad} y1={zeroY} x2={w - pad} y2={zeroY} stroke="#475569" strokeDasharray="4 4" strokeWidth="1" />
        )}
        <polyline fill="none" stroke={color} strokeWidth="2" points={pts} strokeLinejoin="round" strokeLinecap="round" />
      </svg>
    );
  };

  const renderBars = (rows: Array<{ k: string; wr: number; tot: number }>, tone: 'emerald' | 'cyan' | 'amber') => {
    if (rows.length === 0) return <EmptyChart label="No verified records yet" />;
    const barColor =
      tone === 'emerald' ? 'bg-[#16C784]' : tone === 'cyan' ? 'bg-[#22D3EE]' : 'bg-amber-400';
    return (
      <div className="space-y-2">
        {rows.map((r) => (
          <div key={r.k} className="space-y-0.5">
            <div className="flex items-center justify-between gap-2 text-[11px]">
              <span className="text-slate-300 truncate">{r.k.replace(/_/g, ' ')}</span>
              <span className="font-mono tabular-nums text-slate-200 shrink-0">
                {r.wr}% ({r.tot})
              </span>
            </div>
            <div className="h-1.5 w-full bg-slate-800/90 rounded-sm overflow-hidden">
              <div className={`h-full ${barColor}`} style={{ width: `${Math.max(2, r.wr)}%` }} />
            </div>
          </div>
        ))}
      </div>
    );
  };

  const calCurve = (champion ?? challenger)?.validationMetrics.reliabilityCurve ?? [];
  const maxLossCount = Math.max(1, ...topLossReasons.map((x) => x[1]));

  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
      <div className="rounded-xl border border-slate-800/90 bg-[#0B1220] p-4 space-y-2">
        <div className="flex items-baseline justify-between gap-2">
          <h3 className="text-sm font-semibold text-white">Win Rate Over Time</h3>
          <span className="font-mono tabular-nums text-[11px] text-slate-400">
            {chrono.length} verified · latest {wrSeries.length ? `${wrSeries[wrSeries.length - 1]}%` : '—'}
          </span>
        </div>
        {renderLineSvg(wrSeries, '#16C784', 0, 100)}
      </div>

      <div className="rounded-xl border border-slate-800/90 bg-[#0B1220] p-4 space-y-2">
        <div className="flex items-baseline justify-between gap-2">
          <h3 className="text-sm font-semibold text-white">Expected Value Over Time</h3>
          <span className="font-mono tabular-nums text-[11px] text-slate-400">
            units/trade · latest {evSeries.length ? evSeries[evSeries.length - 1].toFixed(3) : '—'}
          </span>
        </div>
        {renderLineSvg(evSeries, '#22D3EE', -1, 1, true)}
      </div>

      <div className="rounded-xl border border-slate-800/90 bg-[#0B1220] p-4 space-y-2">
        <div className="flex items-baseline justify-between gap-2">
          <h3 className="text-sm font-semibold text-white">Cumulative Drawdown</h3>
          <span className="font-mono tabular-nums text-[11px] text-slate-400">
            max {ddSeries.length ? `${Math.max(...ddSeries).toFixed(2)}u` : '—'}
          </span>
        </div>
        {renderLineSvg(ddSeries, '#F59E0B', 0, Math.max(2, ...(ddSeries.length ? ddSeries : [2])))}
      </div>

      <div className="rounded-xl border border-slate-800/90 bg-[#0B1220] p-4 space-y-2">
        <div className="flex items-baseline justify-between gap-2">
          <h3 className="text-sm font-semibold text-white">Confidence Calibration</h3>
          <span className="font-mono tabular-nums text-[11px] text-slate-400">
            {(champion ?? challenger)?.version ?? 'No trained model'}
          </span>
        </div>
        {calCurve.length === 0 ? (
          <EmptyChart label="Run candidate training with ≥18 verified records" />
        ) : (
          <div className="space-y-2">
            {calCurve.map((bin) => (
              <div key={bin.bucketLabel} className="space-y-0.5 text-[11px]">
                <div className="flex justify-between font-mono tabular-nums">
                  <span className="text-slate-300">{bin.bucketLabel} (n={bin.count})</span>
                  <span className="text-slate-200">
                    Pred {Math.round(bin.meanPredicted * 100)}% vs Obs {Math.round(bin.observedFrequency * 100)}%
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-1">
                  <div className="h-1.5 bg-slate-800 rounded-sm overflow-hidden">
                    <div className="h-full bg-[#22D3EE]" style={{ width: `${Math.round(bin.meanPredicted * 100)}%` }} />
                  </div>
                  <div className="h-1.5 bg-slate-800 rounded-sm overflow-hidden">
                    <div className="h-full bg-[#16C784]" style={{ width: `${Math.round(bin.observedFrequency * 100)}%` }} />
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="rounded-xl border border-slate-800/90 bg-[#0B1220] p-4 space-y-2.5">
        <h3 className="text-sm font-semibold text-white">Performance by Market</h3>
        {renderBars(topMarkets, 'emerald')}
      </div>

      <div className="rounded-xl border border-slate-800/90 bg-[#0B1220] p-4 space-y-2.5">
        <h3 className="text-sm font-semibold text-white">Performance by Regime</h3>
        {renderBars(topRegimes, 'cyan')}
      </div>

      <div className="rounded-xl border border-slate-800/90 bg-[#0B1220] p-4 space-y-2.5">
        <h3 className="text-sm font-semibold text-white">Performance by Strategy</h3>
        {renderBars(topStrategies, 'amber')}
      </div>

      <div className="rounded-xl border border-slate-800/90 bg-[#0B1220] p-4 space-y-2.5">
        <h3 className="text-sm font-semibold text-white">Common Loss Reasons</h3>
        {topLossReasons.length === 0 ? (
          <EmptyChart label="No analyzed loss records yet" />
        ) : (
          <div className="space-y-2">
            {topLossReasons.map(([code, count]) => (
              <div key={code} className="space-y-0.5">
                <div className="flex items-center justify-between gap-2 text-[11px]">
                  <span className="text-slate-300 truncate">{code.replace(/_/g, ' ')}</span>
                  <span className="font-mono tabular-nums text-rose-400 shrink-0">{count}</span>
                </div>
                <div className="h-1.5 w-full bg-slate-800/90 rounded-sm overflow-hidden">
                  <div className="h-full bg-rose-500" style={{ width: `${Math.max(4, (count / maxLossCount) * 100)}%` }} />
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
