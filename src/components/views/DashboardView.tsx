import React, { useMemo } from 'react';
import {
  Activity,
  ArrowDownRight,
  ArrowUpRight,
  CalendarCheck,
  Crown,
  DollarSign,
  PauseCircle,
  Terminal,
  TrendingUp,
  Trophy,
} from 'lucide-react';
import rocketHeroImg from '../../assets/images/dashboard_rocket_hero_1797742676323.jpg';
import { formatSymbolPrice } from '../../engine/otcAnalysisScheduler';
import { ColorSpinner } from './ColorSpinner';
import type { SharedViewContext } from './types';

export function DashboardView({ ctx }: { ctx: SharedViewContext }) {
  const {
    copy,
    language,
    onChangeLanguage,
    onChangeTab,
    onOpenConsole,
    status,
    marketType,
    otcMarkets,
    realMarkets,
    selectedSymbols,
    focusedSymbol,
    onSelectPairForChart,
    livePrice,
    priceTickDir,
    candles,
    aiRunning,
    isAnalysisPaused,
    scanResults,
    perf,
  } = ctx;

  const activePool = marketType === 'OTC' ? otcMarkets : realMarkets;
  const openCount = useMemo(() => activePool.filter((m) => m.isOpen).length, [activePool]);

  const marketBySymbol = useMemo(() => {
    const map = new Map(otcMarkets.map((m) => [m.symbol, m]));
    for (const m of realMarkets) map.set(m.symbol, m);
    return map;
  }, [otcMarkets, realMarkets]);

  // Real live prices & candle directions strictly for user-selected markets (zero pre-selected noise)
  const liveMarketCards = useMemo(() => {
    const sourceSyms = selectedSymbols;

    return sourceSyms.slice(0, 8).map((sym) => {
      const mInfo = marketBySymbol.get(sym);
      const snap = scanResults[sym];
      const isFocused = sym === focusedSymbol;
      const focusedLatestBar = candles.length > 0 ? candles[candles.length - 1] : null;

      const realPrice =
        isFocused && livePrice !== null
          ? livePrice
          : isFocused && focusedLatestBar
          ? focusedLatestBar.close
          : snap && snap.price > 0
          ? snap.price
          : null;

      let dir: 'UP' | 'DOWN' | 'FLAT' = 'FLAT';
      if (isFocused && priceTickDir !== 'FLAT') {
        dir = priceTickDir;
      } else if (isFocused && focusedLatestBar) {
        dir =
          focusedLatestBar.close > focusedLatestBar.open
            ? 'UP'
            : focusedLatestBar.close < focusedLatestBar.open
            ? 'DOWN'
            : 'FLAT';
      } else if (snap && realPrice !== null) {
        const refOpen = snap.latestOpen ?? snap.prevClose ?? null;
        if (typeof refOpen === 'number' && Number.isFinite(refOpen)) {
          dir = realPrice > refOpen ? 'UP' : realPrice < refOpen ? 'DOWN' : 'FLAT';
        } else if (snap.direction === 'CALL') {
          dir = 'UP';
        } else if (snap.direction === 'PUT') {
          dir = 'DOWN';
        }
      }

      return {
        symbol: sym,
        name: mInfo?.name ?? snap?.marketName ?? sym,
        payout: mInfo?.payout1m ?? snap?.payout ?? null,
        price: realPrice,
        dir,
      };
    });
  }, [selectedSymbols, marketBySymbol, scanResults, focusedSymbol, candles, livePrice, priceTickDir]);

  return (
    <div className="space-y-4 sm:space-y-5">
      {/* Compact Header matching Reference Mockup + <=48px mobile sticky cap */}
      <header className="sticky top-0 z-30 -mx-3 sm:-mx-6 px-3 sm:px-6 h-12 sm:h-14 flex items-center justify-between gap-3 bg-[#050912]/90 backdrop-blur-md border-b border-slate-800/70">
        <div className="flex items-center gap-2.5 min-w-0">
          <span className="w-8 h-8 rounded-xl bg-gradient-to-br from-[#F5B82E] to-amber-600 flex items-center justify-center text-slate-950 shadow-md shadow-amber-950/50 shrink-0">
            <Crown className="w-4.5 h-4.5 stroke-[2.4]" />
          </span>
          <div className="min-w-0 leading-tight">
            <div className="font-display text-base sm:text-lg font-extrabold text-white truncate">
              {copy.brandName}
            </div>
            <div className="text-[10px] font-mono tracking-wider text-slate-400 truncate hidden sm:block">
              {copy.brandSubtitle}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={onOpenConsole}
            className="hidden md:inline-flex items-center gap-1.5 rounded-lg border border-slate-800 bg-[#0B1220] hover:border-[#22D3EE] px-3 py-1.5 text-xs font-semibold text-[#22D3EE] transition whitespace-nowrap cursor-pointer"
          >
            <Terminal className="w-3.5 h-3.5" />
            Console
          </button>

          {/* Language Toggle: বাংলা | EN */}
          <div
            role="group"
            aria-label="Language"
            className="inline-flex items-center rounded-full border border-slate-700/80 bg-[#0B1220] p-0.5"
          >
            <button
              type="button"
              data-testid="lang-bn-btn"
              onClick={() => onChangeLanguage('bn')}
              className={`rounded-full px-3 py-1 text-xs font-bold transition cursor-pointer whitespace-nowrap ${
                language === 'bn'
                  ? 'bg-[#16C784] text-slate-950 shadow-sm'
                  : 'text-slate-300 hover:text-white'
              }`}
            >
              বাংলা
            </button>
            <button
              type="button"
              data-testid="lang-en-btn"
              onClick={() => onChangeLanguage('en')}
              className={`rounded-full px-3 py-1 text-xs font-bold transition cursor-pointer whitespace-nowrap ${
                language === 'en'
                  ? 'bg-[#16C784] text-slate-950 shadow-sm'
                  : 'text-slate-300 hover:text-white'
              }`}
            >
              EN
            </button>
          </div>
        </div>
      </header>

      {/* Hero Promo Card with Bespoke Rocket + Candlestick Art */}
      <section className="relative overflow-hidden rounded-2xl border border-emerald-500/30 bg-[#070D19] shadow-xl shadow-black/40">
        <img
          src={rocketHeroImg}
          alt=""
          className="absolute inset-0 w-full h-full object-cover opacity-80"
        />
        <div
          aria-hidden="true"
          className="absolute inset-0 bg-gradient-to-r from-[#060C18]/75 via-[#070D19]/75 to-[#060C18]/65"
        />
        <div className="relative z-10 px-5 py-6 sm:px-8 sm:py-8 text-center flex flex-col items-center justify-center min-h-[146px] sm:min-h-[176px]">
          <h1
            className="font-display text-2xl sm:text-4xl font-extrabold tracking-tight text-white drop-shadow-[0_2px_10px_rgba(0,0,0,0.8)]"
            style={{ textWrap: 'balance' }}
          >
            {copy.heroTitleLine1}
            <br />
            <span className="bg-gradient-to-r from-[#22D3EE] via-[#16C784] to-[#F5B82E] bg-clip-text text-transparent">
              {copy.heroTitleLine2}
            </span>
          </h1>
          <p className="mt-2 text-xs sm:text-sm font-medium text-slate-200/95">
            {copy.heroSubtitle}
          </p>
        </div>
      </section>

      {/* 4 KPI Cards — Strictly Real Data from Account Signals & Selected Markets */}
      <section className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 sm:gap-3.5">
        <div className="rounded-2xl border border-slate-800/90 bg-[#0B1220] p-3.5 flex flex-col items-center text-center gap-1">
          <span className="w-7 h-7 rounded-lg bg-emerald-500/15 text-[#16C784] flex items-center justify-center">
            <TrendingUp className="w-4 h-4" />
          </span>
          <span className="text-xs text-slate-400">{copy.kpiWinRate}</span>
          <span className="font-mono text-lg sm:text-xl font-extrabold text-white tabular-nums">
            {perf.winRate}%
          </span>
        </div>

        <div className="rounded-2xl border border-slate-800/90 bg-[#0B1220] p-3.5 flex flex-col items-center text-center gap-1">
          <span className="w-7 h-7 rounded-lg bg-amber-500/15 text-[#F5B82E] flex items-center justify-center">
            <Trophy className="w-4 h-4" />
          </span>
          <span className="text-xs text-slate-400">{copy.kpiTotalSignals}</span>
          <span className="font-mono text-lg sm:text-xl font-extrabold text-white tabular-nums">
            {perf.total}
          </span>
        </div>

        <div className="rounded-2xl border border-slate-800/90 bg-[#0B1220] p-3.5 flex flex-col items-center text-center gap-1">
          <span className="w-7 h-7 rounded-lg bg-yellow-500/15 text-[#F5B82E] flex items-center justify-center">
            <DollarSign className="w-4 h-4" />
          </span>
          <span className="text-xs text-slate-400">{copy.kpiTotalProfit}</span>
          <span
            className={`font-mono text-lg sm:text-xl font-extrabold tabular-nums ${
              perf.netPnl >= 0 ? 'text-[#16C784]' : 'text-[#EA3943]'
            }`}
          >
            {perf.netPnl >= 0 ? '+' : '-'}${Math.abs(perf.netPnl).toFixed(2)}
          </span>
        </div>

        <button
          type="button"
          data-testid="kpi-active-market-btn"
          onClick={() => onChangeTab('signals')}
          className="rounded-2xl border border-slate-800/90 bg-[#0B1220] hover:border-[#22D3EE]/50 p-3.5 flex flex-col items-center text-center gap-1 transition cursor-pointer"
        >
          <span className="w-7 h-7 rounded-lg bg-cyan-500/15 text-[#22D3EE] flex items-center justify-center">
            <CalendarCheck className="w-4 h-4" />
          </span>
          <span className="text-xs text-slate-400">{copy.kpiActiveMarket}</span>
          <span className="font-mono text-lg sm:text-xl font-extrabold text-white tabular-nums">
            {selectedSymbols.length} →
          </span>
        </button>
      </section>

      {/* Live Market Analysis Container — Real Live Prices & Directions Only */}
      <section className="rounded-2xl border border-emerald-500/40 bg-gradient-to-b from-[#0B1622] to-[#080F1D] p-4 space-y-3.5 shadow-[0_0_24px_rgba(22,199,132,0.08)]">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <span
              aria-hidden="true"
              className={`w-3 h-3 rounded-full shrink-0 ${
                status?.connected ? 'bg-[#16C784] shadow-[0_0_10px_#16C784]' : 'bg-amber-400'
              }`}
            />
            <div className="min-w-0">
              <h2 className="font-display text-sm sm:text-base font-bold text-white truncate">
                {copy.liveMarketTitle}
              </h2>
              <p className="text-[11px] font-mono text-slate-400 truncate">
                {copy.liveMarketSubtitle} · {openCount} {marketType}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => onChangeTab('signals')}
            className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-bold transition cursor-pointer whitespace-nowrap ${
              aiRunning && isAnalysisPaused
                ? 'border-amber-500/50 bg-amber-500/15 text-[#F5B82E]'
                : aiRunning
                ? 'border-emerald-500/50 bg-emerald-500/15 text-[#16C784]'
                : status?.connected
                ? 'border-cyan-500/40 bg-cyan-500/10 text-[#22D3EE]'
                : 'border-slate-700 bg-slate-900 text-slate-400'
            }`}
          >
            {aiRunning && isAnalysisPaused ? (
              <PauseCircle className="w-3.5 h-3.5" />
            ) : aiRunning ? (
              <ColorSpinner size="sm" />
            ) : (
              <Activity className="w-3.5 h-3.5" />
            )}
            <span>
              {aiRunning && isAnalysisPaused
                ? copy.analysisPausedBadge
                : aiRunning
                ? copy.analyzing
                : status?.connected
                ? copy.feedReady
                : copy.feedOffline}
            </span>
          </button>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
          {liveMarketCards.length === 0 ? (
            <div className="col-span-full rounded-xl border border-dashed border-slate-800 bg-[#050912] py-5 text-center text-xs text-slate-400">
              {status?.connected
                ? 'Select markets in the Signals tab to view live chart rates.'
                : 'Connecting to live PyQuotex market stream...'}
            </div>
          ) : (
            liveMarketCards.map((item) => (
              <button
                key={item.symbol}
                type="button"
                onClick={() => onSelectPairForChart(item.symbol, true)}
                className="rounded-xl border border-slate-800/90 bg-[#070E1B] hover:border-[#22D3EE]/60 px-3 py-2.5 text-center transition cursor-pointer flex flex-col items-center justify-center gap-1 min-w-0"
              >
                <span className="text-xs font-bold text-slate-200 truncate w-full">
                  {item.name.replace(/\s*\(OTC\)/i, '')}
                </span>
                <span
                  className={`font-mono text-sm font-extrabold tabular-nums inline-flex items-center gap-1 ${
                    item.dir === 'UP'
                      ? 'text-[#16C784]'
                      : item.dir === 'DOWN'
                      ? 'text-[#EA3943]'
                      : 'text-slate-300'
                  }`}
                >
                  {item.dir === 'UP' ? (
                    <ArrowUpRight className="w-3.5 h-3.5 shrink-0" />
                  ) : item.dir === 'DOWN' ? (
                    <ArrowDownRight className="w-3.5 h-3.5 shrink-0" />
                  ) : null}
                  <span>{item.price !== null ? formatSymbolPrice(item.price, item.symbol) : '—'}</span>
                </span>
              </button>
            ))
          )}
        </div>
      </section>

      {/* Auto High-Accuracy / Super Sniper CTA Banner */}
      <section className="rounded-2xl border border-amber-500/45 bg-gradient-to-r from-[#281A0C] via-[#17121E] to-[#0D1322] p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3.5 shadow-lg shadow-black/30">
        <div className="flex items-center gap-3.5 min-w-0">
          <div className="w-12 h-12 rounded-2xl bg-gradient-to-br from-rose-500/25 to-amber-500/25 border border-amber-400/40 flex items-center justify-center shrink-0">
            <svg viewBox="0 0 36 36" className="w-8 h-8" aria-hidden="true">
              <circle cx="18" cy="18" r="14" fill="#EA3943" opacity="0.9" />
              <circle cx="18" cy="18" r="9.5" fill="#F8FAFC" />
              <circle cx="18" cy="18" r="5" fill="#EA3943" />
              <path d="M27 9L18 18" stroke="#F5B82E" strokeWidth="2.5" strokeLinecap="round" />
            </svg>
          </div>
          <div className="min-w-0">
            <div className="text-xs font-bold text-white">{copy.autoSniperBadge}</div>
            <div className="font-display text-lg font-extrabold text-[#F5B82E] leading-tight">
              {copy.autoSniperTitle}
            </div>
            <div className="text-[11px] font-mono text-slate-300 truncate">{copy.autoSniperMeta}</div>
          </div>
        </div>

        <button
          type="button"
          data-testid="view-details-signals-btn"
          onClick={() => onChangeTab('signals')}
          className="min-h-[44px] rounded-full bg-gradient-to-r from-[#F5B82E] to-amber-400 hover:brightness-110 active:scale-[0.99] px-5 py-2.5 text-xs sm:text-sm font-extrabold text-slate-950 transition cursor-pointer whitespace-nowrap shrink-0 shadow-md shadow-amber-950/50"
        >
          {copy.viewDetails}
        </button>
      </section>
    </div>
  );
}
