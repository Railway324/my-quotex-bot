import React, { useCallback, useEffect, useState } from 'react';
import { Activity, BarChart3, Layers, RefreshCw, ShieldAlert } from 'lucide-react';
import type {
  OtcBacktestReport,
  OtcQuantAnalysisSnapshot,
  OtcTimeframeKey,
} from '../engine/otcQuant/types';
import { isOtcQuantSymbol } from '../engine/otcQuant/candleAnalyzer';

interface OtcQuantDashboardPanelProps {
  symbol: string;
  marketName: string;
  connected: boolean;
  payout: number | null;
}

const TF_ORDER: OtcTimeframeKey[] = ['4h', '1h', '30m', '15m', '5m', '1m'];

export function OtcQuantDashboardPanel({
  symbol,
  marketName,
  connected,
  payout,
}: OtcQuantDashboardPanelProps) {
  const isOtc = isOtcQuantSymbol(symbol);
  const [snapshot, setSnapshot] = useState<(OtcQuantAnalysisSnapshot & { ok: true }) | null>(null);
  const [backtest, setBacktest] = useState<(OtcBacktestReport & { ok: true }) | null>(null);
  const [loading, setLoading] = useState(false);
  const [btLoading, setBtLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadAnalysis = useCallback(async () => {
    if (!isOtc || !connected) return;
    setLoading(true);
    try {
      const res = await fetch(`/api/otc-quant/analyze?symbol=${encodeURIComponent(symbol)}&minScore=65`, {
        cache: 'no-store',
      });
      const json = (await res.json()) as { ok?: boolean; error?: string } & OtcQuantAnalysisSnapshot;
      if (res.ok && json.ok) {
        setSnapshot(json as OtcQuantAnalysisSnapshot & { ok: true });
        setError(null);
      } else {
        setError(json.error ?? 'OTC analysis unavailable.');
      }
    } catch {
      setError('Unable to fetch OTC Quant analysis.');
    } finally {
      setLoading(false);
    }
  }, [symbol, isOtc, connected]);

  const runBacktest = useCallback(async () => {
    if (!isOtc || !connected) return;
    setBtLoading(true);
    try {
      const res = await fetch(
        `/api/otc-quant/backtest?symbol=${encodeURIComponent(symbol)}&payout=${payout ?? 82}`,
        { cache: 'no-store' }
      );
      const json = (await res.json()) as { ok?: boolean; error?: string } & OtcBacktestReport;
      if (res.ok && json.ok) {
        setBacktest(json as OtcBacktestReport & { ok: true });
      }
    } catch {
      // Leave prior report untouched on transient failure
    } finally {
      setBtLoading(false);
    }
  }, [symbol, isOtc, connected, payout]);

  useEffect(() => {
    setSnapshot(null);
    setBacktest(null);
    setError(null);
    if (!isOtc || !connected) return;
    void loadAnalysis();
    const id = setInterval(() => void loadAnalysis(), 15_000);
    return () => clearInterval(id);
  }, [symbol, isOtc, connected, loadAnalysis]);

  if (!isOtc) {
    return (
      <section className="rounded-2xl border border-slate-800 bg-[#0B1220] p-5 text-xs text-slate-400 flex items-center gap-3">
        <ShieldAlert className="w-4 h-4 text-[#F5B82E] shrink-0" />
        <span>
          Advanced OTC Quant Strategy Engine runs strictly on <strong className="text-white">OTC Markets</strong>. Select an OTC pair above to inspect its 5 independent strategies, multi-timeframe context, and backtest.
        </span>
      </section>
    );
  }

  const condColor =
    snapshot?.marketCondition.condition === 'TRENDING'
      ? 'text-[#16C784]'
      : snapshot?.marketCondition.condition === 'RANGING'
      ? 'text-[#22D3EE]'
      : snapshot?.marketCondition.condition === 'VOLATILE'
      ? 'text-[#F5B82E]'
      : 'text-[#EA3943]';

  const latestCandle = snapshot?.latestCandle ?? null;

  return (
    <section
      id="otc-quant-section"
      data-testid="otc-quant-dashboard"
      className="rounded-2xl border border-slate-800/90 bg-[#0B1220] p-5 space-y-5"
    >
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-0.5 min-w-0">
          <h2 className="font-display text-lg font-extrabold text-white flex items-center gap-2">
            <Layers className="w-4 h-4 text-[#22D3EE] shrink-0" />
            <span>OTC Quant Engine — {marketName}</span>
          </h2>
          <p className="text-xs text-slate-400">
            5 independent OTC strategies · 1M–4H context · Real OHLC only (no fabricated volume or guaranteed win rate)
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={loading || !connected}
            onClick={() => void loadAnalysis()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-[#050912] hover:border-[#22D3EE] disabled:opacity-40 px-3 py-1.5 text-xs font-mono text-slate-200 cursor-pointer whitespace-nowrap"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
          <button
            type="button"
            disabled={btLoading || !connected}
            onClick={() => void runBacktest()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-500/40 bg-cyan-500/10 hover:bg-cyan-500/20 disabled:opacity-40 px-3 py-1.5 text-xs font-mono font-semibold text-[#22D3EE] cursor-pointer whitespace-nowrap"
          >
            <BarChart3 className={`w-3.5 h-3.5 ${btLoading ? 'animate-spin' : ''}`} />
            {btLoading ? 'Testing...' : 'Run Backtest'}
          </button>
        </div>
      </div>

      {error && (
        <div className="rounded-xl border border-amber-500/35 bg-amber-950/20 px-4 py-2.5 text-xs text-amber-200">
          {error}
        </div>
      )}

      {!snapshot ? (
        <div className="rounded-xl border border-dashed border-slate-800 bg-[#050912] py-8 text-center text-xs font-mono text-slate-400">
          {connected ? 'Analyzing OTC candle structure & 5 independent strategies...' : 'Waiting for live PyQuotex connection...'}
        </div>
      ) : (
        <div className="space-y-4">
          {/* Top Metrics Strip */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 font-mono text-xs">
            <div className="rounded-xl border border-slate-800 bg-[#050912] p-3 space-y-1">
              <div className="text-[11px] font-sans text-slate-400">Market Condition</div>
              <div className={`text-base font-bold ${condColor}`}>
                {snapshot.marketCondition.condition}
              </div>
              <div className="text-[11px] text-slate-500">
                {snapshot.marketCondition.signalsPaused ? 'Entries paused' : `ER ${snapshot.marketCondition.directionalEfficiency.toFixed(2)}`}
              </div>
            </div>

            <div className="rounded-xl border border-slate-800 bg-[#050912] p-3 space-y-1">
              <div className="text-[11px] font-sans text-slate-400">Quant Signal & Score</div>
              <div
                className={`text-base font-bold ${
                  snapshot.signal.direction === 'UP'
                    ? 'text-[#16C784]'
                    : snapshot.signal.direction === 'DOWN'
                    ? 'text-[#EA3943]'
                    : 'text-slate-300'
                }`}
              >
                {snapshot.signal.direction} · {snapshot.signal.qualityScore}
              </div>
              <div className="text-[11px] text-slate-500 truncate">
                {snapshot.signal.tier} · {snapshot.signal.strategyAgreementCount}/5 agree
              </div>
            </div>

            <div className="rounded-xl border border-slate-800 bg-[#050912] p-3 space-y-1.5">
              <div className="text-[11px] font-sans text-slate-400">Est. Buyer / Seller Pressure</div>
              <div className="flex justify-between tabular-nums font-semibold">
                <span className="text-[#16C784]">
                  {latestCandle ? `${Math.round(latestCandle.estimatedBuyerPressure)}%` : '—'}
                </span>
                <span className="text-[#EA3943]">
                  {latestCandle ? `${Math.round(latestCandle.estimatedSellerPressure)}%` : '—'}
                </span>
              </div>
              <div className="h-1.5 w-full rounded-full overflow-hidden bg-slate-800 flex">
                <div
                  className="h-full bg-[#16C784]"
                  style={{ width: `${latestCandle?.estimatedBuyerPressure ?? 50}%` }}
                />
                <div
                  className="h-full bg-[#EA3943]"
                  style={{ width: `${latestCandle?.estimatedSellerPressure ?? 50}%` }}
                />
              </div>
            </div>

            <div className="rounded-xl border border-slate-800 bg-[#050912] p-3 space-y-1">
              <div className="text-[11px] font-sans text-slate-400">OTC Data Quality</div>
              <div className={`text-base font-bold ${snapshot.dataQuality.valid ? 'text-[#16C784]' : 'text-amber-300'}`}>
                {snapshot.dataQuality.valid ? 'VALID' : 'WARNING'}
              </div>
              <div className="text-[11px] text-slate-500">
                {snapshot.candleCount1m} bars · {snapshot.dataQuality.missingCandleCount} gaps
              </div>
            </div>
          </div>

          {/* 5 Independent Strategy Modules */}
          <div className="space-y-2">
            <div className="text-xs font-semibold text-slate-300 flex items-center gap-1.5">
              <Activity className="w-3.5 h-3.5 text-[#22D3EE]" />
              5 Independent OTC Strategies
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5">
              {snapshot.strategies.map((st) => (
                <div
                  key={st.id}
                  className={`rounded-xl border p-3 space-y-1.5 ${
                    st.direction === 'UP'
                      ? 'border-emerald-500/45 bg-emerald-950/15'
                      : st.direction === 'DOWN'
                      ? 'border-rose-500/45 bg-rose-950/15'
                      : 'border-slate-800 bg-[#050912]'
                  }`}
                >
                  <div className="flex items-center justify-between gap-1">
                    <span className="text-xs font-bold text-white truncate">{st.shortName}</span>
                    <span
                      className={`font-mono text-xs font-bold ${
                        st.direction === 'UP'
                          ? 'text-[#16C784]'
                          : st.direction === 'DOWN'
                          ? 'text-[#EA3943]'
                          : 'text-slate-500'
                      }`}
                    >
                      {st.direction}
                    </span>
                  </div>
                  <div className="flex items-center justify-between text-[11px] font-mono tabular-nums text-slate-400">
                    <span>Score: <strong className="text-slate-200">{st.qualityScore}</strong></span>
                    <span className={st.activeForCondition ? 'text-[#22D3EE]' : 'text-slate-600'}>
                      {st.activeForCondition ? 'Active' : 'Standby'}
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-400 leading-snug line-clamp-2 min-h-[30px]">
                    {st.direction !== 'WAIT'
                      ? st.confirmations[0] ?? st.entryReason
                      : st.rejections[0] ?? 'Waiting for setup.'}
                  </p>
                </div>
              ))}
            </div>
          </div>

          {/* Multi-Timeframe Summary (4H → 1M) */}
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="font-semibold text-slate-300">Multi-Timeframe Context</span>
              <span className="font-mono text-[11px] text-slate-400">
                {snapshot.mtf.summary}
              </span>
            </div>
            <div className="grid grid-cols-3 sm:grid-cols-6 gap-2 font-mono text-xs">
              {TF_ORDER.map((tf) => {
                const s = snapshot.mtf.byTimeframe[tf];
                return (
                  <div
                    key={tf}
                    className="rounded-lg border border-slate-800 bg-[#050912] px-2.5 py-2 text-center space-y-0.5"
                  >
                    <div className="text-[11px] text-slate-400 font-bold">{tf.toUpperCase()}</div>
                    <div
                      className={`text-xs font-bold ${
                        s.trend === 'BULLISH'
                          ? 'text-[#16C784]'
                          : s.trend === 'BEARISH'
                          ? 'text-[#EA3943]'
                          : 'text-slate-400'
                      }`}
                    >
                      {s.barCount < 4 ? 'LOW DATA' : s.trend}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Walk-Forward Backtest Results (honest >= 200 setup gate) */}
          {backtest && (
            <div className="rounded-xl border border-slate-800 bg-[#050912] p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="font-bold text-white">
                  Walk-Forward Backtest ({backtest.status === 'COMPLETED' ? 'Out-of-Sample' : 'Insufficient Data'})
                </span>
                <span className="font-mono text-[11px] text-slate-400">
                  {backtest.totalEligibleSetups}/{backtest.requiredMinSetups} eligible setups
                </span>
              </div>
              <p className="text-xs text-slate-400">{backtest.note}</p>
              {backtest.status === 'COMPLETED' && (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs font-mono tabular-nums">
                    <thead className="text-slate-400 border-b border-slate-800">
                      <tr>
                        <th className="py-1.5 pr-3">Strategy</th>
                        <th className="py-1.5 pr-3">Test Setups</th>
                        <th className="py-1.5 pr-3">W/L/D</th>
                        <th className="py-1.5 pr-3">Accuracy</th>
                        <th className="py-1.5 text-right">PnL ($1)</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/60">
                      {backtest.strategies.map((st) => (
                        <tr key={st.strategyId}>
                          <td className="py-1.5 pr-3 text-slate-200">{st.strategyName}</td>
                          <td className="py-1.5 pr-3 text-slate-400">{st.testSetups}</td>
                          <td className="py-1.5 pr-3 text-slate-300">
                            {st.testStats.wins}/{st.testStats.losses}/{st.testStats.draws}
                          </td>
                          <td className="py-1.5 pr-3 text-[#22D3EE]">{st.testStats.accuracyPct}%</td>
                          <td
                            className={`py-1.5 text-right font-semibold ${
                              st.testStats.payoutAdjustedPnl >= 0 ? 'text-[#16C784]' : 'text-[#EA3943]'
                            }`}
                          >
                            {st.testStats.payoutAdjustedPnl >= 0 ? '+' : ''}${st.testStats.payoutAdjustedPnl.toFixed(2)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          <p className="text-[11px] text-slate-500">
            {snapshot.signal.disclaimer} Estimated buyer/seller pressure is derived strictly from OHLC candle structure because Quotex does not provide true exchange tick volume.
          </p>
        </div>
      )}
    </section>
  );
}
