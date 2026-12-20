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
    signalMode,
    onChangeSignalMode,
    mtgEnabled,
    onToggleMtg,
    scanNote,
    funnelStatus,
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
              <span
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
              </span>
            </div>
          </div>
        </section>
      ) : null}

      {/* 3-Mode Signal Engine Controls (10m Funnel | Every 1m | Auto AI | 1-Step MTG) */}
      <section className="rounded-2xl border border-slate-800/90 bg-[#0B1220] p-4 space-y-3.5">
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5">
          {/* Option 1: 10m Funnel */}
          <button
            type="button"
            data-testid="mode-10m-btn"
            onClick={() => onChangeSignalMode('10m_funnel')}
            className={`rounded-xl border px-3.5 py-2.5 text-left transition cursor-pointer ${
              signalMode === '10m_funnel'
                ? 'border-[#22D3EE] bg-cyan-500/15 text-white'
                : 'border-slate-800 bg-[#050912] text-slate-400 hover:border-slate-600'
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-extrabold">{copy.mode10mFunnel}</span>
              <span
                className={`w-2.5 h-2.5 rounded-full shrink-0 ${
                  signalMode === '10m_funnel' ? 'bg-[#22D3EE]' : 'bg-slate-700'
                }`}
              />
            </div>
            <div className="text-[11px] text-slate-400 mt-0.5 leading-snug">{copy.mode10mFunnelDesc}</div>
          </button>

          {/* Option 2: Every 1 Min */}
          <button
            type="button"
            data-testid="mode-1m-btn"
            onClick={() => onChangeSignalMode('1m')}
            className={`rounded-xl border px-3.5 py-2.5 text-left transition cursor-pointer ${
              signalMode === '1m'
                ? 'border-[#16C784] bg-emerald-500/15 text-white'
                : 'border-slate-800 bg-[#050912] text-slate-400 hover:border-slate-600'
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-extrabold">{copy.modeEvery1m}</span>
              <span
                className={`w-2.5 h-2.5 rounded-full shrink-0 ${
                  signalMode === '1m' ? 'bg-[#16C784]' : 'bg-slate-700'
                }`}
              />
            </div>
            <div className="text-[11px] text-slate-400 mt-0.5 leading-snug">{copy.modeEvery1mDesc}</div>
          </button>

          {/* Option 3: Auto AI */}
          <button
            type="button"
            data-testid="mode-auto-ai-btn"
            onClick={() => onChangeSignalMode('auto_ai')}
            className={`rounded-xl border px-3.5 py-2.5 text-left transition cursor-pointer ${
              signalMode === 'auto_ai'
                ? 'border-indigo-400 bg-indigo-500/15 text-white'
                : 'border-slate-800 bg-[#050912] text-slate-400 hover:border-slate-600'
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-extrabold">{copy.modeAutoAi}</span>
              <span
                className={`w-2.5 h-2.5 rounded-full shrink-0 ${
                  signalMode === 'auto_ai' ? 'bg-indigo-400' : 'bg-slate-700'
                }`}
              />
            </div>
            <div className="text-[11px] text-slate-400 mt-0.5 leading-snug">{copy.modeAutoAiDesc}</div>
          </button>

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

        {/* 10m Funnel Live Elimination Tracker */}
        {signalMode === '10m_funnel' && aiRunning && funnelStatus && (
          <div
            data-testid="ten-min-funnel-banner"
            className="rounded-xl border border-cyan-500/35 bg-[#07101D] px-3.5 py-2.5 space-y-2 text-xs"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-bold text-[#22D3EE]">
                {funnelStatus.phase === 'PHASE_1_SCAN_ALL'
                  ? 'Phase 1 (0–3m): Monitoring All Markets'
                  : funnelStatus.phase === 'PHASE_2_ELIMINATE'
                  ? 'Phase 2 (3–7m): Pruning Volatile & Weak Pairs'
                  : 'Phase 3 (7–10m): #1 Best Market Sniper'}
              </span>
              <span className="font-mono text-[11px] text-slate-300 tabular-nums">
                Active {funnelStatus.survivingSymbols.length} · Eliminated {funnelStatus.eliminated.length}
              </span>
            </div>
            {funnelStatus.championSymbol && (
              <div className="text-[11px] text-emerald-300 font-mono truncate">
                Top Pair: {marketBySymbol.get(funnelStatus.championSymbol)?.name ?? funnelStatus.championSymbol}
              </div>
            )}
          </div>
        )}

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
                  ? `${copy.analysisPausedBadge} · 00:00`
                  : signalMode === '1m'
                  ? `1m · ${formatElapsedTimer(clockWindow?.elapsedMs ?? 0)} · ${blockSignalCount} sent`
                  : signalMode === 'auto_ai'
                  ? `Auto AI · ${formatElapsedTimer(clockWindow?.elapsedMs ?? 0)} · ${blockSignalCount} sent`
                  : `${formatElapsedTimer(clockWindow?.elapsedMs ?? 0)} / ${formatCountdown(remainingMs)} · ${blockLabel}`
                : signalMode === '1m'
                ? '1m · 00:00'
                : signalMode === 'auto_ai'
                ? 'Auto AI · 00:00'
                : '00:00 / 10:00'}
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
              onSyncNow={onSyncAiKnowledge}
              onImportBackup={onImportAiKnowledge}
            />
          )}
        </div>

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
                const isEliminated =
                  aiRunning &&
                  signalMode === '10m_funnel' &&
                  Boolean(funnelStatus?.eliminated.some((e) => e.symbol === sym));
                const isChampion =
                  aiRunning &&
                  signalMode === '10m_funnel' &&
                  funnelStatus?.championSymbol === sym;
                return (
                  <button
                    key={sym}
                    type="button"
                    onClick={() => onSelectPairForChart(sym, false)}
                    className={`h-9 px-3 rounded-xl border flex items-center gap-2 text-left transition cursor-pointer min-w-0 ${
                      isEliminated
                        ? 'border-slate-900 bg-[#04070E] opacity-45'
                        : isChampion
                        ? 'border-[#F5B82E] bg-amber-500/15'
                        : focusedSymbol === sym
                        ? 'border-[#16C784]/60 bg-emerald-500/10'
                        : aiRunning
                        ? 'border-[#22D3EE]/45 bg-cyan-500/10'
                        : 'border-slate-800 bg-[#050912] hover:border-slate-600'
                    }`}
                  >
                    <span className="shrink-0 flex items-center justify-center w-4 h-4">
                      {aiRunning && !isAnalysisPaused && !isEliminated ? (
                        <ColorSpinner size="sm" />
                      ) : (
                        <span
                          className={`w-2 h-2 rounded-full ${
                            activePendingSignal?.symbol === sym
                              ? 'bg-[#F5B82E]'
                              : isEliminated
                              ? 'bg-slate-700'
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
