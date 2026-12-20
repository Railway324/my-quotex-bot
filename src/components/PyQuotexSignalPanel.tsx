import React from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  Clock,
  PauseCircle,
  RefreshCw,
  ShieldCheck,
  Target,
  TrendingDown,
  TrendingUp,
} from 'lucide-react';
import { formatUtc6 } from '../engine/pyquotex';
import type {
  EngineAnalysisSummary,
  MarketStructureAnalysis,
  PyQuotexSignalDecision,
  PyQuotexSignalRecord,
} from '../engine/pyquotexStructure';

interface PyQuotexSignalPanelProps {
  symbol: string;
  marketType: 'REAL' | 'OTC';
  period: number;
  livePrice: number | null;
  priceTickDir: 'UP' | 'DOWN' | 'FLAT';
  autoAnalyze: boolean;
  onToggleAutoAnalyze: () => void;
  minConfidence: number;
  onChangeMinConfidence: (value: number) => void;
  analyzing: boolean;
  onRunNow: () => void;
  secondsToClose: number;
  isEntryWindow: boolean;
  signal: PyQuotexSignalDecision | null;
  structure: MarketStructureAnalysis | null;
  analysis: EngineAnalysisSummary | null;
  candleCount: number;
  engineBlocked: boolean;
  engineError: string | null;
  history: PyQuotexSignalRecord[];
  onClearHistory: () => void;
}

export function PyQuotexSignalPanel({
  symbol,
  marketType,
  period,
  livePrice,
  priceTickDir,
  autoAnalyze,
  onToggleAutoAnalyze,
  minConfidence,
  onChangeMinConfidence,
  analyzing,
  onRunNow,
  secondsToClose,
  isEntryWindow,
  signal,
  structure,
  analysis,
  candleCount,
  engineBlocked,
  engineError,
  history,
  onClearHistory,
}: PyQuotexSignalPanelProps) {
  const action = signal?.action ?? 'WAIT';
  const confidence = signal?.confidence ?? analysis?.confidenceScore ?? 0;

  const wins = history.filter((h) => h.outcome === 'WIN').length;
  const losses = history.filter((h) => h.outcome === 'LOSS').length;
  const draws = history.filter((h) => h.outcome === 'DRAW').length;
  const resolved = wins + losses;
  const winRate = resolved > 0 ? Math.round((wins / resolved) * 100) : null;

  const verdictStyle =
    action === 'CALL'
      ? 'border-emerald-400/60 bg-gradient-to-br from-emerald-500/20 via-emerald-950/30 to-[#050912]'
      : action === 'PUT'
      ? 'border-rose-400/60 bg-gradient-to-br from-rose-500/20 via-rose-950/30 to-[#050912]'
      : 'border-slate-700/80 bg-gradient-to-br from-slate-800/30 via-[#0B1220] to-[#050912]';

  const verdictText =
    action === 'CALL' ? 'BUY / CALL (UP)' : action === 'PUT' ? 'SELL / PUT (DOWN)' : 'WAIT / NO SIGNAL';

  const verdictColor =
    action === 'CALL' ? 'text-[#16C784]' : action === 'PUT' ? 'text-[#EA3943]' : 'text-amber-300';

  const trendBadgeStyle =
    structure?.trend === 'BULLISH'
      ? 'border-emerald-500/40 bg-emerald-500/15 text-[#16C784]'
      : structure?.trend === 'BEARISH'
      ? 'border-rose-500/40 bg-rose-500/15 text-[#EA3943]'
      : 'border-slate-700 bg-slate-900 text-slate-300';

  const mm = String(Math.floor(Math.max(0, secondsToClose) / 60)).padStart(2, '0');
  const ss = String(Math.max(0, secondsToClose) % 60).padStart(2, '0');

  return (
    <section
      aria-label="Live AI Signal System"
      data-testid="pyquotex-signal-panel"
      className="rounded-2xl border border-cyan-500/30 bg-[#0B1220] p-4 sm:p-5 space-y-4"
    >
      {/* Top Bar: Title + Auto Controls */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-0.5">
          <h2 className="text-sm sm:text-base font-extrabold tracking-wide text-white flex items-center gap-2">
            <Target className="w-4 h-4 text-[#22D3EE] shrink-0" />
            Live AI Signal System (Read-Only · Demo Verification)
          </h2>
          <p className="text-[11px] text-slate-400">
            Unmodified 20-strategy AI engine + HH/HL/LH/LL Market Structure confluence · No auto-trading
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 font-mono text-xs">
          <label className="flex items-center gap-1.5 rounded-lg border border-slate-700 bg-[#050912] px-2.5 py-1 text-[11px] text-slate-300">
            <span>Min Conf</span>
            <select
              value={minConfidence}
              onChange={(e) => onChangeMinConfidence(Number(e.target.value))}
              className="bg-transparent font-bold text-[#F5B82E] focus:outline-none cursor-pointer"
            >
              <option value={65} className="bg-[#050912]">65%</option>
              <option value={68} className="bg-[#050912]">68%</option>
              <option value={72} className="bg-[#050912]">72%</option>
              <option value={75} className="bg-[#050912]">75%</option>
              <option value={80} className="bg-[#050912]">80%</option>
            </select>
          </label>
          <button
            type="button"
            data-testid="auto-analyze-toggle"
            onClick={onToggleAutoAnalyze}
            className={`px-3 py-1.5 rounded-lg border text-[11px] font-bold transition cursor-pointer ${
              autoAnalyze
                ? 'border-emerald-500/50 bg-emerald-500/15 text-[#16C784]'
                : 'border-slate-700 bg-[#050912] text-slate-400 hover:text-white'
            }`}
          >
            {autoAnalyze ? 'AUTO AI: ON' : 'AUTO AI: OFF'}
          </button>
          <button
            type="button"
            disabled={analyzing}
            onClick={onRunNow}
            className="flex items-center gap-1 rounded-lg border border-cyan-500/40 bg-cyan-500/10 hover:bg-cyan-500/20 disabled:opacity-40 px-3 py-1.5 text-[11px] font-bold text-[#22D3EE] transition cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${analyzing ? 'animate-spin' : ''}`} />
            Analyze Now
          </button>
        </div>
      </div>

      {/* Main Verdict Card + Live Price + Countdown */}
      <div className={`rounded-2xl border p-4 sm:p-5 space-y-4 ${verdictStyle}`}>
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-1.5 min-w-0">
            <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] text-slate-300">
              <span className="font-bold text-white">{symbol}</span>
              <span className={marketType === 'OTC' ? 'text-[#F5B82E]' : 'text-[#22D3EE]'}>
                {marketType}
              </span>
              <span>· {Math.round(period / 60)}M</span>
              <span>· {candleCount} candles</span>
              {signal?.strength && signal.strength !== 'WAIT' && (
                <span className="rounded px-1.5 py-0.5 bg-white/10 font-bold text-white">
                  {signal.strength}
                </span>
              )}
            </div>

            <div className={`text-2xl sm:text-3xl font-black tracking-tight flex items-center gap-2 ${verdictColor}`}>
              {action === 'CALL' ? (
                <ArrowUpRight className="w-8 h-8 shrink-0" />
              ) : action === 'PUT' ? (
                <ArrowDownRight className="w-8 h-8 shrink-0" />
              ) : (
                <PauseCircle className="w-7 h-7 shrink-0 opacity-80" />
              )}
              <span data-testid="signal-verdict">{verdictText}</span>
            </div>

            <p className="text-xs text-slate-300 max-w-2xl">
              {engineBlocked && engineError
                ? engineError
                : signal?.blockedReason
                ? signal.blockedReason
                : action === 'CALL'
                ? `Bullish setup aligned (${analysis?.setupType ?? 'CONTINUATION'}). Prepare next candle UP entry.`
                : action === 'PUT'
                ? `Bearish setup aligned (${analysis?.setupType ?? 'CONTINUATION'}). Prepare next candle DOWN entry.`
                : 'Scanning live candle structure and AI strategies for a clean aligned entry.'}
            </p>
          </div>

          {/* Live Price & Entry Countdown */}
          <div className="flex flex-wrap items-stretch gap-2.5 font-mono">
            <div className="rounded-xl border border-slate-700/80 bg-[#050912]/85 px-3.5 py-2.5 min-w-[140px]">
              <div className="text-[10px] font-sans uppercase tracking-wider text-slate-400">
                Live Price (1s)
              </div>
              <div
                data-testid="signal-live-price"
                className={`text-lg font-extrabold tabular-nums flex items-center gap-1 transition-colors ${
                  priceTickDir === 'UP'
                    ? 'text-[#16C784]'
                    : priceTickDir === 'DOWN'
                    ? 'text-[#EA3943]'
                    : 'text-[#F5B82E]'
                }`}
              >
                {typeof livePrice === 'number' ? livePrice.toFixed(5) : '—'}
                {priceTickDir === 'UP' && <span className="text-xs">▲</span>}
                {priceTickDir === 'DOWN' && <span className="text-xs">▼</span>}
              </div>
            </div>

            <div
              className={`rounded-xl border px-3.5 py-2.5 min-w-[120px] ${
                isEntryWindow
                  ? 'border-amber-400/70 bg-amber-500/15'
                  : 'border-slate-700/80 bg-[#050912]/85'
              }`}
            >
              <div className="text-[10px] font-sans uppercase tracking-wider text-slate-400 flex items-center gap-1">
                <Clock className="w-3 h-3" />
                {isEntryWindow ? 'Entry Window' : 'Next Candle'}
              </div>
              <div
                className={`text-lg font-extrabold tabular-nums ${
                  isEntryWindow ? 'text-amber-300' : 'text-[#22D3EE]'
                }`}
              >
                {mm}:{ss}
              </div>
            </div>
          </div>
        </div>

        {/* Confidence Meter + Timing Details */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 pt-2 border-t border-white/10">
          <div className="space-y-1.5">
            <div className="flex justify-between text-[11px] font-mono">
              <span className="text-slate-400">AI + Structure Confidence</span>
              <span className="font-bold text-white">{confidence}%</span>
            </div>
            <div className="h-2.5 rounded-full bg-slate-800/90 overflow-hidden">
              <div
                className={`h-full transition-all duration-500 ${
                  action === 'CALL'
                    ? 'bg-[#16C784]'
                    : action === 'PUT'
                    ? 'bg-[#EA3943]'
                    : confidence >= minConfidence
                    ? 'bg-[#22D3EE]'
                    : 'bg-amber-400'
                }`}
                style={{ width: `${Math.max(4, Math.min(100, confidence))}%` }}
              />
            </div>
          </div>

          <div className="font-mono text-[11px] flex flex-col justify-center">
            <span className="text-slate-400">Next Entry Time (UTC+6)</span>
            <span className="font-bold text-slate-100">
              {signal ? formatUtc6(signal.entryTimeSec) : '—'}
            </span>
          </div>

          <div className="font-mono text-[11px] flex flex-col justify-center">
            <span className="text-slate-400">Market Structure Break</span>
            <span className="font-bold text-cyan-300">
              {structure?.lastBreak && structure.lastBreak !== 'NONE'
                ? `${structure.lastBreak.replace('_', ' ')} @ ${structure.lastBreakPrice?.toFixed(5) ?? '—'}`
                : 'No fresh BOS / CHOCH'}
            </span>
          </div>
        </div>
      </div>

      {/* Market Structure Summary + AI Indicators Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="rounded-xl border border-slate-800 bg-[#050912] p-3.5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-xs font-extrabold uppercase tracking-wider text-white flex items-center gap-1.5">
              {structure?.trend === 'BEARISH' ? (
                <TrendingDown className="w-4 h-4 text-[#EA3943]" />
              ) : (
                <TrendingUp className="w-4 h-4 text-[#16C784]" />
              )}
              Market Structure (HH / HL / LH / LL)
            </div>
            <span className={`rounded-lg border px-2 py-0.5 font-mono text-[10px] font-bold ${trendBadgeStyle}`}>
              {structure?.trendLabel ?? 'SCANNING'}
            </span>
          </div>

          <div className="grid grid-cols-4 gap-2 font-mono text-center">
            <CountBox label="HH" count={structure?.higherHighCount ?? 0} tone="text-[#16C784]" />
            <CountBox label="HL" count={structure?.higherLowCount ?? 0} tone="text-emerald-300" />
            <CountBox label="LH" count={structure?.lowerHighCount ?? 0} tone="text-rose-300" />
            <CountBox label="LL" count={structure?.lowerLowCount ?? 0} tone="text-[#EA3943]" />
          </div>

          <div className="grid grid-cols-2 gap-2 font-mono text-[11px]">
            <div className="rounded-lg border border-slate-800 bg-[#0B1220] px-2.5 py-2">
              <div className="text-[9px] font-sans uppercase text-slate-400">Support (Swing Low)</div>
              <div className="font-bold text-[#16C784]">
                {structure?.supportLevel != null ? structure.supportLevel.toFixed(5) : '—'}
              </div>
            </div>
            <div className="rounded-lg border border-slate-800 bg-[#0B1220] px-2.5 py-2">
              <div className="text-[9px] font-sans uppercase text-slate-400">Resistance (Swing High)</div>
              <div className="font-bold text-[#EA3943]">
                {structure?.resistanceLevel != null ? structure.resistanceLevel.toFixed(5) : '—'}
              </div>
            </div>
          </div>

          {structure?.recentSequence && structure.recentSequence.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-mono">
              <span className="text-slate-400 font-sans text-[10px] uppercase">Swing Sequence:</span>
              {structure.recentSequence.map((lbl, idx) => (
                <React.Fragment key={`${lbl}-${idx}`}>
                  {idx > 0 && <span className="text-slate-600">→</span>}
                  <span
                    className={`rounded px-1.5 py-0.5 font-bold ${
                      lbl === 'HH' || lbl === 'HL'
                        ? 'bg-emerald-500/15 text-[#16C784]'
                        : lbl === 'LH' || lbl === 'LL'
                        ? 'bg-rose-500/15 text-[#EA3943]'
                        : 'bg-amber-500/15 text-amber-300'
                    }`}
                  >
                    {lbl}
                  </span>
                </React.Fragment>
              ))}
            </div>
          )}
        </div>

        {/* Confirming Strategies & Key Indicators */}
        <div className="rounded-xl border border-slate-800 bg-[#050912] p-3.5 space-y-3">
          <div className="flex items-center justify-between">
            <div className="text-xs font-extrabold uppercase tracking-wider text-white flex items-center gap-1.5">
              <Activity className="w-4 h-4 text-[#F5B82E]" />
              AI Confluence & Indicators
            </div>
            <span className="font-mono text-[10px] text-slate-400">
              {analysis?.marketRegime ?? 'WAITING'}
            </span>
          </div>

          {analysis?.indicators && (
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 font-mono text-[11px]">
              <MiniMetric label="RSI(9)" value={analysis.indicators.rsi9.toFixed(1)} />
              <MiniMetric
                label="EMA6 vs 18"
                value={analysis.indicators.ema6 >= analysis.indicators.ema18 ? 'BULL' : 'BEAR'}
                color={analysis.indicators.ema6 >= analysis.indicators.ema18 ? 'text-[#16C784]' : 'text-[#EA3943]'}
              />
              <MiniMetric
                label="MACD Hist"
                value={analysis.indicators.macdHistogram.toFixed(5)}
                color={analysis.indicators.macdHistogram >= 0 ? 'text-[#16C784]' : 'text-[#EA3943]'}
              />
              <div className="col-span-2">
                <MiniMetric label="Pattern" value={analysis.indicators.candlePatternName} />
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-[11px]">
            <div className="space-y-1">
              <div className="flex items-center gap-1 font-semibold text-[#16C784]">
                <ShieldCheck className="w-3.5 h-3.5" />
                Confirmations
              </div>
              {signal?.reasons && signal.reasons.length > 0 ? (
                <ul className="space-y-0.5 text-slate-300">
                  {signal.reasons.slice(0, 4).map((r) => (
                    <li key={r} className="truncate">• {r}</li>
                  ))}
                </ul>
              ) : (
                <div className="text-slate-500">Waiting for aligned confirmations...</div>
              )}
            </div>
            <div className="space-y-1">
              <div className="flex items-center gap-1 font-semibold text-amber-300">
                <AlertTriangle className="w-3.5 h-3.5" />
                Warnings / Filters
              </div>
              {signal?.warnings && signal.warnings.length > 0 ? (
                <ul className="space-y-0.5 text-slate-300">
                  {signal.warnings.slice(0, 4).map((w) => (
                    <li key={w} className="truncate">• {w}</li>
                  ))}
                </ul>
              ) : (
                <div className="text-slate-500">No active contradictions.</div>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Live Signal History Log */}
      <div className="rounded-xl border border-slate-800 bg-[#050912] p-3.5 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-3">
            <h3 className="text-xs font-extrabold uppercase tracking-wider text-white">
              Live Signal History ({history.length})
            </h3>
            <div className="flex items-center gap-2 font-mono text-[11px]">
              <span className="text-[#16C784]">W: {wins}</span>
              <span className="text-[#EA3943]">L: {losses}</span>
              <span className="text-slate-400">D: {draws}</span>
              {winRate !== null && <span className="text-[#22D3EE] font-bold">{winRate}%</span>}
            </div>
          </div>
          {history.length > 0 && (
            <button
              type="button"
              onClick={onClearHistory}
              className="text-[11px] font-mono text-slate-400 hover:text-rose-300 cursor-pointer"
            >
              Clear Log
            </button>
          )}
        </div>

        {history.length === 0 ? (
          <div className="py-5 text-center text-xs font-mono text-slate-500">
            No actionable CALL/PUT signals logged yet. Signals appear only when AI engine + HH/HL/LH/LL structure align above {minConfidence}%.
          </div>
        ) : (
          <div className="overflow-x-auto max-h-56">
            <table className="w-full text-left text-[11px] font-mono tabular-nums">
              <thead className="text-slate-400 border-b border-slate-800">
                <tr>
                  <th className="py-1.5 pr-3">Entry (UTC+6)</th>
                  <th className="py-1.5 pr-3">Market</th>
                  <th className="py-1.5 pr-3">Signal</th>
                  <th className="py-1.5 pr-3">Conf</th>
                  <th className="py-1.5 pr-3">Structure</th>
                  <th className="py-1.5 pr-3">Entry</th>
                  <th className="py-1.5 pr-3">Exit</th>
                  <th className="py-1.5">Result</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                {history.slice(0, 15).map((item) => (
                  <tr key={item.id} className="hover:bg-slate-900/40">
                    <td className="py-1.5 pr-3 text-slate-300 whitespace-nowrap">
                      {formatUtc6(item.entryTimeSec).slice(11, 19)}
                    </td>
                    <td className="py-1.5 pr-3 text-white font-bold whitespace-nowrap">{item.symbol}</td>
                    <td
                      className={`py-1.5 pr-3 font-extrabold ${
                        item.action === 'CALL' ? 'text-[#16C784]' : 'text-[#EA3943]'
                      }`}
                    >
                      {item.action}
                    </td>
                    <td className="py-1.5 pr-3 text-slate-200">{item.confidence}%</td>
                    <td className="py-1.5 pr-3 text-cyan-300">{item.structureTrend}</td>
                    <td className="py-1.5 pr-3">{item.entryPrice.toFixed(5)}</td>
                    <td className="py-1.5 pr-3">
                      {item.exitPrice !== null ? item.exitPrice.toFixed(5) : '—'}
                    </td>
                    <td
                      className={`py-1.5 font-extrabold ${
                        item.outcome === 'WIN'
                          ? 'text-[#16C784]'
                          : item.outcome === 'LOSS'
                          ? 'text-[#EA3943]'
                          : item.outcome === 'DRAW'
                          ? 'text-slate-300'
                          : 'text-amber-300'
                      }`}
                    >
                      {item.outcome}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </section>
  );
}

function CountBox({ label, count, tone }: { label: string; count: number; tone: string }) {
  return (
    <div className="rounded-lg border border-slate-800 bg-[#0B1220] py-2">
      <div className="text-[10px] text-slate-400">{label}</div>
      <div className={`text-base font-black ${tone}`}>{count}</div>
    </div>
  );
}

function MiniMetric({
  label,
  value,
  color = 'text-slate-100',
}: {
  label: string;
  value: string;
  color?: string;
}) {
  return (
    <div className="rounded-lg border border-slate-800 bg-[#0B1220] px-2 py-1.5 min-w-0">
      <div className="text-[9px] font-sans uppercase text-slate-400 truncate">{label}</div>
      <div className={`font-bold truncate ${color}`}>{value}</div>
    </div>
  );
}
