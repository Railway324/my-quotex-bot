import React, { useEffect, useRef, useState } from 'react';
import type { Candle, ChartTimeframe, SignalRecord } from '../engine/types';
import { computeEmaSeries } from '../engine/indicators';
import { formatDhakaTime, getCandleCountdown } from '../engine/timingAndSettlement';

interface CandlestickChartProps {
  symbol: string;
  marketName: string;
  livePrice?: number | null;
  payout?: number | null;
  sourceProvider?: 'otcfeed' | 'biquote';
  stale?: boolean;
  biquoteStatus?: string;
  timeframe: ChartTimeframe;
  onTimeframeChange: (tf: ChartTimeframe) => void;
  candles: Candle[];
  loading: boolean;
  error: string | null;
  delayedMinutes: number;
  activeSignal: SignalRecord | null;
  serverTimeUtcMs: number;
}

const TIMEFRAMES: ChartTimeframe[] = ['1M', '5M', '15M', '30M', '1H'];

function formatPrice(p: number): string {
  if (p >= 1000) return p.toFixed(2);
  if (p >= 100) return p.toFixed(3);
  if (p >= 10) return p.toFixed(4);
  return p.toFixed(5);
}

export const CandlestickChart: React.FC<CandlestickChartProps> = ({
  symbol,
  marketName,
  livePrice,
  payout,
  sourceProvider,
  stale = false,
  biquoteStatus,
  timeframe,
  onTimeframeChange,
  candles,
  loading,
  error,
  delayedMinutes,
  activeSignal,
  serverTimeUtcMs,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const [size, setSize] = useState({ width: 800, height: 360 });
  const clockOffsetRef = useRef(serverTimeUtcMs - Date.now());
  const [nowMs, setNowMs] = useState(serverTimeUtcMs);

  useEffect(() => {
    clockOffsetRef.current = serverTimeUtcMs - Date.now();
    setNowMs(serverTimeUtcMs);
  }, [serverTimeUtcMs]);

  useEffect(() => {
    const id = setInterval(() => {
      setNowMs(Date.now() + clockOffsetRef.current);
    }, 250);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (rect && rect.width > 100) {
        setSize({
          width: Math.floor(rect.width),
          height: rect.width < 520 ? 290 : 370,
        });
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = size.width * dpr;
    canvas.height = size.height * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // Clear canvas
    ctx.fillStyle = '#070C17';
    ctx.fillRect(0, 0, size.width, size.height);

    const visible = candles.slice(-72);
    if (visible.length === 0) {
      const msg = loading
        ? 'Loading OHLC candles...'
        : error ?? 'No OHLC candles available';
      ctx.fillStyle = loading ? '#94a3b8' : error ? '#fcd34d' : '#64748b';
      ctx.font = '13px "Plus Jakarta Sans", sans-serif';
      ctx.textAlign = 'center';

      const maxLineWidth = Math.max(200, size.width - 48);
      const words = msg.split(/\s+/);
      const lines: string[] = [];
      let current = '';
      for (const word of words) {
        const next = current ? `${current} ${word}` : word;
        if (ctx.measureText(next).width <= maxLineWidth) {
          current = next;
        } else {
          if (current) lines.push(current);
          current = word;
        }
      }
      if (current) lines.push(current);

      const lineHeight = 20;
      const startY = size.height / 2 - ((lines.length - 1) * lineHeight) / 2;
      lines.forEach((line, idx) => {
        ctx.fillText(line, size.width / 2, startY + idx * lineHeight);
      });
      return;
    }

    const padLeft = 12;
    const padRight = 76;
    const padTop = 20;
    const padBottom = 30;
    const plotW = Math.max(120, size.width - padLeft - padRight);
    const plotH = Math.max(100, size.height - padTop - padBottom);

    let minPrice = Infinity;
    let maxPrice = -Infinity;
    for (const c of visible) {
      if (c.low < minPrice) minPrice = c.low;
      if (c.high > maxPrice) maxPrice = c.high;
    }
    const priceSpan = Math.max(maxPrice - minPrice, 1e-6);
    minPrice -= priceSpan * 0.08;
    maxPrice += priceSpan * 0.08;
    const totalSpan = maxPrice - minPrice;

    const yFor = (p: number) => padTop + ((maxPrice - p) / totalSpan) * plotH;
    const stepX = plotW / visible.length;
    const candleW = Math.max(3, Math.min(12, stepX * 0.64));

    // Horizontal gridlines & right-side price scale
    ctx.strokeStyle = 'rgba(30, 41, 59, 0.7)';
    ctx.lineWidth = 1;
    ctx.font = '11px "JetBrains Mono", monospace';
    ctx.fillStyle = '#94a3b8';
    ctx.textAlign = 'left';

    const gridRows = 5;
    for (let i = 0; i <= gridRows; i++) {
      const y = padTop + (plotH / gridRows) * i;
      const pVal = maxPrice - (totalSpan / gridRows) * i;
      ctx.beginPath();
      ctx.moveTo(padLeft, y);
      ctx.lineTo(padLeft + plotW, y);
      ctx.stroke();
      ctx.fillText(formatPrice(pVal), padLeft + plotW + 8, y + 4);
    }

    // Vertical time ticks (Dhaka UTC+6)
    ctx.textAlign = 'center';
    const timeStep = Math.max(1, Math.floor(visible.length / 6));
    for (let i = 0; i < visible.length; i += timeStep) {
      const x = padLeft + i * stepX + stepX / 2;
      ctx.strokeStyle = 'rgba(30, 41, 59, 0.45)';
      ctx.beginPath();
      ctx.moveTo(x, padTop);
      ctx.lineTo(x, padTop + plotH);
      ctx.stroke();
      const label = formatDhakaTime(visible[i].time * 1000).slice(0, 5);
      ctx.fillStyle = '#64748b';
      ctx.fillText(label, x, size.height - 10);
    }

    // EMA 6 (cyan) & EMA 18 (gold)
    const closes = visible.map((c) => c.close);
    const ema6 = computeEmaSeries(closes, 6);
    const ema18 = computeEmaSeries(closes, 18);

    const drawEma = (series: number[], color: string) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      series.forEach((v, idx) => {
        const x = padLeft + idx * stepX + stepX / 2;
        const y = yFor(v);
        if (idx === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.stroke();
    };
    drawEma(ema18, 'rgba(245, 184, 46, 0.75)');
    drawEma(ema6, 'rgba(34, 211, 238, 0.85)');

    // Candlesticks
    visible.forEach((c, idx) => {
      const cx = padLeft + idx * stepX + stepX / 2;
      const isBull = c.close >= c.open;
      const color = isBull ? '#16C784' : '#EA3943';

      const yHigh = yFor(c.high);
      const yLow = yFor(c.low);
      const yOpen = yFor(c.open);
      const yClose = yFor(c.close);

      // Wick
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.25;
      ctx.beginPath();
      ctx.moveTo(cx, yHigh);
      ctx.lineTo(cx, yLow);
      ctx.stroke();

      // Body
      const bodyTop = Math.min(yOpen, yClose);
      const bodyHeight = Math.max(1.5, Math.abs(yClose - yOpen));
      ctx.fillStyle = color;
      ctx.fillRect(cx - candleW / 2, bodyTop, candleW, bodyHeight);
    });

    // Entry marker for active/recent signal matching this symbol
    if (activeSignal && activeSignal.symbol === symbol) {
      const tfSec =
        timeframe === '1M'
          ? 60
          : timeframe === '5M'
          ? 300
          : timeframe === '15M'
          ? 900
          : timeframe === '30M'
          ? 1800
          : 3600;
      const bucketStart = Math.floor(activeSignal.entryTime / tfSec) * tfSec;
      const matchIdx = visible.findIndex((c) => c.time === bucketStart);
      if (matchIdx >= 0) {
        const mc = visible[matchIdx];
        const mx = padLeft + matchIdx * stepX + stepX / 2;
        const my =
          activeSignal.direction === 'UP' ? yFor(mc.low) + 14 : yFor(mc.high) - 14;
        const markerColor = activeSignal.direction === 'UP' ? '#16C784' : '#EA3943';

        ctx.fillStyle = markerColor;
        ctx.beginPath();
        if (activeSignal.direction === 'UP') {
          ctx.moveTo(mx, my - 9);
          ctx.lineTo(mx - 6, my + 2);
          ctx.lineTo(mx + 6, my + 2);
        } else {
          ctx.moveTo(mx, my + 9);
          ctx.lineTo(mx - 6, my - 2);
          ctx.lineTo(mx + 6, my - 2);
        }
        ctx.closePath();
        ctx.fill();

        ctx.font = '600 10px "JetBrains Mono", monospace';
        ctx.fillStyle = '#F5B82E';
        ctx.textAlign = 'center';
        ctx.fillText(
          `ENTRY ${activeSignal.direction}`,
          mx,
          activeSignal.direction === 'UP' ? my + 14 : my - 12
        );
      }
    }

    // Current price dashed line
    const last = visible[visible.length - 1];
    const lastY = yFor(last.close);
    ctx.setLineDash([4, 4]);
    ctx.strokeStyle = last.close >= last.open ? 'rgba(22,199,132,0.55)' : 'rgba(234,57,67,0.55)';
    ctx.beginPath();
    ctx.moveTo(padLeft, lastY);
    ctx.lineTo(padLeft + plotW, lastY);
    ctx.stroke();
    ctx.setLineDash([]);

    // Price label pill on right axis
    ctx.fillStyle = last.close >= last.open ? '#16C784' : '#EA3943';
    ctx.fillRect(padLeft + plotW + 3, lastY - 9, padRight - 6, 18);
    ctx.fillStyle = '#050912';
    ctx.font = '700 10px "JetBrains Mono", monospace';
    ctx.textAlign = 'left';
    ctx.fillText(formatPrice(last.close), padLeft + plotW + 7, lastY + 3.5);

    // Crosshair hover line
    if (hoverIdx !== null && visible[hoverIdx]) {
      const hx = padLeft + hoverIdx * stepX + stepX / 2;
      ctx.strokeStyle = 'rgba(245, 184, 46, 0.4)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(hx, padTop);
      ctx.lineTo(hx, padTop + plotH);
      ctx.stroke();
    }
  }, [candles, size, hoverIdx, loading, error, activeSignal, symbol, timeframe]);

  const visible = candles.slice(-72);
  const inspectedCandle =
    hoverIdx !== null && visible[hoverIdx]
      ? visible[hoverIdx]
      : visible[visible.length - 1] ?? null;

  const displayPrice =
    inspectedCandle?.close ?? (typeof livePrice === 'number' && livePrice > 0 ? livePrice : null);

  const handleMouseMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const plotW = Math.max(120, size.width - 12 - 76);
    if (x < 12 || x > 12 + plotW || visible.length === 0) {
      setHoverIdx(null);
      return;
    }
    const idx = Math.min(
      visible.length - 1,
      Math.max(0, Math.floor(((x - 12) / plotW) * visible.length))
    );
    setHoverIdx(idx);
  };

  return (
    <section
      aria-label="Live OTCFeed Candlestick Chart"
      className="rounded-2xl border border-slate-800/90 bg-gradient-to-b from-[#0C1526] to-[#080F1D] p-4 shadow-lg shadow-black/30"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-800/80">
        <div>
          <div className="flex flex-wrap items-center gap-2.5">
            <h2 className="font-display text-lg font-extrabold text-white tracking-tight">
              {marketName}
            </h2>
            {displayPrice !== null && (
              <span className="text-sm sm:text-base font-mono font-bold text-cyan-300 tabular-nums">
                {formatPrice(displayPrice)}
              </span>
            )}
            {typeof payout === 'number' && payout > 0 && (
              <span className="rounded-md bg-amber-500/15 border border-amber-400/30 px-2 py-0.5 text-xs font-mono font-extrabold text-[#F5B82E] tabular-nums">
                Payout {payout}%
              </span>
            )}
          </div>
          <p className="mt-0.5 text-xs text-slate-300">
            1-Minute Trade Chart
            {sourceProvider === 'biquote' ? (
              <>
                <span className="mx-1.5 text-slate-600">·</span>
                <span
                  className={
                    biquoteStatus === 'OFFLINE' || stale
                      ? 'text-[#EA3943] font-semibold'
                      : 'text-cyan-300 font-semibold'
                  }
                >
                  {biquoteStatus === 'OFFLINE'
                    ? 'Biquote Offline'
                    : stale
                    ? 'Biquote Stale Quote'
                    : 'Biquote SignalR Live'}
                </span>
              </>
            ) : delayedMinutes > 0 ? (
              <>
                <span className="mx-1.5 text-slate-600">·</span>
                <span className="text-amber-300 font-medium">
                  {delayedMinutes}m Preview Chart (Free Plan 5/day limit · Live price shown above)
                </span>
              </>
            ) : (
              <>
                <span className="mx-1.5 text-slate-600">·</span>
                <span className="text-[#16C784] font-semibold">Live 0m Feed</span>
              </>
            )}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {(() => {
            const tfSec =
              timeframe === '1M'
                ? 60
                : timeframe === '5M'
                ? 300
                : timeframe === '15M'
                ? 900
                : timeframe === '30M'
                ? 1800
                : 3600;
            const timer1m = getCandleCountdown(nowMs, 60);
            const timerActive = getCandleCountdown(nowMs, tfSec);
            return (
              <div
                data-testid="chart-candle-timer"
                className={`rounded-xl border px-3 py-1.5 font-mono tabular-nums flex items-center gap-2 ${
                  timer1m.inConfirmWindow
                    ? 'border-[#F5B82E]/70 bg-amber-500/15 text-[#F5B82E]'
                    : 'border-cyan-500/40 bg-[#050912] text-cyan-300'
                }`}
              >
                <span className="text-[10px] uppercase tracking-wider text-slate-400">
                  {timeframe === '1M' ? 'Candle Timer' : `${timeframe} / 1M Timer`}
                </span>
                <strong className="text-sm sm:text-base font-extrabold">
                  {timeframe === '1M'
                    ? timer1m.formatted
                    : `${timerActive.formatted} (${timer1m.remainingSec}s)`}
                </strong>
                {timer1m.inConfirmWindow && (
                  <span className="text-[10px] font-bold uppercase text-amber-200">
                    Entry Zone
                  </span>
                )}
              </div>
            );
          })()}

          <div className="flex items-center gap-1 rounded-xl bg-[#050912] p-1 border border-slate-800">
            {TIMEFRAMES.map((tf) => (
              <button
                key={tf}
                type="button"
                onClick={() => onTimeframeChange(tf)}
                className={`min-h-[34px] px-3 text-xs font-mono font-bold rounded-lg transition-all whitespace-nowrap shrink-0 cursor-pointer ${
                  timeframe === tf
                    ? 'bg-gradient-to-r from-[#F5B82E] to-orange-500 text-slate-950 shadow-md shadow-amber-950/40'
                    : 'text-slate-300 hover:text-cyan-300 hover:bg-cyan-500/10'
                }`}
              >
                {tf}
              </button>
            ))}
          </div>
        </div>
      </div>

      {inspectedCandle && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 py-2 text-xs font-mono text-slate-300 tabular-nums">
          <span className="text-slate-400">
            UTC+6 {formatDhakaTime(inspectedCandle.time * 1000)}
          </span>
          <span>
            O <strong className="text-white">{formatPrice(inspectedCandle.open)}</strong>
          </span>
          <span>
            H <strong className="text-[#16C784]">{formatPrice(inspectedCandle.high)}</strong>
          </span>
          <span>
            L <strong className="text-[#EA3943]">{formatPrice(inspectedCandle.low)}</strong>
          </span>
          <span>
            C{' '}
            <strong
              className={
                inspectedCandle.close >= inspectedCandle.open
                  ? 'text-[#16C784]'
                  : 'text-[#EA3943]'
              }
            >
              {formatPrice(inspectedCandle.close)}
            </strong>
          </span>
          <span className="text-slate-500">
            {inspectedCandle.complete ? 'Closed Bar' : 'Forming Bar'}
          </span>
        </div>
      )}

      <div ref={containerRef} className="relative w-full overflow-hidden rounded-lg border border-slate-800/70">
        <canvas
          ref={canvasRef}
          data-testid="otc-candlestick-canvas"
          style={{ width: size.width, height: size.height }}
          className="block w-full cursor-crosshair"
          onMouseMove={handleMouseMove}
          onMouseLeave={() => setHoverIdx(null)}
        />
      </div>
    </section>
  );
};
