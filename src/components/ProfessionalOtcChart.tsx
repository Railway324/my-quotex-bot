import React, { Component, useEffect, useMemo, useRef, useState } from 'react';
import {
  CandlestickSeries,
  ColorType,
  CrosshairMode,
  LineStyle,
  TickMarkType,
  createChart,
  createSeriesMarkers,
  type IChartApi,
  type IPriceLine,
  type ISeriesApi,
  type ISeriesMarkersPluginApi,
  type SeriesMarker,
  type Time,
  type UTCTimestamp,
} from 'lightweight-charts';
import { RefreshCw } from 'lucide-react';
import {
  PYQUOTEX_PERIOD_TO_TF,
  PYQUOTEX_SUPPORTED_PERIODS,
  formatUtc6,
  type PyQuotexNormalizedCandle,
} from '../engine/pyquotex';
import type { MarketStructureAnalysis } from '../engine/pyquotexStructure';
import {
  formatSymbolPrice,
  sanitizeCandlesForChart,
  summarizeMarketStats,
} from '../engine/otcAnalysisScheduler';
import type { SavedOtcSignal } from '../services/firebaseClient';

interface ErrorBoundaryState {
  hasError: boolean;
}

class ChartErrorBoundary extends Component<
  { children: React.ReactNode; onRetry: () => void },
  ErrorBoundaryState
> {
  state: ErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(): ErrorBoundaryState {
    return { hasError: true };
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="h-[360px] rounded-xl border border-slate-800 bg-[#070D19] flex flex-col items-center justify-center gap-3 text-center px-6">
          <div className="text-sm font-semibold text-slate-200">
            Chart paused due to a rendering hiccup.
          </div>
          <button
            type="button"
            onClick={() => {
              this.setState({ hasError: false });
              this.props.onRetry();
            }}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#22D3EE] px-4 py-2 text-xs font-bold text-slate-950 cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Reload Chart
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

interface ProfessionalOtcChartProps {
  symbol: string;
  marketName: string;
  period: number;
  onChangePeriod: (period: number) => void;
  candles: PyQuotexNormalizedCandle[];
  livePrice: number | null;
  priceTickDir: 'UP' | 'DOWN' | 'FLAT';
  structure: MarketStructureAnalysis | null;
  signals: SavedOtcSignal[];
  loading: boolean;
  error: string | null;
  payout: number | null;
  isVisible?: boolean;
  compactMode?: boolean;
  onReload: () => void;
}

const DHAKA_OFFSET_SEC = 6 * 3600;
const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function formatDhakaTimeLabel(timeSec: number): string {
  if (!Number.isFinite(timeSec) || timeSec <= 0) return '';
  return formatUtc6(Math.floor(timeSec));
}

export function formatDhakaTickMark(timeSec: number, tickMarkType: TickMarkType): string {
  if (!Number.isFinite(timeSec) || timeSec <= 0) return '';
  const d = new Date((Math.floor(timeSec) + DHAKA_OFFSET_SEC) * 1000);
  const pad = (n: number) => String(n).padStart(2, '0');
  if (tickMarkType === TickMarkType.Year) {
    return String(d.getUTCFullYear());
  }
  if (tickMarkType === TickMarkType.Month) {
    return `${MONTH_NAMES[d.getUTCMonth()] ?? ''} ${d.getUTCFullYear()}`;
  }
  if (tickMarkType === TickMarkType.DayOfMonth) {
    return `${pad(d.getUTCDate())} ${MONTH_NAMES[d.getUTCMonth()] ?? ''}`;
  }
  if (tickMarkType === TickMarkType.TimeWithSeconds) {
    return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
  }
  return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}

export function ProfessionalOtcChart(props: ProfessionalOtcChartProps) {
  const {
    symbol,
    marketName,
    period,
    onChangePeriod,
    candles,
    livePrice,
    priceTickDir,
    structure,
    signals,
    loading,
    error,
    payout,
    isVisible = true,
    compactMode = false,
    onReload,
  } = props;

  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const seriesRef = useRef<ISeriesApi<'Candlestick'> | null>(null);
  const markersRef = useRef<ISeriesMarkersPluginApi<Time> | null>(null);
  const supportLineRef = useRef<IPriceLine | null>(null);
  const resistanceLineRef = useRef<IPriceLine | null>(null);
  const entryLineRef = useRef<IPriceLine | null>(null);
  const lastLoadedMetaRef = useRef<{
    symbol: string;
    period: number;
    firstTime: number;
    length: number;
    lastTime: number;
    closedTailSig: string;
  } | null>(null);
  const [hoverInfo, setHoverInfo] = useState<{
    time: string;
    o: number;
    h: number;
    l: number;
    c: number;
  } | null>(null);

  const safeCandles = useMemo(() => sanitizeCandlesForChart(candles), [candles]);
  const symbolSignals = useMemo(
    () => signals.filter((s) => s.symbol === symbol),
    [signals, symbol]
  );
  const marketStats = useMemo(() => summarizeMarketStats(signals, symbol), [signals, symbol]);
  const activePendingSignal = useMemo(
    () => symbolSignals.find((s) => s.finalOutcome === 'PENDING') ?? null,
    [symbolSignals]
  );

  // Create single persistent chart instance once so market switching never flickers or crashes
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const chart = createChart(el, {
      width: el.clientWidth || 800,
      height: el.clientHeight || 390,
      layout: {
        background: { type: ColorType.Solid, color: '#070D19' },
        textColor: '#94A3B8',
        fontFamily: "'JetBrains Mono', monospace",
        fontSize: 11,
      },
      grid: {
        vertLines: { color: 'rgba(51, 65, 85, 0.25)' },
        horzLines: { color: 'rgba(51, 65, 85, 0.25)' },
      },
      crosshair: {
        mode: CrosshairMode.Normal,
        vertLine: { color: 'rgba(34, 211, 238, 0.45)', style: LineStyle.Dashed },
        horzLine: { color: 'rgba(34, 211, 238, 0.45)', style: LineStyle.Dashed },
      },
      localization: {
        timeFormatter: (time: Time) => (typeof time === 'number' ? formatDhakaTimeLabel(time) : ''),
      },
      rightPriceScale: {
        borderColor: 'rgba(51, 65, 85, 0.5)',
        scaleMargins: { top: 0.12, bottom: 0.14 },
      },
      timeScale: {
        borderColor: 'rgba(51, 65, 85, 0.5)',
        timeVisible: true,
        secondsVisible: true,
        rightOffset: 6,
        tickMarkFormatter: (time: Time, tickMarkType: TickMarkType) =>
          typeof time === 'number' ? formatDhakaTickMark(time, tickMarkType) : null,
      },
      handleScroll: { mouseWheel: true, pressedMouseMove: true, horzTouchDrag: true, vertTouchDrag: false },
      handleScale: { axisPressedMouseMove: true, mouseWheel: true, pinch: true },
    });

    const series = chart.addSeries(CandlestickSeries, {
      upColor: '#16C784',
      downColor: '#EA3943',
      borderVisible: false,
      wickUpColor: '#16C784',
      wickDownColor: '#EA3943',
      lastValueVisible: true,
      priceLineVisible: true,
      priceLineStyle: LineStyle.Dotted,
      priceLineColor: '#F5B82E',
      priceFormat: {
        type: 'price',
        precision: 5,
        minMove: 0.00001,
      },
    });

    const markersPlugin = createSeriesMarkers<Time>(series, []);

    chartRef.current = chart;
    seriesRef.current = series;
    markersRef.current = markersPlugin;
    lastLoadedMetaRef.current = null;

    chart.subscribeCrosshairMove((param) => {
      if (!param.time || !param.seriesData) {
        setHoverInfo(null);
        return;
      }
      const bar = param.seriesData.get(series) as
        | { open: number; high: number; low: number; close: number }
        | undefined;
      if (!bar) {
        setHoverInfo(null);
        return;
      }
      const tSec = typeof param.time === 'number' ? param.time : 0;
      setHoverInfo({
        time: tSec > 0 ? formatDhakaTimeLabel(tSec) : '',
        o: bar.open,
        h: bar.high,
        l: bar.low,
        c: bar.close,
      });
    });

    let lastObservedWidth = el.clientWidth || 0;
    const ro = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (rect && rect.width > 0 && rect.height > 0 && chartRef.current) {
        const nextW = Math.floor(rect.width);
        const nextH = Math.floor(rect.height);
        chartRef.current.applyOptions({
          width: nextW,
          height: nextH,
        });
        const meta = lastLoadedMetaRef.current;
        if (Math.abs(nextW - lastObservedWidth) >= 40 && meta && meta.length > 0 && meta.length <= 80) {
          chartRef.current.timeScale().fitContent();
        }
        lastObservedWidth = nextW;
      }
    });
    ro.observe(el);

    return () => {
      ro.disconnect();
      supportLineRef.current = null;
      resistanceLineRef.current = null;
      entryLineRef.current = null;
      markersRef.current = null;
      seriesRef.current = null;
      chartRef.current = null;
      lastLoadedMetaRef.current = null;
      chart.remove();
    };
  }, []);

  // Snap chart dimensions when returning from Console tab
  useEffect(() => {
    if (!isVisible) return;
    const id = requestAnimationFrame(() => {
      const el = containerRef.current;
      const chart = chartRef.current;
      if (el && chart && el.clientWidth > 0 && el.clientHeight > 0) {
        chart.applyOptions({
          width: Math.floor(el.clientWidth),
          height: Math.floor(el.clientHeight),
        });
      }
    });
    return () => cancelAnimationFrame(id);
  }, [isVisible]);

  // Full setData on symbol/period/history reload; smooth series.update() on 1-second live ticks
  useEffect(() => {
    const series = seriesRef.current;
    if (!series) return;

    if (safeCandles.length === 0) {
      series.setData([]);
      lastLoadedMetaRef.current = null;
      return;
    }

    const first = safeCandles[0];
    const last = safeCandles[safeCandles.length - 1];
    const prev = lastLoadedMetaRef.current;

    const closedTailSig = safeCandles
      .slice(Math.max(0, safeCandles.length - 6), Math.max(0, safeCandles.length - 1))
      .map((c) => `${c.time}:${c.open}:${c.high}:${c.low}:${c.close}`)
      .join('|');
    const prevClosedUnchanged =
      prev !== null &&
      safeCandles.length === prev.length &&
      closedTailSig === prev.closedTailSig;

    const canIncrementalUpdate =
      prev !== null &&
      prev.symbol === symbol &&
      prev.period === period &&
      prev.firstTime === first.time &&
      last.time >= prev.lastTime &&
      (prevClosedUnchanged ||
        (safeCandles.length === prev.length + 1 &&
          safeCandles.length >= 2 &&
          safeCandles
            .slice(Math.max(0, safeCandles.length - 7), Math.max(0, safeCandles.length - 2))
            .map((c) => `${c.time}:${c.open}:${c.high}:${c.low}:${c.close}`)
            .join('|') === prev.closedTailSig));

    if (canIncrementalUpdate) {
      try {
        if (safeCandles.length === prev.length + 1 && safeCandles.length >= 2) {
          const prevClosed = safeCandles[safeCandles.length - 2];
          series.update({
            time: prevClosed.time as UTCTimestamp,
            open: prevClosed.open,
            high: prevClosed.high,
            low: prevClosed.low,
            close: prevClosed.close,
          });
        }
        series.update({
          time: last.time as UTCTimestamp,
          open: last.open,
          high: last.high,
          low: last.low,
          close: last.close,
        });
        series.applyOptions({
          priceLineColor: last.close >= last.open ? '#16C784' : '#EA3943',
        });
        lastLoadedMetaRef.current = {
          symbol,
          period,
          firstTime: first.time,
          length: safeCandles.length,
          lastTime: last.time,
          closedTailSig,
        };
        return;
      } catch {
        // Fallback to full setData if timestamp order shifted
      }
    }

    const precision = symbol.toUpperCase().includes('JPY') || last.close >= 100 ? 3 : last.close >= 10 ? 4 : 5;
    series.applyOptions({
      priceLineColor: last.close >= last.open ? '#16C784' : '#EA3943',
      priceFormat: {
        type: 'price',
        precision,
        minMove: Number((10 ** -precision).toFixed(precision)),
      },
    });
    series.setData(
      safeCandles.map((c) => ({
        time: c.time as UTCTimestamp,
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
      }))
    );
    if (
      !prev ||
      prev.symbol !== symbol ||
      prev.period !== period ||
      first.time < prev.firstTime ||
      (prev.length <= 3 && safeCandles.length > prev.length + 1)
    ) {
      chartRef.current?.timeScale().fitContent();
    }
    lastLoadedMetaRef.current = {
      symbol,
      period,
      firstTime: first.time,
      length: safeCandles.length,
      lastTime: last.time,
      closedTailSig,
    };
  }, [safeCandles, period, symbol]);

  // Update markers (HH/HL/LH/LL + ✓ entry ticks) and S/R price lines independently of 1s ticks
  useEffect(() => {
    const series = seriesRef.current;
    const markersPlugin = markersRef.current;
    if (!series || !markersPlugin) return;

    if (safeCandles.length === 0) {
      markersPlugin.setMarkers([]);
      return;
    }

    const candleTimes = new Set(safeCandles.map((c) => c.time));
    const minT = safeCandles[0].time;
    const maxT = safeCandles[safeCandles.length - 1].time;

    const nextMarkers: SeriesMarker<Time>[] = [];

    // HH / HL / LH / LL recent swing structure labels
    if (structure?.swings) {
      for (const sw of structure.swings.slice(-8)) {
        if (!candleTimes.has(sw.time)) continue;
        nextMarkers.push({
          time: sw.time as UTCTimestamp,
          position: sw.kind === 'HIGH' ? 'aboveBar' : 'belowBar',
          color: sw.label === 'HH' || sw.label === 'HL' ? '#16C784' : '#F43F5E',
          shape: sw.kind === 'HIGH' ? 'arrowDown' : 'arrowUp',
          text: sw.label,
        });
      }
    }

    // Signal checkmark ticks (✓ CALL / ✓ PUT + MTG) plotted directly on candles
    for (const sig of symbolSignals) {
      const snappedTime = safeCandles.reduce<number | null>((best, c) => {
        if (c.time < minT || c.time > maxT + period) return best;
        if (c.time === sig.entryTimeSec) return c.time;
        if (Math.abs(c.time - sig.entryTimeSec) <= period) return c.time;
        return best;
      }, null);

      if (snappedTime !== null) {
        const isCall = sig.direction === 'CALL';
        const outcomeTag =
          sig.finalOutcome === 'DIRECT_WIN' || sig.finalOutcome === 'MTG_WIN'
            ? ' WIN'
            : sig.finalOutcome === 'LOSS'
            ? ' LOSS'
            : sig.finalOutcome === 'DRAW'
            ? ' DRAW'
            : '';
        nextMarkers.push({
          time: snappedTime as UTCTimestamp,
          position: isCall ? 'belowBar' : 'aboveBar',
          color: isCall ? '#22D3EE' : '#F5B82E',
          shape: 'circle',
          text: `✓ ${isCall ? 'CALL' : 'PUT'}${outcomeTag}`,
        });
      }
    }

    nextMarkers.sort((a, b) => Number(a.time) - Number(b.time));
    markersPlugin.setMarkers(nextMarkers);

    // Clear and re-apply Support / Resistance / Latest Signal Entry lines
    if (supportLineRef.current) {
      series.removePriceLine(supportLineRef.current);
      supportLineRef.current = null;
    }
    if (resistanceLineRef.current) {
      series.removePriceLine(resistanceLineRef.current);
      resistanceLineRef.current = null;
    }
    if (entryLineRef.current) {
      series.removePriceLine(entryLineRef.current);
      entryLineRef.current = null;
    }

    if (structure?.supportLevel != null && Number.isFinite(structure.supportLevel)) {
      supportLineRef.current = series.createPriceLine({
        price: structure.supportLevel,
        color: '#16C784',
        lineWidth: 1,
        lineStyle: LineStyle.Dashed,
        axisLabelVisible: true,
        title: 'Support',
      });
    }
    if (structure?.resistanceLevel != null && Number.isFinite(structure.resistanceLevel)) {
      resistanceLineRef.current = series.createPriceLine({
        price: structure.resistanceLevel,
        color: '#EA3943',
        lineWidth: 1,
        lineStyle: LineStyle.Dashed,
        axisLabelVisible: true,
        title: 'Resistance',
      });
    }
    // Show dotted entry line ONLY while a signal is actively running (PENDING)
    if (activePendingSignal && Number.isFinite(activePendingSignal.entryPrice)) {
      entryLineRef.current = series.createPriceLine({
        price: activePendingSignal.entryPrice,
        color: '#F5B82E',
        lineWidth: 1,
        lineStyle: LineStyle.Dotted,
        axisLabelVisible: true,
        title: `✓ ${activePendingSignal.direction} (Live)`,
      });
    }
  }, [safeCandles.length, structure, symbolSignals, activePendingSignal, period, symbol]);

  const activePrice = livePrice ?? (safeCandles.length > 0 ? safeCandles[safeCandles.length - 1].close : null);

  return (
    <section
      id="chart-section"
      data-testid="professional-otc-chart"
      className={compactMode ? 'space-y-2.5' : 'rounded-2xl border border-slate-800/90 bg-[#0B1220] p-4 sm:p-5 space-y-3'}
    >
      {/* Chart Top Bar (hidden in compactMode when parent view already renders Pair + Timeframes) */}
      {!compactMode && (
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 min-w-0">
            <h2 className="font-display text-lg sm:text-xl font-extrabold text-white truncate">
              {marketName || symbol}
            </h2>
            <span
              className={`font-mono text-lg font-bold tabular-nums ${
                priceTickDir === 'UP'
                  ? 'text-[#16C784]'
                  : priceTickDir === 'DOWN'
                  ? 'text-[#EA3943]'
                  : 'text-[#F5B82E]'
              }`}
            >
              {formatSymbolPrice(activePrice, symbol)}
            </span>
            <span className="text-xs text-slate-400 font-mono">
              {payout != null ? `${payout}% payout` : 'Live feed'}
              {structure ? ` · ${structure.trendLabel}` : ''}
              {safeCandles.length > 0 ? ` · ${safeCandles.length} bars` : ''}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {PYQUOTEX_SUPPORTED_PERIODS.map((p) => {
              const label = PYQUOTEX_PERIOD_TO_TF[p].toUpperCase();
              const active = period === p;
              return (
                <button
                  key={p}
                  type="button"
                  onClick={() => onChangePeriod(p)}
                  className={`rounded-lg px-2.5 py-1.5 font-mono text-xs font-semibold transition cursor-pointer whitespace-nowrap shrink-0 ${
                    active
                      ? 'bg-[#22D3EE] text-slate-950'
                      : 'bg-[#050912] text-slate-400 border border-slate-800 hover:text-white hover:border-slate-600'
                  }`}
                >
                  {label}
                </button>
              );
            })}
            <button
              type="button"
              aria-label="Reload Chart"
              onClick={onReload}
              className="rounded-lg border border-slate-800 bg-[#050912] p-1.5 text-slate-400 hover:text-white hover:border-slate-600 transition cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </div>
      )}

      {/* Per-Market Signal Stats Strip */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-800/80 bg-[#050912]/80 px-3 py-2 text-xs font-mono tabular-nums">
        <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1">
          <span className="text-slate-400">
            Signals: <strong className="text-white">{marketStats.total}</strong>
          </span>
          <span className="text-slate-400">
            Win: <strong className="text-[#16C784]">{marketStats.wins}</strong>
          </span>
          <span className="text-slate-400">
            Loss: <strong className="text-[#EA3943]">{marketStats.losses}</strong>
          </span>
          <span className="text-slate-400">
            Draw: <strong className="text-slate-200">{marketStats.draws}</strong>
          </span>
          {marketStats.pending > 0 && (
            <span className="text-amber-300 font-semibold">
              Live: {marketStats.pending}
            </span>
          )}
        </div>
        <div className="flex items-center gap-2">
          {activePendingSignal && (
            <span className="text-[#F5B82E] font-semibold">
              ✓ {activePendingSignal.direction} @ {formatSymbolPrice(activePendingSignal.entryPrice, symbol)}
            </span>
          )}
          {compactMode && (
            <button
              type="button"
              aria-label="Reload Chart"
              onClick={onReload}
              className="rounded-lg border border-slate-800 bg-[#0B1220] p-1 text-slate-400 hover:text-white hover:border-slate-600 transition cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            </button>
          )}
        </div>
      </div>

      {/* Live OHLC Readout Strip */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-mono text-slate-400 min-h-[18px]">
        {hoverInfo ? (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 tabular-nums">
            <span className="text-slate-300">{hoverInfo.time}</span>
            <span>O {formatSymbolPrice(hoverInfo.o, symbol)}</span>
            <span>H {formatSymbolPrice(hoverInfo.h, symbol)}</span>
            <span>L {formatSymbolPrice(hoverInfo.l, symbol)}</span>
            <span className={hoverInfo.c >= hoverInfo.o ? 'text-[#16C784]' : 'text-[#EA3943]'}>
              C {formatSymbolPrice(hoverInfo.c, symbol)}
            </span>
          </div>
        ) : (
          <span>Hover or drag chart to inspect candles · Scroll to zoom</span>
        )}
      </div>

      {/* Canvas Container */}
      <ChartErrorBoundary onRetry={onReload}>
        <div className="relative rounded-xl overflow-hidden border border-slate-800/90 bg-[#070D19]">
          <div ref={containerRef} className="w-full h-[340px] sm:h-[400px]" />
          {loading && safeCandles.length === 0 && (
            <div className="absolute inset-0 z-20 bg-[#070D19]/85 flex items-center justify-center text-xs font-mono text-slate-400">
              Loading live candlesticks for {marketName || symbol}...
            </div>
          )}
          {!loading && safeCandles.length === 0 && (
            <div className="absolute inset-0 z-20 bg-[#070D19]/92 flex flex-col items-center justify-center text-center px-6 gap-2">
              <div className="text-sm font-semibold text-slate-200">
                {!symbol
                  ? 'Select a market below to load live candlesticks'
                  : error || 'Waiting for live market candles...'}
              </div>
              <p className="text-xs text-slate-400 max-w-md">
                {!symbol
                  ? 'No markets are pre-selected on startup to keep server load low. Pick any ≥77% market in Select Markets.'
                  : 'Missing candles are never fabricated. Check connection status inside the Console tab if live data is paused.'}
              </p>
            </div>
          )}
        </div>
      </ChartErrorBoundary>
    </section>
  );
}
