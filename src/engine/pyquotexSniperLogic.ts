import type { MarketAnalysisCard, SignalRecord } from './types.ts';
import type { MarketStructureAnalysis } from './pyquotexStructure.ts';

export interface PyQuotexSniperClock {
  currentMinuteStartSec: number;
  targetCandleTimeSec: number;
  expiryTimeSec: number;
  publishSecondSec: number; // :55 (exactly 5 seconds before target candle open)
  secondInMinute: number;
  secondsToEntry: number;
  secondsToPublish: number;
  isLockWindow: boolean; // :45..:54
  isPublishWindow: boolean; // :55..:58 (centered at exact 5s before entry)
  isPastPublishWindow: boolean; // :59
}

/**
 * Sniper cycle clock publishing signals strictly 5 seconds before target 1m candle open (:55s).
 */
export function getPyQuotexSniperClock(nowMs: number): PyQuotexSniperClock {
  const nowSecFloat = nowMs / 1000;
  const nowSec = Math.floor(nowSecFloat);
  const currentMinuteStartSec = Math.floor(nowSec / 60) * 60;
  const targetCandleTimeSec = currentMinuteStartSec + 60;
  const expiryTimeSec = targetCandleTimeSec + 60;
  const publishSecondSec = currentMinuteStartSec + 55; // 5 seconds before entry!

  const secondInMinute = nowSec - currentMinuteStartSec;
  const secondsToEntry = Math.max(0, targetCandleTimeSec - nowSecFloat);
  const secondsToPublish = Math.max(0, publishSecondSec - nowSecFloat);

  const isLockWindow = secondInMinute >= 45 && secondInMinute <= 54;
  // Trigger right at :55 (5s before entry), with small :55..:58 tolerance for async poll latency
  const isPublishWindow = secondInMinute >= 55 && secondInMinute <= 58;
  const isPastPublishWindow = secondInMinute >= 59;

  return {
    currentMinuteStartSec,
    targetCandleTimeSec,
    expiryTimeSec,
    publishSecondSec,
    secondInMinute,
    secondsToEntry,
    secondsToPublish,
    isLockWindow,
    isPublishWindow,
    isPastPublishWindow,
  };
}

export interface RankedPyQuotexAnalysis {
  card: MarketAnalysisCard;
  structure: MarketStructureAnalysis;
  rank: number;
  structureAligned: boolean;
  effectiveScore: number;
  lastCandleTime: number;
  candleCount: number;
}

/**
 * Ranks all simultaneously scanned markets by validForSignal, effective AI + structure score,
 * marketQualityScore, and payout — matching the first page's sniper selection philosophy.
 */
export function rankPyQuotexCandidates(
  entries: Array<{
    card: MarketAnalysisCard;
    structure: MarketStructureAnalysis;
    candleCount: number;
  }>
): RankedPyQuotexAnalysis[] {
  const enriched: RankedPyQuotexAnalysis[] = entries.map(({ card, structure, candleCount }) => {
    const isUp = card.bias === 'UP';
    const isDown = card.bias === 'DOWN';
    const structureAligned =
      (isUp && (structure.trend === 'BULLISH' || structure.lastBreak === 'BOS_UP' || structure.lastBreak === 'CHOCH_UP')) ||
      (isDown && (structure.trend === 'BEARISH' || structure.lastBreak === 'BOS_DOWN' || structure.lastBreak === 'CHOCH_DOWN'));

    const structureOpposes =
      (isUp && structure.trend === 'BEARISH' && structure.lastBreak !== 'CHOCH_UP' && structure.lastBreak !== 'BOS_UP') ||
      (isDown && structure.trend === 'BULLISH' && structure.lastBreak !== 'CHOCH_DOWN' && structure.lastBreak !== 'BOS_DOWN');

    let effectiveScore = card.confidenceScore;
    if (structureAligned) effectiveScore = Math.min(99, effectiveScore + 4);
    else if (structureOpposes) effectiveScore = Math.max(5, effectiveScore - 8);

    return {
      card,
      structure,
      rank: 0,
      structureAligned,
      effectiveScore,
      lastCandleTime: card.lastCandleTime,
      candleCount,
    };
  });

  enriched.sort((a, b) => {
    if (a.card.validForSignal !== b.card.validForSignal) {
      return a.card.validForSignal ? -1 : 1;
    }
    if (a.structureAligned !== b.structureAligned && a.card.validForSignal) {
      return a.structureAligned ? -1 : 1;
    }
    if (b.effectiveScore !== a.effectiveScore) return b.effectiveScore - a.effectiveScore;
    const qa = a.card.marketQualityScore ?? 0;
    const qb = b.card.marketQualityScore ?? 0;
    if (qb !== qa) return qb - qa;
    return b.card.payout - a.card.payout;
  });

  return enriched.map((item, idx) => ({ ...item, rank: idx + 1 }));
}

export function pickBestPyQuotexCandidate(
  ranked: RankedPyQuotexAnalysis[],
  minConfidence: number,
  minPayoutPct: number
): RankedPyQuotexAnalysis | null {
  for (const item of ranked) {
    if (!item.card.validForSignal) continue;
    if (item.card.bias !== 'UP' && item.card.bias !== 'DOWN') continue;
    if (item.card.payout < minPayoutPct) continue;
    if (item.card.confidenceScore < minConfidence) continue;
    return item;
  }
  return null;
}

export function canPublishPyQuotexSignal(
  nowMs: number,
  targetCandleTimeSec: number,
  existingCycleKeys: Set<string>
): { allowed: boolean; reason: string | null } {
  const clock = getPyQuotexSniperClock(nowMs);
  if (existingCycleKeys.has(String(targetCandleTimeSec))) {
    return { allowed: false, reason: 'Signal already issued for this entry candle.' };
  }
  if (Math.floor(nowMs / 1000) >= targetCandleTimeSec) {
    return { allowed: false, reason: 'Late signal blocked: target candle already started.' };
  }
  if (targetCandleTimeSec !== clock.targetCandleTimeSec) {
    return { allowed: false, reason: 'Target candle does not match upcoming minute.' };
  }
  if (!clock.isPublishWindow) {
    return { allowed: false, reason: 'Waiting for 5-second pre-entry window (:55s).' };
  }
  return { allowed: true, reason: null };
}

export function createPyQuotexSignalRecord(
  candidate: RankedPyQuotexAnalysis,
  clock: PyQuotexSniperClock,
  nowMs: number,
  mtgEnabled: boolean
): SignalRecord {
  const { card, structure } = candidate;
  const direction = card.bias === 'UP' ? 'UP' : 'DOWN';
  const action = direction === 'UP' ? 'CALL' : 'PUT';
  const isUp = direction === 'UP';
  const bbSpan = Math.max(card.indicators.bbUpper - card.indicators.bbLower, 1e-6);
  const bbRatio = (card.price - card.indicators.bbLower) / bbSpan;
  const bbPosition = bbRatio >= 0.8 ? 'Upper Band Zone' : bbRatio <= 0.2 ? 'Lower Band Zone' : 'Mid Band Zone';

  return {
    id: `pq-${clock.targetCandleTimeSec}-${card.symbol}`,
    cycleKey: String(clock.targetCandleTimeSec),
    symbol: card.symbol,
    marketName: card.name,
    direction,
    action: isUp ? 'BUY' : 'SELL',
    timeframe: '1 MINUTE',
    publishedAt: nowMs,
    entryTime: clock.targetCandleTimeSec,
    expiryTime: clock.expiryTimeSec,
    entryPrice: card.price,
    exitPrice: null,
    confidence: Math.round(candidate.effectiveScore),
    payout: card.payout,
    strategies: card.confirmingStrategies.slice(0, 5),
    setupType: card.setupType,
    candlePatternName: card.indicators.candlePattern.name,
    candlePsychology: card.candlePsychology,
    candleStructure: `${structure.trendLabel}${structure.recentSequence.length ? ` (${structure.recentSequence.join('→')})` : ''}`,
    trendContext: `M1:${card.trends.m1} · M5:${card.trends.m5} · M15:${card.trends.m15}`,
    indicatorSummary: {
      ema6: card.indicators.ema6,
      ema18: card.indicators.ema18,
      rsi9: card.indicators.rsi9,
      macdHistogram: card.indicators.macdHistogram,
      atr14: card.indicators.atr14,
      bbPosition,
    },
    directOutcome: 'PENDING',
    mtgEnabled,
    mtgEntryTime: null,
    mtgExpiryTime: null,
    mtgEntryPrice: null,
    mtgExitPrice: null,
    mtgOutcome: mtgEnabled ? 'PENDING' : 'SKIPPED',
    finalOutcome: 'PENDING',
    simulatedPnlUnits: 0,
    stakeUsd: 1,
    expectedWinProfitUsd: Number((card.payout / 100).toFixed(2)),
    expectedPayoutReturnUsd: Number((1 + card.payout / 100).toFixed(2)),
    aiRationale: `${action} (${card.setupType ?? 'SETUP'}) · ${structure.trendLabel} · ${card.confirmingStrategies.slice(0, 3).join(', ')}`,
    failureDiagnosis: null,
    winningPatternNote: null,
    verifiedAt: null,
    isDelayedReference: false,
  };
}
