import React, { useMemo } from 'react';
import type { PyQuotexNormalizedCandle } from '../engine/pyquotex';
import type { MarketStructureAnalysis, SwingPoint } from '../engine/pyquotexStructure';

interface PyQuotexStructureChartProps {
  candles: PyQuotexNormalizedCandle[];
  structure: MarketStructureAnalysis | null;
  livePrice: number | null;
}

export function PyQuotexStructureChart({
  candles,
  structure,
  livePrice,
}: PyQuotexStructureChartProps) {
  const width = 980;
  const height = 290;
  const padLeft = 12;
  const padRight = 84;
  const padTop = 26;
  const padBottom = 26;

  const { minLow, maxHigh, visibleSwings } = useMemo(() => {
    const lows = candles.map((c) => c.low);
    const highs = candles.map((c) => c.high);
    if (typeof livePrice === 'number' && Number.isFinite(livePrice)) {
      lows.push(livePrice);
      highs.push(livePrice);
    }
    if (structure?.supportLevel != null) lows.push(structure.supportLevel);
    if (structure?.resistanceLevel != null) highs.push(structure.resistanceLevel);

    const lo = lows.length ? Math.min(...lows) : 0;
    const hi = highs.length ? Math.max(...highs) : 1;
    const padding = (hi - lo) * 0.08 || 0.0001;

    const firstTime = candles[0]?.time ?? 0;
    const timeToIdx = new Map<number, number>();
    candles.forEach((c, i) => timeToIdx.set(c.time, i));

    const mapped: Array<SwingPoint & { chartIdx: number }> = [];
    for (const s of structure?.swings ?? []) {
      if (s.time < firstTime) continue;
      const chartIdx = timeToIdx.get(s.time);
      if (chartIdx !== undefined) {
        mapped.push({ ...s, chartIdx });
      }
    }

    return {
      minLow: lo - padding,
      maxHigh: hi + padding,
      visibleSwings: mapped,
    };
  }, [candles, structure, livePrice]);

  const span = Math.max(maxHigh - minLow, 1e-6);
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;
  const y = (price: number) => padTop + plotH - ((price - minLow) / span) * plotH;
  const slot = plotW / Math.max(candles.length, 1);
  const bodyW = Math.max(3.5, Math.min(14, slot * 0.6));

  const gridLevels = [0.2, 0.4, 0.6, 0.8].map((r) => minLow + span * r);
  const activePrice =
    typeof livePrice === 'number' && Number.isFinite(livePrice)
      ? livePrice
      : candles[candles.length - 1]?.close ?? null;

  return (
    <div className="space-y-2">
      <div
        data-testid="pyquotex-structure-chart"
        className="w-full rounded-xl border border-slate-800 bg-[#050912] p-2 overflow-hidden"
      >
        <svg viewBox={`0 0 ${width} ${height}`} className="w-full h-56 sm:h-72 block">
          {/* Subtle horizontal price grid */}
          {gridLevels.map((lvl) => (
            <g key={lvl}>
              <line
                x1={padLeft}
                y1={y(lvl)}
                x2={width - padRight}
                y2={y(lvl)}
                stroke="#1e293b"
                strokeWidth="1"
              />
              <text
                x={width - padRight + 6}
                y={y(lvl) + 3}
                fill="#64748b"
                fontSize="10"
                fontFamily="monospace"
              >
                {lvl.toFixed(5)}
              </text>
            </g>
          ))}

          {/* Resistance level */}
          {structure?.resistanceLevel != null && (
            <g>
              <line
                x1={padLeft}
                y1={y(structure.resistanceLevel)}
                x2={width - padRight}
                y2={y(structure.resistanceLevel)}
                stroke="#EA3943"
                strokeDasharray="5 4"
                strokeWidth="1.2"
                opacity="0.7"
              />
              <text
                x={padLeft + 4}
                y={Math.max(12, y(structure.resistanceLevel) - 4)}
                fill="#fca5a5"
                fontSize="10"
                fontWeight="bold"
                fontFamily="monospace"
              >
                R {structure.resistanceLevel.toFixed(5)}
              </text>
            </g>
          )}

          {/* Support level */}
          {structure?.supportLevel != null && (
            <g>
              <line
                x1={padLeft}
                y1={y(structure.supportLevel)}
                x2={width - padRight}
                y2={y(structure.supportLevel)}
                stroke="#16C784"
                strokeDasharray="5 4"
                strokeWidth="1.2"
                opacity="0.7"
              />
              <text
                x={padLeft + 4}
                y={Math.min(height - 8, y(structure.supportLevel) + 12)}
                fill="#6ee7b7"
                fontSize="10"
                fontWeight="bold"
                fontFamily="monospace"
              >
                S {structure.supportLevel.toFixed(5)}
              </text>
            </g>
          )}

          {/* Candles */}
          {candles.map((c, idx) => {
            const cx = padLeft + idx * slot + slot / 2;
            const up = c.close >= c.open;
            const color = up ? '#16C784' : '#EA3943';
            const top = y(Math.max(c.open, c.close));
            const bot = y(Math.min(c.open, c.close));
            return (
              <g key={c.time}>
                <line x1={cx} y1={y(c.high)} x2={cx} y2={y(c.low)} stroke={color} strokeWidth="1.3" />
                <rect
                  x={cx - bodyW / 2}
                  y={top}
                  width={bodyW}
                  height={Math.max(bot - top, 2)}
                  fill={color}
                  rx="1"
                  opacity={c.complete ? 1 : 0.9}
                />
              </g>
            );
          })}

          {/* Swing High / Swing Low labels (HH, HL, LH, LL, EQH, EQL) */}
          {visibleSwings.map((s) => {
            const cx = padLeft + s.chartIdx * slot + slot / 2;
            const isHigh = s.kind === 'HIGH';
            const badgeY = isHigh ? Math.max(14, y(s.price) - 13) : Math.min(height - 10, y(s.price) + 15);
            const isBull = s.label === 'HH' || s.label === 'HL';
            const isBear = s.label === 'LH' || s.label === 'LL';
            const fill = isBull ? '#052e1e' : isBear ? '#3b0b12' : '#3a2b07';
            const stroke = isBull ? '#16C784' : isBear ? '#EA3943' : '#F5B82E';
            const textFill = isBull ? '#34d399' : isBear ? '#fb7185' : '#fcd34d';
            const bw = s.label.length >= 3 ? 28 : 22;
            return (
              <g key={`${s.time}-${s.kind}`}>
                <rect
                  x={cx - bw / 2}
                  y={badgeY - 9}
                  width={bw}
                  height={13}
                  rx="3"
                  fill={fill}
                  stroke={stroke}
                  strokeWidth="1"
                />
                <text
                  x={cx}
                  y={badgeY + 1}
                  textAnchor="middle"
                  fill={textFill}
                  fontSize="9"
                  fontWeight="bold"
                  fontFamily="monospace"
                >
                  {s.label}
                </text>
              </g>
            );
          })}

          {/* Live price horizontal line + right-axis pill */}
          {activePrice !== null && (
            <g>
              <line
                x1={padLeft}
                y1={y(activePrice)}
                x2={width - padRight}
                y2={y(activePrice)}
                stroke="#F5B82E"
                strokeDasharray="3 3"
                strokeWidth="1.2"
              />
              <rect
                x={width - padRight + 2}
                y={y(activePrice) - 9}
                width={78}
                height={18}
                rx="4"
                fill="#F5B82E"
              />
              <text
                x={width - padRight + 41}
                y={y(activePrice) + 4}
                textAnchor="middle"
                fill="#050912"
                fontSize="10"
                fontWeight="bold"
                fontFamily="monospace"
              >
                {activePrice.toFixed(5)}
              </text>
            </g>
          )}
        </svg>
      </div>

      {/* Legend */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] font-mono text-slate-400">
        <div className="flex flex-wrap items-center gap-3">
          <span><strong className="text-[#16C784]">HH</strong> Higher High</span>
          <span><strong className="text-emerald-300">HL</strong> Higher Low</span>
          <span><strong className="text-rose-300">LH</strong> Lower High</span>
          <span><strong className="text-[#EA3943]">LL</strong> Lower Low</span>
          <span><strong className="text-amber-300">EQH/EQL</strong> Equal Level</span>
        </div>
        <span>Showing last {candles.length} live candles</span>
      </div>
    </div>
  );
}
