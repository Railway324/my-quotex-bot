import {
  computeAtrSeries,
  computeEmaSeries,
  detectSwingClusters,
  type SimpleBar,
} from './candleAnalyzer.ts';
import {
  classifyQualityTier,
  type AnalyzedOtcCandle,
  type OtcMarketConditionReport,
  type OtcMultiTimeframeReport,
  type OtcStrategyResult,
} from './types.ts';

function makeWait(
  id: OtcStrategyResult['id'],
  name: string,
  shortName: string,
  evidenceGroup: string,
  activeForCondition: boolean,
  rejections: string[],
  metrics: OtcStrategyResult['metrics'] = {}
): OtcStrategyResult {
  return {
    id,
    name,
    shortName,
    direction: 'WAIT',
    qualityScore: 0,
    tier: 'REJECT',
    activeForCondition,
    evidenceGroup,
    confirmations: [],
    rejections,
    entryReason: rejections[0] ?? 'Waiting for valid entry setup.',
    metrics,
  };
}

/**
 * STRATEGY 01 — EMA TREND PULLBACK (EMA 6 / EMA 18)
 * Never triggers solely on an EMA crossover; requires pullback + rejection/engulfing + 1M confirmation.
 */
export function analyzeEmaTrendPullback(
  bars: SimpleBar[],
  analyzed: AnalyzedOtcCandle[],
  mtf: OtcMultiTimeframeReport,
  cond: OtcMarketConditionReport
): OtcStrategyResult {
  const id = 'EMA_TREND_PULLBACK' as const;
  const name = 'EMA Trend Pullback';
  const shortName = 'EMA Pullback';
  const active = cond.preferredStrategies.includes(id) || cond.condition === 'TRENDING';

  if (bars.length < 25 || analyzed.length < 25) {
    return makeWait(id, name, shortName, 'TREND_EMA', active, ['Need at least 25 1M bars for EMA 6/18 pullback.']);
  }

  const closes = bars.map((b) => b.close);
  const ema6 = computeEmaSeries(closes, 6);
  const ema18 = computeEmaSeries(closes, 18);
  const atr = computeAtrSeries(bars, 14);
  const lastIdx = bars.length - 1;
  const last = analyzed[lastIdx];
  const prev = analyzed[lastIdx - 1];
  const lastAtr = atr[lastIdx] || Math.abs(last.close * 0.0004);

  const fNow = ema6[lastIdx];
  const sNow = ema18[lastIdx];
  const fPrev = ema6[lastIdx - 2];
  const sPrev = ema18[lastIdx - 2];
  const gapRatio = lastAtr > 1e-12 ? Math.abs(fNow - sNow) / lastAtr : 0;

  const bullTrend = fNow > sNow && fNow >= fPrev && sNow >= sPrev && gapRatio >= 0.14;
  const bearTrend = fNow < sNow && fNow <= fPrev && sNow <= sPrev && gapRatio >= 0.14;

  if (!bullTrend && !bearTrend) {
    return makeWait(id, name, shortName, 'TREND_EMA', active, ['EMA 6/18 trend is flat or tangled (crossover alone is ignored).'], {
      ema6: Number(fNow.toFixed(5)),
      ema18: Number(sNow.toFixed(5)),
      gapRatio: Number(gapRatio.toFixed(2)),
    });
  }

  // Pullback into dynamic EMA zone (bar dipped near/through EMA6 or EMA18 within 0.35 ATR)
  const tol = lastAtr * 0.35;
  const confirmations: string[] = [];
  const rejections: string[] = [];

  if (bullTrend) {
    const pulledBack = prev.low <= fNow + tol || last.low <= fNow + tol;
    const bullReject =
      last.isEngulfing === 'BULLISH' ||
      last.isPinBar === 'BULLISH' ||
      (last.direction === 'BULLISH' && last.lowerWickPct >= 30 && last.close > fNow);
    const has1mConfirm = last.direction === 'BULLISH' && last.closePosition >= 0.58 && last.strength >= 45;

    if (!pulledBack) rejections.push('Price has not pulled back into the dynamic EMA zone.');
    if (!bullReject) rejections.push('Missing bullish rejection or engulfing candle after pullback.');
    if (!has1mConfirm) rejections.push('Weak 1M bullish confirmation close.');

    if (!pulledBack || !bullReject || !has1mConfirm) {
      return makeWait(id, name, shortName, 'TREND_EMA', active, rejections, {
        ema6: Number(fNow.toFixed(5)),
        ema18: Number(sNow.toFixed(5)),
        trend: 'BULLISH',
      });
    }

    let score = 62;
    confirmations.push('EMA 6 > EMA 18 bullish trend continuation');
    if (last.isEngulfing === 'BULLISH') {
      score += 10;
      confirmations.push('Bullish engulfing rejection at EMA');
    } else if (last.isPinBar === 'BULLISH') {
      score += 9;
      confirmations.push('Bullish pin bar rejection at EMA');
    } else {
      score += 6;
      confirmations.push('Lower-wick rejection off EMA dynamic support');
    }
    if (mtf.byTimeframe['5m'].confirmation === 'UP') {
      score += 9;
      confirmations.push('5M context aligned UP');
    } else if (mtf.byTimeframe['5m'].confirmation === 'DOWN') {
      score -= 10;
      rejections.push('5M opposes UP pullback');
    }
    if (last.strength >= 65) {
      score += 6;
      confirmations.push(`Strong 1M bullish candle (${Math.round(last.strength)})`);
    }
    if (cond.condition === 'TRENDING') score += 6;

    const qualityScore = Math.max(10, Math.min(96, Math.round(score)));
    return {
      id,
      name,
      shortName,
      direction: 'UP',
      qualityScore,
      tier: classifyQualityTier(qualityScore),
      activeForCondition: active,
      evidenceGroup: 'TREND_EMA',
      confirmations,
      rejections,
      entryReason: 'Bullish EMA 6/18 pullback with 1M rejection confirmation.',
      metrics: { ema6: Number(fNow.toFixed(5)), ema18: Number(sNow.toFixed(5)), gapRatio: Number(gapRatio.toFixed(2)) },
    };
  }

  // Bearish trend pullback
  const pulledBack = prev.high >= fNow - tol || last.high >= fNow - tol;
  const bearReject =
    last.isEngulfing === 'BEARISH' ||
    last.isPinBar === 'BEARISH' ||
    (last.direction === 'BEARISH' && last.upperWickPct >= 30 && last.close < fNow);
  const has1mConfirm = last.direction === 'BEARISH' && last.closePosition <= 0.42 && last.strength >= 45;

  if (!pulledBack) rejections.push('Price has not pulled back into the dynamic EMA zone.');
  if (!bearReject) rejections.push('Missing bearish rejection or engulfing candle after pullback.');
  if (!has1mConfirm) rejections.push('Weak 1M bearish confirmation close.');

  if (!pulledBack || !bearReject || !has1mConfirm) {
    return makeWait(id, name, shortName, 'TREND_EMA', active, rejections, {
      ema6: Number(fNow.toFixed(5)),
      ema18: Number(sNow.toFixed(5)),
      trend: 'BEARISH',
    });
  }

  let score = 62;
  confirmations.push('EMA 6 < EMA 18 bearish trend continuation');
  if (last.isEngulfing === 'BEARISH') {
    score += 10;
    confirmations.push('Bearish engulfing rejection at EMA');
  } else if (last.isPinBar === 'BEARISH') {
    score += 9;
    confirmations.push('Bearish pin bar rejection at EMA');
  } else {
    score += 6;
    confirmations.push('Upper-wick rejection off EMA dynamic resistance');
  }
  if (mtf.byTimeframe['5m'].confirmation === 'DOWN') {
    score += 9;
    confirmations.push('5M context aligned DOWN');
  } else if (mtf.byTimeframe['5m'].confirmation === 'UP') {
    score -= 10;
    rejections.push('5M opposes DOWN pullback');
  }
  if (last.strength >= 65) {
    score += 6;
    confirmations.push(`Strong 1M bearish candle (${Math.round(last.strength)})`);
  }
  if (cond.condition === 'TRENDING') score += 6;

  const qualityScore = Math.max(10, Math.min(96, Math.round(score)));
  return {
    id,
    name,
    shortName,
    direction: 'DOWN',
    qualityScore,
    tier: classifyQualityTier(qualityScore),
    activeForCondition: active,
    evidenceGroup: 'TREND_EMA',
    confirmations,
    rejections,
    entryReason: 'Bearish EMA 6/18 pullback with 1M rejection confirmation.',
    metrics: { ema6: Number(fNow.toFixed(5)), ema18: Number(sNow.toFixed(5)), gapRatio: Number(gapRatio.toFixed(2)) },
  };
}

/**
 * STRATEGY 02 — SUPPORT & RESISTANCE REJECTION
 * Never enters on mere zone touch; requires repeated touches + strong wick-to-body rejection + 1M confirm.
 */
export function analyzeSrRejection(
  bars: SimpleBar[],
  analyzed: AnalyzedOtcCandle[],
  cond: OtcMarketConditionReport
): OtcStrategyResult {
  const id = 'SR_REJECTION' as const;
  const name = 'S/R Rejection';
  const shortName = 'S/R Reject';
  const active = cond.preferredStrategies.includes(id) || cond.condition === 'RANGING';

  if (bars.length < 25 || analyzed.length < 25) {
    return makeWait(id, name, shortName, 'PRICE_ACTION_ZONE', active, ['Need ≥25 1M bars for swing S/R clustering.']);
  }

  const last = analyzed[analyzed.length - 1];
  const atr = computeAtrSeries(bars, 14);
  const lastAtr = atr[atr.length - 1] || Math.abs(last.close * 0.0004);
  const zoneTol = lastAtr * 0.45;
  const { highs, lows } = detectSwingClusters(bars.slice(0, -1), 2, 90);

  const support = lows[0] ?? null;
  const resistance = highs[0] ?? null;

  const safeBody = Math.max(last.bodySize, last.range * 0.08);
  const lowerWickRatio = last.lowerWick / Math.max(safeBody, 1e-12);
  const upperWickRatio = last.upperWick / Math.max(safeBody, 1e-12);

  // Support rejection check
  if (support && Math.abs(last.low - support.price) <= zoneTol && last.close >= support.price - zoneTol * 0.2) {
    const strongReject = last.lowerWickPct >= 38 && lowerWickRatio >= 1.25;
    const confirmed = last.direction === 'BULLISH' || last.isPinBar === 'BULLISH';
    if (!strongReject || !confirmed) {
      return makeWait(
        id,
        name,
        shortName,
        'PRICE_ACTION_ZONE',
        active,
        ['Support touch detected, but wick rejection/confirmation is too weak (touch alone ignored).'],
        { support: Number(support.price.toFixed(5)), touches: support.touches }
      );
    }

    let score = 60;
    const confirmations = [`Support zone tested (${support.touches} prior swing touches)`];
    if (support.touches >= 2) {
      score += 8;
      confirmations.push('Repeatedly defended support zone');
    }
    if (lowerWickRatio >= 1.8) {
      score += 9;
      confirmations.push(`Strong lower wick (${lowerWickRatio.toFixed(1)}× body)`);
    }
    if (last.isPinBar === 'BULLISH' || last.isEngulfing === 'BULLISH') {
      score += 8;
      confirmations.push(`Pattern confirmed: ${last.historicalBehaviorNote}`);
    }
    if (cond.condition === 'RANGING') score += 5;

    const qualityScore = Math.max(10, Math.min(96, Math.round(score)));
    return {
      id,
      name,
      shortName,
      direction: 'UP',
      qualityScore,
      tier: classifyQualityTier(qualityScore),
      activeForCondition: active,
      evidenceGroup: 'PRICE_ACTION_ZONE',
      confirmations,
      rejections: [],
      entryReason: 'Strong bullish wick rejection from validated support zone.',
      metrics: { support: Number(support.price.toFixed(5)), touches: support.touches, wickRatio: Number(lowerWickRatio.toFixed(2)) },
    };
  }

  // Resistance rejection check
  if (resistance && Math.abs(last.high - resistance.price) <= zoneTol && last.close <= resistance.price + zoneTol * 0.2) {
    const strongReject = last.upperWickPct >= 38 && upperWickRatio >= 1.25;
    const confirmed = last.direction === 'BEARISH' || last.isPinBar === 'BEARISH';
    if (!strongReject || !confirmed) {
      return makeWait(
        id,
        name,
        shortName,
        'PRICE_ACTION_ZONE',
        active,
        ['Resistance touch detected, but wick rejection/confirmation is too weak (touch alone ignored).'],
        { resistance: Number(resistance.price.toFixed(5)), touches: resistance.touches }
      );
    }

    let score = 60;
    const confirmations = [`Resistance zone tested (${resistance.touches} prior swing touches)`];
    if (resistance.touches >= 2) {
      score += 8;
      confirmations.push('Repeatedly defended resistance zone');
    }
    if (upperWickRatio >= 1.8) {
      score += 9;
      confirmations.push(`Strong upper wick (${upperWickRatio.toFixed(1)}× body)`);
    }
    if (last.isPinBar === 'BEARISH' || last.isEngulfing === 'BEARISH') {
      score += 8;
      confirmations.push(`Pattern confirmed: ${last.historicalBehaviorNote}`);
    }
    if (cond.condition === 'RANGING') score += 5;

    const qualityScore = Math.max(10, Math.min(96, Math.round(score)));
    return {
      id,
      name,
      shortName,
      direction: 'DOWN',
      qualityScore,
      tier: classifyQualityTier(qualityScore),
      activeForCondition: active,
      evidenceGroup: 'PRICE_ACTION_ZONE',
      confirmations,
      rejections: [],
      entryReason: 'Strong bearish wick rejection from validated resistance zone.',
      metrics: { resistance: Number(resistance.price.toFixed(5)), touches: resistance.touches, wickRatio: Number(upperWickRatio.toFixed(2)) },
    };
  }

  return makeWait(id, name, shortName, 'PRICE_ACTION_ZONE', active, ['Price is not rejecting a validated S/R zone.'], {
    support: support ? Number(support.price.toFixed(5)) : null,
    resistance: resistance ? Number(resistance.price.toFixed(5)) : null,
  });
}

/**
 * STRATEGY 03 — BREAKOUT & RETEST
 * Range break -> strong candle close -> retest -> confirmation candle. Rejects weak/fake breakouts.
 */
export function analyzeBreakoutRetest(
  bars: SimpleBar[],
  analyzed: AnalyzedOtcCandle[],
  cond: OtcMarketConditionReport
): OtcStrategyResult {
  const id = 'BREAKOUT_RETEST' as const;
  const name = 'Breakout & Retest';
  const shortName = 'Break/Retest';
  const active = cond.preferredStrategies.includes(id) || cond.condition === 'TRENDING';

  if (bars.length < 30 || analyzed.length < 30) {
    return makeWait(id, name, shortName, 'STRUCTURE_BREAK', active, ['Need ≥30 1M bars for range breakout & retest.']);
  }

  // Prior consolidation range from bars [-28..-4]
  const rangeBars = bars.slice(-28, -4);
  const rangeHigh = Math.max(...rangeBars.map((b) => b.high));
  const rangeLow = Math.min(...rangeBars.map((b) => b.low));
  const atr = computeAtrSeries(bars, 14);
  const lastAtr = atr[atr.length - 1] || Math.abs(bars[bars.length - 1].close * 0.0004);
  const retestTol = lastAtr * 0.35;

  const recentWindow = analyzed.slice(-4, -1); // Bars where breakout occurred
  const last = analyzed[analyzed.length - 1];

  // Bullish breakout + retest
  const bullBreak = recentWindow.find(
    (b) => b.close > rangeHigh && b.direction === 'BULLISH' && b.bodyPct >= 48 && b.closePosition >= 0.65
  );
  if (bullBreak) {
    const retested = last.low <= rangeHigh + retestTol && last.close > rangeHigh;
    const heldStrong = last.direction === 'BULLISH' && last.strength >= 48;
    if (!retested || !heldStrong) {
      const reason =
        last.close < rangeHigh
          ? 'Possible fake bullish breakout — price fell back inside range.'
          : 'Waiting for clean retest & bullish hold above broken resistance.';
      return makeWait(id, name, shortName, 'STRUCTURE_BREAK', active, [reason], {
        rangeHigh: Number(rangeHigh.toFixed(5)),
      });
    }

    let score = 68;
    const confirmations = [
      'Decisive bullish close above prior range high',
      'Retest held above broken resistance',
    ];
    if (bullBreak.bodyPct >= 65) {
      score += 7;
      confirmations.push(`Strong breakout candle body (${Math.round(bullBreak.bodyPct)}%)`);
    }
    if (last.lowerWickPct >= 30) {
      score += 6;
      confirmations.push('Bullish rejection wick on retest');
    }
    if (cond.condition === 'TRENDING') score += 6;

    const qualityScore = Math.max(10, Math.min(96, Math.round(score)));
    return {
      id,
      name,
      shortName,
      direction: 'UP',
      qualityScore,
      tier: classifyQualityTier(qualityScore),
      activeForCondition: active,
      evidenceGroup: 'STRUCTURE_BREAK',
      confirmations,
      rejections: [],
      entryReason: 'Confirmed resistance breakout followed by bullish retest hold.',
      metrics: { rangeHigh: Number(rangeHigh.toFixed(5)), breakoutBodyPct: bullBreak.bodyPct },
    };
  }

  // Bearish breakout + retest
  const bearBreak = recentWindow.find(
    (b) => b.close < rangeLow && b.direction === 'BEARISH' && b.bodyPct >= 48 && b.closePosition <= 0.35
  );
  if (bearBreak) {
    const retested = last.high >= rangeLow - retestTol && last.close < rangeLow;
    const heldStrong = last.direction === 'BEARISH' && last.strength >= 48;
    if (!retested || !heldStrong) {
      const reason =
        last.close > rangeLow
          ? 'Possible fake bearish breakout — price reclaimed prior range.'
          : 'Waiting for clean retest & bearish hold below broken support.';
      return makeWait(id, name, shortName, 'STRUCTURE_BREAK', active, [reason], {
        rangeLow: Number(rangeLow.toFixed(5)),
      });
    }

    let score = 68;
    const confirmations = [
      'Decisive bearish close below prior range low',
      'Retest rejected below broken support',
    ];
    if (bearBreak.bodyPct >= 65) {
      score += 7;
      confirmations.push(`Strong breakout candle body (${Math.round(bearBreak.bodyPct)}%)`);
    }
    if (last.upperWickPct >= 30) {
      score += 6;
      confirmations.push('Bearish rejection wick on retest');
    }
    if (cond.condition === 'TRENDING') score += 6;

    const qualityScore = Math.max(10, Math.min(96, Math.round(score)));
    return {
      id,
      name,
      shortName,
      direction: 'DOWN',
      qualityScore,
      tier: classifyQualityTier(qualityScore),
      activeForCondition: active,
      evidenceGroup: 'STRUCTURE_BREAK',
      confirmations,
      rejections: [],
      entryReason: 'Confirmed support breakout followed by bearish retest rejection.',
      metrics: { rangeLow: Number(rangeLow.toFixed(5)), breakoutBodyPct: bearBreak.bodyPct },
    };
  }

  return makeWait(id, name, shortName, 'STRUCTURE_BREAK', active, ['No decisive range breakout + retest setup.'], {
    rangeHigh: Number(rangeHigh.toFixed(5)),
    rangeLow: Number(rangeLow.toFixed(5)),
  });
}

/**
 * STRATEGY 04 — FALSE BREAKOUT / LIQUIDITY SWEEP
 * Previous high/low sweep -> wick rejection -> close back inside range -> momentum reversal.
 * Never enters on wick alone.
 */
export function analyzeLiquiditySweep(
  bars: SimpleBar[],
  analyzed: AnalyzedOtcCandle[],
  cond: OtcMarketConditionReport
): OtcStrategyResult {
  const id = 'LIQUIDITY_SWEEP' as const;
  const name = 'Liquidity Sweep';
  const shortName = 'Liq Sweep';
  const active = cond.preferredStrategies.includes(id) || cond.condition === 'VOLATILE' || cond.condition === 'RANGING';

  if (bars.length < 25 || analyzed.length < 25) {
    return makeWait(id, name, shortName, 'LIQUIDITY_TRAP', active, ['Need ≥25 1M bars for sweep detection.']);
  }

  const refBars = bars.slice(-22, -1);
  const prevHigh = Math.max(...refBars.map((b) => b.high));
  const prevLow = Math.min(...refBars.map((b) => b.low));
  const last = analyzed[analyzed.length - 1];

  // Bullish sweep below previous low and close back inside range
  if (last.low < prevLow && last.close > prevLow) {
    const wickOk = last.lowerWickPct >= 38;
    const confirmOk = last.direction === 'BULLISH' && last.closePosition >= 0.55;
    if (!wickOk || !confirmOk) {
      return makeWait(
        id,
        name,
        shortName,
        'LIQUIDITY_TRAP',
        active,
        ['Low swept, but missing close recovery / bullish confirmation (wick alone ignored).'],
        { sweptLow: Number(prevLow.toFixed(5)) }
      );
    }

    let score = 68;
    const confirmations = [
      'Previous low liquidity swept and reclaimed inside range',
      `Rejection lower wick (${Math.round(last.lowerWickPct)}% of bar)`,
    ];
    if (last.momentumShift === 'BULLISH') {
      score += 8;
      confirmations.push('Bullish momentum shift confirmed');
    }
    if (last.isPinBar === 'BULLISH' || last.isEngulfing === 'BULLISH') {
      score += 8;
      confirmations.push(`Reversal candle: ${last.historicalBehaviorNote}`);
    }

    const qualityScore = Math.max(10, Math.min(96, Math.round(score)));
    return {
      id,
      name,
      shortName,
      direction: 'UP',
      qualityScore,
      tier: classifyQualityTier(qualityScore),
      activeForCondition: active,
      evidenceGroup: 'LIQUIDITY_TRAP',
      confirmations,
      rejections: [],
      entryReason: 'False breakdown below prior low with confirmed bullish recovery.',
      metrics: { sweptLow: Number(prevLow.toFixed(5)), lowerWickPct: last.lowerWickPct },
    };
  }

  // Bearish sweep above previous high and close back inside range
  if (last.high > prevHigh && last.close < prevHigh) {
    const wickOk = last.upperWickPct >= 38;
    const confirmOk = last.direction === 'BEARISH' && last.closePosition <= 0.45;
    if (!wickOk || !confirmOk) {
      return makeWait(
        id,
        name,
        shortName,
        'LIQUIDITY_TRAP',
        active,
        ['High swept, but missing close rejection / bearish confirmation (wick alone ignored).'],
        { sweptHigh: Number(prevHigh.toFixed(5)) }
      );
    }

    let score = 68;
    const confirmations = [
      'Previous high liquidity swept and rejected back inside range',
      `Rejection upper wick (${Math.round(last.upperWickPct)}% of bar)`,
    ];
    if (last.momentumShift === 'BEARISH') {
      score += 8;
      confirmations.push('Bearish momentum shift confirmed');
    }
    if (last.isPinBar === 'BEARISH' || last.isEngulfing === 'BEARISH') {
      score += 8;
      confirmations.push(`Reversal candle: ${last.historicalBehaviorNote}`);
    }

    const qualityScore = Math.max(10, Math.min(96, Math.round(score)));
    return {
      id,
      name,
      shortName,
      direction: 'DOWN',
      qualityScore,
      tier: classifyQualityTier(qualityScore),
      activeForCondition: active,
      evidenceGroup: 'LIQUIDITY_TRAP',
      confirmations,
      rejections: [],
      entryReason: 'False breakout above prior high with confirmed bearish rejection.',
      metrics: { sweptHigh: Number(prevHigh.toFixed(5)), upperWickPct: last.upperWickPct },
    };
  }

  return makeWait(id, name, shortName, 'LIQUIDITY_TRAP', active, ['No previous high/low liquidity sweep detected.'], {
    prevHigh: Number(prevHigh.toFixed(5)),
    prevLow: Number(prevLow.toFixed(5)),
  });
}

/**
 * STRATEGY 05 — RANGE MARKET REVERSAL
 * Strictly sideways market; avoids midpoint; disables automatically on range breakout.
 */
export function analyzeRangeReversal(
  bars: SimpleBar[],
  analyzed: AnalyzedOtcCandle[],
  cond: OtcMarketConditionReport
): OtcStrategyResult {
  const id = 'RANGE_REVERSAL' as const;
  const name = 'Range Reversal';
  const shortName = 'Range Rev';
  const active = cond.condition === 'RANGING';

  if (bars.length < 24 || analyzed.length < 24) {
    return makeWait(id, name, shortName, 'RANGE_EXTREME', active, ['Need ≥24 1M bars for range reversal.']);
  }

  if (cond.condition !== 'RANGING') {
    return makeWait(
      id,
      name,
      shortName,
      'RANGE_EXTREME',
      false,
      [`Disabled during ${cond.condition} condition — only active in sideways ranges.`]
    );
  }

  const refBars = bars.slice(-26, -1);
  const rangeHigh = Math.max(...refBars.map((b) => b.high));
  const rangeLow = Math.min(...refBars.map((b) => b.low));
  const span = rangeHigh - rangeLow;
  const last = analyzed[analyzed.length - 1];

  if (span <= 1e-12) {
    return makeWait(id, name, shortName, 'RANGE_EXTREME', active, ['Flat zero-range market.']);
  }

  // Disable immediately on breakout beyond range
  if (last.close > rangeHigh || last.close < rangeLow) {
    return makeWait(
      id,
      name,
      shortName,
      'RANGE_EXTREME',
      false,
      ['Range breakout detected — Range Reversal paused automatically.'],
      { rangeHigh: Number(rangeHigh.toFixed(5)), rangeLow: Number(rangeLow.toFixed(5)) }
    );
  }

  const posInRange = (last.close - rangeLow) / span; // 0 = bottom, 0.5 = midpoint, 1 = top
  const midpoint = rangeLow + span * 0.5;

  // Strictly avoid midpoint zone (30%..70%)
  if (posInRange > 0.3 && posInRange < 0.7) {
    return makeWait(
      id,
      name,
      shortName,
      'RANGE_EXTREME',
      active,
      ['Price is near range midpoint — entries strictly avoided.'],
      { posInRangePct: Math.round(posInRange * 100), midpoint: Number(midpoint.toFixed(5)) }
    );
  }

  if (posInRange <= 0.3) {
    const bullOk = (last.direction === 'BULLISH' || last.isPinBar === 'BULLISH') && last.lowerWickPct >= 30;
    if (!bullOk) {
      return makeWait(id, name, shortName, 'RANGE_EXTREME', active, ['At lower range, waiting for bullish rejection.']);
    }
    let score = 66;
    const confirmations = [
      `Lower range zone (${Math.round(posInRange * 100)}% of range)`,
      `Lower-wick rejection (${Math.round(last.lowerWickPct)}%)`,
    ];
    if (last.isPinBar === 'BULLISH' || last.isEngulfing === 'BULLISH') {
      score += 9;
      confirmations.push(`Reversal confirmation: ${last.historicalBehaviorNote}`);
    }
    const qualityScore = Math.max(10, Math.min(95, Math.round(score)));
    return {
      id,
      name,
      shortName,
      direction: 'UP',
      qualityScore,
      tier: classifyQualityTier(qualityScore),
      activeForCondition: active,
      evidenceGroup: 'RANGE_EXTREME',
      confirmations,
      rejections: [],
      entryReason: 'Lower range rejection in sideways OTC market.',
      metrics: { posInRangePct: Math.round(posInRange * 100), rangeLow: Number(rangeLow.toFixed(5)), rangeHigh: Number(rangeHigh.toFixed(5)) },
    };
  }

  // Upper range zone (>= 70%)
  const bearOk = (last.direction === 'BEARISH' || last.isPinBar === 'BEARISH') && last.upperWickPct >= 30;
  if (!bearOk) {
    return makeWait(id, name, shortName, 'RANGE_EXTREME', active, ['At upper range, waiting for bearish rejection.']);
  }
  let score = 66;
  const confirmations = [
    `Upper range zone (${Math.round(posInRange * 100)}% of range)`,
    `Upper-wick rejection (${Math.round(last.upperWickPct)}%)`,
  ];
  if (last.isPinBar === 'BEARISH' || last.isEngulfing === 'BEARISH') {
    score += 9;
    confirmations.push(`Reversal confirmation: ${last.historicalBehaviorNote}`);
  }
  const qualityScore = Math.max(10, Math.min(95, Math.round(score)));
  return {
    id,
    name,
    shortName,
    direction: 'DOWN',
    qualityScore,
    tier: classifyQualityTier(qualityScore),
    activeForCondition: active,
    evidenceGroup: 'RANGE_EXTREME',
    confirmations,
    rejections: [],
    entryReason: 'Upper range rejection in sideways OTC market.',
    metrics: { posInRangePct: Math.round(posInRange * 100), rangeLow: Number(rangeLow.toFixed(5)), rangeHigh: Number(rangeHigh.toFixed(5)) },
  };
}

export function runAllFiveOtcStrategies(
  bars: SimpleBar[],
  analyzed: AnalyzedOtcCandle[],
  mtf: OtcMultiTimeframeReport,
  cond: OtcMarketConditionReport
): OtcStrategyResult[] {
  return [
    analyzeEmaTrendPullback(bars, analyzed, mtf, cond),
    analyzeSrRejection(bars, analyzed, cond),
    analyzeBreakoutRetest(bars, analyzed, cond),
    analyzeLiquiditySweep(bars, analyzed, cond),
    analyzeRangeReversal(bars, analyzed, cond),
  ];
}
