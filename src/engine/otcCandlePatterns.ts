import type { Candle, Timeframe, TrendState } from './types.ts';
import type { MarketStructureAnalysis } from './pyquotexStructure.ts';

export interface StrictCandleClassification {
  index: number;
  time: number;
  color: 'GREEN' | 'RED' | 'FLAT';
  body: number;
  range: number;
  upperWick: number;
  lowerWick: number;
  bodyRatio: number;
  upperWickRatio: number;
  lowerWickRatio: number;
  isStrictDoji: boolean;
  isStrictHammer: boolean;
  hammerKind: 'NONE' | 'HAMMER' | 'INVERTED_HAMMER';
}

/**
 * Classifies an OHLC candle with strict Doji & Hammer rules:
 * - True Doji: tiny body <= 14% of total candle range (indecision).
 * - True Hammer / Inverted Hammer: small body (14%..30% of range) with ONE long wick
 *   >= 55% of total range AND >= 2.0x body size, while the opposite wick is <= 15%.
 * - Medium/large bodies that happen to have a wick (> 30% bodyRatio) are NEVER misclassified as Hammers.
 */
export function classifyStrictCandle(candle: Candle, index = 0): StrictCandleClassification {
  const range = Math.max(candle.high - candle.low, 1e-9);
  const body = Math.abs(candle.close - candle.open);
  const upperWick = Math.max(0, candle.high - Math.max(candle.open, candle.close));
  const lowerWick = Math.max(0, Math.min(candle.open, candle.close) - candle.low);

  const bodyRatio = Math.min(1, body / range);
  const upperWickRatio = Math.min(1, upperWick / range);
  const lowerWickRatio = Math.min(1, lowerWick / range);

  const isStrictDoji = bodyRatio <= 0.14;
  const smallHammerBody = bodyRatio > 0.14 && bodyRatio <= 0.30;

  let isStrictHammer = false;
  let hammerKind: 'NONE' | 'HAMMER' | 'INVERTED_HAMMER' = 'NONE';

  if (smallHammerBody) {
    if (lowerWickRatio >= 0.55 && lowerWick >= body * 2.0 && upperWickRatio <= 0.15) {
      isStrictHammer = true;
      hammerKind = 'HAMMER';
    } else if (upperWickRatio >= 0.55 && upperWick >= body * 2.0 && lowerWickRatio <= 0.15) {
      isStrictHammer = true;
      hammerKind = 'INVERTED_HAMMER';
    }
  }

  const color: 'GREEN' | 'RED' | 'FLAT' =
    candle.close > candle.open ? 'GREEN' : candle.close < candle.open ? 'RED' : 'FLAT';

  return {
    index,
    time: candle.time,
    color,
    body,
    range,
    upperWick,
    lowerWick,
    bodyRatio,
    upperWickRatio,
    lowerWickRatio,
    isStrictDoji,
    isStrictHammer,
    hammerKind,
  };
}

export type OtcSnrZone =
  | 'AT_SUPPORT'
  | 'AT_RESISTANCE'
  | 'DEMAND_ZONE'
  | 'SUPPLY_ZONE'
  | 'BREAKOUT_ZONE'
  | 'MID_RANGE';

export type OtcVolatilityRegime = 'LOW' | 'HEALTHY' | 'HIGH';

export interface CandleFootprintSummary {
  buyerPressurePct: number;
  sellerPressurePct: number;
  trendlineSlope: 'UP' | 'DOWN' | 'FLAT';
  bodyMomentum: 'STRONG_BULL' | 'STRONG_BEAR' | 'BALANCED';
  wickRejection: 'UPPER_REJECTION' | 'LOWER_REJECTION' | 'NONE';
}

export interface OtcPatternSignalResult {
  direction: 'UP' | 'DOWN' | 'NEUTRAL';
  confidence: number;
  setupType: string;
  candlePattern: string;
  snrZone: OtcSnrZone;
  trendContext: 'BULLISH' | 'BEARISH' | 'RANGING';
  volatilityRegime: OtcVolatilityRegime;
  footprint: CandleFootprintSummary;
  reasons: string[];
  trapWarnings: string[];
  blockedByTrap: boolean;
  sequenceMatched: boolean;
}

function computeTrendlineSlope(candles: Candle[]): 'UP' | 'DOWN' | 'FLAT' {
  const slice = candles.slice(-16);
  const n = slice.length;
  if (n < 6) return 'FLAT';
  let sumX = 0;
  let sumY = 0;
  let sumXY = 0;
  let sumX2 = 0;
  for (let i = 0; i < n; i++) {
    sumX += i;
    sumY += slice[i].close;
    sumXY += i * slice[i].close;
    sumX2 += i * i;
  }
  const denom = n * sumX2 - sumX * sumX;
  if (Math.abs(denom) < 1e-12) return 'FLAT';
  const slope = (n * sumXY - sumX * sumY) / denom;
  const avgRange =
    slice.reduce((acc, c) => acc + Math.max(c.high - c.low, 0), 0) / Math.max(1, n);
  const normSlope = avgRange > 0 ? slope / avgRange : 0;
  if (normSlope >= 0.045) return 'UP';
  if (normSlope <= -0.045) return 'DOWN';
  return 'FLAT';
}

function computeAtr14(candles: Candle[]): number {
  if (candles.length < 2) return candles[0] ? Math.max(candles[0].high - candles[0].low, 1e-8) : 1e-5;
  const trs: number[] = [];
  for (let i = Math.max(1, candles.length - 14); i < candles.length; i++) {
    const cur = candles[i];
    const prev = candles[i - 1];
    trs.push(Math.max(cur.high - cur.low, Math.abs(cur.high - prev.close), Math.abs(cur.low - prev.close)));
  }
  const sum = trs.reduce((a, b) => a + b, 0);
  return Math.max(sum / Math.max(1, trs.length), 1e-8);
}

/**
 * Evaluates user-requested 4-candle sequence setups (R+G+G+R -> PUT, G+R+R+G -> CALL),
 * 3-bar pullback reclaim, clean trendline/S-R bounce, strict hammer/doji avoidance inside the setup,
 * candle footprint pressure, and OTC trap filters.
 */
export function evaluateEnhancedOtcConfluence(input: {
  candles1m: Candle[];
  trends: Record<Timeframe, TrendState>;
  structure: MarketStructureAnalysis;
}): OtcPatternSignalResult {
  const { candles1m, trends, structure } = input;
  const n = candles1m.length;

  const neutralBase = (warn: string, blocked = false): OtcPatternSignalResult => ({
    direction: 'NEUTRAL',
    confidence: 0,
    setupType: 'NEUTRAL',
    candlePattern: 'NONE',
    snrZone: 'MID_RANGE',
    trendContext: structure.trend,
    volatilityRegime: 'HEALTHY',
    footprint: {
      buyerPressurePct: 50,
      sellerPressurePct: 50,
      trendlineSlope: 'FLAT',
      bodyMomentum: 'BALANCED',
      wickRejection: 'NONE',
    },
    reasons: [],
    trapWarnings: warn ? [warn] : [],
    blockedByTrap: blocked,
    sequenceMatched: false,
  });

  if (n < 8) {
    return neutralBase('Insufficient candle history (<8 bars)');
  }

  const atr = computeAtr14(candles1m);
  const last4 = candles1m.slice(-4).map((c, idx) => classifyStrictCandle(c, n - 4 + idx));
  const [c1, c2, c3, c4] = last4; // c4 is the live/current confirmation bar (evaluated at 5s pre-entry!)
  const latest = candles1m[n - 1];
  const prev = candles1m[n - 2];

  const trendlineSlope = computeTrendlineSlope(candles1m);
  const atrRatio = c4.range / atr;
  const volatilityRegime: OtcVolatilityRegime =
    atrRatio < 0.38 ? 'LOW' : atrRatio > 2.05 ? 'HIGH' : 'HEALTHY';

  // Candle Footprint (OHLC orderflow balance on last bar)
  const closePos = c4.range > 0 ? (latest.close - latest.low) / c4.range : 0.5;
  const rawBuyer =
    (c4.color === 'GREEN' ? 0.52 + c4.bodyRatio * 0.28 : 0.42 - c4.bodyRatio * 0.28) +
    c4.lowerWickRatio * 0.26 -
    c4.upperWickRatio * 0.26 +
    (closePos - 0.5) * 0.28;
  const buyerPressurePct = Math.round(Math.max(5, Math.min(95, rawBuyer * 100)));
  const sellerPressurePct = 100 - buyerPressurePct;

  const footprint: CandleFootprintSummary = {
    buyerPressurePct,
    sellerPressurePct,
    trendlineSlope,
    bodyMomentum:
      c4.color === 'GREEN' && c4.bodyRatio >= 0.42
        ? 'STRONG_BULL'
        : c4.color === 'RED' && c4.bodyRatio >= 0.42
        ? 'STRONG_BEAR'
        : 'BALANCED',
    wickRejection:
      c4.upperWickRatio >= 0.32
        ? 'UPPER_REJECTION'
        : c4.lowerWickRatio >= 0.32
        ? 'LOWER_REJECTION'
        : 'NONE',
  };

  // Determine S/R & Zone location cleanly
  const sup = structure.supportLevel ?? Math.min(...candles1m.slice(-25).map((c) => c.low));
  const res = structure.resistanceLevel ?? Math.max(...candles1m.slice(-25).map((c) => c.high));
  const span = Math.max(res - sup, atr);
  const relPos = (latest.close - sup) / span;
  let snrZone: OtcSnrZone = 'MID_RANGE';
  if (latest.close > res + atr * 0.15 || latest.close < sup - atr * 0.15) {
    snrZone = 'BREAKOUT_ZONE';
  } else if (latest.low <= sup + atr * 0.45 && relPos <= 0.28) {
    snrZone = 'AT_SUPPORT';
  } else if (latest.high >= res - atr * 0.45 && relPos >= 0.72) {
    snrZone = 'AT_RESISTANCE';
  } else if (relPos <= 0.34) {
    snrZone = 'DEMAND_ZONE';
  } else if (relPos >= 0.66) {
    snrZone = 'SUPPLY_ZONE';
  }

  // Global OTC chop & trap inspection across last 10 bars
  const last10 = candles1m.slice(-10).map((c, idx) => classifyStrictCandle(c, idx));
  const strictDojiCount10 = last10.filter((c) => c.isStrictDoji).length;
  let colorFlips10 = 0;
  for (let i = 1; i < last10.length; i++) {
    if (last10[i].color !== 'FLAT' && last10[i - 1].color !== 'FLAT' && last10[i].color !== last10[i - 1].color) {
      colorFlips10++;
    }
  }

  const trapWarnings: string[] = [];
  if (strictDojiCount10 >= 4) {
    trapWarnings.push(`High Doji chop (${strictDojiCount10}/10 strict dojis)`);
  }
  if (colorFlips10 >= 8) {
    trapWarnings.push(`Ping-pong chop (${colorFlips10}/9 alternating flips)`);
  }
  if (volatilityRegime === 'HIGH' && c4.bodyRatio >= 0.76) {
    trapWarnings.push('Climax exhaustion spike — snap-back trap risk');
  }

  const fourBarHasHammerOrDoji = last4.some((c) => c.isStrictDoji || c.isStrictHammer);
  if (fourBarHasHammerOrDoji) {
    const culprit = last4.find((c) => c.isStrictDoji || c.isStrictHammer)!;
    trapWarnings.push(
      culprit.isStrictDoji
        ? 'Strict Doji detected inside 4-candle pattern window — avoiding setup'
        : `Strict ${culprit.hammerKind === 'HAMMER' ? 'Hammer' : 'Inverted Hammer'} trap detected inside 4-candle sequence`
    );
  }

  const hardChopTrap = strictDojiCount10 >= 4 || colorFlips10 >= 8;
  if (hardChopTrap) {
    return {
      ...neutralBase(trapWarnings[0], true),
      snrZone,
      volatilityRegime,
      footprint,
      trapWarnings,
    };
  }

  // PRIORITY 1: Exact User 4-Candle Color Sequence + Confirmation Patterns
  // Pattern A: RED + GREEN + GREEN + RED -> Next Candle RED (DOWN / PUT)
  // Pattern B: GREEN + RED + RED + GREEN -> Next Candle GREEN (UP / CALL)
  const isRedGreenGreenRed =
    c1.color === 'RED' && c2.color === 'GREEN' && c3.color === 'GREEN' && c4.color === 'RED';
  const isGreenRedRedGreen =
    c1.color === 'GREEN' && c2.color === 'RED' && c3.color === 'RED' && c4.color === 'GREEN';

  if (isRedGreenGreenRed || isGreenRedRedGreen) {
    if (fourBarHasHammerOrDoji) {
      return {
        direction: 'NEUTRAL',
        confidence: 35,
        setupType: isRedGreenGreenRed ? 'R_G_G_R_BLOCKED' : 'G_R_R_G_BLOCKED',
        candlePattern: isRedGreenGreenRed ? 'R+G+G+R (Trap Avoided)' : 'G+R+R+G (Trap Avoided)',
        snrZone,
        trendContext: structure.trend,
        volatilityRegime,
        footprint,
        reasons: [],
        trapWarnings,
        blockedByTrap: true,
        sequenceMatched: false,
      };
    }

    const dir: 'UP' | 'DOWN' = isGreenRedRedGreen ? 'UP' : 'DOWN';
    // Check strong opposing trap wick on candle 4
    const opposingWick = dir === 'UP' ? c4.upperWickRatio : c4.lowerWickRatio;
    if (opposingWick >= 0.40) {
      trapWarnings.push(`Candle 4 has large ${(opposingWick * 100).toFixed(0)}% opposing wick trap`);
      return {
        direction: 'NEUTRAL',
        confidence: 42,
        setupType: 'WICK_TRAP_AVOIDED',
        candlePattern: isRedGreenGreenRed ? 'R+G+G+R' : 'G+R+R+G',
        snrZone,
        trendContext: structure.trend,
        volatilityRegime,
        footprint,
        reasons: [],
        trapWarnings,
        blockedByTrap: true,
        sequenceMatched: false,
      };
    }

    let conf = 78;
    const reasons: string[] = [
      isRedGreenGreenRed
        ? '4-Candle Sequence R+G+G+R confirmed RED at pre-entry (No Hammer/Doji trap)'
        : '4-Candle Sequence G+R+R+G confirmed GREEN at pre-entry (No Hammer/Doji trap)',
    ];

    if (
      (dir === 'UP' && (trends['5m'] === 'BULLISH' || trendlineSlope === 'UP')) ||
      (dir === 'DOWN' && (trends['5m'] === 'BEARISH' || trendlineSlope === 'DOWN'))
    ) {
      conf += 7;
      reasons.push(`Aligned with ${dir === 'UP' ? 'Bullish' : 'Bearish'} trendline & 5m flow`);
    }
    if (
      (dir === 'UP' && (snrZone === 'AT_SUPPORT' || snrZone === 'DEMAND_ZONE')) ||
      (dir === 'DOWN' && (snrZone === 'AT_RESISTANCE' || snrZone === 'SUPPLY_ZONE'))
    ) {
      conf += 5;
      reasons.push(`Strong zone reaction (${snrZone.replace(/_/g, ' ')})`);
    }
    if (c4.bodyRatio >= 0.40) {
      conf += 4;
      reasons.push(`Solid confirmation candle body (${Math.round(c4.bodyRatio * 100)}%)`);
    }
    const targetTrend = dir === 'UP' ? 'BULLISH' : 'BEARISH';
    const oppTrend = dir === 'UP' ? 'BEARISH' : 'BULLISH';
    const alignedHtf = (['15m', '30m', '1h', '4h'] as const).filter(
      (tf) => trends[tf] === targetTrend
    );
    const opposedHtf = (['15m', '30m', '1h', '4h'] as const).filter(
      (tf) => trends[tf] === oppTrend
    );
    if (alignedHtf.length > 0) {
      conf += Math.min(5, alignedHtf.length * 2);
      reasons.push(`HTF aligned (${alignedHtf.join('+')})`);
    }
    if (opposedHtf.length >= 2) {
      conf = Math.max(58, conf - opposedHtf.length * 3);
      trapWarnings.push(`HTF headwind (${opposedHtf.join('+')} opposing)`);
    }

    return {
      direction: dir,
      confidence: Math.min(96, conf),
      setupType: isRedGreenGreenRed ? 'R_G_G_R_CONT' : 'G_R_R_G_CONT',
      candlePattern: isRedGreenGreenRed ? 'R+G+G+R → DOWN' : 'G+R+R+G → UP',
      snrZone,
      trendContext: structure.trend,
      volatilityRegime,
      footprint,
      reasons,
      trapWarnings,
      blockedByTrap: false,
      sequenceMatched: true,
    };
  }

  // PRIORITY 2: Balanced Clean Pattern + Confirmation setups (avoid over-filtering good setups)
  if (c4.isStrictDoji || c4.isStrictHammer) {
    return {
      ...neutralBase(
        c4.isStrictDoji
          ? 'Confirmation candle is strict Doji — avoiding entry'
          : 'Confirmation candle is strict Hammer/Pin-bar — avoiding ambiguous flip',
        true
      ),
      snrZone,
      volatilityRegime,
      footprint,
      trapWarnings,
    };
  }

  const reasons: string[] = [];
  let dir: 'UP' | 'DOWN' | 'NEUTRAL' = 'NEUTRAL';
  let setupType = 'NEUTRAL';
  let candlePattern: string = c4.color;
  let conf = 52;

  const isMidRangeZone = snrZone === 'MID_RANGE';

  const isPullbackReclaimUp =
    c3.color === 'RED' &&
    c4.color === 'GREEN' &&
    !c3.isStrictDoji &&
    !c3.isStrictHammer &&
    latest.close > prev.open &&
    c4.upperWickRatio < 0.28 &&
    (isMidRangeZone
      ? trends['5m'] === 'BULLISH' && trends['1m'] === 'BULLISH' && trendlineSlope === 'UP'
      : trends['5m'] === 'BULLISH' || trendlineSlope === 'UP' || structure.trend === 'BULLISH');

  const isPullbackReclaimDown =
    c3.color === 'GREEN' &&
    c4.color === 'RED' &&
    !c3.isStrictDoji &&
    !c3.isStrictHammer &&
    latest.close < prev.open &&
    c4.lowerWickRatio < 0.28 &&
    (isMidRangeZone
      ? trends['5m'] === 'BEARISH' && trends['1m'] === 'BEARISH' && trendlineSlope === 'DOWN'
      : trends['5m'] === 'BEARISH' || trendlineSlope === 'DOWN' || structure.trend === 'BEARISH');

  // Prevent SNR_BREAKTHROUGH traps: require decisive rejection wick OR strong reclaim engulf away from level,
  // and block momentum/continuation entries crashing directly into an unbroken opposing S/R barrier.
  const isSqueezingIntoResistance = c3.color === 'GREEN' && c3.upperWickRatio < 0.14;
  const isSqueezingIntoSupport = c3.color === 'RED' && c3.lowerWickRatio < 0.14;

  const isSnrBounceUp =
    (snrZone === 'AT_SUPPORT' || snrZone === 'DEMAND_ZONE') &&
    c4.color === 'GREEN' &&
    c4.bodyRatio >= 0.42 &&
    c4.upperWickRatio < 0.18 &&
    (c4.lowerWickRatio >= 0.24 || (c3.color === 'RED' && latest.close > prev.open && c4.bodyRatio >= 0.48)) &&
    !(isSqueezingIntoSupport && c4.lowerWickRatio < 0.24) &&
    trends['5m'] !== 'BEARISH';

  const isSnrRejectDown =
    (snrZone === 'AT_RESISTANCE' || snrZone === 'SUPPLY_ZONE') &&
    c4.color === 'RED' &&
    c4.bodyRatio >= 0.42 &&
    c4.lowerWickRatio < 0.18 &&
    (c4.upperWickRatio >= 0.24 || (c3.color === 'GREEN' && latest.close < prev.open && c4.bodyRatio >= 0.48)) &&
    !(isSqueezingIntoResistance && c4.upperWickRatio < 0.24) &&
    trends['5m'] !== 'BULLISH';

  const isCleanMomentumUp =
    snrZone !== 'AT_RESISTANCE' &&
    snrZone !== 'SUPPLY_ZONE' &&
    c3.color === 'GREEN' &&
    c4.color === 'GREEN' &&
    !c3.isStrictDoji &&
    c4.bodyRatio >= 0.42 &&
    c4.upperWickRatio < 0.20 &&
    (isMidRangeZone
      ? trends['5m'] === 'BULLISH' && trends['1m'] === 'BULLISH' && trendlineSlope === 'UP' && buyerPressurePct >= 64
      : trends['5m'] === 'BULLISH' || trendlineSlope === 'UP') &&
    trends['15m'] !== 'BEARISH';

  const isCleanMomentumDown =
    snrZone !== 'AT_SUPPORT' &&
    snrZone !== 'DEMAND_ZONE' &&
    c3.color === 'RED' &&
    c4.color === 'RED' &&
    !c3.isStrictDoji &&
    c4.bodyRatio >= 0.42 &&
    c4.lowerWickRatio < 0.20 &&
    (isMidRangeZone
      ? trends['5m'] === 'BEARISH' && trends['1m'] === 'BEARISH' && trendlineSlope === 'DOWN' && sellerPressurePct >= 64
      : trends['5m'] === 'BEARISH' || trendlineSlope === 'DOWN') &&
    trends['15m'] !== 'BULLISH';

  if (isPullbackReclaimUp) {
    dir = 'UP';
    setupType = 'PULLBACK_RECLAIM';
    candlePattern = 'Bullish Pullback Reclaim';
    conf = 78;
    reasons.push('Clean pullback red-to-green reclaim aligned with bullish trend');
  } else if (isPullbackReclaimDown) {
    dir = 'DOWN';
    setupType = 'PULLBACK_RECLAIM';
    candlePattern = 'Bearish Pullback Reclaim';
    conf = 78;
    reasons.push('Clean pullback green-to-red reclaim aligned with bearish trend');
  } else if (isSnrBounceUp) {
    dir = 'UP';
    setupType = 'SNR_REJECTION';
    candlePattern = 'Support Zone Confirmation';
    conf = 76;
    reasons.push(`Clean bullish close from ${snrZone.replace(/_/g, ' ')}`);
  } else if (isSnrRejectDown) {
    dir = 'DOWN';
    setupType = 'SNR_REJECTION';
    candlePattern = 'Resistance Zone Confirmation';
    conf = 76;
    reasons.push(`Clean bearish close from ${snrZone.replace(/_/g, ' ')}`);
  } else if (isCleanMomentumUp) {
    dir = 'UP';
    setupType = 'TREND_CONTINUATION';
    candlePattern = 'Trendline Bull Drive';
    conf = 74;
    reasons.push('Sustained bullish body flow along upward trendline');
  } else if (isCleanMomentumDown) {
    dir = 'DOWN';
    setupType = 'TREND_CONTINUATION';
    candlePattern = 'Trendline Bear Drive';
    conf = 74;
    reasons.push('Sustained bearish body flow along downward trendline');
  }

  if (dir !== 'NEUTRAL') {
    if (
      (dir === 'UP' && buyerPressurePct >= 65) ||
      (dir === 'DOWN' && sellerPressurePct >= 65)
    ) {
      conf += 4;
      reasons.push(
        `Strong OHLC footprint (${dir === 'UP' ? buyerPressurePct : sellerPressurePct}% dominance)`
      );
    }
    if (
      (dir === 'UP' && trends['1m'] === 'BULLISH' && trends['5m'] === 'BULLISH') ||
      (dir === 'DOWN' && trends['1m'] === 'BEARISH' && trends['5m'] === 'BEARISH')
    ) {
      conf += 5;
      reasons.push('1m + 5m Multi-Timeframe aligned');
    }
    const targetTrend = dir === 'UP' ? 'BULLISH' : 'BEARISH';
    const oppTrend = dir === 'UP' ? 'BEARISH' : 'BULLISH';
    const alignedHtf = (['15m', '30m', '1h', '4h'] as const).filter(
      (tf) => trends[tf] === targetTrend
    );
    const opposedHtf = (['15m', '30m', '1h', '4h'] as const).filter(
      (tf) => trends[tf] === oppTrend
    );
    if (alignedHtf.length > 0) {
      conf += Math.min(4, alignedHtf.length * 2);
      reasons.push(`HTF aligned (${alignedHtf.join('+')})`);
    }
    if (opposedHtf.length >= 2) {
      conf = Math.max(55, conf - opposedHtf.length * 3);
      trapWarnings.push(`HTF headwind (${opposedHtf.join('+')} opposing)`);
    }
  }

  return {
    direction: dir,
    confidence: Math.min(95, conf),
    setupType,
    candlePattern,
    snrZone,
    trendContext: structure.trend,
    volatilityRegime,
    footprint,
    reasons,
    trapWarnings,
    blockedByTrap: false,
    sequenceMatched: false,
  };
}
