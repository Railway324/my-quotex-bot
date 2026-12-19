import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { BacktestPanel } from './components/BacktestPanel';
import { CandlestickChart } from './components/CandlestickChart';
import { MarketSelector } from './components/MarketSelector';
import { PerformancePanel } from './components/PerformancePanel';
import { PyQuotexPage } from './components/PyQuotexPage';
import { SignalHistoryTable } from './components/SignalHistoryTable';
import { SuperSignalCard } from './components/SuperSignalCard';
import { pickDefaultSixSymbols } from './engine/qxCatalog';
import type {
  Candle,
  ChartTimeframe,
  SniperStateSnapshot,
  Timeframe,
} from './engine/types';

function toApiTf(tf: ChartTimeframe): Timeframe {
  return tf.toLowerCase() as Timeframe;
}

export default function App() {
  const [activePage, setActivePage] = useState<'dashboard' | 'pyquotex'>(() =>
    typeof window !== 'undefined' &&
    (window.location.hash === '#pyquotex' || window.location.pathname === '/pyquotex')
      ? 'pyquotex'
      : 'dashboard'
  );
  const [state, setState] = useState<SniperStateSnapshot | null>(null);
  const [chartTf, setChartTf] = useState<ChartTimeframe>('1M');
  const [chartCandles, setChartCandles] = useState<Candle[]>([]);
  const [chartLoading, setChartLoading] = useState(true);
  const [chartError, setChartError] = useState<string | null>(null);
  const [chartDelayMin, setChartDelayMin] = useState(0);
  const [actionBusy, setActionBusy] = useState(false);
  const selectionVersionRef = React.useRef(0);

  // Live SSE subscription to server state (with initial /api/state fetch + 4s fallback sync)
  useEffect(() => {
    let active = true;
    let lastSseAt = 0;

    const applySnapshot = (parsed: SniperStateSnapshot) => {
      if (!active) return;
      setState((prev) =>
        prev && selectionVersionRef.current > 0
          ? { ...parsed, selectedSymbols: prev.selectedSymbols }
          : parsed
      );
    };

    const fetchState = () => {
      fetch('/api/state')
        .then((r) => r.json())
        .then((data: SniperStateSnapshot) => applySnapshot(data))
        .catch(() => {});
    };

    fetchState();

    const es = new EventSource('/api/stream');
    es.onmessage = (ev) => {
      try {
        lastSseAt = Date.now();
        applySnapshot(JSON.parse(ev.data) as SniperStateSnapshot);
      } catch {
        // ignore malformed chunk
      }
    };

    const fallbackId = setInterval(() => {
      if (Date.now() - lastSseAt > 3500) {
        fetchState();
      }
    }, 4000);

    return () => {
      active = false;
      clearInterval(fallbackId);
      es.close();
    };
  }, []);

  const focusedSymbol = state?.focusedSymbol ?? '';

  const loadCandles = useCallback(async (symbol: string, tf: ChartTimeframe) => {
    if (!symbol) return;
    setChartLoading(true);
    try {
      const res = await fetch(
        `/api/candles?symbol=${encodeURIComponent(symbol)}&tf=${encodeURIComponent(toApiTf(tf))}`
      );
      const data = (await res.json()) as {
        ok?: boolean;
        candles?: Candle[];
        delayedMinutes?: number;
        subscriptionBlocked?: boolean;
        error?: string;
      };
      if (!res.ok || !data.ok) {
        if (data.subscriptionBlocked) {
          setChartCandles([]);
          setChartDelayMin(0);
          setChartError(data.error ?? 'Market is locked — chart disabled.');
          fetch('/api/state')
            .then((r) => r.json())
            .then((fresh: SniperStateSnapshot) => setState(fresh))
            .catch(() => {});
          return;
        }
        throw new Error(data.error ?? 'Failed to fetch OTCFeed candles');
      }
      setChartCandles(data.candles ?? []);
      setChartDelayMin(data.delayedMinutes ?? 0);
      setChartError(null);
    } catch (err) {
      setChartError(err instanceof Error ? err.message : 'Candle load failed');
    } finally {
      setChartLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!focusedSymbol) return;
    void loadCandles(focusedSymbol, chartTf);
    const id = setInterval(() => {
      void loadCandles(focusedSymbol, chartTf);
    }, 2000);
    return () => clearInterval(id);
  }, [focusedSymbol, chartTf, loadCandles]);

  const handleControl = async (action: 'START' | 'STOP') => {
    setActionBusy(true);
    try {
      const res = await fetch('/api/sniper/control', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action }),
      });
      const updated = (await res.json()) as SniperStateSnapshot;
      setState(updated);
    } finally {
      setActionBusy(false);
    }
  };

  const handleUpdateSelection = async (symbols: string[]) => {
    selectionVersionRef.current += 1;
    const reqVersion = selectionVersionRef.current;
    setState((prev) =>
      prev
        ? {
            ...prev,
            selectedSymbols: symbols,
            ...(symbols.length === 0 ? { sniperStatus: 'IDLE' as const } : {}),
          }
        : prev
    );
    try {
      const res = await fetch('/api/markets/select', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ symbols }),
      });
      if (res.ok && selectionVersionRef.current === reqVersion) {
        const updated = (await res.json()) as SniperStateSnapshot;
        setState(updated);
      }
    } finally {
      if (selectionVersionRef.current === reqVersion) {
        selectionVersionRef.current = 0;
      }
    }
  };

  const handleFocusSymbol = async (symbol: string) => {
    const res = await fetch('/api/markets/focus', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ symbol }),
    });
    if (res.ok) {
      const updated = (await res.json()) as SniperStateSnapshot;
      setState(updated);
    }
  };

  const focusedCard = useMemo(
    () => state?.analyses.find((a) => a.symbol === state.focusedSymbol) ?? null,
    [state]
  );

  const focusedSymbolInfo = useMemo(
    () => state?.availableMarkets.find((m) => m.symbol === state.focusedSymbol) ?? null,
    [state]
  );

  useEffect(() => {
    const onHashChange = () => {
      setActivePage(
        window.location.hash === '#pyquotex' || window.location.pathname === '/pyquotex'
          ? 'pyquotex'
          : 'dashboard'
      );
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  const openPage = (page: 'dashboard' | 'pyquotex') => {
    setActivePage(page);
    if (typeof window !== 'undefined') {
      window.location.hash = page === 'pyquotex' ? '#pyquotex' : '';
    }
  };

  if (activePage === 'pyquotex') {
    return <PyQuotexPage onBackToDashboard={() => openPage('dashboard')} />;
  }

  if (!state) {
    return (
      <div className="min-h-screen bg-[#050912] text-slate-200 flex items-center justify-center p-6">
        <div className="text-center space-y-2">
          <div className="text-lg font-bold text-[#F5B82E]">OTC AI AUTO SNIPER</div>
          <div className="text-xs font-mono text-slate-400">Connecting...</div>
        </div>
      </div>
    );
  }

  const isRunning = state.sniperStatus === 'ACTIVE';
  const focusedName = focusedCard?.name ?? focusedSymbolInfo?.name ?? state.focusedSymbol;

  return (
    <div className="min-h-screen bg-[radial-gradient(ellipse_at_top,_rgba(245,184,46,0.06),_transparent_50%),#050912] text-slate-100">
      {/* 1. TOP TIME CLOCK HEADER */}
      <header className="md:sticky md:top-0 z-30 bg-[#050912]/90 backdrop-blur-md border-b border-slate-800/80">
        <div className="max-w-6xl mx-auto px-3 sm:px-4 py-2.5 sm:py-3 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <svg
              width="28"
              height="28"
              viewBox="0 0 36 36"
              fill="none"
              aria-hidden="true"
              className="shrink-0"
            >
              <rect
                x="1"
                y="1"
                width="34"
                height="34"
                rx="8"
                fill="#0B1220"
                stroke="#F5B82E"
                strokeWidth="1.5"
              />
              <circle cx="18" cy="18" r="9" stroke="#22D3EE" strokeWidth="1.5" />
              <line x1="18" y1="5" x2="18" y2="12" stroke="#F5B82E" strokeWidth="1.5" />
              <line x1="18" y1="24" x2="18" y2="31" stroke="#F5B82E" strokeWidth="1.5" />
              <line x1="5" y1="18" x2="12" y2="18" stroke="#F5B82E" strokeWidth="1.5" />
              <line x1="24" y1="18" x2="31" y2="18" stroke="#F5B82E" strokeWidth="1.5" />
              <circle cx="18" cy="18" r="2.5" fill="#16C784" />
            </svg>
            <h1 className="text-xs sm:text-base font-extrabold tracking-wide text-white truncate">
              OTC AI AUTO SNIPER
            </h1>
          </div>

          <div className="flex items-center gap-2 shrink-0 font-mono tabular-nums">
            <button
              type="button"
              data-testid="open-pyquotex-btn"
              onClick={() => openPage('pyquotex')}
              className="rounded-xl border border-cyan-500/40 bg-cyan-500/10 hover:bg-cyan-500/20 px-2.5 py-1.5 text-[11px] font-bold text-[#22D3EE] whitespace-nowrap transition cursor-pointer"
            >
              PyQuotex Data
            </button>
            {(() => {
              const bqStatus = state.feedStatus.biquoteStatus ?? 'OFFLINE';
              const isConnected = bqStatus === 'CONNECTED';
              const isReconnecting =
                bqStatus === 'RECONNECTING' || bqStatus === 'CONNECTING';
              const subCount = state.feedStatus.biquoteSubscribedSymbols?.length ?? 0;
              return (
                <div
                  data-testid="biquote-ws-status"
                  title={
                    isConnected
                      ? `Biquote SignalR Connected (${subCount} Forex feeds · ${state.feedStatus.biquoteTickCount ?? 0} ticks)`
                      : state.feedStatus.biquoteError ?? `Biquote SignalR ${bqStatus}`
                  }
                  className={`flex items-center gap-1.5 rounded-xl border px-2.5 py-1.5 text-[11px] font-bold whitespace-nowrap ${
                    isConnected
                      ? 'border-emerald-500/40 bg-emerald-500/10 text-[#16C784]'
                      : isReconnecting
                      ? 'border-amber-500/40 bg-amber-500/10 text-amber-300'
                      : 'border-rose-500/40 bg-rose-500/10 text-[#EA3943]'
                  }`}
                >
                  <span
                    className={`h-2 w-2 rounded-full shrink-0 ${
                      isConnected
                        ? 'bg-[#16C784] shadow-[0_0_6px_#16C784]'
                        : isReconnecting
                        ? 'bg-amber-400 animate-pulse'
                        : 'bg-[#EA3943]'
                    }`}
                  />
                  <span>
                    {isConnected
                      ? 'FX LIVE'
                      : isReconnecting
                      ? 'FX SYNC'
                      : 'Offline'}
                  </span>
                </div>
              );
            })()}
            <div className="flex items-center gap-1.5 rounded-xl border border-slate-800 bg-[#0B1220] px-2.5 py-1.5 whitespace-nowrap shadow-inner">
              <span className="text-[10px] sm:text-[11px] text-slate-400">UTC+6</span>
              <strong
                data-testid="dhaka-clock"
                className="text-sm sm:text-lg font-extrabold text-[#F5B82E]"
              >
                {state.dhakaTimeFormatted}
              </strong>
            </div>
            <span
              title={state.feedStatus.streamActive ? 'OTCFeed Live 1s' : 'OTCFeed Connected'}
              className={`h-2.5 w-2.5 rounded-full shrink-0 ${
                state.feedStatus.otcFeedConnected ? 'bg-[#16C784] shadow-[0_0_8px_#16C784]' : 'bg-[#EA3943]'
              }`}
            />
          </div>
        </div>
      </header>

      <main className="max-w-6xl mx-auto px-4 py-5 space-y-5">
        {/* 2. OTC MARKET LIST (HIGHEST PAYOUT FIRST · CLICK NAME FOR CHART) */}
        <MarketSelector
          availableMarkets={state.availableMarkets}
          selectedSymbols={state.selectedSymbols}
          focusedSymbol={state.focusedSymbol}
          freePlanLimitReached={state.feedStatus.freePlanLimitReached}
          unlockedSymbols={state.feedStatus.unlockedSymbols}
          accountCount={state.feedStatus.accountCount}
          dailyChartCapacity={state.feedStatus.dailyChartCapacity}
          minPayoutPct={state.config.minPayoutPct}
          onUpdateSelection={(syms) => void handleUpdateSelection(syms)}
          onFocusSymbol={(sym) => void handleFocusSymbol(sym)}
          onResetDefaultSix={() =>
            void handleUpdateSelection(
              pickDefaultSixSymbols(
                state.availableMarkets,
                state.feedStatus.unlockedSymbols,
                state.config.minPayoutPct,
                state.feedStatus.freePlanLimitReached,
                state.feedStatus.dailyChartCapacity ?? 6
              )
            )
          }
        />

        {/* 3. CLICKED MARKET CANDLESTICK CHART */}
        <CandlestickChart
          symbol={state.focusedSymbol}
          marketName={focusedName}
          livePrice={focusedCard?.price ?? null}
          payout={focusedCard?.payout ?? focusedSymbolInfo?.payout ?? null}
          sourceProvider={focusedSymbolInfo?.sourceProvider}
          stale={focusedSymbolInfo?.stale}
          biquoteStatus={state.feedStatus.biquoteStatus}
          timeframe={chartTf}
          onTimeframeChange={setChartTf}
          candles={chartCandles}
          loading={chartLoading}
          error={chartError}
          delayedMinutes={chartDelayMin}
          activeSignal={state.activeSignal}
          serverTimeUtcMs={state.serverTimeUtcMs}
        />

        {/* 4. AUTO SIGNAL START BUTTON (APPEARS WHEN MARKETS ARE SELECTED) */}
        {state.selectedSymbols.length > 0 && (
          <section
            aria-label="Auto Signal Control"
            className={`rounded-2xl border p-4 sm:p-5 flex flex-wrap items-center justify-between gap-4 shadow-xl transition-all ${
              isRunning
                ? 'border-cyan-400/60 bg-gradient-to-r from-[#0A2229] via-[#0B1D2D] to-[#081220] shadow-cyan-950/30'
                : 'border-[#F5B82E]/50 bg-gradient-to-r from-[#111C33] via-[#0D1628] to-[#08101E] shadow-black/40'
            }`}
          >
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2.5">
                <span
                  className={`inline-block w-2.5 h-2.5 rounded-full shrink-0 ${
                    isRunning
                      ? 'bg-[#16C784] animate-pulse shadow-[0_0_10px_#16C784]'
                      : 'bg-amber-400'
                  }`}
                />
                <span className="font-display text-base sm:text-lg font-extrabold text-white tracking-tight">
                  {state.selectedSymbols.length} OTC{' '}
                  {state.selectedSymbols.length === 1 ? 'Market' : 'Markets'} Selected
                </span>
                <span className="rounded-lg bg-gradient-to-r from-amber-500/20 to-orange-500/20 border border-amber-400/40 px-2.5 py-0.5 text-[11px] font-mono font-bold text-[#F5B82E]">
                  High-Accuracy Mode ({state.config.minConfidenceScore}+)
                </span>
              </div>
              <p className="mt-1.5 text-xs sm:text-sm font-medium text-cyan-200 leading-relaxed">
                {isRunning
                  ? state.phaseMessage
                  : 'Click Auto Signal Start to launch live AI analysis across your selected markets.'}
              </p>
            </div>

            {isRunning ? (
              <button
                type="button"
                disabled={actionBusy}
                onClick={() => void handleControl('STOP')}
                className="w-full sm:w-auto min-h-[50px] px-8 rounded-xl bg-gradient-to-r from-[#EA3943] via-rose-500 to-pink-600 hover:brightness-110 active:scale-[0.99] text-white font-display text-sm sm:text-base font-extrabold tracking-wider uppercase transition-all shadow-lg shadow-rose-600/30 whitespace-nowrap shrink-0 cursor-pointer"
              >
                Stop Auto Signal
              </button>
            ) : (
              <button
                type="button"
                disabled={actionBusy}
                onClick={() => void handleControl('START')}
                className="w-full sm:w-auto min-h-[50px] px-8 rounded-xl bg-gradient-to-r from-[#16C784] via-emerald-400 to-cyan-400 hover:brightness-110 active:scale-[0.99] text-slate-950 font-display text-sm sm:text-base font-extrabold tracking-wider uppercase transition-all shadow-lg shadow-emerald-500/30 whitespace-nowrap shrink-0 cursor-pointer"
              >
                Auto Signal Start
              </button>
            )}
          </section>
        )}

        {/* 5. ACTIVE AI SIGNAL OR LIVE MARKET ANALYSIS VIEW */}
        <SuperSignalCard
          signal={state.activeSignal}
          serverTimeUtcMs={state.serverTimeUtcMs}
          sniperStatus={state.sniperStatus}
          selectedSymbols={state.selectedSymbols}
          availableMarkets={state.availableMarkets}
          analyses={state.analyses}
          minConfidenceScore={state.config.minConfidenceScore}
          onFocusSymbol={(sym) => void handleFocusSymbol(sym)}
        />

        {/* 6. SAVED TRADE RESULTS & WIN/LOSS SUMMARY */}
        <PerformancePanel allTime={state.performanceAllTime} />
        <SignalHistoryTable history={state.history} />

        {/* 7. STRATEGY ACCURACY BACKTEST (REAL OTCFEED HISTORICAL CANDLES) */}
        <BacktestPanel
          focusedSymbol={state.focusedSymbol}
          focusedName={focusedName}
          selectedCount={state.selectedSymbols.length}
        />
      </main>
    </div>
  );
}
