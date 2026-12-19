import type {
  BreakoutState,
  Candle,
  CandleAnatomy,
  CandlePatternInfo,
  FvgState,
  IndicatorSnapshot,
  RepeatedLevelState,
  TrendState,
} from './types.ts';

export function computeEmaSeries(values: number[], period: number): number[] {
  if (values.length === 0) return [];
  const k = 2 / (period + 1);
  const out: number[] = [values[0]];
  for (let i = 1; i < values.length; i++) {
    out.push(values[i] * k + out[i - 1] * (1 - k));
  }
  return out;
}

export function computeRsi(closes: number[], period = 9): number {
  if (closes.length < period + 1) return 50;
  let gains = 0;
  let losses = 0;
  for (let i = 1; i <= period; i++) {
    const diff = closes[i] - closes[i - 1];
    if (diff >= 0) gains += diff;
    else losses -= diff;
  }
  let avgGain = gains / period;
  let avgLoss = losses / period;
  for (let i = period + 1; i < closes.length; i++) {
    const diff = closes[i] - closes[i - 1];
    const gain = diff > 0 ? diff : 0;
    const loss = diff < 0 ? -diff : 0;
    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;
  }
  if (avgLoss === 0) return avgGain === 0 ? 50 : 100;
  const rs = avgGain / avgLoss;
  return 100 - 100 / (1 + rs);
}

export function computeMacd(
  closes: number[],
  fastPeriod = 12,
  slowPeriod = 26,
  signalPeriod = 9
): { macdLine: number; macdSignal: number; macdHistogram: number } {
  if (closes.length < slowPeriod + 2) {
    return { macdLine: 0, macdSignal: 0, macdHistogram: 0 };
  }
  const fast = computeEmaSeries(closes, fastPeriod);
  const slow = computeEmaSeries(closes, slowPeriod);
  const macdSeries = closes.map((_, i) => fast[i] - slow[i]);
  const signalSeries = computeEmaSeries(macdSeries, signalPeriod);
  const last = closes.length - 1;
  const macdLine = macdSeries[last];
  const macdSignal = signalSeries[last];
  return {
    macdLine,
    macdSignal,
    macdHistogram: macdLine - macdSignal,
  };
}

export function computeAtr(candles: Candle[], period = 14): number {
  if (candles.length < 2) {
    return candles[0] ? Math.max(candles[0].high - candles[0].low, 1e-8) : 1e-5;
  }
  const trs: number[] = [];
  for (let i = 1; i < candles.length; i++) {
    const curr = candles[i];
    const prev = candles[i - 1];
    const tr = Math.max(
      curr.high - curr.low,
      Math.abs(curr.high - prev.close),
      Math.abs(curr.low - prev.close)
    );
    trs.push(tr);
  }
  const slice = trs.slice(-period);
  const avg = slice.reduce((acc, v) => acc + v, 0) / Math.max(slice.length, 1);
  return Math.max(avg, 1e-8);
}

export function computeBollingerBands(
  closes: number[],
  period = 20,
  mult = 2
): { upper: number; middle: number; lower: number; widthPct: number } {
  const slice = closes.slice(-period);
  if (slice.length === 0) return { upper: 0, middle: 0, lower: 0, widthPct: 0 };
  const middle = slice.reduce((a, b) => a + b, 0) / slice.length;
  const variance = slice.reduce((acc, v) => acc + (v - middle) ** 2, 0) / slice.length;
  const std = Math.sqrt(variance);
  const upper = middle + mult * std;
  const lower = middle - mult * std;
  const widthPct = middle !== 0 ? ((upper - lower) / middle) * 100 : 0;
  return { upper, middle, lower, widthPct };
}

export function computeCandleAnatomy(candles: Candle[]): CandleAnatomy {
  const last = candles[candles.length - 1];
  if (!last) {
    return {
      bodyRatio: 0,
      upperWickRatio: 0,
      lowerWickRatio: 0,
      closePosition: 0.5,
      range: 0,
      isBullish: false,
      isDoji: true,
      bullishStreak: 0,
      bearishStreak: 0,
      buyerPowerPct: 50,
      sellerPowerPct: 50,
    };
  }

  const range = Math.max(last.high - last.low, 1e-9);
  const body = Math.abs(last.close - last.open);
  const upperWick = last.high - Math.max(last.open, last.close);
  const lowerWick = Math.min(last.open, last.close) - last.low;

  const bodyRatio = Math.min(1, body / range);
  const upperWickRatio = Math.min(1, upperWick / range);
  const lowerWickRatio = Math.min(1, lowerWick / range);
  const closePosition = Math.max(0, Math.min(1, (last.close - last.low) / range));
  const isBullish = last.close > last.open;
  const isDoji = bodyRatio < 0.14;

  let bullishStreak = 0;
  let bearishStreak = 0;
  for (let i = candles.length - 1; i >= 0; i--) {
    const c = candles[i];
    if (c.close > c.open) {
      if (bearishStreak > 0) break;
      bullishStreak++;
    } else if (c.close < c.open) {
      if (bullishStreak > 0) break;
      bearishStreak++;
    } else {
      break;
    }
  }

  // Estimate buyer/seller pressure solely from OHLC geometry (no fabricated volume)
  const rawBuyer =
    (isBullish ? 0.52 + bodyRatio * 0.25 : 0.42 - bodyRatio * 0.25) +
    lowerWickRatio * 0.28 -
    upperWickRatio * 0.28 +
    (closePosition - 0.5) * 0.3;
  const buyerPowerPct = Math.round(Math.max(5, Math.min(95, rawBuyer * 100)));
  const sellerPowerPct = 100 - buyerPowerPct;

  return {
    bodyRatio,
    upperWickRatio,
    lowerWickRatio,
    closePosition,
    range,
    isBullish,
    isDoji,
    bullishStreak,
    bearishStreak,
    buyerPowerPct,
    sellerPowerPct,
  };
}

export function detectCandlePatternAndPsychology(
  candles: Candle[],
  anatomy: CandleAnatomy,
  atr14: number
): CandlePatternInfo {
  const n = candles.length;
  const curr = candles[n - 1];
  if (!curr || n < 3) {
    return {
      code: 'NEUTRAL_FLOW',
      name: 'Baseline Flow',
      bias: 'NEUTRAL',
      setupType: 'NEUTRAL',
      reliability: 40,
      psychology: 'Insufficient bars for multi-candle psychology read.',
    };
  }

  const prev = candles[n - 2];
  const prev2 = candles[n - 3];
  const atr = Math.max(atr14, 1e-8);
  const currRange = Math.max(curr.high - curr.low, 1e-9);
  const prevRange = Math.max(prev.high - prev.low, 1e-9);
  const currBody = Math.abs(curr.close - curr.open);
  const prevBody = Math.abs(prev.close - prev.open);
  const prev2Body = Math.abs(prev2.close - prev2.open);
  const atrRatio = currRange / atr;

  // 1. Doji Indecision Trap
  if (anatomy.isDoji) {
    return {
      code: 'DOJI_INDECISION',
      name: 'Indecision Doji',
      bias: 'NEUTRAL',
      setupType: 'NEUTRAL',
      reliability: 35,
      psychology: `Buyers (${anatomy.buyerPowerPct}%) and sellers (${anatomy.sellerPowerPct}%) stalled in equilibrium — high OTC flip risk.`,
    };
  }

  // 2. Climax Exhaustion Spike (Oversized candle risking snap-back)
  if (atrRatio >= 2.15 && anatomy.bodyRatio >= 0.72) {
    return {
      code: 'EXHAUSTION_CLIMAX',
      name: 'Exhaustion Climax Bar',
      bias: anatomy.isBullish ? 'DOWN' : 'UP',
      setupType: 'REVERSAL',
      reliability: 68,
      psychology: anatomy.isBullish
        ? 'Oversized green expansion exhausted immediate buying liquidity — chasing UP risks OTC snap-back.'
        : 'Oversized red expansion exhausted immediate selling liquidity — chasing DOWN risks OTC snap-back.',
    };
  }

  // 3. Hammer / Pin Bar Rejection (Stop-hunt tail trapping late sellers)
  if (
    anatomy.lowerWickRatio >= 0.42 &&
    anatomy.upperWickRatio <= 0.18 &&
    anatomy.closePosition >= 0.68
  ) {
    return {
      code: 'HAMMER_PINBAR',
      name: 'Hammer Pin Bar',
      bias: 'UP',
      setupType: 'REVERSAL',
      reliability: curr.close >= curr.open ? 86 : 79,
      psychology: `Aggressive lower-wick absorption (${(anatomy.lowerWickRatio * 100).toFixed(
        0
      )}%) trapped late sellers below and drove buyer close (${anatomy.buyerPowerPct}%).`,
    };
  }

  // 4. Shooting Star / Pin Bar Rejection (Stop-hunt tail trapping late buyers)
  if (
    anatomy.upperWickRatio >= 0.42 &&
    anatomy.lowerWickRatio <= 0.18 &&
    anatomy.closePosition <= 0.32
  ) {
    return {
      code: 'SHOOTING_STAR_PINBAR',
      name: 'Shooting Star Pin',
      bias: 'DOWN',
      setupType: 'REVERSAL',
      reliability: curr.close <= curr.open ? 86 : 79,
      psychology: `Heavy upper-wick supply rejection (${(anatomy.upperWickRatio * 100).toFixed(
        0
      )}%) trapped breakout buyers above and handed control to sellers (${anatomy.sellerPowerPct}%).`,
    };
  }

  // 5. Bullish / Bearish Engulfing Absorption
  if (
    prev.close < prev.open &&
    curr.close > curr.open &&
    curr.close >= prev.open &&
    curr.open <= prev.close &&
    currBody > prevBody * 1.08 &&
    anatomy.upperWickRatio < 0.22
  ) {
    return {
      code: 'BULLISH_ENGULFING',
      name: 'Bullish Engulfing',
      bias: 'UP',
      setupType: 'REVERSAL',
      reliability: 85,
      psychology: `Buyers completely absorbed the previous bearish bar (${anatomy.buyerPowerPct}% power) with clean upper close.`,
    };
  }

  if (
    prev.close > prev.open &&
    curr.close < curr.open &&
    curr.close <= prev.open &&
    curr.open >= prev.close &&
    currBody > prevBody * 1.08 &&
    anatomy.lowerWickRatio < 0.22
  ) {
    return {
      code: 'BEARISH_ENGULFING',
      name: 'Bearish Engulfing',
      bias: 'DOWN',
      setupType: 'REVERSAL',
      reliability: 85,
      psychology: `Sellers completely overwhelmed the previous bullish bar (${anatomy.sellerPowerPct}% power) with strong lower close.`,
    };
  }

  // 6. 3-Bar Morning / Evening Star Reversal Shift
  const prevSmallBody = prevBody <= prevRange * 0.45 || prevBody <= prev2Body * 0.65;
  if (
    prev2.close < prev2.open &&
    prevBody <= prevRange * 0.35 &&
    curr.close > curr.open &&
    curr.close >= prev2.open &&
    currBody >= prev2Body * 0.7 &&
    anatomy.upperWickRatio < 0.2
  ) {
    return {
      code: 'MORNING_STAR_SHIFT',
      name: 'Morning Star Shift',
      bias: 'UP',
      setupType: 'REVERSAL',
      reliability: 78,
      psychology: '3-bar shift: selling pressure stalled into indecision and buyers fully reclaimed prior red open.',
    };
  }
  if (
    prev2.close > prev2.open &&
    prevSmallBody &&
    curr.close < curr.open &&
    curr.close <= prev2.open + prev2Body * 0.35 &&
    anatomy.lowerWickRatio < 0.24
  ) {
    return {
      code: 'EVENING_STAR_SHIFT',
      name: 'Evening Star Shift',
      bias: 'DOWN',
      setupType: 'REVERSAL',
      reliability: 83,
      psychology: '3-bar shift: buying momentum stalled and sellers drove decisive breakdown close.',
    };
  }

  // 7. Tweezer Bottom / Top Defense
  const twinTol = Math.max(atr * 0.14, 1e-8);
  if (
    prev.close < prev.open &&
    curr.close > curr.open &&
    Math.abs(curr.low - prev.low) <= twinTol &&
    anatomy.upperWickRatio < 0.22
  ) {
    return {
      code: 'TWEEZER_BOTTOM',
      name: 'Tweezer Bottom',
      bias: 'UP',
      setupType: 'REVERSAL',
      reliability: 71,
      psychology: 'Double floor defense at identical swing low neutralized sellers and shifted buyers up.',
    };
  }
  if (
    prev.close > prev.open &&
    curr.close < curr.open &&
    Math.abs(curr.high - prev.high) <= twinTol &&
    anatomy.lowerWickRatio < 0.22
  ) {
    return {
      code: 'TWEEZER_TOP',
      name: 'Tweezer Top',
      bias: 'DOWN',
      setupType: 'REVERSAL',
      reliability: 71,
      psychology: 'Double ceiling rejection at identical swing high trapped buyers and shifted sellers down.',
    };
  }

  // 8. Inside Bar Breakout Expansion
  if (prev.high <= prev2.high && prev.low >= prev2.low) {
    if (curr.close > prev.high && curr.close > curr.open && anatomy.upperWickRatio < 0.22) {
      return {
        code: 'INSIDE_BAR_BREAK_UP',
        name: 'Inside-Bar Expansion UP',
        bias: 'UP',
        setupType: 'CONTINUATION',
        reliability: 81,
        psychology: 'Coiled inside-bar compression released upward with buyers holding near bar high.',
      };
    }
    if (curr.close < prev.low && curr.close < curr.open && anatomy.lowerWickRatio < 0.22) {
      return {
        code: 'INSIDE_BAR_BREAK_DOWN',
        name: 'Inside-Bar Expansion DOWN',
        bias: 'DOWN',
        setupType: 'CONTINUATION',
        reliability: 81,
        psychology: 'Coiled inside-bar compression released downward with sellers holding near bar low.',
      };
    }
  }

  // 9. Piercing Reclaim / Dark Cloud Rejection (>50% prior body penetration)
  const prevMid = (prev.open + prev.close) / 2;
  if (
    prev.close < prev.open &&
    curr.close > curr.open &&
    curr.close > prevMid &&
    anatomy.upperWickRatio < 0.22
  ) {
    return {
      code: 'PIERCING_RECLAIM',
      name: 'Piercing Reclaim',
      bias: 'UP',
      setupType: 'REVERSAL',
      reliability: 69,
      psychology: `Bullish close crossed >50% of prior red candle (${anatomy.buyerPowerPct}% buyer shift) — requires strict higher-TF confirmation.`,
    };
  }
  if (
    prev.close > prev.open &&
    curr.close < curr.open &&
    curr.close < prevMid &&
    anatomy.lowerWickRatio < 0.22
  ) {
    return {
      code: 'DARK_CLOUD_REJECTION',
      name: 'Dark Cloud Rejection',
      bias: 'DOWN',
      setupType: 'REVERSAL',
      reliability: 82,
      psychology: `Bearish close sliced >50% of prior green candle (${anatomy.sellerPowerPct}% seller shift).`,
    };
  }

  // 10. Opposing Trap Wick Warning (Large tail against close direction)
  if (
    (anatomy.isBullish && anatomy.upperWickRatio >= 0.3) ||
    (!anatomy.isBullish && anatomy.lowerWickRatio >= 0.3)
  ) {
    return {
      code: 'TRAP_WICK_REJECTION',
      name: 'Opposing Trap Wick',
      bias: anatomy.isBullish ? 'DOWN' : 'UP',
      setupType: 'REVERSAL',
      reliability: 65,
      psychology: anatomy.isBullish
        ? `Green close carries ${(anatomy.upperWickRatio * 100).toFixed(0)}% upper rejection wick — buyer exhaustion warning.`
        : `Red close carries ${(anatomy.lowerWickRatio * 100).toFixed(0)}% lower rejection wick — seller exhaustion warning.`,
    };
  }

  // 11. Controlled Continuation Marubozu (Healthy measured body without climax spike)
  if (
    anatomy.isBullish &&
    anatomy.bodyRatio >= 0.48 &&
    anatomy.upperWickRatio < 0.2 &&
    atrRatio >= 0.45 &&
    atrRatio <= 1.65
  ) {
    return {
      code: 'CONTROLLED_MARUBOZU_UP',
      name: 'Controlled Bull Drive',
      bias: 'UP',
      setupType: 'CONTINUATION',
      reliability: 74,
      psychology: `Clean ${(anatomy.bodyRatio * 100).toFixed(0)}% bullish body with minimal upper rejection (${anatomy.buyerPowerPct}% buyer dominance).`,
    };
  }
  if (
    !anatomy.isBullish &&
    anatomy.bodyRatio >= 0.48 &&
    anatomy.lowerWickRatio < 0.2 &&
    atrRatio >= 0.45 &&
    atrRatio <= 1.65
  ) {
    return {
      code: 'CONTROLLED_MARUBOZU_DOWN',
      name: 'Controlled Bear Drive',
      bias: 'DOWN',
      setupType: 'CONTINUATION',
      reliability: 74,
      psychology: `Clean ${(anatomy.bodyRatio * 100).toFixed(0)}% bearish body with minimal lower rejection (${anatomy.sellerPowerPct}% seller dominance).`,
    };
  }

  return {
    code: 'NEUTRAL_FLOW',
    name: anatomy.isBullish ? 'Measured Bull Bar' : 'Measured Bear Bar',
    bias: anatomy.buyerPowerPct >= 62 ? 'UP' : anatomy.sellerPowerPct >= 62 ? 'DOWN' : 'NEUTRAL',
    setupType: anatomy.bullishStreak >= 2 || anatomy.bearishStreak >= 2 ? 'CONTINUATION' : 'NEUTRAL',
    reliability: 60,
    psychology: `Order flow balance: Buyer ${anatomy.buyerPowerPct}% vs Seller ${anatomy.sellerPowerPct}% (body ${(
      anatomy.bodyRatio * 100
    ).toFixed(0)}%).`,
  };
}

export function findSupportResistance(candles: Candle[], lookback = 40): {
  support: number;
  resistance: number;
  demandZone: [number, number];
  supplyZone: [number, number];
} {
  const slice = candles.slice(-lookback);
  if (slice.length === 0) {
    return { support: 0, resistance: 0, demandZone: [0, 0], supplyZone: [0, 0] };
  }

  const lows: number[] = [];
  const highs: number[] = [];
  for (let i = 1; i < slice.length - 1; i++) {
    if (slice[i].low <= slice[i - 1].low && slice[i].low <= slice[i + 1].low) {
      lows.push(slice[i].low);
    }
    if (slice[i].high >= slice[i - 1].high && slice[i].high >= slice[i + 1].high) {
      highs.push(slice[i].high);
    }
  }

  const minLow = Math.min(...slice.map((c) => c.low));
  const maxHigh = Math.max(...slice.map((c) => c.high));

  // Pick recent swing low/high closest to active price or global min/max fallback
  const lastClose = slice[slice.length - 1].close;
  const validSupports = lows.filter((l) => l <= lastClose);
  const validResistances = highs.filter((h) => h >= lastClose);

  const support = validSupports.length > 0 ? Math.max(...validSupports) : minLow;
  const resistance = validResistances.length > 0 ? Math.min(...validResistances) : maxHigh;

  const span = Math.max(maxHigh - minLow, 1e-8);
  const zonePad = span * 0.08;

  return {
    support,
    resistance,
    demandZone: [support - zonePad * 0.5, support + zonePad],
    supplyZone: [resistance - zonePad, resistance + zonePad * 0.5],
  };
}

export function computeIndicatorSnapshot(candles: Candle[]): IndicatorSnapshot {
  const closedOrLatest = candles.length > 0 ? candles : [{ time: 0, open: 1, high: 1, low: 1, close: 1, complete: true }];
  const closes = closedOrLatest.map((c) => c.close);
  const last = closedOrLatest[closedOrLatest.length - 1];

  const ema6Series = computeEmaSeries(closes, 6);
  const ema9Series = computeEmaSeries(closes, 9);
  const ema18Series = computeEmaSeries(closes, 18);
  const ema21Series = computeEmaSeries(closes, 21);

  const lastIdx = closes.length - 1;
  const ema6 = ema6Series[lastIdx];
  const ema9 = ema9Series[lastIdx];
  const ema18 = ema18Series[lastIdx];
  const ema21 = ema21Series[lastIdx];

  const rsi9 = computeRsi(closes, 9);
  const macd = computeMacd(closes, 12, 26, 9);
  const atr14 = computeAtr(closedOrLatest, 14);
  const bb = computeBollingerBands(closes, 20, 2);
  const sr = findSupportResistance(closedOrLatest, 45);
  const anatomy = computeCandleAnatomy(closedOrLatest);
  const candlePattern = detectCandlePatternAndPsychology(closedOrLatest, anatomy, atr14);

  const prev5 = closes.length >= 6 ? closes[closes.length - 6] : closes[0];
  const momentum5 = prev5 !== 0 ? ((last.close - prev5) / prev5) * 100 : 0;

  // Prior swing levels strictly BEFORE the latest 1-2 bars to detect confirmed vs unconfirmed breakouts/fakeouts
  const nBars = closedOrLatest.length;
  const prevBar = closedOrLatest[Math.max(0, nBars - 2)];
  const preBreakBase2 = closedOrLatest.slice(Math.max(0, nBars - 22), Math.max(0, nBars - 2));
  const preBreakBase1 = closedOrLatest.slice(Math.max(0, nBars - 16), Math.max(0, nBars - 1));

  const priorSwingHigh =
    preBreakBase2.length > 0
      ? Math.max(...preBreakBase2.map((c) => c.high))
      : sr.resistance;
  const priorSwingLow =
    preBreakBase2.length > 0
      ? Math.min(...preBreakBase2.map((c) => c.low))
      : sr.support;

  const recent15High =
    preBreakBase1.length > 0
      ? Math.max(...preBreakBase1.map((c) => c.high))
      : priorSwingHigh;
  const recent15Low =
    preBreakBase1.length > 0
      ? Math.min(...preBreakBase1.map((c) => c.low))
      : priorSwingLow;

  let breakoutState: BreakoutState = 'NONE';
  if (nBars >= 6) {
    const prevBrokeUp = prevBar.close > priorSwingHigh;
    const prevBrokeDown = prevBar.close < priorSwingLow;
    const prevWickedUp = prevBar.high > priorSwingHigh;
    const prevWickedDown = prevBar.low < priorSwingLow;

    const fakeBreakoutRev =
      (prevWickedUp || last.high > priorSwingHigh) &&
      prevBar.close >= priorSwingHigh - atr14 * 0.12 &&
      last.close < priorSwingHigh &&
      last.close < last.open &&
      last.close < prevBar.open &&
      anatomy.bodyRatio >= 0.4 &&
      anatomy.lowerWickRatio < 0.2;

    const fakeBreakdownRev =
      (prevWickedDown || last.low < priorSwingLow) &&
      prevBar.close <= priorSwingLow + atr14 * 0.12 &&
      last.close > priorSwingLow &&
      last.close > last.open &&
      last.close > prevBar.open &&
      anatomy.bodyRatio >= 0.4 &&
      anatomy.upperWickRatio < 0.2;

    const confirmedBreakoutHold =
      prevBrokeUp &&
      last.close > priorSwingHigh &&
      last.close > last.open &&
      last.low <= priorSwingHigh + atr14 * 0.45 &&
      anatomy.bodyRatio >= 0.36 &&
      anatomy.upperWickRatio < 0.24;

    const confirmedBreakdownHold =
      prevBrokeDown &&
      last.close < priorSwingLow &&
      last.close < last.open &&
      last.high >= priorSwingLow - atr14 * 0.45 &&
      anatomy.bodyRatio >= 0.36 &&
      anatomy.lowerWickRatio < 0.24;

    const unconfirmedFreshBreakout =
      (last.high > recent15High || last.close > recent15High) &&
      prevBar.close <= recent15High;

    const unconfirmedFreshBreakdown =
      (last.low < recent15Low || last.close < recent15Low) &&
      prevBar.close >= recent15Low;

    if (fakeBreakoutRev) {
      breakoutState = 'CONFIRMED_FAKE_BREAKOUT_REV';
    } else if (fakeBreakdownRev) {
      breakoutState = 'CONFIRMED_FAKE_BREAKDOWN_REV';
    } else if (confirmedBreakoutHold) {
      breakoutState = 'CONFIRMED_BREAKOUT_HOLD';
    } else if (confirmedBreakdownHold) {
      breakoutState = 'CONFIRMED_BREAKDOWN_HOLD';
    } else if (unconfirmedFreshBreakout) {
      breakoutState = 'UNCONFIRMED_BREAKOUT';
    } else if (unconfirmedFreshBreakdown) {
      breakoutState = 'UNCONFIRMED_BREAKDOWN';
    }
  }

  // 5-6 Minute Repeated Level Re-test Detection:
  // If market already reversed from a support/resistance level 2..7 bars (~2-6m) ago and returns to that same level,
  // hold off counter-reversals and wait to confirm whether the level breaks or holds cleanly.
  let repeatedLevelState: RepeatedLevelState = 'NONE';
  let repeatedLevelPrice: number | null = null;
  let levelTestsLast6m = 0;

  if (nBars >= 8) {
    const tol = Math.max(atr14 * 0.3, 1e-8);
    const bounceMinMove = Math.max(atr14 * 0.85, 1e-8);
    const lookStart = Math.max(1, nBars - 8);
    const lookEnd = nBars - 3; // 2..7 bars prior (excludes immediate previous bar)

    let matchedSupportLvl: number | null = null;
    let supportTouches = 0;
    let matchedResistanceLvl: number | null = null;
    let resistanceTouches = 0;

    for (let k = lookStart; k <= lookEnd; k++) {
      const bar = closedOrLatest[k];
      const prevK = closedOrLatest[k - 1];
      const nextK = closedOrLatest[k + 1];

      // Check prior support reversal bounce within last 5-6m (true pivot low + meaningful bounce)
      const isSwingLow =
        (bar.low <= prevK.low && bar.low <= nextK.low) ||
        Math.abs(bar.low - sr.support) <= tol * 0.65;
      if (isSwingLow) {
        let maxBounce = bar.close;
        for (let j = k + 1; j <= nBars - 2; j++) {
          if (closedOrLatest[j].high > maxBounce) maxBounce = closedOrLatest[j].high;
        }
        if (maxBounce - bar.low >= bounceMinMove) {
          const nearSameSupport = Math.abs(last.low - bar.low) <= tol || Math.abs(last.close - bar.low) <= tol;
          const brokeSameSupport = prevBar.close < bar.low - tol * 0.15 && last.close < bar.low - tol * 0.2;
          if (nearSameSupport || brokeSameSupport) {
            supportTouches++;
            matchedSupportLvl = bar.low;
          }
        }
      }

      // Check prior resistance reversal rejection within last 5-6m (true pivot high + meaningful rejection drop)
      const isSwingHigh =
        (bar.high >= prevK.high && bar.high >= nextK.high) ||
        Math.abs(bar.high - sr.resistance) <= tol * 0.65;
      if (isSwingHigh) {
        let minDrop = bar.close;
        for (let j = k + 1; j <= nBars - 2; j++) {
          if (closedOrLatest[j].low < minDrop) minDrop = closedOrLatest[j].low;
        }
        if (bar.high - minDrop >= bounceMinMove) {
          const nearSameResistance = Math.abs(last.high - bar.high) <= tol || Math.abs(last.close - bar.high) <= tol;
          const brokeSameResistance = prevBar.close > bar.high + tol * 0.15 && last.close > bar.high + tol * 0.2;
          if (nearSameResistance || brokeSameResistance) {
            resistanceTouches++;
            matchedResistanceLvl = bar.high;
          }
        }
      }
    }

    if (matchedResistanceLvl !== null) {
      const prevBrokeUp = prevBar.close > matchedResistanceLvl + tol * 0.12;
      const retestHoldUp =
        prevBrokeUp &&
        last.low <= matchedResistanceLvl + tol * 0.75 &&
        last.close > matchedResistanceLvl + tol * 0.1 &&
        anatomy.upperWickRatio < 0.22 &&
        (last.close > last.open || anatomy.lowerWickRatio >= 0.34);
      if (retestHoldUp) {
        repeatedLevelState = 'LEVEL_BREAK_CONFIRMED_UP';
        repeatedLevelPrice = matchedResistanceLvl;
        levelTestsLast6m = resistanceTouches + 1;
      } else if (last.high >= matchedResistanceLvl - tol && last.close <= matchedResistanceLvl + tol * 0.45) {
        repeatedLevelState = 'RETESTED_RESISTANCE_WAIT';
        repeatedLevelPrice = matchedResistanceLvl;
        levelTestsLast6m = resistanceTouches + 1;
      }
    }

    if (repeatedLevelState === 'NONE' && matchedSupportLvl !== null) {
      const prevBrokeDown = prevBar.close < matchedSupportLvl - tol * 0.12;
      const retestHoldDown =
        prevBrokeDown &&
        last.high >= matchedSupportLvl - tol * 0.75 &&
        last.close < matchedSupportLvl - tol * 0.1 &&
        anatomy.lowerWickRatio < 0.22 &&
        (last.close < last.open || anatomy.upperWickRatio >= 0.34);
      if (retestHoldDown) {
        repeatedLevelState = 'LEVEL_BREAK_CONFIRMED_DOWN';
        repeatedLevelPrice = matchedSupportLvl;
        levelTestsLast6m = supportTouches + 1;
      } else if (last.low <= matchedSupportLvl + tol && last.close >= matchedSupportLvl - tol * 0.45) {
        repeatedLevelState = 'RETESTED_SUPPORT_WAIT';
        repeatedLevelPrice = matchedSupportLvl;
        levelTestsLast6m = supportTouches + 1;
      }
    }
  }

  // Fair Value Gap (FVG) Draw-on-Liquidity Magnet Detection (last 22 bars)
  // An unmitigated 3-candle imbalance zone ahead of price acts as an institutional liquidity magnet.
  let overheadMagnetZone: [number, number] | null = null;
  let belowMagnetZone: [number, number] | null = null;
  if (nBars >= 6) {
    const fvgStart = Math.max(2, nBars - 22);
    for (let k = nBars - 2; k >= fvgStart; k--) {
      const a = closedOrLatest[k - 2];
      const b = closedOrLatest[k - 1];
      const c = closedOrLatest[k];
      // Bearish displacement FVG overhead [c.high, a.low] -> draws price UP into the gap
      if (
        !overheadMagnetZone &&
        c.high < a.low &&
        b.open - b.close >= atr14 * 0.25 &&
        c.high > last.close &&
        c.high - last.close <= atr14 * 1.8
      ) {
        let filled = false;
        for (let j = k + 1; j < nBars; j++) {
          if (closedOrLatest[j].high >= a.low) {
            filled = true;
            break;
          }
        }
        if (!filled) {
          overheadMagnetZone = [c.high, a.low];
        }
      }
      // Bullish displacement FVG below [a.high, c.low] -> draws price DOWN into the gap
      if (
        !belowMagnetZone &&
        c.low > a.high &&
        b.close - b.open >= atr14 * 0.25 &&
        last.close > c.low &&
        last.close - c.low <= atr14 * 1.8
      ) {
        let filled = false;
        for (let j = k + 1; j < nBars; j++) {
          if (closedOrLatest[j].low <= a.high) {
            filled = true;
            break;
          }
        }
        if (!filled) {
          belowMagnetZone = [a.high, c.low];
        }
      }
      if (overheadMagnetZone && belowMagnetZone) break;
    }
  }

  let fvgState: FvgState = 'NONE';
  let fvgZone: [number, number] | null = null;
  if (overheadMagnetZone && belowMagnetZone) {
    fvgState = 'BOTH_SIDED_FVG';
    const distUp = overheadMagnetZone[0] - last.close;
    const distDown = last.close - belowMagnetZone[1];
    fvgZone = distUp <= distDown ? overheadMagnetZone : belowMagnetZone;
  } else if (overheadMagnetZone) {
    fvgState = 'BULLISH_FVG_MAGNET';
    fvgZone = overheadMagnetZone;
  } else if (belowMagnetZone) {
    fvgState = 'BEARISH_FVG_MAGNET';
    fvgZone = belowMagnetZone;
  }

  // Real-time OTC Behavior Metrics (Chop, Indecision, Efficiency Ratio & Continuation Rate)
  const last10 = closedOrLatest.slice(-10);
  const dojiCount10 = last10.filter((c) => {
    const r = Math.max(c.high - c.low, 1e-9);
    return Math.abs(c.close - c.open) / r < 0.16;
  }).length;

  let colorFlips10 = 0;
  for (let k = 1; k < last10.length; k++) {
    if ((last10[k].close >= last10[k].open) !== (last10[k - 1].close >= last10[k - 1].open)) {
      colorFlips10++;
    }
  }

  const winEr = closedOrLatest.slice(-13);
  let efficiencyRatio12 = 0;
  if (winEr.length >= 2) {
    const netMove = Math.abs(winEr[winEr.length - 1].close - winEr[0].close);
    let pathSum = 0;
    for (let k = 1; k < winEr.length; k++) {
      pathSum += Math.abs(winEr[k].close - winEr[k - 1].close);
    }
    efficiencyRatio12 = pathSum > 0 ? Number((netMove / pathSum).toFixed(3)) : 0;
  }

  const winCont = closedOrLatest.slice(-26);
  let contMatches = 0;
  let contSamples = 0;
  for (let k = 0; k < winCont.length - 1; k++) {
    const b = winCont[k];
    const nx = winCont[k + 1];
    const r = b.high - b.low;
    if (r > 0 && Math.abs(b.close - b.open) / r >= 0.5) {
      contSamples++;
      if ((b.close > b.open) === (nx.close > nx.open)) {
        contMatches++;
      }
    }
  }
  const continuationRate25 =
    contSamples >= 5 ? Number((contMatches / contSamples).toFixed(3)) : 0.5;

  return {
    price: last.close,
    ema6,
    ema9,
    ema18,
    ema21,
    rsi9,
    macdLine: macd.macdLine,
    macdSignal: macd.macdSignal,
    macdHistogram: macd.macdHistogram,
    atr14,
    atrRatio: atr14 > 0 ? anatomy.range / atr14 : 1,
    bbUpper: bb.upper,
    bbMiddle: bb.middle,
    bbLower: bb.lower,
    bbWidthPct: bb.widthPct,
    momentum5,
    supportLevel: sr.support,
    resistanceLevel: sr.resistance,
    priorSwingHigh,
    priorSwingLow,
    breakoutState,
    repeatedLevelState,
    repeatedLevelPrice,
    levelTestsLast6m,
    fvgState,
    fvgZone,
    dojiCount10,
    colorFlips10,
    efficiencyRatio12,
    continuationRate25,
    demandZone: sr.demandZone,
    supplyZone: sr.supplyZone,
    anatomy,
    candlePattern,
  };
}

export function determineTrend(candles: Candle[]): TrendState {
  if (candles.length < 10) return 'RANGING';
  const closes = candles.map((c) => c.close);
  const ema6 = computeEmaSeries(closes, 6);
  const ema18 = computeEmaSeries(closes, 18);
  const last = closes.length - 1;
  const prev = Math.max(0, last - 3);
  const atr = computeAtr(candles, 14);
  const diff = ema6[last] - ema18[last];
  const slope = ema6[last] - ema6[prev];

  if (diff > atr * 0.15 && slope > 0) return 'BULLISH';
  if (diff < -atr * 0.15 && slope < 0) return 'BEARISH';
  return 'RANGING';
}

export function aggregateCandlesFrom1m(candles1m: Candle[], tfMinutes: number): Candle[] {
  if (tfMinutes <= 1) return candles1m;
  const bucketSec = tfMinutes * 60;
  const buckets = new Map<number, Candle>();

  for (const c of candles1m) {
    const start = Math.floor(c.time / bucketSec) * bucketSec;
    const existing = buckets.get(start);
    if (!existing) {
      buckets.set(start, {
        time: start,
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
        complete: c.complete,
      });
    } else {
      existing.high = Math.max(existing.high, c.high);
      existing.low = Math.min(existing.low, c.low);
      existing.close = c.close;
      existing.complete = existing.complete && c.complete;
    }
  }

  return Array.from(buckets.values()).sort((a, b) => a.time - b.time);
}

