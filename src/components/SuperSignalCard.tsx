import React from 'react';
import { computeTradeStakeBreakdown, formatDhakaTime } from '../engine/timingAndSettlement';
import type {
  MarketAnalysisCard,
  QxSymbolInfo,
  SignalRecord,
  SniperEngineStatus,
} from '../engine/types';

interface SuperSignalCardProps {
  signal: SignalRecord | null;
  serverTimeUtcMs: number;
  sniperStatus: SniperEngineStatus;
  selectedSymbols: string[];
  availableMarkets: QxSymbolInfo[];
  analyses: MarketAnalysisCard[];
  minConfidenceScore: number;
  onFocusSymbol: (symbol: string) => void;
}

export const SuperSignalCard: React.FC<SuperSignalCardProps> = ({
  signal,
  serverTimeUtcMs,
  sniperStatus,
  selectedSymbols,
  availableMarkets,
  analyses,
  minConfidenceScore,
  onFocusSymbol,
}) => {
  if (!signal) {
    const isRunning = sniperStatus === 'ACTIVE';
    const marketMap = new Map(availableMarkets.map((m) => [m.symbol, m]));
    const analysisMap = new Map(analyses.map((a) => [a.symbol, a]));

    return (
      <section
        aria-label="Live AI Analysis & Signal"
        data-testid="live-ai-analysis-panel"
        className={`rounded-2xl border p-5 shadow-xl transition-all ${
          isRunning
            ? 'border-cyan-500/50 bg-gradient-to-b from-[#0B1D33] via-[#091526] to-[#060D1A] shadow-cyan-950/30'
            : 'border-slate-800/90 bg-gradient-to-b from-[#0C1628] to-[#080F1D] shadow-black/30'
        }`}
      >
        <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-800/80">
          <div className="flex items-center gap-2.5">
            {isRunning && (
              <span className="relative flex h-3 w-3 shrink-0">
                <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-cyan-400 opacity-75" />
                <span className="relative inline-flex rounded-full h-3 w-3 bg-[#16C784]" />
              </span>
            )}
            <h2 className="font-display text-base sm:text-lg font-extrabold tracking-wide uppercase bg-gradient-to-r from-[#F5B82E] via-amber-300 to-cyan-300 bg-clip-text text-transparent">
              {isRunning
                ? `Live AI Analysis Running (${selectedSymbols.length} ${
                    selectedSymbols.length === 1 ? 'Market' : 'Markets'
                  })`
                : 'AI Signal & Live Market Analysis'}
            </h2>
          </div>

          {isRunning ? (
            <span className="rounded-lg bg-gradient-to-r from-cyan-500/20 to-emerald-500/20 border border-cyan-400/40 px-3 py-1 text-[11px] font-mono font-bold text-cyan-200 tracking-wide">
              SCANNING FOR {minConfidenceScore}+ SETUP
            </span>
          ) : (
            <span className="rounded-lg bg-slate-900/90 border border-slate-700/80 px-3 py-1 text-[11px] font-mono font-semibold text-slate-300">
              {selectedSymbols.length > 0 ? `${selectedSymbols.length} Ready to Scan` : 'Standby'}
            </span>
          )}
        </div>

        {selectedSymbols.length === 0 ? (
          <p className="mt-4 text-center text-sm text-slate-300 max-w-xl mx-auto leading-relaxed">
            Check the OTC markets you want above, then press{' '}
            <strong className="text-[#16C784] font-bold">Auto Signal Start</strong> — every market under live AI analysis will appear here, and any active signal clears automatically once saved.
          </p>
        ) : (
          <div className="mt-4 space-y-3">
            <p className="text-xs sm:text-sm text-slate-300 leading-relaxed">
              {isRunning ? (
                <>
                  AI is actively analyzing multi-timeframe structure &amp; wick confirmations across these selected markets. As soon as one scores{' '}
                  <strong className="text-[#F5B82E]">{minConfidenceScore}+</strong>, the live 1M signal appears here:
                </>
              ) : (
                <>
                  Selected markets queued for AI analysis — tap{' '}
                  <strong className="text-[#16C784]">Auto Signal Start</strong> above to begin live scanning:
                </>
              )}
            </p>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
              {selectedSymbols.map((sym) => {
                const info = marketMap.get(sym);
                const card = analysisMap.get(sym);
                const name = card?.name ?? info?.name ?? sym;
                const payout = card?.payout ?? info?.payout ?? 0;
                const score = card?.confidenceScore ?? 0;
                const bias = card?.bias ?? 'NEUTRAL';
                const blocked = Boolean(card?.subscriptionBlocked);
                const pct = Math.min(100, Math.max(0, score));
                const repState = card?.indicators.repeatedLevelState ?? 'NONE';
                const isRepeatedWait =
                  repState === 'RETESTED_SUPPORT_WAIT' || repState === 'RETESTED_RESISTANCE_WAIT';
                const isBreakConfirmed =
                  repState === 'LEVEL_BREAK_CONFIRMED_UP' || repState === 'LEVEL_BREAK_CONFIRMED_DOWN';
                const regime = card?.marketRegime;
                const quality = card?.marketQualityScore;
                const fvgState = card?.indicators.fvgState ?? 'NONE';
                const regimeLabel =
                  regime === 'TRENDING_CLEAN'
                    ? 'Clean Trend'
                    : regime === 'REVERSAL_SWING'
                    ? 'Swing Flow'
                    : regime === 'MEAN_REVERTING'
                    ? 'Mean-Rev'
                    : regime === 'CHOPPY_TRAP'
                    ? 'Chop Trap'
                    : null;

                return (
                  <button
                    key={sym}
                    type="button"
                    onClick={() => onFocusSymbol(sym)}
                    className={`text-left rounded-xl p-3 border transition-all cursor-pointer ${
                      blocked
                        ? 'border-amber-500/35 bg-[#161414]/80 hover:border-amber-400/70'
                        : card?.validForSignal
                        ? 'border-[#16C784]/70 bg-gradient-to-br from-[#0B2620] to-[#08131A] shadow-md shadow-emerald-950/30'
                        : isRunning
                        ? 'border-cyan-500/35 bg-gradient-to-br from-[#0D1E34] to-[#07101F] hover:border-cyan-400/70'
                        : 'border-slate-800 bg-[#060C18] hover:border-slate-600'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <span
                          className={`h-2 w-2 rounded-full shrink-0 ${
                            blocked
                              ? 'bg-amber-400'
                              : isRunning
                              ? 'bg-cyan-400 animate-pulse'
                              : 'bg-slate-500'
                          }`}
                        />
                        <span className="font-display text-sm font-bold text-white truncate">
                          {name}
                        </span>
                      </div>
                      <div className="flex items-center gap-2 shrink-0 font-mono text-xs tabular-nums">
                        {typeof quality === 'number' && !blocked && (
                          <span
                            className={`font-semibold ${
                              quality >= 70
                                ? 'text-cyan-300'
                                : quality >= 50
                                ? 'text-slate-300'
                                : 'text-amber-300'
                            }`}
                            title="OTC Market Quality Score"
                          >
                            Q{quality}
                          </span>
                        )}
                        <span className="font-bold text-[#16C784]">{payout}%</span>
                      </div>
                    </div>

                    <div className="mt-2 flex items-center justify-between gap-2 text-xs font-mono tabular-nums">
                      {blocked ? (
                        <span className="text-amber-300 font-semibold">
                          15m Preview (Quota Cap)
                        </span>
                      ) : card ? (
                        <>
                          <span
                            className={`font-bold ${
                              bias === 'UP'
                                ? 'text-[#16C784]'
                                : bias === 'DOWN'
                                ? 'text-[#EA3943]'
                                : 'text-cyan-300'
                            }`}
                          >
                            {bias === 'UP'
                              ? '▲ LEAN UP'
                              : bias === 'DOWN'
                              ? '▼ LEAN DOWN'
                              : '• ANALYZING'}
                          </span>
                          <div className="flex items-center gap-2">
                            {regimeLabel && (
                              <span
                                className={`text-[11px] font-medium ${
                                  regime === 'CHOPPY_TRAP' || regime === 'MEAN_REVERTING'
                                    ? 'text-amber-300'
                                    : 'text-slate-300'
                                }`}
                              >
                                {regimeLabel}
                              </span>
                            )}
                            <span
                              className={`font-bold ${
                                score >= minConfidenceScore ? 'text-[#16C784]' : 'text-[#F5B82E]'
                              }`}
                            >
                              {score}/{minConfidenceScore}
                            </span>
                          </div>
                        </>
                      ) : (
                        <span className="text-cyan-300">Fetching live 1M candles...</span>
                      )}
                    </div>

                    {!blocked && card && (
                      <>
                        <div className="mt-1.5 h-1.5 w-full rounded-full bg-slate-900 overflow-hidden">
                          <div
                            className={`h-full rounded-full transition-all duration-500 ${
                              score >= minConfidenceScore
                                ? 'bg-gradient-to-r from-[#16C784] to-cyan-400'
                                : bias === 'DOWN'
                                ? 'bg-gradient-to-r from-rose-500 to-amber-400'
                                : 'bg-gradient-to-r from-cyan-500 to-blue-400'
                            }`}
                            style={{ width: `${pct}%` }}
                          />
                        </div>
                        <div className="mt-1.5 flex items-center justify-between gap-2 text-[11px]">
                          <span className="text-slate-400 truncate">
                            {card.validForSignal
                              ? `${card.setupType === 'REVERSAL' ? 'REV' : 'CONT'} · ${
                                  card.indicators.candlePattern?.name ?? card.strategyConfirmation
                                }`
                              : card.rejectionReason ??
                                `${card.indicators.candlePattern?.name ?? card.trends.m1} · ${card.trends.m5}`}
                          </span>
                          {isRepeatedWait ? (
                            <span className="shrink-0 font-mono font-semibold px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 border border-amber-500/35">
                              Re-test &lt;6m · Wait
                            </span>
                          ) : isBreakConfirmed ? (
                            <span className="shrink-0 font-mono font-semibold px-1.5 py-0.5 rounded bg-[#16C784]/15 text-[#16C784] border border-[#16C784]/35">
                              Break Retest OK
                            </span>
                          ) : fvgState === 'BULLISH_FVG_MAGNET' || fvgState === 'BEARISH_FVG_MAGNET' ? (
                            <span className="shrink-0 font-mono font-semibold px-1.5 py-0.5 rounded bg-cyan-500/15 text-cyan-300 border border-cyan-500/35">
                              FVG Magnet
                            </span>
                          ) : (
                            card.liquidityReaction &&
                            card.liquidityReaction !== 'No Trap' && (
                              <span
                                className={`shrink-0 font-mono font-semibold px-1.5 py-0.5 rounded ${
                                  card.liquidityReaction.includes('Confirmed') ||
                                  card.liquidityReaction.includes('Aligned')
                                    ? 'bg-[#16C784]/15 text-[#16C784]'
                                    : card.liquidityReaction.includes('Wait')
                                    ? 'bg-amber-500/15 text-amber-300'
                                    : 'bg-cyan-500/15 text-cyan-300'
                                }`}
                              >
                                {card.liquidityReaction.includes('Confirmed')
                                  ? 'Confirmed'
                                  : card.liquidityReaction.includes('Wait')
                                  ? 'Wait Confirm'
                                  : card.liquidityReaction}
                              </span>
                            )
                          )}
                        </div>
                      </>
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </section>
    );
  }

  const nowSec = Math.floor(serverTimeUtcMs / 1000);
  let statusText: string = signal.finalOutcome;
  let statusColor = 'text-amber-300';

  if (signal.finalOutcome === 'PENDING') {
    if (nowSec < signal.entryTime) {
      statusText = `ENTRY IN ${Math.max(0, signal.entryTime - nowSec)}s`;
      statusColor = 'text-[#F5B82E]';
    } else if (nowSec < signal.expiryTime) {
      statusText = `LIVE 1M CANDLE · ${Math.max(0, signal.expiryTime - nowSec)}s LEFT`;
      statusColor = 'text-cyan-300';
    } else if (signal.directOutcome === 'LOSS' && signal.mtgEnabled && signal.mtgOutcome === 'PENDING') {
      const mtgExp = signal.mtgExpiryTime ?? signal.expiryTime + 60;
      statusText = `MTG 1-STEP SHOT · ${Math.max(0, mtgExp - nowSec)}s LEFT`;
      statusColor = 'text-amber-300';
    } else {
      statusText = 'VERIFYING RESULT...';
      statusColor = 'text-slate-200';
    }
  }

  const isUp = signal.direction === 'UP';
  const entryDisplay = formatDhakaTime(signal.entryTime * 1000);
  const mtgDisplay = signal.mtgEntryTime
    ? formatDhakaTime(signal.mtgEntryTime * 1000)
    : formatDhakaTime(signal.expiryTime * 1000);
  const stake = computeTradeStakeBreakdown(
    signal.payout,
    signal.finalOutcome,
    signal.mtgEnabled,
    signal.mtgOutcome,
    signal.stakeUsd ?? 1
  );

  return (
    <section
      aria-label="Active Signal"
      data-testid="otc-super-signal-card"
      className={`rounded-2xl border-2 p-5 shadow-2xl ${
        isUp
          ? 'border-[#16C784]/80 bg-gradient-to-br from-[#0B2922] via-[#081A1B] to-[#061015] shadow-emerald-950/40'
          : 'border-[#EA3943]/80 bg-gradient-to-br from-[#2B0E1D] via-[#1A0A14] to-[#0E070D] shadow-rose-950/40'
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-800/80">
        <div>
          <div className="flex items-center gap-2">
            <span className="rounded-md bg-gradient-to-r from-[#F5B82E] to-orange-500 px-2 py-0.5 text-[11px] font-mono font-extrabold text-slate-950 uppercase">
              LIVE AI SIGNAL
            </span>
            <span className="rounded-md bg-slate-900/90 border border-cyan-500/30 px-2 py-0.5 text-[11px] font-mono font-bold text-cyan-300">
              Score {signal.confidence}/100
            </span>
          </div>
          <h2 className="mt-1 font-display text-2xl sm:text-3xl font-extrabold text-white tracking-tight">
            {signal.marketName}
          </h2>
        </div>

        <div className="text-right">
          <div
            className={`font-display text-2xl sm:text-3xl font-extrabold tracking-tight ${
              isUp ? 'text-[#16C784]' : 'text-[#EA3943]'
            }`}
          >
            {isUp ? '▲ UP (CALL)' : '▼ DOWN (PUT)'}
          </div>
          <div className={`text-xs sm:text-sm font-mono font-bold mt-0.5 ${statusColor}`}>
            {statusText}
          </div>
        </div>
      </div>

      <div className="mt-4 grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
        <div className="rounded-xl bg-[#050912]/85 border border-slate-800/90 p-3">
          <div className="text-slate-400 font-medium">Entry Time (UTC+6)</div>
          <div className="mt-1 text-lg font-mono font-extrabold text-[#F5B82E] tabular-nums">
            {entryDisplay}
          </div>
        </div>

        <div className="rounded-xl bg-[#050912]/85 border border-slate-800/90 p-3">
          <div className="text-slate-400 font-medium">Target Candle</div>
          <div className="mt-1 text-lg font-mono font-extrabold text-white">1-Minute</div>
        </div>

        <div className="rounded-xl bg-[#050912]/85 border border-slate-800/90 p-3">
          <div className="text-slate-400 font-medium">1-Step MTG Candle</div>
          <div className="mt-1 text-lg font-mono font-extrabold text-cyan-300 tabular-nums">
            {mtgDisplay}
          </div>
        </div>

        <div className="rounded-xl bg-[#050912]/85 border border-slate-800/90 p-3">
          <div className="text-slate-400 font-medium">Payout</div>
          <div className="mt-1 text-lg font-mono font-extrabold text-[#16C784] tabular-nums">
            {signal.payout}%
          </div>
        </div>
      </div>

      {/* $1.00 Stake Profit / Payout / Loss Breakdown */}
      <div
        data-testid="signal-stake-breakdown"
        className="mt-3 rounded-xl bg-[#050912]/90 border border-slate-800/90 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs font-mono tabular-nums"
      >
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <span className="text-slate-300">
            Stake: <strong className="text-white">${stake.baseStakeUsd.toFixed(2)}</strong>
          </span>
          <span className="text-[#16C784]">
            Direct Profit: <strong>+${stake.directProfitUsd.toFixed(2)}</strong>{' '}
            <span className="text-slate-400">(Payout ${stake.directReturnUsd.toFixed(2)})</span>
          </span>
          <span className="text-[#EA3943]">
            Direct Loss: <strong>-${stake.baseStakeUsd.toFixed(2)}</strong>
          </span>
        </div>
        {signal.mtgEnabled && (
          <div className="text-slate-300">
            1-MTG ($2.20):{' '}
            <strong className="text-cyan-300">+${stake.mtgNetProfitUsd.toFixed(2)}</strong>{' '}
            <span className="text-slate-400">(Ret ${stake.mtgReturnUsd.toFixed(2)})</span> ·{' '}
            <strong className="text-[#EA3943]">-${stake.mtgStakeTotalUsd.toFixed(2)}</strong> Max Loss
          </div>
        )}
      </div>

      {/* Signal Basis / Reasoning */}
      <div
        data-testid="signal-basis-panel"
        className="mt-3 rounded-xl bg-[#050912]/90 border border-cyan-500/25 px-3.5 py-3 text-xs space-y-1.5"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-mono font-bold uppercase tracking-wider text-cyan-300">
              Signal Basis (Why This Trade)
            </span>
            {signal.setupType && signal.setupType !== 'NEUTRAL' && (
              <span
                className={`rounded px-1.5 py-0.5 text-[10px] font-mono font-bold uppercase ${
                  signal.setupType === 'REVERSAL'
                    ? 'bg-amber-500/20 text-amber-300 border border-amber-500/40'
                    : 'bg-cyan-500/20 text-cyan-300 border border-cyan-500/40'
                }`}
              >
                {signal.setupType}
              </span>
            )}
            {signal.candlePatternName && (
              <span className="rounded bg-slate-800/90 border border-slate-700 px-1.5 py-0.5 text-[10px] font-mono text-emerald-300">
                {signal.candlePatternName}
              </span>
            )}
          </div>
          <span className="font-mono text-[11px] text-slate-400">
            {signal.trendContext} · {signal.candleStructure}
          </span>
        </div>
        <p className="text-sm text-slate-100 leading-relaxed">
          {signal.aiRationale || `${signal.strategies.join(' + ')} confirmed on ${signal.trendContext}`}
        </p>
        {signal.candlePsychology && !signal.aiRationale?.includes(signal.candlePsychology.slice(0, 24)) && (
          <p className="text-xs text-cyan-200/90 leading-relaxed">
            {signal.candlePsychology}
          </p>
        )}
        {signal.strategies.length > 0 && (
          <div className="flex flex-wrap gap-1.5 pt-0.5">
            {signal.strategies.slice(0, 4).map((strat) => (
              <span
                key={strat}
                className="rounded bg-slate-900 border border-slate-700/80 px-2 py-0.5 text-[11px] font-mono text-amber-300"
              >
                {strat}
              </span>
            ))}
          </div>
        )}
      </div>

      <p className="mt-3 text-xs sm:text-sm text-slate-200 leading-relaxed">
        Enter on <strong className="text-white">{entryDisplay}</strong> (1m candle). If direct loses, run 1 MTG shot on{' '}
        <strong className="text-cyan-300">{mtgDisplay}</strong>; once finished, result &amp; profit/loss save below automatically.
      </p>
    </section>
  );
};

