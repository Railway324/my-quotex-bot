import React, { useCallback, useState } from 'react';
import { Check, ChevronDown, Copy, FileJson, RefreshCw, ShieldAlert } from 'lucide-react';
import type { OtcSignalEvaluationOutput } from '../../engine/otcSignalEvaluator';

interface SignalEvaluationCardProps {
  symbol: string;
  payout: number | null;
  periodSec: number;
  strictMode?: boolean;
}

export function SignalEvaluationCard({
  symbol,
  payout,
  periodSec,
}: SignalEvaluationCardProps) {
  const [expanded, setExpanded] = useState(false);
  const [loading, setLoading] = useState(false);
  const [copied, setCopied] = useState(false);
  const [report, setReport] = useState<OtcSignalEvaluationOutput | null>(null);
  const [strictLive, setStrictLive] = useState(false);

  const runEvaluation = useCallback(
    async (strictFlag: boolean) => {
      if (!symbol) return;
      setLoading(true);
      try {
        const qs = new URLSearchParams({
          symbol,
          marketType: /_otc$/i.test(symbol) ? 'OTC' : 'REAL',
          period: String(periodSec || 60),
          strict: strictFlag ? '1' : '0',
          minScore: '85',
        });
        if (typeof payout === 'number' && payout > 0) qs.set('payout', String(payout));
        const res = await fetch(`/api/pyquotex/evaluate?${qs.toString()}`, { cache: 'no-store' });
        const json = (await res.json()) as OtcSignalEvaluationOutput;
        setReport(json);
      } catch {
        setReport(null);
      } finally {
        setLoading(false);
      }
    },
    [symbol, payout, periodSec]
  );

  const handleToggle = () => {
    const next = !expanded;
    setExpanded(next);
    if (next && !report) {
      void runEvaluation(strictLive);
    }
  };

  const handleCopyJson = async () => {
    if (!report) return;
    try {
      await navigator.clipboard.writeText(JSON.stringify(report, null, 2));
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard unavailable in restricted contexts
    }
  };

  const decisionClass =
    report?.signal === 'CALL'
      ? 'border-emerald-500/40 bg-emerald-500/15 text-[#16C784]'
      : report?.signal === 'PUT'
      ? 'border-rose-500/40 bg-rose-500/15 text-rose-400'
      : 'border-amber-500/35 bg-amber-500/10 text-amber-300';

  return (
    <div className="space-y-2" data-testid="signal-evaluation-section">
      <button
        type="button"
        data-testid="signal-evaluation-toggle"
        onClick={handleToggle}
        className="w-full flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-800/80 hover:border-cyan-500/40 bg-[#050912] px-3 py-2 text-[11px] transition cursor-pointer text-left"
      >
        <span className="inline-flex items-center gap-1.5 font-semibold text-cyan-300">
          <FileJson className="w-3.5 h-3.5 shrink-0" />
          <span>27-Point Signal Audit (JSON)</span>
        </span>
        <span className="inline-flex items-center gap-1.5 font-mono text-slate-300">
          <span className="text-[10px] text-slate-400">
            {report
              ? `${report.signal ?? 'SCANNING'} · CALL ${report.call_evidence_score ?? '—'} / PUT ${report.put_evidence_score ?? '—'}`
              : 'Auto-Scan Audit · CALL / PUT · Strict EV & S/R'}
          </span>
          <ChevronDown
            className={`w-3.5 h-3.5 text-cyan-300 shrink-0 transition-transform ${
              expanded ? 'rotate-180' : ''
            }`}
          />
        </span>
      </button>

      {expanded && (
        <div
          data-testid="signal-evaluation-panel"
          className="rounded-xl border border-cyan-500/25 bg-[#070D19] p-3.5 space-y-3 text-xs"
        >
          {/* Controls */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/80 pb-2.5">
            <div className="flex items-center gap-2 min-w-0">
              <span
                className={`rounded-md border px-2 py-0.5 font-mono text-[11px] font-bold ${decisionClass}`}
              >
                {report ? report.signal ?? 'SCANNING' : 'READY'}
              </span>
              <span className="font-mono text-[10px] text-slate-400 truncate">
                {symbol || '—'} · Execution: Blocked (Eval Only)
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <label className="inline-flex items-center gap-1 text-[10px] text-slate-300 cursor-pointer select-none px-1.5">
                <input
                  type="checkbox"
                  checked={strictLive}
                  onChange={(e) => {
                    setStrictLive(e.target.checked);
                    void runEvaluation(e.target.checked);
                  }}
                  className="accent-cyan-400"
                />
                <span>Strict Prob Gate</span>
              </label>
              <button
                type="button"
                onClick={() => void runEvaluation(strictLive)}
                disabled={loading}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-[#050912] px-2.5 py-1 text-[10px] font-semibold text-cyan-300 hover:border-cyan-400/60 transition cursor-pointer disabled:opacity-50"
              >
                <RefreshCw className={`w-3 h-3 ${loading ? 'animate-spin' : ''}`} />
                <span>Evaluate</span>
              </button>
              <button
                type="button"
                onClick={() => void handleCopyJson()}
                disabled={!report}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-[#050912] px-2.5 py-1 text-[10px] font-semibold text-slate-200 hover:border-emerald-400/60 transition cursor-pointer disabled:opacity-40"
              >
                {copied ? <Check className="w-3 h-3 text-[#16C784]" /> : <Copy className="w-3 h-3" />}
                <span>{copied ? 'Copied' : 'Copy JSON'}</span>
              </button>
            </div>
          </div>

          {!report && loading && (
            <div className="text-[11px] text-slate-400 font-mono">
              Running validated 27-point OTC analysis...
            </div>
          )}

          {report && (
            <>
              {/* Evidence Score & Regime Grid */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                <div className="rounded-lg border border-slate-800 bg-[#050912] px-2.5 py-1.5">
                  <div className="text-[10px] text-slate-400">CALL Evidence</div>
                  <div className="font-mono text-sm font-bold text-[#16C784]">
                    {report.call_evidence_score !== null ? `${report.call_evidence_score}/100` : '—'}
                  </div>
                </div>
                <div className="rounded-lg border border-slate-800 bg-[#050912] px-2.5 py-1.5">
                  <div className="text-[10px] text-slate-400">PUT Evidence</div>
                  <div className="font-mono text-sm font-bold text-rose-400">
                    {report.put_evidence_score !== null ? `${report.put_evidence_score}/100` : '—'}
                  </div>
                </div>
                <div className="rounded-lg border border-slate-800 bg-[#050912] px-2.5 py-1.5">
                  <div className="text-[10px] text-slate-400">Regime / Quality</div>
                  <div className="font-mono text-[11px] font-semibold text-white truncate">
                    {report.market_regime ?? '—'} · {report.market_quality ?? '—'}
                  </div>
                </div>
                <div className="rounded-lg border border-slate-800 bg-[#050912] px-2.5 py-1.5">
                  <div className="text-[10px] text-slate-400">Prob / EV</div>
                  <div className="font-mono text-[11px] font-semibold text-slate-200 truncate">
                    {report.calibrated_win_probability !== null
                      ? `${Math.round(report.calibrated_win_probability * 100)}%`
                      : 'null'}{' '}
                    / {report.expected_value !== null ? report.expected_value : 'null'}
                  </div>
                </div>
              </div>

              {/* MTF & Statistical Info */}
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] font-mono text-slate-300 bg-[#050912] border border-slate-800/80 rounded-lg px-2.5 py-1.5">
                <span>M1: {report.trend_m1 ?? 'N/A'}</span>
                <span>M5: {report.trend_m5 ?? 'N/A'}</span>
                <span>M15: {report.trend_m15 ?? 'N/A'}</span>
                <span>Vol: {report.volatility ?? 'N/A'}</span>
                <span>
                  BE:{' '}
                  {report.break_even_probability !== null
                    ? `${(report.break_even_probability * 100).toFixed(1)}%`
                    : '—'}
                </span>
                <span>Samples: {report.historical_sample_size ?? 0}</span>
              </div>

              {/* Bengali Summary & Decision Reason */}
              <div className="rounded-lg border border-indigo-500/20 bg-[#050912] px-3 py-2 space-y-1 text-[11px]">
                <div className="text-slate-100 leading-snug">{report.analysis_summary_bn}</div>
                <div className="text-cyan-300/95 leading-snug">{report.signal_reason_bn}</div>
              </div>

              {/* Rejection Reasons */}
              {report.rejection_reasons.length > 0 && (
                <div className="rounded-lg border border-amber-500/25 bg-amber-950/15 px-2.5 py-1.5 space-y-1">
                  <div className="inline-flex items-center gap-1 text-[10px] font-semibold text-amber-300">
                    <ShieldAlert className="w-3 h-3" />
                    <span>Active Filters ({report.rejection_reasons.length})</span>
                  </div>
                  <div className="text-[10px] font-mono text-amber-200/90 leading-relaxed">
                    {report.rejection_reasons.join(' · ')}
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
