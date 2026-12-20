import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  ArrowDownRight,
  ArrowUpRight,
  Brain,
  CheckCircle2,
  Clock,
  Pause,
  Play,
  Power,
  RefreshCw,
  SlidersHorizontal,
  Target,
  Trash2,
  Trophy,
} from 'lucide-react';
import type { PyQuotexMarketItem, PyQuotexMarketType } from '../engine/pyquotex';
import type { RankedPyQuotexAnalysis } from '../engine/pyquotexSniperLogic';
import type {
  AiKnowledgeSummary,
  PerformanceSummary,
  SignalPhase,
  SignalRecord,
  SniperEngineStatus,
} from '../engine/types';
import { formatDhakaTime } from '../engine/timingAndSettlement';

interface PyQuotexSniperSnapshot {
  ok: boolean;
  serverTimeUtcMs: number;
  dhakaTimeFormatted: string;
  sniperStatus: SniperEngineStatus;
  phase: SignalPhase;
  phaseMessage: string;
  targetCandleTimeSec: number;
  publishSecondSec: number;
  secondInMinute: number;
  secondsToEntry: number;
  secondsToPublish: number;
  isLockWindow: boolean;
  isPublishWindow: boolean;
  config: {
    scanMarketType: PyQuotexMarketType;
    selectedSymbols: string[];
    minConfidenceScore: number;
    minPayoutPct: number;
    mtgEnabled: boolean;
    marketScanEnabled?: boolean;
  };
  lockedCandidateSymbol: string | null;
  activeSignal: SignalRecord | null;
  analyses: RankedPyQuotexAnalysis[];
  history: SignalRecord[];
  performanceAllTime: PerformanceSummary;
  performanceToday: PerformanceSummary;
  knowledge: AiKnowledgeSummary;
  availableOpenMarkets: PyQuotexMarketItem[];
  realOpenCount: number;
  otcOpenCount: number;
  lastScanAtMs: number | null;
  scanning: boolean;
  feedError?: string | null;
}

interface PyQuotexSniperBoardProps {
  onFocusSymbol: (symbol: string, marketType: PyQuotexMarketType) => void;
  focusedSymbol: string;
  quotexConnected?: boolean;
  statusError?: string | null;
  onMarketScanChange?: (enabled: boolean) => void;
}

export function PyQuotexSniperBoard({
  onFocusSymbol,
  focusedSymbol,
  quotexConnected = true,
  statusError = null,
  onMarketScanChange,
}: PyQuotexSniperBoardProps) {
  const [snap, setSnap] = useState<PyQuotexSniperSnapshot | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [showPicker, setShowPicker] = useState(false);
  const [statsScope, setStatsScope] = useState<'ALL' | 'TODAY'>('ALL');
  const [pickerDraft, setPickerDraft] = useState<string[]>([]);
  const reqSeqRef = useRef(0);
  const lastScanEnabledRef = useRef<boolean | null>(null);

  const applySnapshot = useCallback(
    (data: PyQuotexSniperSnapshot) => {
      setSnap(data);
      const nextEnabled = data.config.marketScanEnabled !== false;
      if (lastScanEnabledRef.current !== nextEnabled) {
        lastScanEnabledRef.current = nextEnabled;
        onMarketScanChange?.(nextEnabled);
      }
    },
    [onMarketScanChange]
  );

  const fetchState = useCallback(async () => {
    const seq = ++reqSeqRef.current;
    try {
      const res = await fetch('/api/pyquotex/sniper/state', { cache: 'no-store' });
      if (!res.ok) return;
      const data = (await res.json()) as PyQuotexSniperSnapshot;
      if (seq === reqSeqRef.current) {
        applySnapshot(data);
      }
    } catch {
      // Keep last snapshot on transient fetch error
    }
  }, [applySnapshot]);

  useEffect(() => {
    void fetchState();
    const id = setInterval(() => {
      void fetchState();
    }, 1000);
    return () => clearInterval(id);
  }, [fetchState]);

  const callAction = async (url: string, body?: Record<string, unknown>) => {
    const seq = ++reqSeqRef.current;
    setBusy(true);
    setActionError(null);
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: body ? { 'Content-Type': 'application/json' } : undefined,
        body: body ? JSON.stringify(body) : undefined,
      });
      const json = (await res.json().catch(() => null)) as
        | (PyQuotexSniperSnapshot & { error?: string })
        | null;
      if (!res.ok || !json || json.ok === false) {
        setActionError(json?.error ?? `Request failed (HTTP ${res.status})`);
        return;
      }
      if (seq === reqSeqRef.current) {
        applySnapshot(json);
      } else {
        // Still apply user-initiated action result so UI never feels stuck
        reqSeqRef.current += 1;
        applySnapshot(json);
      }
    } catch {
      setActionError('Network error — could not update Market Scan state.');
    } finally {
      setBusy(false);
    }
  };

  if (!snap) {
    return (
      <section className="rounded-2xl border border-cyan-500/30 bg-[#0B1220] p-5 text-center text-xs font-mono text-slate-400">
        Loading Multi-Market PyQuotex Sniper Engine...
      </section>
    );
  }

  const stats = statsScope === 'TODAY' ? snap.performanceToday : snap.performanceAllTime;
  const active = snap.activeSignal;
  const topCandidate = snap.analyses[0] ?? null;
  const progressPct = Math.min(100, Math.max(0, (snap.secondInMinute / 60) * 100));
  const marketScanEnabled = snap.config.marketScanEnabled !== false;
  const disconnectedReason =
    marketScanEnabled && (!quotexConnected || (snap.feedError && snap.analyses.length === 0))
      ? statusError || snap.feedError || 'Quotex WebSocket session is disconnected.'
      : null;

  const phaseStyle =
    snap.phase === 'PUBLISHED_PRE_ENTRY'
      ? active?.direction === 'UP'
        ? 'border-emerald-400/70 bg-gradient-to-br from-emerald-500/25 via-emerald-950/30 to-[#050912]'
        : 'border-rose-400/70 bg-gradient-to-br from-rose-500/25 via-rose-950/30 to-[#050912]'
      : snap.phase === 'ACTIVE_TRADE' || snap.phase === 'MTG_RECOVERY'
      ? 'border-cyan-400/60 bg-gradient-to-br from-cyan-500/15 via-[#0B1220] to-[#050912]'
      : snap.phase === 'CANDIDATE_LOCKED'
      ? 'border-amber-400/60 bg-gradient-to-br from-amber-500/15 via-[#0B1220] to-[#050912]'
      : 'border-slate-700/80 bg-[#050912]';

  const openPicker = () => {
    setPickerDraft(snap.config.selectedSymbols);
    setShowPicker((v) => !v);
  };

  const toggleDraftSymbol = (symbol: string) => {
    setPickerDraft((prev) => {
      if (prev.includes(symbol)) return prev.filter((s) => s !== symbol);
      if (prev.length >= 10) return prev;
      return [...prev, symbol];
    });
  };

  return (
    <section
      aria-label="Multi-Market 5-Second Pre-Entry Sniper Engine"
      data-testid="pyquotex-sniper-board"
      className="rounded-2xl border border-cyan-500/40 bg-[#0B1220] p-4 sm:p-5 space-y-4"
    >
      {/* Header Controls */}
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
        <div className="space-y-0.5">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-sm sm:text-base font-extrabold tracking-wide text-white flex items-center gap-2">
              <Target className="w-4 h-4 text-[#F5B82E] shrink-0" />
              Multi-Market Auto Sniper (5s Pre-Entry)
            </h2>
            <span
              className={`rounded-md px-2 py-0.5 font-mono text-[10px] font-extrabold ${
                snap.sniperStatus === 'ACTIVE'
                  ? 'bg-emerald-500/20 text-[#16C784] border border-emerald-500/40'
                  : 'bg-slate-800 text-slate-300 border border-slate-700'
              }`}
            >
              {snap.sniperStatus}
            </span>
            <span className="font-mono text-[11px] text-slate-400">
              {snap.dhakaTimeFormatted.slice(11, 19)} UTC+6
            </span>
          </div>
          <p className="text-[11px] text-slate-400">
            Monitors {snap.config.selectedSymbols.length} open {snap.config.scanMarketType} charts continuously · Exact 20-strategy AI engine + HH/HL/LH/LL · Signal published at <strong className="text-[#F5B82E]">:55s (5s before entry)</strong>
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 font-mono text-[11px]">
          <button
            type="button"
            data-testid="market-scan-toggle"
            disabled={busy}
            onClick={() =>
              void callAction('/api/pyquotex/sniper/config', {
                marketScanEnabled: !marketScanEnabled,
              })
            }
            className={`flex items-center gap-1.5 rounded-xl border px-3.5 py-2 font-extrabold transition cursor-pointer ${
              marketScanEnabled
                ? 'border-emerald-500/60 bg-emerald-500/20 text-[#16C784] hover:bg-emerald-500/30'
                : 'border-rose-500/50 bg-rose-500/15 text-rose-300 hover:bg-rose-500/25'
            }`}
          >
            <Power className="w-3.5 h-3.5" />
            Market Scan: {marketScanEnabled ? 'ON' : 'OFF'}
          </button>

          <button
            type="button"
            disabled={busy}
            onClick={() =>
              void callAction(
                snap.sniperStatus === 'ACTIVE'
                  ? '/api/pyquotex/sniper/pause'
                  : '/api/pyquotex/sniper/start'
              )
            }
            className={`flex items-center gap-1.5 rounded-xl border px-3.5 py-2 font-extrabold transition cursor-pointer ${
              snap.sniperStatus === 'ACTIVE'
                ? 'border-amber-400/50 bg-amber-500/15 text-amber-300 hover:bg-amber-500/25'
                : 'border-emerald-500/50 bg-emerald-500/15 text-[#16C784] hover:bg-emerald-500/25'
            }`}
          >
            {snap.sniperStatus === 'ACTIVE' ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
            {snap.sniperStatus === 'ACTIVE' ? 'Pause Sniper' : 'Start Sniper'}
          </button>

          <button
            type="button"
            disabled={busy || snap.scanning || !marketScanEnabled}
            onClick={() => void callAction('/api/pyquotex/sniper/scan-now')}
            className="flex items-center gap-1.5 rounded-xl border border-cyan-500/40 bg-cyan-500/10 hover:bg-cyan-500/20 disabled:opacity-40 px-3 py-2 font-bold text-[#22D3EE] transition cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${snap.scanning ? 'animate-spin' : ''}`} />
            Scan All
          </button>

          <button
            type="button"
            onClick={openPicker}
            className="flex items-center gap-1.5 rounded-xl border border-slate-700 bg-[#050912] hover:border-slate-500 px-3 py-2 font-bold text-slate-200 transition cursor-pointer"
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
            Markets ({snap.config.selectedSymbols.length})
          </button>
        </div>
      </div>

      {actionError && (
        <div className="rounded-xl border border-rose-500/40 bg-rose-950/30 px-3 py-2 text-[11px] font-mono text-rose-200">
          {actionError}
        </div>
      )}

      {/* Config Strip */}
      <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] bg-[#050912] border border-slate-800 rounded-xl p-2.5">
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => void callAction('/api/pyquotex/sniper/config', { scanMarketType: 'OTC' })}
            className={`px-2.5 py-1 rounded-lg border font-bold cursor-pointer ${
              snap.config.scanMarketType === 'OTC'
                ? 'border-[#F5B82E] bg-amber-500/20 text-[#F5B82E]'
                : 'border-slate-700 text-slate-400 hover:text-white'
            }`}
          >
            OTC ({snap.otcOpenCount})
          </button>
          <button
            type="button"
            onClick={() => void callAction('/api/pyquotex/sniper/config', { scanMarketType: 'REAL' })}
            className={`px-2.5 py-1 rounded-lg border font-bold cursor-pointer ${
              snap.config.scanMarketType === 'REAL'
                ? 'border-[#22D3EE] bg-cyan-500/20 text-[#22D3EE]'
                : 'border-slate-700 text-slate-400 hover:text-white'
            }`}
          >
            REAL ({snap.realOpenCount})
          </button>
        </div>

        <label className="flex items-center gap-1.5 px-2 py-1 rounded-lg border border-slate-800 bg-[#0B1220]">
          <span className="text-slate-400">Min Conf</span>
          <select
            value={snap.config.minConfidenceScore}
            onChange={(e) =>
              void callAction('/api/pyquotex/sniper/config', {
                minConfidenceScore: Number(e.target.value),
              })
            }
            className="bg-transparent font-bold text-[#F5B82E] focus:outline-none cursor-pointer"
          >
            {[60, 65, 68, 70, 72, 75, 78, 80, 85].map((v) => (
              <option key={v} value={v} className="bg-[#050912]">
                {v}%
              </option>
            ))}
          </select>
        </label>

        <label className="flex items-center gap-1.5 px-2 py-1 rounded-lg border border-slate-800 bg-[#0B1220]">
          <span className="text-slate-400">Min Payout</span>
          <select
            value={snap.config.minPayoutPct}
            onChange={(e) =>
              void callAction('/api/pyquotex/sniper/config', {
                minPayoutPct: Number(e.target.value),
              })
            }
            className="bg-transparent font-bold text-[#22D3EE] focus:outline-none cursor-pointer"
          >
            {[60, 65, 70, 75, 80, 85].map((v) => (
              <option key={v} value={v} className="bg-[#050912]">
                {v}%
              </option>
            ))}
          </select>
        </label>

        <button
          type="button"
          onClick={() =>
            void callAction('/api/pyquotex/sniper/config', {
              mtgEnabled: !snap.config.mtgEnabled,
            })
          }
          className={`px-2.5 py-1 rounded-lg border font-bold cursor-pointer ${
            snap.config.mtgEnabled
              ? 'border-emerald-500/50 bg-emerald-500/15 text-[#16C784]'
              : 'border-slate-700 bg-[#0B1220] text-slate-400'
          }`}
        >
          1-Step MTG: {snap.config.mtgEnabled ? 'ON' : 'OFF'}
        </button>

        <div className="ml-auto flex items-center gap-2 text-slate-300">
          <Clock className="w-3.5 h-3.5 text-[#F5B82E]" />
          <span>
            {snap.isPublishWindow
              ? `PUBLISH WINDOW · ${Math.ceil(snap.secondsToEntry)}s to entry`
              : snap.isLockWindow
              ? `LOCKING · :55s in ${Math.ceil(snap.secondsToPublish)}s`
              : `Next :55s Signal in ${Math.ceil(snap.secondsToPublish)}s`}
          </span>
        </div>
      </div>

      {/* Collapsible Multi-Market Picker */}
      {showPicker && (
        <div className="rounded-xl border border-slate-700 bg-[#050912] p-3 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-xs font-bold text-white">
              Select up to 10 Open {snap.config.scanMarketType} Markets ({pickerDraft.length}/10)
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setShowPicker(false)}
                className="px-2.5 py-1 rounded-lg border border-slate-700 text-[11px] text-slate-300 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={pickerDraft.length === 0 || busy}
                onClick={() => {
                  void callAction('/api/pyquotex/sniper/config', {
                    selectedSymbols: pickerDraft,
                  });
                  setShowPicker(false);
                }}
                className="px-3 py-1 rounded-lg bg-[#22D3EE] text-[#050912] text-[11px] font-extrabold cursor-pointer disabled:opacity-40"
              >
                Save & Scan
              </button>
            </div>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-5 gap-2 max-h-48 overflow-y-auto">
            {snap.availableOpenMarkets.map((m) => {
              const selected = pickerDraft.includes(m.symbol);
              return (
                <button
                  key={m.symbol}
                  type="button"
                  onClick={() => toggleDraftSymbol(m.symbol)}
                  className={`rounded-lg border px-2 py-1.5 text-left font-mono text-[10px] transition cursor-pointer ${
                    selected
                      ? 'border-[#16C784] bg-emerald-500/15 text-emerald-200'
                      : 'border-slate-800 bg-[#0B1220] text-slate-400 hover:border-slate-600'
                  }`}
                >
                  <div className="font-bold truncate">{m.name}</div>
                  <div className="opacity-75">{m.payout1m ?? '—'}%</div>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Active Signal / 5-Second Pre-Entry Countdown Banner */}
      <div className={`rounded-2xl border p-4 space-y-3 ${phaseStyle}`}>
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div className="space-y-1 min-w-0">
            <div className="flex flex-wrap items-center gap-2 font-mono text-[11px]">
              <span className="font-extrabold text-[#22D3EE]">{snap.phase.replace(/_/g, ' ')}</span>
              {active && (
                <>
                  <span className="text-white font-bold">{active.marketName}</span>
                  <span className="text-[#F5B82E]">{active.payout}% payout</span>
                  <span className="text-slate-300">
                    Entry: {formatDhakaTime(active.entryTime * 1000)} UTC+6
                  </span>
                </>
              )}
            </div>

            {active ? (
              <div className="flex flex-wrap items-center gap-3">
                <div
                  className={`text-2xl sm:text-3xl font-black flex items-center gap-1.5 ${
                    active.direction === 'UP' ? 'text-[#16C784]' : 'text-[#EA3943]'
                  }`}
                >
                  {active.direction === 'UP' ? (
                    <ArrowUpRight className="w-8 h-8" />
                  ) : (
                    <ArrowDownRight className="w-8 h-8" />
                  )}
                  {active.direction === 'UP' ? 'BUY / CALL' : 'SELL / PUT'} · {active.marketName}
                </div>
                <span className="rounded-lg bg-white/10 px-2.5 py-1 font-mono text-xs font-extrabold text-white">
                  {active.confidence}% CONF
                </span>
              </div>
            ) : (
              <div className="text-base sm:text-lg font-extrabold text-white">
                {snap.phaseMessage}
              </div>
            )}

            {active ? (
              <p className="text-xs text-slate-300">{active.aiRationale}</p>
            ) : (
              topCandidate && (
                <p className="text-xs text-slate-400 font-mono">
                  #1 Leader: <strong className="text-white">{topCandidate.card.name}</strong> ·{' '}
                  <span
                    className={
                      topCandidate.card.bias === 'UP'
                        ? 'text-[#16C784]'
                        : topCandidate.card.bias === 'DOWN'
                        ? 'text-[#EA3943]'
                        : 'text-slate-300'
                    }
                  >
                    {topCandidate.card.bias}
                  </span>{' '}
                  · {Math.round(topCandidate.effectiveScore)}% · {topCandidate.structure.trendLabel}
                </p>
              )
            )}
          </div>

          <div className="font-mono text-right shrink-0">
            <div className="text-[10px] font-sans uppercase tracking-wider text-slate-400">
              {snap.isPublishWindow ? 'Entry In' : 'Minute Clock'}
            </div>
            <div
              className={`text-2xl sm:text-3xl font-black tabular-nums ${
                snap.isPublishWindow
                  ? 'text-[#F5B82E]'
                  : snap.isLockWindow
                  ? 'text-cyan-300'
                  : 'text-white'
              }`}
            >
              :{String(snap.secondInMinute).padStart(2, '0')}
            </div>
            <div className="text-[10px] text-slate-400">Signal fires at :55s</div>
          </div>
        </div>

        {/* Visual Minute Progress Bar showing :45 Lock & :55 Publish markers */}
        <div className="relative h-2 w-full rounded-full bg-slate-800/90 overflow-hidden">
          <div
            className="absolute top-0 bottom-0 bg-cyan-500/30"
            style={{ left: '75%', width: '16.6%' }}
            title="Lock window (:45-:54)"
          />
          <div
            className="absolute top-0 bottom-0 bg-amber-400/60"
            style={{ left: '91.6%', width: '6.7%' }}
            title="5s Pre-Entry Publish window (:55-:58)"
          />
          <div
            className={`relative h-full transition-all duration-500 ${
              snap.isPublishWindow ? 'bg-[#F5B82E]' : snap.isLockWindow ? 'bg-[#22D3EE]' : 'bg-[#16C784]'
            }`}
            style={{ width: `${progressPct}%` }}
          />
        </div>
      </div>

      {/* Saved Performance Stats + AI Knowledge Strip */}
      <div className="space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs font-extrabold uppercase tracking-wider text-white">
            <Trophy className="w-4 h-4 text-[#F5B82E]" />
            Saved Win / Loss / Draw Stats
          </div>
          <div className="flex items-center gap-1 font-mono text-[11px]">
            <button
              type="button"
              onClick={() => setStatsScope('ALL')}
              className={`px-2.5 py-0.5 rounded-md border cursor-pointer ${
                statsScope === 'ALL'
                  ? 'border-[#22D3EE] bg-cyan-500/20 text-[#22D3EE]'
                  : 'border-slate-700 text-slate-400'
              }`}
            >
              All-Time
            </button>
            <button
              type="button"
              onClick={() => setStatsScope('TODAY')}
              className={`px-2.5 py-0.5 rounded-md border cursor-pointer ${
                statsScope === 'TODAY'
                  ? 'border-[#22D3EE] bg-cyan-500/20 text-[#22D3EE]'
                  : 'border-slate-700 text-slate-400'
              }`}
            >
              Today (UTC+6)
            </button>
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-2 font-mono text-center">
          <StatTile label="Total" value={String(stats.totalCycles)} color="text-white" />
          <StatTile label="Direct W" value={String(stats.directWins)} color="text-[#16C784]" />
          <StatTile label="MTG W" value={String(stats.mtgWins)} color="text-emerald-300" />
          <StatTile label="Losses" value={String(stats.totalLosses)} color="text-[#EA3943]" />
          <StatTile label="Draws" value={String(stats.draws)} color="text-slate-300" />
          <StatTile label="Win Rate" value={`${stats.overallCycleWinRate}%`} color="text-[#22D3EE]" />
          <StatTile
            label="Net PnL"
            value={`${stats.netSimulatedPnl >= 0 ? '+' : ''}$${stats.netSimulatedPnl.toFixed(2)}`}
            color={stats.netSimulatedPnl >= 0 ? 'text-[#16C784]' : 'text-[#EA3943]'}
          />
          <StatTile label="Best Streak" value={String(stats.highestWinStreak)} color="text-[#F5B82E]" />
        </div>

        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-xl border border-slate-800 bg-[#050912] px-3 py-2 text-[11px] font-mono text-slate-300">
          <span className="flex items-center gap-1.5 text-[#22D3EE] font-bold">
            <Brain className="w-3.5 h-3.5" />
            AI Learning: {snap.knowledge.status}
          </span>
          <span>Best Pair: <strong className="text-white">{snap.knowledge.bestPerformingMarket}</strong></span>
          <span>Best Strategy: <strong className="text-white">{snap.knowledge.bestPerformingStrategy}</strong></span>
        </div>
      </div>

      {/* Multi-Market Live Radar Grid (All Charts Simultaneously!) */}
      <div className="space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-xs font-extrabold uppercase tracking-wider text-white flex items-center gap-1.5">
            <Activity className="w-4 h-4 text-[#22D3EE]" />
            Simultaneous Multi-Chart AI Radar ({snap.analyses.length} Active)
          </h3>
          <span className="text-[10px] font-mono text-slate-400">
            Tap any card to open its live HH/HL/LH/LL chart below
          </span>
        </div>

        {snap.analyses.length === 0 ? (
          !marketScanEnabled ? (
            <div className="rounded-xl border border-slate-700 bg-[#050912] px-4 py-5 text-center space-y-1">
              <div className="text-xs font-extrabold text-slate-200">
                Market Scan is OFF
              </div>
              <p className="text-[11px] font-mono text-slate-400">
                Automatic multi-chart scanning is turned off. Press <strong className="text-[#16C784]">Market Scan: OFF</strong> above to turn it back ON.
              </p>
            </div>
          ) : disconnectedReason ? (
            <div className="rounded-xl border border-rose-500/35 bg-rose-950/20 px-4 py-5 text-center space-y-1">
              <div className="text-xs font-extrabold text-rose-200">
                Live Quotex feed disconnected — scanning paused
              </div>
              <p className="text-[11px] font-mono text-rose-200/80">
                {disconnectedReason} Refresh QUOTEX_SSID on the Render Python service and press Reconnect to resume live multi-chart signals.
              </p>
            </div>
          ) : (
            <div className="rounded-xl border border-dashed border-slate-800 bg-[#050912] py-6 text-center text-xs font-mono text-slate-500">
              Scanning live PyQuotex charts automatically... First ranked snapshot arrives in a few seconds.
            </div>
          )
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
            {snap.analyses.map((item) => {
              const isFocused = focusedSymbol === item.card.symbol;
              const isLocked = snap.lockedCandidateSymbol === item.card.symbol;
              const biasColor =
                item.card.bias === 'UP'
                  ? 'text-[#16C784] border-emerald-500/40 bg-emerald-500/10'
                  : item.card.bias === 'DOWN'
                  ? 'text-[#EA3943] border-rose-500/40 bg-rose-500/10'
                  : 'text-slate-300 border-slate-700 bg-slate-900';

              return (
                <button
                  key={item.card.symbol}
                  type="button"
                  onClick={() => onFocusSymbol(item.card.symbol, snap.config.scanMarketType)}
                  className={`text-left rounded-xl border p-3 space-y-2 transition cursor-pointer ${
                    isLocked
                      ? 'border-amber-400/70 bg-amber-500/10'
                      : isFocused
                      ? 'border-[#22D3EE] bg-cyan-500/10'
                      : 'border-slate-800 bg-[#050912] hover:border-slate-600'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span className="font-mono text-[10px] font-bold text-slate-400">#{item.rank}</span>
                      <span className="text-xs font-extrabold text-white truncate">{item.card.name}</span>
                    </div>
                    <span className={`rounded px-1.5 py-0.5 border font-mono text-[10px] font-extrabold ${biasColor}`}>
                      {item.card.bias} · {Math.round(item.effectiveScore)}%
                    </span>
                  </div>

                  <div className="flex items-center justify-between font-mono text-[11px]">
                    <span className="text-[#F5B82E] font-bold">{item.card.price.toFixed(5)}</span>
                    <span className="text-slate-400">{item.card.payout}% · {item.candleCount} bars</span>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-1 text-[10px] font-mono">
                    <span
                      className={
                        item.structure.trend === 'BULLISH'
                          ? 'text-[#16C784]'
                          : item.structure.trend === 'BEARISH'
                          ? 'text-[#EA3943]'
                          : 'text-slate-400'
                      }
                    >
                      {item.structure.trendLabel}
                    </span>
                    {item.card.validForSignal ? (
                      <span className="flex items-center gap-1 text-[#16C784] font-bold">
                        <CheckCircle2 className="w-3 h-3" /> VALID
                      </span>
                    ) : (
                      <span className="text-slate-500 truncate max-w-[140px]">
                        {item.card.rejectionReason ?? 'Wait'}
                      </span>
                    )}
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Saved All-Time Signal History Table */}
      <div className="rounded-xl border border-slate-800 bg-[#050912] p-3.5 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-xs font-extrabold uppercase tracking-wider text-white">
            Saved Signal History ({snap.history.length})
          </h3>
          {snap.history.length > 0 && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void callAction('/api/pyquotex/sniper/clear-history')}
              className="flex items-center gap-1 text-[11px] font-mono text-slate-400 hover:text-rose-300 cursor-pointer"
            >
              <Trash2 className="w-3 h-3" /> Clear Saved History
            </button>
          )}
        </div>

        {snap.history.length === 0 ? (
          <div className="py-5 text-center text-xs font-mono text-slate-500">
            No sniper signals saved yet. Whenever a valid ≥{snap.config.minConfidenceScore}% setup aligns across the scanned charts, it publishes automatically at :55s (5s before entry) and settles WIN / LOSS / DRAW.
          </div>
        ) : (
          <div className="overflow-x-auto max-h-64">
            <table className="w-full text-left text-[11px] font-mono tabular-nums">
              <thead className="text-slate-400 border-b border-slate-800 sticky top-0 bg-[#050912]">
                <tr>
                  <th className="py-1.5 pr-3">Entry (UTC+6)</th>
                  <th className="py-1.5 pr-3">Market</th>
                  <th className="py-1.5 pr-3">Action</th>
                  <th className="py-1.5 pr-3">Conf</th>
                  <th className="py-1.5 pr-3">Direct</th>
                  <th className="py-1.5 pr-3">MTG</th>
                  <th className="py-1.5 pr-3">Final</th>
                  <th className="py-1.5">Net PnL</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                {snap.history.slice(0, 25).map((item) => (
                  <tr key={item.id} className="hover:bg-slate-900/40">
                    <td className="py-1.5 pr-3 text-slate-300 whitespace-nowrap">
                      {formatDhakaTime(item.entryTime * 1000)}
                    </td>
                    <td className="py-1.5 pr-3 text-white font-bold whitespace-nowrap">
                      {item.marketName}
                    </td>
                    <td
                      className={`py-1.5 pr-3 font-extrabold ${
                        item.direction === 'UP' ? 'text-[#16C784]' : 'text-[#EA3943]'
                      }`}
                    >
                      {item.direction === 'UP' ? 'BUY' : 'SELL'}
                    </td>
                    <td className="py-1.5 pr-3">{item.confidence}%</td>
                    <td className="py-1.5 pr-3 text-slate-300">{item.directOutcome}</td>
                    <td className="py-1.5 pr-3 text-slate-400">{item.mtgOutcome}</td>
                    <td
                      className={`py-1.5 pr-3 font-extrabold ${
                        item.finalOutcome === 'DIRECT_WIN' || item.finalOutcome === 'MTG_WIN'
                          ? 'text-[#16C784]'
                          : item.finalOutcome === 'LOSS'
                          ? 'text-[#EA3943]'
                          : item.finalOutcome === 'DRAW'
                          ? 'text-slate-300'
                          : 'text-amber-300'
                      }`}
                    >
                      {item.finalOutcome}
                    </td>
                    <td
                      className={`py-1.5 font-bold ${
                        item.simulatedPnlUnits > 0
                          ? 'text-[#16C784]'
                          : item.simulatedPnlUnits < 0
                          ? 'text-[#EA3943]'
                          : 'text-slate-400'
                      }`}
                    >
                      {item.finalOutcome === 'PENDING'
                        ? '—'
                        : `${item.simulatedPnlUnits >= 0 ? '+' : ''}$${item.simulatedPnlUnits.toFixed(2)}`}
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

function StatTile({ label, value, color }: { label: string; value: string; color: string }) {
  return (
    <div className="rounded-lg border border-slate-800 bg-[#050912] px-2 py-2">
      <div className="text-[9px] font-sans uppercase tracking-wider text-slate-400">{label}</div>
      <div className={`text-sm font-black ${color}`}>{value}</div>
    </div>
  );
}
