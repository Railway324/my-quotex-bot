import {
  classifyQualityTier,
  type OtcDataQualityReport,
  type OtcDirection,
  type OtcMarketConditionReport,
  type OtcMultiTimeframeReport,
  type OtcSignalDecision,
  type OtcStrategyId,
  type OtcStrategyResult,
} from './types.ts';

export const OTC_SIGNAL_DISCLAIMER =
  'Quality score measures rule & timeframe alignment only — never a guaranteed winning probability.';

export function validateOtcStrategies(input: {
  symbol: string;
  signalTimeMs: number;
  candleTimeSec: number;
  entryTimeSec: number;
  dataQuality: OtcDataQualityReport;
  mtf: OtcMultiTimeframeReport;
  marketCondition: OtcMarketConditionReport;
  strategies: OtcStrategyResult[];
  minScore?: number;
}): OtcSignalDecision {
  const {
    symbol,
    signalTimeMs,
    candleTimeSec,
    entryTimeSec,
    dataQuality,
    mtf,
    marketCondition,
    strategies,
  } = input;
  const minScore = input.minScore ?? 65;

  const baseWait = (
    rejectionReason: string,
    supportingStrategies: OtcStrategyId[] = [],
    opposingStrategies: OtcStrategyId[] = [],
    score = 0
  ): OtcSignalDecision => ({
    symbol,
    marketType: 'OTC',
    direction: 'WAIT',
    signalTimeMs,
    candleTimeSec,
    entryTimeSec,
    selectedStrategy: null,
    selectedStrategyName: null,
    supportingStrategies,
    opposingStrategies,
    strategyAgreementCount: supportingStrategies.length,
    independentConfirmationCount: 0,
    marketCondition: marketCondition.condition,
    qualityScore: score,
    tier: classifyQualityTier(score),
    mtfConfirmation: mtf.dominantDirection,
    mtfConflicts: mtf.conflicts,
    entryReason: 'Waiting for validated high-quality OTC setup.',
    rejectionReason,
    disclaimer: OTC_SIGNAL_DISCLAIMER,
  });

  if (!dataQuality.valid) {
    return baseWait(dataQuality.issues[0] ?? 'OTC data validation failed.');
  }

  if (marketCondition.signalsPaused) {
    return baseWait(
      marketCondition.reasons[0] ?? `Signals paused during ${marketCondition.condition} market.`
    );
  }

  const actionable = strategies.filter((s) => s.direction === 'UP' || s.direction === 'DOWN');
  if (actionable.length === 0) {
    return baseWait('No independent OTC strategy confirmed an entry yet.');
  }

  // Group by direction and prioritize active-for-condition + highest quality score
  const sorted = [...actionable].sort((a, b) => {
    if (b.activeForCondition !== a.activeForCondition) {
      return Number(b.activeForCondition) - Number(a.activeForCondition);
    }
    return b.qualityScore - a.qualityScore;
  });

  const lead = sorted[0];
  const direction: OtcDirection = lead.direction;

  const supporting = actionable.filter((s) => s.direction === direction);
  const opposing = actionable.filter((s) => s.direction !== direction);

  // Conflict detection across opposing strategies
  const strongOpposing = opposing.filter((s) => s.qualityScore >= 65);
  if (strongOpposing.length > 0 && lead.qualityScore < 85) {
    return baseWait(
      `Conflicting strategy signals: ${lead.shortName} (${direction}) vs ${strongOpposing[0].shortName} (${strongOpposing[0].direction}).`,
      supporting.map((s) => s.id),
      opposing.map((s) => s.id),
      Math.max(20, lead.qualityScore - 18)
    );
  }

  // Deduplicate independent confirmation evidence groups so overlapping indicators never double-count
  const distinctGroups = new Set<string>(supporting.map((s) => s.evidenceGroup));
  const independentConfirmationCount = distinctGroups.size;

  let finalScore = lead.qualityScore;
  // Bonus only for genuinely independent evidence groups beyond the lead strategy
  if (independentConfirmationCount > 1) {
    finalScore += Math.min(10, (independentConfirmationCount - 1) * 5);
  }

  // Multi-timeframe alignment check
  if (mtf.dominantDirection === direction && mtf.alignmentScore >= 55) {
    finalScore += 5;
  } else if (mtf.dominantDirection !== 'WAIT' && mtf.dominantDirection !== direction) {
    finalScore -= 9;
  }

  if (opposing.length > 0) {
    finalScore -= Math.min(12, opposing.length * 6);
  }

  finalScore = Math.max(0, Math.min(99, Math.round(finalScore)));
  const tier = classifyQualityTier(finalScore);

  if (finalScore < minScore) {
    return baseWait(
      `Score ${finalScore} is below minimum threshold (${minScore}) — setup rejected.`,
      supporting.map((s) => s.id),
      opposing.map((s) => s.id),
      finalScore
    );
  }

  return {
    symbol,
    marketType: 'OTC',
    direction,
    signalTimeMs,
    candleTimeSec,
    entryTimeSec,
    selectedStrategy: lead.id,
    selectedStrategyName: lead.name,
    supportingStrategies: supporting.map((s) => s.id),
    opposingStrategies: opposing.map((s) => s.id),
    strategyAgreementCount: supporting.length,
    independentConfirmationCount,
    marketCondition: marketCondition.condition,
    qualityScore: finalScore,
    tier,
    mtfConfirmation: mtf.dominantDirection,
    mtfConflicts: mtf.conflicts,
    entryReason: lead.entryReason,
    rejectionReason: null,
    disclaimer: OTC_SIGNAL_DISCLAIMER,
  };
}
