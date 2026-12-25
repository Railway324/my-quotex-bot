import React, { useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Brain,
  CheckCircle2,
  ChevronDown,
  Clock,
  PauseCircle,
  RefreshCw,
  Square,
  X,
  XCircle,
  Zap,
} from 'lucide-react';
import {
  PYQUOTEX_PERIOD_TO_TF,
  PYQUOTEX_SUPPORTED_PERIODS,
  formatUtc6,
} from '../../engine/pyquotex';
import {
  formatCountdown,
  formatElapsedTimer,
  formatSymbolPrice,
} from '../../engine/otcAnalysisScheduler';
import { ProfessionalOtcChart } from '../ProfessionalOtcChart';
import { ColorSpinner } from './ColorSpinner';
import { MarketSelectorSection } from './MarketSelectorSection';
import { AiKnowledgePanel } from './AiKnowledgePanel';
import { SignalEvaluationCard } from './SignalEvaluationCard';
import { WhyAiSelectedCard } from './WhyAiSelectedCard';
import type { SharedViewContext } from './types';

export function SignalsView({ ctx, isVisible }: { ctx: SharedViewContext; isVisible: boolean }) {
  const {
    copy,
    status,
    nowMs,
    marketType,
    otcMarkets,
    realMarkets,
    selectedSymbols,
    focusedSymbol,
    onSelectPairForChart,
    period,
    onChangePeriod,
    candles,
    chartLoading,
    chartError,
    livePrice,
    priceTickDir,
    chartStructure,
    onReloadChart,
    aiRunning,
    onToggleAiAuto,
    mtgEnabled,
    onToggleMtg,
    scanResults,
    scanNote,
    aiKnowledge,
    aiKnowledgeSync,
    onSyncAiKnowledge,
    onImportAiKnowledge,
    clockWindow,
    blockSignalCount,
    blockLabel,
    remainingMs,
    progressPct,
    signals,
    activeSpotlightSignal,
    activePendingSignal,
    recentSettledSignal,
    isAnalysisPaused,
    resultResumeAtMs,
    onDismissSpotlight,
    onDismissRecentResult,
    onRefreshSnapshots,
  } = ctx;

  const [knowledgeExpanded, setKnowledgeExpanded] = useState(false);

  const marketList = useMemo(() => {
    const pool = marketType === 'OTC' ? otcMarkets : realMarkets;
    return [...pool].filter((m) => m.isOpen).sort((a, b) => (b.payout1m ?? 0) - (a.payout1m ?? 0));
  }, [marketType, otcMarkets, realMarkets]);

  const marketBySymbol = useMemo(() => {
    const map = new Map(otcMarkets.map((m) => [m.symbol, m]));
    for (const m of realMarkets) map.set(m.symbol, m);
    return map;
  }, [otcMarkets, realMarkets]);

  const focusedInfo = marketBySymbol.get(focusedSymbol);
  const displayLivePrice =
    livePrice ?? (candles.length > 0 ? candles[candles.length - 1].close : null);

  const confidencePct = activeSpotlightSignal
    ? Math.max(0, Math.min(100, Math.round(activeSpotlightSignal.accuracyScore)))
    : 0;
  const ringRadius = 24;
  const ringCircumference = 2 * Math.PI * ringRadius;
  const ringDashOffset = ringCircumference * (1 - confidencePct / 100);

  // Compute real-time status & remaining seconds for active signal / MTG card
  const activeCountdownInfo = useMemo(() => {
    if (!activeSpotlightSignal) return null;
    const nowSec = Math.floor(nowMs / 1000);
    if (nowSec < activeSpotlightSignal.entryTimeSec) {
      return {
        label: copy.preEntryLabel,
        seconds: Math.max(1, activeSpotlightSignal.entryTimeSec - nowSec),
        tone: 'text-[#22D3EE] border-cyan-500/40 bg-cyan-500/15',
      };
    }
    if (nowSec < activeSpotlightSignal.expiryTimeSec) {
      return {
        label: copy.signalActiveLabel,
        seconds: Math.max(1, activeSpotlightSignal.expiryTimeSec - nowSec),
        tone: 'text-[#16C784] border-emerald-500/40 bg-emerald-500/15',
      };
    }
    if (
      activeSpotlightSignal.mtgEnabled &&
      activeSpotlightSignal.mtgTimeSec &&
      nowSec < activeSpotlightSignal.mtgTimeSec + 60 &&
      activeSpotlightSignal.directOutcome !== 'WIN' &&
      activeSpotlightSignal.directOutcome !== 'DRAW'
    ) {
      return {
        label: copy.mtgActiveLabel,
        seconds: Math.max(1, activeSpotlightSignal.mtgTimeSec + 60 - nowSec),
        tone: 'text-[#F5B82E] border-amber-500/40 bg-amber-500/15',
      };
    }
    return {
      label: copy.checkingResultLabel,
      seconds: 0,
      tone: 'text-slate-200 border-slate-600 bg-slate-800/70',
    };
  }, [activeSpotlightSignal, nowMs, copy]);

  const knowledgeWinRate = useMemo(() => {
    if (aiKnowledge.totalVerified <= 0) return null;
    return Math.round((aiKnowledge.wins / aiKnowledge.totalVerified) * 100);
  }, [aiKnowledge]);

  const latestKnowledgeRule =
    aiKnowledge.learnedRules[0] ?? aiKnowledge.recentLossLessons[0]?.correctiveAction ?? null;

  return (
    <div className="space-y-4">
      {/* Signals Header */}
      <header className="sticky top-0 z-30 -mx-3 sm:-mx-6 px-3 sm:px-6 h-12 sm:h-14 flex items-center justify-between gap-3 bg-[#050912]/90 backdrop-blur-md border-b border-slate-800/70">
        <div className="flex items-center gap-2.5 min-w-0">
          <span className="w-8 h-8 rounded-xl bg-emerald-500/15 border border-emerald-500/35 flex items-center justify-center text-[#16C784] shrink-0">
            <Zap className="w-4.5 h-4.5 fill-current" />
          </span>
          <div className="min-w-0 leading-tight">
            <div className="font-display text-base sm:text-lg font-extrabold text-white truncate">
              {copy.signalEngine}
            </div>
            <div className="text-[11px] text-slate-400 truncate hidden sm:block">
              {copy.signalEngineSub}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <div
            data-testid="dhaka-live-clock"
            className="inline-flex items-center gap-1.5 rounded-full border border-slate-700/80 bg-[#0B1220] px-2.5 sm:px-3 py-1 font-mono text-[11px] sm:text-xs font-bold text-slate-100 tabular-nums"
            title="Dhaka, Bangladesh (UTC+6)"
          >
            <Clock className="w-3.5 h-3.5 text-[#22D3EE] shrink-0" />
            <span>{formatUtc6(Math.floor(nowMs / 1000)).slice(11, 19)}</span>
            <span className="text-[10px] text-[#22D3EE] hidden sm:inline">UTC+6</span>
          </div>

          <div className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/40 bg-emerald-950/35 px-2.5 sm:px-3 py-1 text-xs font-bold shrink-0">
            <span
              aria-hidden="true"
              className={`w-2 h-2 rounded-full ${
                status?.connected ? 'bg-[#16C784]' : 'bg-amber-400'
              }`}
            />
            <span className={status?.connected ? 'text-[#16C784]' : 'text-amber-300'}>
              {status?.connected ? copy.liveBadge : copy.offlineBadge}
            </span>
          </div>
        </div>
      </header>

      {/* Timeframe Row */}
      <div className="grid grid-cols-6 gap-1.5 sm:gap-2">
        {PYQUOTEX_SUPPORTED_PERIODS.map((p) => {
          const label = PYQUOTEX_PERIOD_TO_TF[p];
          const active = period === p;
          return (
            <button
              key={p}
              type="button"
              data-testid={`tf-btn-${label}`}
              onClick={() => onChangePeriod(p)}
              className={`min-h-[38px] rounded-full font-mono text-xs sm:text-sm font-bold transition cursor-pointer whitespace-nowrap ${
                active
                  ? 'bg-[#16C784] text-slate-950 shadow-md shadow-emerald-950/60'
                  : 'border border-slate-800 bg-[#0B1220] text-slate-300 hover:border-slate-600 hover:text-white'
              }`}
            >
              {label}
            </button>
          );
        })}
      </div>

      {/* Pair Selector + Live Price Header Strip + Real Candlestick Chart */}
      <div className="rounded-2xl border border-slate-800/90 bg-[#0B1220] p-3 sm:p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <select
            aria-label="Select chart pair"
            value={focusedSymbol}
            onChange={(e) => onSelectPairForChart(e.target.value, false)}
            className="min-h-[38px] rounded-xl border border-slate-700/80 bg-[#050912] px-3 py-1.5 text-xs sm:text-sm font-bold text-white focus:border-[#16C784] focus:outline-none cursor-pointer"
          >
            {!focusedSymbol && <option value="">Select market...</option>}
            {focusedSymbol && !marketList.some((m) => m.symbol === focusedSymbol) && (
              <option value={focusedSymbol}>{focusedInfo?.name ?? focusedSymbol}</option>
            )}
            {marketList.map((m) => (
              <option key={m.symbol} value={m.symbol}>
                {m.name} ({m.payout1m ?? '—'}%)
              </option>
            ))}
          </select>

          <div className="flex items-center gap-1.5 text-xs sm:text-sm font-mono tabular-nums">
            <span
              aria-hidden="true"
              className={`w-2 h-2 rounded-full ${
                status?.connected ? 'bg-[#16C784]' : 'bg-slate-500'
              }`}
            />
            <span className="text-slate-400">{copy.livePriceLabel}</span>
            <strong
              className={
                priceTickDir === 'UP'
                  ? 'text-[#16C784]'
                  : priceTickDir === 'DOWN'
                  ? 'text-[#EA3943]'
                  : 'text-white'
              }
            >
              {focusedSymbol ? formatSymbolPrice(displayLivePrice, focusedSymbol) : '—'}
            </strong>
          </div>
        </div>

        <ProfessionalOtcChart
          symbol={focusedSymbol}
          marketName={focusedInfo?.name ?? focusedSymbol}
          period={period}
          onChangePeriod={onChangePeriod}
          candles={candles}
          livePrice={livePrice}
          priceTickDir={priceTickDir}
          structure={chartStructure}
          signals={signals}
          loading={chartLoading}
          error={chartError}
          payout={focusedInfo?.payout1m ?? null}
          isVisible={isVisible}
          compactMode
          onReload={onReloadChart}
        />

        {(() => {
          const mtfList =
            ctx.focusedMtfStatus && ctx.focusedMtfStatus.length > 0
              ? ctx.focusedMtfStatus
              : focusedSymbol
              ? scanResults[focusedSymbol]?.mtfStatus
              : undefined;
          if (!mtfList || mtfList.length === 0) {
            if (!focusedSymbol || !chartLoading) return null;
            return (
              <div
                data-testid="mtf-status-strip"
                className="mt-2.5 flex items-center gap-2 border-t border-slate-800/70 pt-2.5 text-[11px] font-mono text-slate-400"
              >
                <span className="font-sans font-semibold tracking-wide text-slate-400">MTF</span>
                <span className="text-slate-500">
                  {ctx.language === 'bn' ? 'টাইমফ্রেম লোড হচ্ছে…' : 'Loading timeframes…'}
                </span>
              </div>
            );
          }
          return (
            <div
              data-testid="mtf-status-strip"
              className="mt-2.5 flex flex-wrap items-center gap-2 border-t border-slate-800/70 pt-2.5 text-[11px] font-mono tabular-nums"
            >
              <span className="text-slate-400 font-sans font-semibold tracking-wide mr-1">
                MTF
              </span>
              {mtfList.map((tf) => {
                const trendColor =
                  tf.trend === 'BULLISH'
                    ? 'text-[#16C784]'
                    : tf.trend === 'BEARISH'
                    ? 'text-[#EA3943]'
                    : 'text-slate-400';
                const trendShort =
                  tf.trend === 'BULLISH' ? 'UP' : tf.trend === 'BEARISH' ? 'DN' : 'RNG';
                const srcTag =
                  tf.source === 'PYQUOTEX_LIVE'
                    ? 'LIVE'
                    : tf.source === 'RESAMPLED_1M'
                    ? '1m→'
                    : '…';
                return (
                  <div
                    key={tf.key}
                    className="flex items-center gap-1.5 rounded-lg border border-slate-800 bg-[#050C17]/80 px-2 py-1"
                  >
                    <span className="text-slate-200 font-semibold">{tf.label}</span>
                    <span className={trendColor}>{tf.sufficientForTrend ? trendShort : 'WAIT'}</span>
                    <span className="text-slate-500">
                      {tf.candleCount}
                      <span className="ml-1 text-[10px] text-slate-600">{srcTag}</span>
                    </span>
                  </div>
                );
              })}
            </div>
          );
        })()}
      </div>

      {/* SUPER SIGNAL Card (Live Active Signal & MTG Step 1 countdown) */}
      {activeSpotlightSignal ? (
        <section
          data-testid="super-signal-card"
          className={`relative rounded-2xl border p-4 sm:p-5 shadow-lg ${
            activeSpotlightSignal.direction === 'CALL'
              ? 'border-emerald-500/60 bg-gradient-to-r from-emerald-950/50 via-[#091820] to-[#08121D]'
              : 'border-rose-500/60 bg-gradient-to-r from-rose-950/50 via-[#180D18] to-[#08121D]'
          }`}
        >
          <button
            type="button"
            aria-label="Dismiss signal"
            onClick={() => onDismissSpotlight(activeSpotlightSignal.id)}
            className="absolute top-3 right-3 rounded-lg p-1.5 text-slate-400 hover:text-white hover:bg-slate-800/60 transition cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>

          <div className="grid grid-cols-1 sm:grid-cols-[1fr_auto_auto] items-center gap-4">
            {/* Left: Arrow Icon + SUPER SIGNAL BUY/SELL + Live Countdown */}
            <div className="flex items-center gap-3.5 min-w-0">
              <div
                className={`w-14 h-14 rounded-full flex items-center justify-center shrink-0 border-2 shadow-lg ${
                  activeSpotlightSignal.direction === 'CALL'
                    ? 'border-[#16C784] bg-emerald-500/20 text-[#16C784] shadow-emerald-900/50'
                    : 'border-[#EA3943] bg-rose-500/20 text-[#EA3943] shadow-rose-900/50'
                }`}
              >
                {activeSpotlightSignal.direction === 'CALL' ? (
                  <ArrowUp className="w-7 h-7 stroke-[2.8]" />
                ) : (
                  <ArrowDown className="w-7 h-7 stroke-[2.8]" />
                )}
              </div>

              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[11px] font-bold tracking-wider uppercase text-slate-300">
                    {copy.superSignal} · {activeSpotlightSignal.marketName}
                  </span>
                  {activeCountdownInfo && (
                    <span
                      data-testid="active-signal-countdown"
                      className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-mono text-[10px] font-extrabold tabular-nums ${activeCountdownInfo.tone}`}
                    >
                      <span>{activeCountdownInfo.label}</span>
                      {activeCountdownInfo.seconds > 0 && (
                        <span>· {activeCountdownInfo.seconds}s</span>
                      )}
                    </span>
                  )}
                </div>
                <div
                  className={`font-display text-2xl sm:text-3xl font-extrabold tracking-tight ${
                    activeSpotlightSignal.direction === 'CALL' ? 'text-[#16C784]' : 'text-[#EA3943]'
                  }`}
                >
                  {activeSpotlightSignal.direction === 'CALL' ? copy.buyLabel : copy.sellLabel}
                </div>
                <div className="text-[11px] font-mono text-slate-300 tabular-nums truncate">
                  Entry {formatUtc6(activeSpotlightSignal.entryTimeSec).slice(11, 16)} UTC+6 ·{' '}
                  {formatSymbolPrice(activeSpotlightSignal.entryPrice, activeSpotlightSignal.symbol)}
                  {activeSpotlightSignal.candlePattern ? ` · ${activeSpotlightSignal.candlePattern}` : ''}
                </div>
              </div>
            </div>

            {/* Middle: Circular SVG Confidence Ring */}
            <div className="flex items-center sm:flex-col justify-between sm:justify-center gap-1.5 border-t sm:border-t-0 sm:border-l border-slate-800/80 pt-3 sm:pt-0 sm:pl-5">
              <span className="text-[11px] text-slate-400">{copy.confidenceLabel}</span>
              <div className="relative w-14 h-14 flex items-center justify-center">
                <svg className="w-14 h-14 -rotate-90" viewBox="0 0 60 60" aria-hidden="true">
                  <circle
                    cx="30"
                    cy="30"
                    r={ringRadius}
                    fill="none"
                    stroke="rgba(148,163,184,0.2)"
                    strokeWidth="4.5"
                  />
                  <circle
                    cx="30"
                    cy="30"
                    r={ringRadius}
                    fill="none"
                    stroke={activeSpotlightSignal.direction === 'CALL' ? '#16C784' : '#EA3943'}
                    strokeWidth="4.5"
                    strokeLinecap="round"
                    strokeDasharray={ringCircumference}
                    strokeDashoffset={ringDashOffset}
                  />
                </svg>
                <span className="absolute font-mono text-xs font-extrabold text-white tabular-nums">
                  {confidencePct}%
                </span>
              </div>
            </div>

            {/* Right: Expiry Time */}
            <div className="flex items-center sm:flex-col justify-between sm:justify-center gap-1 border-t sm:border-t-0 sm:border-l border-slate-800/80 pt-3 sm:pt-0 sm:pl-5 sm:pr-4">
              <span className="text-[11px] text-slate-400">{copy.expiryTimeLabel}</span>
              <div className="inline-flex items-center gap-1.5 font-mono text-sm font-bold text-white">
                <Clock className="w-4 h-4 text-[#22D3EE]" />
                <span>{copy.oneMinLabel}</span>
              </div>
              <button
                type="button"
                onClick={() => onSelectPairForChart(activeSpotlightSignal.symbol, false)}
                className="text-[11px] font-semibold text-[#22D3EE] hover:underline cursor-pointer"
              >
                Chart →
              </button>
            </div>
          </div>

          <div className="mt-3.5 pt-3 border-t border-slate-800/70 space-y-3">
            {/* Compact Market Metrics Matrix (Zero Pill Clutter) */}
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-x-4 gap-y-2 text-[11px] font-mono tabular-nums">
              <div>
                <div className="text-[10px] text-slate-400">Market Trend</div>
                <div className="font-semibold text-slate-100 truncate">
                  {activeSpotlightSignal.trendContext ?? activeSpotlightSignal.trendLabel}
                </div>
              </div>
              <div>
                <div className="text-[10px] text-slate-400">Structure</div>
                <div className="font-semibold text-slate-100 truncate">
                  {activeSpotlightSignal.trendContext === 'RANGING'
                    ? 'Range / Consolidation'
                    : activeSpotlightSignal.direction === 'CALL'
                    ? 'HH + HL'
                    : 'LH + LL'}
                </div>
              </div>
              <div>
                <div className="text-[10px] text-slate-400">Market Quality</div>
                <div
                  className={`font-semibold truncate ${
                    (activeSpotlightSignal.marketQuality ?? 'CLEAN') === 'NOISY'
                      ? 'text-[#EA3943]'
                      : (activeSpotlightSignal.marketQuality ?? 'CLEAN') === 'ACCEPTABLE'
                      ? 'text-amber-300'
                      : 'text-[#16C784]'
                  }`}
                >
                  {activeSpotlightSignal.marketQuality ?? 'CLEAN'}
                </div>
              </div>
              <div>
                <div className="text-[10px] text-slate-400">Volatility</div>
                <div className="font-semibold text-slate-100 truncate">
                  {activeSpotlightSignal.volatilityRegime ?? 'NORMAL'}
                </div>
              </div>
              <div>
                <div className="text-[10px] text-slate-400">Momentum</div>
                <div className="font-semibold text-slate-100 truncate">
                  {activeSpotlightSignal.momentumLabel ??
                    (activeSpotlightSignal.direction === 'CALL' ? 'BULLISH' : 'BEARISH')}
                </div>
              </div>
              <div>
                <div className="text-[10px] text-slate-400">Strategy · Payout</div>
                <div className="font-semibold text-slate-100 truncate">
                  {(activeSpotlightSignal.setupType ?? 'AUTO AI').replace(/_/g, ' ')} · {activeSpotlightSignal.payout}%
                </div>
              </div>
            </div>

            {/* Multi-Timeframe Analysis Snapshot */}
            {(() => {
              const liveScanMtf = scanResults[activeSpotlightSignal.symbol]?.mtfStatus;
              const fallbackMap = activeSpotlightSignal.mtfTrends;
              const items: Array<{ label: string; trend: 'BULLISH' | 'BEARISH' | 'RANGING' }> =
                liveScanMtf && liveScanMtf.length > 0
                  ? liveScanMtf
                      .filter((tf) => tf.sufficientForTrend)
                      .map((tf) => ({ label: tf.label.toUpperCase(), trend: tf.trend }))
                  : fallbackMap
                  ? (['1m', '5m', '15m', '30m', '1h', '4h'] as const)
                      .filter((k) => Boolean(fallbackMap[k]))
                      .map((k) => ({ label: k.toUpperCase(), trend: fallbackMap[k]! }))
                  : [];
              if (items.length === 0) return null;
              return (
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] font-mono tabular-nums border-t border-slate-800/60 pt-2.5">
                  <span className="text-[10px] font-sans font-bold tracking-wider uppercase text-slate-400">
                    Multi-Timeframe
                  </span>
                  {items.map((item) => (
                    <span key={item.label} className="inline-flex items-center gap-1">
                      <span className="text-slate-400">{item.label}:</span>
                      <span
                        className={
                          item.trend === 'BULLISH'
                            ? 'font-bold text-[#16C784]'
                            : item.trend === 'BEARISH'
                            ? 'font-bold text-[#EA3943]'
                            : 'text-slate-300'
                        }
                      >
                        {item.trend === 'BULLISH' ? 'Bullish' : item.trend === 'BEARISH' ? 'Bearish' : 'Ranging'}
                      </span>
                    </span>
                  ))}
                </div>
              );
            })()}

            {/* Confirmations + Bengali AI Analysis */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-3 border-t border-slate-800/60 pt-2.5 text-[11px]">
              {activeSpotlightSignal.confirmations.length > 0 && (
                <div className="space-y-1">
                  <div className="text-[10px] font-bold tracking-wider uppercase text-slate-400">
                    Confirmations
                  </div>
                  <ul className="space-y-0.5 text-slate-200">
                    {activeSpotlightSignal.confirmations.slice(0, 6).map((c, idx) => (
                      <li key={idx} className="flex items-start gap-1.5 leading-snug">
                        <CheckCircle2 className="w-3.5 h-3.5 text-[#16C784] shrink-0 mt-0.5" />
                        <span>{c}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {activeSpotlightSignal.analysisSummaryBn && (
                <div className="space-y-1">
                  <div className="text-[10px] font-bold tracking-wider uppercase text-slate-400">
                    AI Analysis
                  </div>
                  <p className="text-slate-100 leading-relaxed text-[12px]">
                    {activeSpotlightSignal.analysisSummaryBn}
                  </p>
                </div>
              )}
            </div>
          </div>

          <div
            data-testid="active-signal-paused-note"
            className="mt-3 pt-2.5 border-t border-slate-800/70 flex items-center gap-2 text-[11px] font-medium text-amber-300"
          >
            <PauseCircle className="w-3.5 h-3.5 shrink-0" />
            <span>{copy.analysisPausedHint}</span>
          </div>
        </section>
      ) : activePendingSignal ? (
        <div
          data-testid="paused-signal-strip"
          className="rounded-xl border border-amber-500/40 bg-amber-950/25 px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs text-amber-200"
        >
          <span className="inline-flex items-center gap-2 font-semibold truncate">
            <PauseCircle className="w-4 h-4 text-[#F5B82E] shrink-0" />
            <span className="truncate">
              {activePendingSignal.marketName} ({activePendingSignal.direction}) · {copy.analysisPausedHint}
            </span>
          </span>
          {activeCountdownInfo && (
            <span className="font-mono text-[11px] font-bold shrink-0">
              {activeCountdownInfo.label}
              {activeCountdownInfo.seconds > 0 ? ` · ${activeCountdownInfo.seconds}s` : ''}
            </span>
          )}
        </div>
      ) : recentSettledSignal ? (
        <section
          data-testid="settled-result-card"
          className={`relative rounded-2xl border p-4 shadow-lg ${
            recentSettledSignal.finalOutcome === 'DIRECT_WIN' ||
            recentSettledSignal.finalOutcome === 'MTG_WIN'
              ? 'border-emerald-500/60 bg-gradient-to-r from-emerald-950/45 via-[#091820] to-[#08121D]'
              : recentSettledSignal.finalOutcome === 'LOSS'
              ? 'border-rose-500/60 bg-gradient-to-r from-rose-950/45 via-[#180D18] to-[#08121D]'
              : 'border-slate-700 bg-[#0B1220]'
          }`}
        >
          <button
            type="button"
            aria-label="Dismiss result"
            onClick={onDismissRecentResult}
            className="absolute top-3 right-3 rounded-lg p-1.5 text-slate-400 hover:text-white hover:bg-slate-800/60 transition cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>

          <div className="flex flex-wrap items-center justify-between gap-3 pr-7">
            <div className="flex items-center gap-3 min-w-0">
              {recentSettledSignal.finalOutcome === 'DIRECT_WIN' ||
              recentSettledSignal.finalOutcome === 'MTG_WIN' ? (
                <CheckCircle2 className="w-8 h-8 text-[#16C784] shrink-0" />
              ) : recentSettledSignal.finalOutcome === 'LOSS' ? (
                <XCircle className="w-8 h-8 text-[#EA3943] shrink-0" />
              ) : (
                <Clock className="w-8 h-8 text-slate-300 shrink-0" />
              )}
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="text-xs font-bold text-slate-200 truncate">
                    {recentSettledSignal.marketName} ·{' '}
                    {recentSettledSignal.direction === 'CALL' ? copy.buyLabel : copy.sellLabel}
                  </span>
                  <span
                    className={`rounded-full px-2 py-0.5 text-[10px] font-extrabold uppercase ${
                      recentSettledSignal.finalOutcome === 'DIRECT_WIN' ||
                      recentSettledSignal.finalOutcome === 'MTG_WIN'
                        ? 'bg-emerald-500/20 text-[#16C784]'
                        : recentSettledSignal.finalOutcome === 'LOSS'
                        ? 'bg-rose-500/20 text-[#EA3943]'
                        : 'bg-slate-700 text-slate-200'
                    }`}
                  >
                    {recentSettledSignal.finalOutcome === 'DIRECT_WIN'
                      ? copy.winText
                      : recentSettledSignal.finalOutcome === 'MTG_WIN'
                      ? copy.mtgWinText
                      : recentSettledSignal.finalOutcome === 'LOSS'
                      ? copy.lossText
                      : copy.drawText}
                  </span>
                </div>
                <div className="text-[11px] font-mono text-slate-300 mt-0.5">
                  {copy.resultArrivedResuming}
                </div>
              </div>
            </div>

            <div className="font-mono text-sm font-extrabold tabular-nums text-right">
              <div
                className={
                  recentSettledSignal.netPnl > 0
                    ? 'text-[#16C784]'
                    : recentSettledSignal.netPnl < 0
                    ? 'text-[#EA3943]'
                    : 'text-slate-300'
                }
              >
                {recentSettledSignal.netPnl >= 0 ? '+' : '-'}$
                {Math.abs(recentSettledSignal.netPnl).toFixed(2)}
              </div>
            </div>
          </div>

          {recentSettledSignal.finalOutcome === 'LOSS' && recentSettledSignal.lossBreakdown && (
            <div
              data-testid="settled-loss-breakdown"
              className="mt-3 pt-2.5 border-t border-rose-500/25 space-y-1 text-[11px]"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-bold text-rose-300">{copy.whyLostLabel}:</span>
                <span className="font-mono text-[10px] font-semibold text-cyan-300">
                  AI Labs · Post-Trade Diagnostic
                </span>
              </div>
              <div className="text-slate-200 leading-snug">{recentSettledSignal.lossBreakdown.whyLost}</div>
              <div className="text-cyan-200/90 leading-snug">
                <span className="font-semibold text-cyan-300">{copy.whatWouldPreventLabel}: </span>
                {recentSettledSignal.lossBreakdown.whatWouldPrevent}
              </div>
              <div className="text-emerald-300/90 leading-snug">
                <span className="font-semibold text-emerald-300">{copy.whatToFixLabel}: </span>
                {recentSettledSignal.lossBreakdown.whatToFix}
              </div>
            </div>
          )}
        </section>
      ) : aiRunning && isAnalysisPaused && resultResumeAtMs && resultResumeAtMs > nowMs ? (
        <div
          data-testid="post-signal-pause-banner"
          className="rounded-xl border border-amber-500/40 bg-amber-950/25 px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs text-amber-200"
        >
          <span className="inline-flex items-center gap-2 font-semibold truncate">
            <PauseCircle className="w-4 h-4 text-[#F5B82E] shrink-0" />
            <span className="truncate">{copy.analysisPausedHint}</span>
          </span>
          <span className="font-mono text-xs font-extrabold text-[#F5B82E] tabular-nums shrink-0">
            {formatCountdown(resultResumeAtMs - nowMs)}
          </span>
        </div>
      ) : null}

      {/* Auto AI Signal Engine + 1-Step MTG Controls */}
      <section className="rounded-2xl border border-slate-800/90 bg-[#0B1220] p-4 space-y-3.5">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          {/* Auto AI Engine (Active System) */}
          <div
            data-testid="mode-auto-ai-card"
            className="rounded-xl border border-indigo-400/80 bg-indigo-500/15 px-3.5 py-2.5 text-left text-white"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-extrabold">{copy.modeAutoAi}</span>
              <span className="inline-flex items-center gap-1.5 font-mono text-[10px] font-bold text-indigo-300">
                <span className="w-2 h-2 rounded-full bg-indigo-400" />
                ACTIVE
              </span>
            </div>
            <div className="text-[11px] text-slate-300 mt-0.5 leading-snug">{copy.modeAutoAiDesc}</div>
          </div>

          {/* 1-Step MTG Toggle */}
          <button
            type="button"
            data-testid="mtg-toggle-btn"
            onClick={onToggleMtg}
            className={`rounded-xl border px-3.5 py-2.5 text-left transition cursor-pointer ${
              mtgEnabled
                ? 'border-[#F5B82E]/70 bg-amber-500/10 text-white'
                : 'border-slate-800 bg-[#050912] text-slate-400 hover:border-slate-600'
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-extrabold">{copy.mtgLabel}</span>
              <span
                className={`font-mono text-[11px] font-bold ${
                  mtgEnabled ? 'text-[#F5B82E]' : 'text-slate-500'
                }`}
              >
                {mtgEnabled ? 'ON' : 'OFF'}
              </span>
            </div>
            <div className="text-[11px] text-slate-400 mt-0.5 leading-snug">
              {mtgEnabled ? 'Next candle recovery active' : 'Direct 1-candle entry only'}
            </div>
          </button>
        </div>

        {/* Status Progress Bar */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2 text-xs font-mono h-5">
            <span className="text-slate-300 flex items-center gap-2 min-w-0 truncate">
              {aiRunning && isAnalysisPaused ? (
                <PauseCircle className="w-4 h-4 text-[#F5B82E] shrink-0" />
              ) : aiRunning ? (
                <ColorSpinner size="sm" />
              ) : null}
              <span className="truncate">{scanNote}</span>
            </span>
            <span className="text-[#F5B82E] font-bold tabular-nums whitespace-nowrap shrink-0">
              {aiRunning
                ? isAnalysisPaused
                  ? `${copy.analysisPausedBadge} · ${
                      resultResumeAtMs && resultResumeAtMs > nowMs
                        ? formatCountdown(resultResumeAtMs - nowMs)
                        : '00:00'
                    }`
                  : `Auto AI · ${formatElapsedTimer(clockWindow?.elapsedMs ?? 0)} · ${blockSignalCount} sent`
                : 'Auto AI · 00:00'}
            </span>
          </div>
          <div className="h-1.5 w-full rounded-full bg-slate-800 overflow-hidden">
            <div
              className={`h-full transition-all duration-300 ${
                isAnalysisPaused
                  ? 'bg-amber-400/70'
                  : 'bg-gradient-to-r from-[#22D3EE] via-[#16C784] to-[#F5B82E]'
              }`}
              style={{ width: `${aiRunning ? progressPct : 0}%` }}
            />
          </div>
        </div>

        {/* Self-Learning AI Knowledge Expandable Summary & Full Panel */}
        <div className="space-y-2">
          <button
            type="button"
            data-testid="ai-knowledge-summary"
            onClick={() => setKnowledgeExpanded((v) => !v)}
            className="w-full flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-800/80 hover:border-indigo-500/40 bg-[#050912] px-3 py-2 text-[11px] transition cursor-pointer text-left"
          >
            <span className="inline-flex items-center gap-1.5 font-semibold text-indigo-300">
              <Brain className="w-3.5 h-3.5 shrink-0" />
              <span>{copy.aiKnowledgeTitle}</span>
            </span>
            <span className="inline-flex items-center gap-1.5 font-mono text-slate-300 min-w-0 max-w-full">
              <span className="truncate">
                {knowledgeWinRate !== null
                  ? `${aiKnowledge.totalVerified} tracked (${knowledgeWinRate}% win · ${aiKnowledge.directWinRate}% direct)${latestKnowledgeRule ? ` · ${latestKnowledgeRule}` : ''}`
                  : 'Protected memory · tap for details & backup'}
              </span>
              <ChevronDown
                className={`w-3.5 h-3.5 text-indigo-300 shrink-0 transition-transform ${
                  knowledgeExpanded ? 'rotate-180' : ''
                }`}
              />
            </span>
          </button>

          {knowledgeExpanded && (
            <AiKnowledgePanel
              knowledge={aiKnowledge}
              syncStatus={aiKnowledgeSync}
              nowMs={nowMs}
              onSyncNow={onSyncAiKnowledge}
              onImportBackup={onImportAiKnowledge}
            />
          )}
        </div>

        {/* 27-Point Institutional Signal Evaluation Audit (Strict JSON) */}
        <SignalEvaluationCard
          symbol={focusedSymbol}
          payout={
            (marketType === 'OTC' ? otcMarkets : realMarkets).find((m) => m.symbol === focusedSymbol)?.payout1m ??
            null
          }
          periodSec={period}
        />

        {/* Expandable Evidence-Based "Why AI Selected This Signal" */}
        <WhyAiSelectedCard
          symbol={activeSpotlightSignal?.symbol ?? focusedSymbol}
          marketName={activeSpotlightSignal?.marketName ?? focusedInfo?.name ?? focusedSymbol}
          direction={activeSpotlightSignal?.direction ?? 'WAIT'}
          confidence={activeSpotlightSignal?.accuracyScore ?? 0}
          payout={
            activeSpotlightSignal?.payout ??
            (marketType === 'OTC' ? otcMarkets : realMarkets).find((m) => m.symbol === focusedSymbol)?.payout1m ??
            null
          }
          periodSec={period}
          strategyName={activeSpotlightSignal?.setupType ?? 'AUTO_AI'}
          confirmations={activeSpotlightSignal?.confirmations ?? []}
          signalId={activeSpotlightSignal?.id ?? null}
          language={ctx.language}
        />

        {/* Primary CTA Row */}
        <div className="flex items-center gap-2.5">
          <button
            type="button"
            data-testid="ai-auto-signal-btn"
            onClick={onToggleAiAuto}
            className={`flex-1 min-h-[48px] inline-flex items-center justify-center gap-2 rounded-full px-6 py-3 font-display text-sm sm:text-base font-extrabold tracking-wide transition cursor-pointer shadow-lg ${
              aiRunning
                ? 'bg-gradient-to-r from-[#EA3943] to-rose-600 text-white hover:brightness-110 shadow-rose-950/50'
                : 'bg-gradient-to-r from-[#16C784] to-[#22D3EE] text-slate-950 hover:brightness-110 shadow-emerald-950/50'
            }`}
          >
            {aiRunning ? <Square className="w-4 h-4 fill-current" /> : <Zap className="w-4 h-4 fill-current" />}
            <span>{aiRunning ? copy.stopAiSignal : copy.startAiSignal}</span>
          </button>

          <button
            type="button"
            aria-label="Refresh Market Analysis"
            onClick={onRefreshSnapshots}
            className="w-12 h-12 rounded-full border border-slate-700 bg-[#050912] hover:border-[#16C784] text-slate-200 flex items-center justify-center shrink-0 transition cursor-pointer"
          >
            <RefreshCw className="w-4.5 h-4.5" />
          </button>
        </div>

        {/* Calm Simultaneous Spinners Across All Selected / Funnel Surviving Markets */}
        {selectedSymbols.length > 0 && (
          <div className="pt-2 border-t border-slate-800/80 space-y-2">
            <div className="text-[11px] font-mono text-slate-400">
              {copy.selectedMarketsScanning} ({selectedSymbols.length})
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-2">
              {selectedSymbols.map((sym) => {
                const mName = marketBySymbol.get(sym)?.name ?? sym;
                return (
                  <button
                    key={sym}
                    type="button"
                    onClick={() => onSelectPairForChart(sym, false)}
                    className={`h-9 px-3 rounded-xl border flex items-center gap-2 text-left transition cursor-pointer min-w-0 ${
                      focusedSymbol === sym
                        ? 'border-[#16C784]/60 bg-emerald-500/10'
                        : aiRunning
                        ? 'border-[#22D3EE]/45 bg-cyan-500/10'
                        : 'border-slate-800 bg-[#050912] hover:border-slate-600'
                    }`}
                  >
                    <span className="shrink-0 flex items-center justify-center w-4 h-4">
                      {aiRunning && !isAnalysisPaused ? (
                        <ColorSpinner size="sm" />
                      ) : (
                        <span
                          className={`w-2 h-2 rounded-full ${
                            activePendingSignal?.symbol === sym
                              ? 'bg-[#F5B82E]'
                              : isAnalysisPaused
                              ? 'bg-slate-500'
                              : 'bg-slate-600'
                          }`}
                        />
                      )}
                    </span>
                    <span className="text-xs font-semibold text-slate-200 truncate flex-1">
                      {mName}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </section>

      {/* Multi-Market Selector strictly inside Signals page */}
      <MarketSelectorSection
        ctx={ctx}
        id="signals-markets-section"
        jumpToSignalsOnFocus={false}
        compactHeight
      />
    </div>
  );
}
