import { computeIndicatorSnapshot, determineTrend } from './indicators.ts';
import type {
  BiasDirection,
  Candle,
  IndicatorSnapshot,
  MarketAnalysisCard,
  MarketCategory,
  MarketMemory,
  OtcMarketRegime,
  QxSymbolInfo,
  SignalSetupType,
  StrategyEvaluation,
  StrategyId,
  StrategyStats,
  Timeframe,
  TrendState,
} from './types.ts';

export interface MultiTimeframeCandles {
  m1: Candle[];
  m5: Candle[];
  m15: Candle[];
  m30: Candle[];
  h1: Candle[];
  h4: Candle[];
}

export const STRATEGY_META: Record<StrategyId, { name: string; suitability: string }> = {
  ema_trend_continuation: {
    name: 'EMA Trend Continuation',
    suitability: 'Trending OTC micro-waves with clean EMA 6/18 alignment',
  },
  ema_pullback: {
    name: 'EMA Pullback',
    suitability: 'Controlled pullbacks into EMA 9/21 dynamic value zones',
  },
  support_reversal: {
    name: 'Support Reversal',
    suitability: 'Horizontal support rejections with lower-wick buying pressure',
  },
  resistance_reversal: {
    name: 'Resistance Reversal',
    suitability: 'Horizontal resistance rejections with upper-wick selling pressure',
  },
  supply_demand_reaction: {
    name: 'Supply/Demand Reaction',
    suitability: 'Price-action supply/demand imbalance zones on 1m & 5m',
  },
  engulfing_reversal: {
    name: 'Engulfing Reversal',
    suitability: 'Strong counter-candle body engulfing prior candle body',
  },
  double_candle_reversal: {
    name: 'Double-Candle Reversal',
    suitability: 'Two-bar exhaustion followed by immediate directional shift',
  },
  candle_streak_continuation: {
    name: 'Candle Streak Continuation',
    suitability: 'Measured 2-3 candle OTC momentum without overextension',
  },
  liquidity_sweep_reversal: {
    name: 'Liquidity Sweep Reversal',
    suitability: 'Stop-run wick beyond recent swing extreme closing back inside',
  },
  false_breakout_reversal: {
    name: 'False Breakout Reversal',
    suitability: 'Failed breakout beyond S/R closing inside range',
  },
  breakout_retest: {
    name: 'Breakout Retest',
    suitability: 'Confirmed range break with shallow retest holding level',
  },
  market_structure_bos_mss: {
    name: 'Market Structure BOS/MSS',
    suitability: 'Break of Structure / Market Structure Shift on 1m swings',
  },
  midrange_avoidance: {
    name: 'Midrange Avoidance',
    suitability: 'Filters out low-edge dead center range chop',
  },
  buyer_seller_power_shift: {
    name: 'Buyer/Seller Power Shift',
    suitability: 'OHLC body-and-wick dominance shift against prior bar',
  },
  multi_timeframe_confirmation: {
    name: 'Multi-Timeframe Confirmation',
    suitability: 'Alignment across 1m, 5m, 15m, and 30m OTC structure',
  },
  momentum_reversal: {
    name: 'Momentum Reversal',
    suitability: 'RSI 9 extreme (68/32) + MACD histogram inflection',
  },
  round_number_reaction: {
    name: 'Round-Number Reaction',
    suitability: 'Psychological 00/50/000 decimal magnet reaction',
  },
  trend_exhaustion: {
    name: 'Trend Exhaustion',
    suitability: '4+ extended streak into Bollinger outer band climax',
  },
  range_reversal: {
    name: 'Range Reversal',
    suitability: 'Bound oscillation in sideways OTC market structure',
  },
  fvg_liquidity_magnet: {
    name: 'FVG Liquidity Magnet',
    suitability: 'Trades toward nearby unmitigated 1m Fair Value Gap imbalance zones',
  },
};

function makeEval(
  id: StrategyId,
  direction: BiasDirection,
  strength: number,
  confidence: number,
  conditions: string[],
  contradictions: string[],
  statsMap?: Record<string, StrategyStats>
): StrategyEvaluation {
  const meta = STRATEGY_META[id];
  const st = statsMap?.[id];
  return {
    id,
    name: meta.name,
    direction,
    strength: Math.max(0, Math.min(100, Math.round(strength))),
    confidence: Math.max(0, Math.min(100, Math.round(confidence))),
    weight: st ? st.weight : 1.0,
    conditions,
    contradictions,
    marketSuitability: meta.suitability,
    historicalWinRate: st && st.observations > 0 ? st.winRate : null,
    historicalSamples: st ? st.observations : 0,
  };
}

function getRoundNumberStep(price: number, atr: number): number {
  const minInstitutionalStep = atr * 6;
  const candidates =
    price >= 1000
      ? [50, 100, 250]
      : price >= 100
      ? [1, 2.5, 5, 10]
      : price >= 10
      ? [0.25, 0.5, 1, 2]
      : [0.005, 0.01, 0.025];
  return candidates.find((s) => s >= minInstitutionalStep) ?? candidates[candidates.length - 1];
}

export function evaluateAllNineteenStrategies(
  candles1m: Candle[],
  ind: IndicatorSnapshot,
  trends: Record<Timeframe, TrendState>,
  statsMap?: Record<string, StrategyStats>,
  category: MarketCategory = 'Currency'
): StrategyEvaluation[] {
  const n = candles1m.length;
  const curr = candles1m[n - 1];
  const prev = candles1m[Math.max(0, n - 2)];
  const prev2 = candles1m[Math.max(0, n - 3)];
  const atr = Math.max(ind.atr14, 1e-8);
  const rangeSpan = Math.max(ind.resistanceLevel - ind.supportLevel, atr);
  const pricePosInRange = (ind.price - ind.supportLevel) / rangeSpan;

  const evals: StrategyEvaluation[] = [];

  const supRetestWait = ind.repeatedLevelState === 'RETESTED_SUPPORT_WAIT';
  const resRetestWait = ind.repeatedLevelState === 'RETESTED_RESISTANCE_WAIT';
  const pat = ind.candlePattern;
  const isMeanReverting = ind.continuationRate25 < 0.48;
  const trendContinuationReady =
    ind.continuationRate25 >= 0.48 && ind.efficiencyRatio12 >= 0.24;
  const bull5mAllowed =
    trendContinuationReady &&
    (trends['5m'] === 'BULLISH' ||
      (trends['5m'] === 'RANGING' && trends['1m'] === 'BULLISH' && trends['15m'] === 'BULLISH'));
  const bear5mAllowed =
    trendContinuationReady &&
    (trends['5m'] === 'BEARISH' ||
      (trends['5m'] === 'RANGING' && trends['1m'] === 'BEARISH' && trends['15m'] === 'BEARISH'));

  const allowEmaContForCat = category !== 'Cryptocurrency' || ind.continuationRate25 >= 0.52;

  // 1. EMA Trend Continuation (Post-pullback or clean mid-wave resumption in trending OTC flows)
  {
    const nearEma = Math.abs(ind.price - ind.ema6) <= atr * 1.15;
    const healthyVol = ind.atrRatio >= 0.42 && ind.atrRatio <= 1.5;
    const pullbackResumedUp =
      prev.close < prev.open &&
      curr.close > curr.open &&
      curr.close > prev.open &&
      ind.anatomy.upperWickRatio < 0.2;
    const pullbackResumedDown =
      prev.close > prev.open &&
      curr.close < curr.open &&
      curr.close < prev.open &&
      ind.anatomy.lowerWickRatio < 0.2;
    const bullAlign =
      !supRetestWait &&
      !resRetestWait &&
      allowEmaContForCat &&
      ind.ema6 > ind.ema18 &&
      ind.ema9 >= ind.ema21 &&
      ind.price > ind.ema6 &&
      nearEma &&
      healthyVol &&
      (pullbackResumedUp || (ind.anatomy.bullishStreak <= 2 && ind.anatomy.bodyRatio >= 0.34 && ind.rsi9 <= 62)) &&
      ind.rsi9 >= 42 &&
      ind.rsi9 <= 63 &&
      bull5mAllowed;
    const bearAlign =
      !supRetestWait &&
      !resRetestWait &&
      allowEmaContForCat &&
      ind.ema6 < ind.ema18 &&
      ind.ema9 <= ind.ema21 &&
      ind.price < ind.ema6 &&
      nearEma &&
      healthyVol &&
      (pullbackResumedDown || (ind.anatomy.bearishStreak <= 2 && ind.anatomy.bodyRatio >= 0.34 && ind.rsi9 >= 38)) &&
      ind.rsi9 >= 37 &&
      ind.rsi9 <= 58 &&
      bear5mAllowed;
    if (bullAlign) {
      const conf =
        trends['5m'] === 'BULLISH'
          ? pullbackResumedUp
            ? 88
            : 81
          : pullbackResumedUp
          ? 81
          : 75;
      evals.push(
        makeEval(
          'ema_trend_continuation',
          'UP',
          conf,
          conf,
          [
            pullbackResumedUp
              ? 'EMA 6/18 bullish stack with pullback red-to-green continuation'
              : `EMA 6 > 18 + ${trends['5m'] === 'BULLISH' ? '5m BULLISH' : '1m clean micro-trend'} continuation`,
          ],
          [],
          statsMap
        )
      );
    } else if (bearAlign) {
      const conf =
        trends['5m'] === 'BEARISH'
          ? pullbackResumedDown
            ? 88
            : 81
          : pullbackResumedDown
          ? 81
          : 75;
      evals.push(
        makeEval(
          'ema_trend_continuation',
          'DOWN',
          conf,
          conf,
          [
            pullbackResumedDown
              ? 'EMA 6/18 bearish stack with pullback green-to-red continuation'
              : `EMA 6 < 18 + ${trends['5m'] === 'BEARISH' ? '5m BEARISH' : '1m clean micro-trend'} continuation`,
          ],
          [],
          statsMap
        )
      );
    } else {
      evals.push(makeEval('ema_trend_continuation', 'NEUTRAL', 25, 30, [], ['EMAs unaligned or awaiting post-pullback resumption'], statsMap));
    }
  }

  // 2. EMA Pullback (True red-to-green / green-to-red wick rejection into EMA 9/21 inside healthy non-overextended 5m trend)
  {
    const strongAtr = ind.atrRatio >= 0.45 && ind.atrRatio <= 1.7;
    const bullRejection =
      !supRetestWait &&
      allowEmaContForCat &&
      trendContinuationReady &&
      prev.close < prev.open &&
      curr.close > curr.open &&
      ind.ema6 > ind.ema18 &&
      (curr.low <= ind.ema9 || curr.low <= ind.ema21) &&
      curr.close > ind.ema6 &&
      ind.anatomy.lowerWickRatio >= 0.25 &&
      ind.anatomy.upperWickRatio < 0.22 &&
      ind.rsi9 >= 40 &&
      ind.rsi9 <= 60 &&
      trends['5m'] === 'BULLISH' &&
      trends['15m'] !== 'BEARISH';
    const bearRejection =
      !resRetestWait &&
      allowEmaContForCat &&
      trendContinuationReady &&
      prev.close > prev.open &&
      curr.close < curr.open &&
      ind.ema6 < ind.ema18 &&
      (curr.high >= ind.ema9 || curr.high >= ind.ema21) &&
      curr.close < ind.ema6 &&
      ind.anatomy.upperWickRatio >= 0.25 &&
      ind.anatomy.lowerWickRatio < 0.22 &&
      ind.rsi9 >= 40 &&
      ind.rsi9 <= 60 &&
      trends['5m'] === 'BEARISH' &&
      trends['15m'] !== 'BULLISH';

    if (bullRejection) {
      const conf =
        trends['5m'] === 'BULLISH' && ind.anatomy.lowerWickRatio >= 0.32 && strongAtr
          ? 91
          : trends['5m'] === 'BULLISH'
          ? 85
          : 80;
      evals.push(
        makeEval(
          'ema_pullback',
          'UP',
          conf,
          conf,
          ['EMA 9/21 pullback wick rejection closed above EMA 6', 'Clean bullish continuation alignment'],
          [],
          statsMap
        )
      );
    } else if (bearRejection) {
      const conf =
        trends['5m'] === 'BEARISH' && ind.anatomy.upperWickRatio >= 0.32 && strongAtr
          ? 91
          : trends['5m'] === 'BEARISH'
          ? 85
          : 80;
      evals.push(
        makeEval(
          'ema_pullback',
          'DOWN',
          conf,
          conf,
          ['EMA 9/21 pullback wick rejection closed below EMA 6', 'Clean bearish continuation alignment'],
          [],
          statsMap
        )
      );
    } else {
      evals.push(makeEval('ema_pullback', 'NEUTRAL', 20, 25, [], ['No clean EMA pullback rejection'], statsMap));
    }
  }

  // 3. Support Reversal (Blocked if support already reversed in last 5-6m -> wait for break vs hold)
  {
    const nearSupport = ind.price - ind.supportLevel <= atr * 0.72 && curr.low <= ind.supportLevel + atr * 0.4;
    const bullRevPattern =
      (pat.code === 'BULLISH_ENGULFING' && (trends['5m'] === 'BULLISH' || ind.rsi9 <= 40)) ||
      (pat.code === 'MORNING_STAR_SHIFT' && (trends['5m'] === 'BULLISH' || ind.rsi9 <= 40)) ||
      (pat.code === 'HAMMER_PINBAR' && (trends['5m'] === 'BULLISH' || ind.rsi9 <= 36));
    if (supRetestWait && nearSupport) {
      evals.push(
        makeEval(
          'support_reversal',
          'NEUTRAL',
          15,
          20,
          [],
          ['Support already reversed within last 5-6m — waiting to confirm level break vs hold'],
          statsMap
        )
      );
    } else if (
      nearSupport &&
      !supRetestWait &&
      (ind.rsi9 <= 50 || (bullRevPattern && trends['5m'] === 'BULLISH' && ind.rsi9 <= 55)) &&
      ((trends['5m'] === 'BULLISH' && ind.anatomy.lowerWickRatio >= 0.3 && ind.anatomy.upperWickRatio < 0.22) ||
        bullRevPattern ||
        (ind.rsi9 <= 32 && ind.anatomy.lowerWickRatio >= 0.34 && ind.anatomy.upperWickRatio < 0.2)) &&
      (trends['5m'] !== 'BEARISH' || (ind.rsi9 <= 33 && bullRevPattern))
    ) {
      const conf = bullRevPattern ? 85 : 82;
      evals.push(
        makeEval(
          'support_reversal',
          'UP',
          conf,
          conf,
          [
            bullRevPattern
              ? `Support bounce confirmed by ${pat.name}`
              : 'First-touch swing support hammer rejection',
            `Lower wick ${(ind.anatomy.lowerWickRatio * 100).toFixed(0)}%`,
          ],
          [],
          statsMap
        )
      );
    } else {
      evals.push(makeEval('support_reversal', 'NEUTRAL', 15, 20, [], ['No fresh high-conviction support bounce'], statsMap));
    }
  }

  // 4. Resistance Reversal (Blocked if resistance already reversed in last 5-6m -> wait for break vs hold)
  {
    const nearRes = ind.resistanceLevel - ind.price <= atr * 0.72 && curr.high >= ind.resistanceLevel - atr * 0.4;
    const bearRevPattern =
      pat.bias === 'DOWN' && pat.setupType === 'REVERSAL' && pat.reliability >= 77;
    if (resRetestWait && nearRes) {
      evals.push(
        makeEval(
          'resistance_reversal',
          'NEUTRAL',
          15,
          20,
          [],
          ['Resistance already reversed within last 5-6m — waiting to confirm level break vs hold'],
          statsMap
        )
      );
    } else if (
      nearRes &&
      !resRetestWait &&
      ((ind.anatomy.upperWickRatio >= 0.27 && ind.anatomy.lowerWickRatio < 0.22) || bearRevPattern) &&
      (trends['5m'] !== 'BULLISH' || (ind.rsi9 >= 64 && (ind.anatomy.upperWickRatio >= 0.34 || bearRevPattern)))
    ) {
      const conf = bearRevPattern ? 85 : 82;
      evals.push(
        makeEval(
          'resistance_reversal',
          'DOWN',
          conf,
          conf,
          [
            bearRevPattern
              ? `Resistance rejection confirmed by ${pat.name}`
              : 'First-touch swing resistance rejection',
            `Upper wick ${(ind.anatomy.upperWickRatio * 100).toFixed(0)}%`,
          ],
          [],
          statsMap
        )
      );
    } else {
      evals.push(makeEval('resistance_reversal', 'NEUTRAL', 15, 20, [], ['No fresh high-conviction resistance rejection'], statsMap));
    }
  }

  // 5. Supply/Demand Reaction (Respects 5-6m repeated level block & strong wick/close or pattern)
  {
    const inDemand = !supRetestWait && curr.low <= ind.demandZone[1] && curr.close >= ind.demandZone[0];
    const inSupply = !resRetestWait && curr.high >= ind.supplyZone[0] && curr.close <= ind.supplyZone[1];
    if (
      inDemand &&
      ind.anatomy.buyerPowerPct >= 62 &&
      (ind.anatomy.lowerWickRatio >= 0.24 || (pat.bias === 'UP' && pat.reliability >= 77)) &&
      (trends['5m'] !== 'BEARISH' || ind.rsi9 <= 36)
    ) {
      evals.push(
        makeEval(
          'supply_demand_reaction',
          'UP',
          81,
          82,
          [`Demand zone buyer absorption (${ind.anatomy.buyerPowerPct}% power)`],
          [],
          statsMap
        )
      );
    } else if (
      inSupply &&
      ind.anatomy.sellerPowerPct >= 62 &&
      (ind.anatomy.upperWickRatio >= 0.24 || (pat.bias === 'DOWN' && pat.reliability >= 77)) &&
      (trends['5m'] !== 'BULLISH' || ind.rsi9 >= 64)
    ) {
      evals.push(
        makeEval(
          'supply_demand_reaction',
          'DOWN',
          81,
          82,
          [`Supply zone seller rejection (${ind.anatomy.sellerPowerPct}% power)`],
          [],
          statsMap
        )
      );
    } else {
      evals.push(makeEval('supply_demand_reaction', 'NEUTRAL', 20, 25, [], ['No clean supply/demand reaction'], statsMap));
    }
  }

  // 6. Engulfing & Multi-Bar Shift Reversal (Strictly anchored to true outer Support/Resistance, Demand/Supply, or BB bands — NEVER mid-range noise)
  {
    const bullValue =
      curr.low <= ind.bbLower ||
      curr.low <= ind.supportLevel + atr * 0.55 ||
      curr.low <= ind.demandZone[1];
    const bearValue =
      curr.high >= ind.bbUpper ||
      curr.high >= ind.resistanceLevel - atr * 0.55 ||
      curr.high >= ind.supplyZone[0];
    const isBullReversalPat =
      pat.code === 'BULLISH_ENGULFING' ||
      (pat.code === 'MORNING_STAR_SHIFT' && (curr.low <= ind.supportLevel + atr * 0.5 || curr.low <= ind.bbLower));
    const isBearReversalPat =
      pat.code === 'BEARISH_ENGULFING' ||
      pat.code === 'DARK_CLOUD_REJECTION' ||
      (pat.code === 'EVENING_STAR_SHIFT' && (curr.high >= ind.resistanceLevel - atr * 0.5 || curr.high >= ind.bbUpper));
    const bullEngulf =
      !supRetestWait &&
      bullValue &&
      isBullReversalPat &&
      ind.atrRatio <= 1.65 &&
      ind.anatomy.upperWickRatio < 0.2 &&
      (trends['5m'] !== 'BEARISH' || ind.rsi9 <= 40) &&
      (pat.code !== 'MORNING_STAR_SHIFT' || ind.rsi9 <= 46) &&
      ind.rsi9 < 60 &&
      (category !== 'Cryptocurrency' || ind.continuationRate25 >= 0.48 || curr.low <= ind.supportLevel + atr * 0.35);
    const bearEngulf =
      !resRetestWait &&
      bearValue &&
      isBearReversalPat &&
      ind.atrRatio <= 1.65 &&
      ind.anatomy.lowerWickRatio < 0.2 &&
      (trends['5m'] !== 'BULLISH' || ind.rsi9 >= 60) &&
      ind.rsi9 > 40 &&
      (category !== 'Cryptocurrency' || ind.continuationRate25 >= 0.48 || curr.high >= ind.resistanceLevel - atr * 0.35);
    if (bullEngulf) {
      const conf = trends['5m'] === 'BULLISH' ? 84 : 80;
      evals.push(makeEval('engulfing_reversal', 'UP', conf, conf, [`Value-zone ${pat.name} reversal confirmed`], [], statsMap));
    } else if (bearEngulf) {
      const conf = trends['5m'] === 'BEARISH' ? 84 : 80;
      evals.push(makeEval('engulfing_reversal', 'DOWN', conf, conf, [`Value-zone ${pat.name} rejection confirmed`], [], statsMap));
    } else {
      evals.push(makeEval('engulfing_reversal', 'NEUTRAL', 15, 20, [], ['No non-exhausted value-zone engulfing/shift pattern'], statsMap));
    }
  }

  // 7. Double-Candle Reversal (Pullback reclaim or bounce rejection at EMA/S-R/BB without opposing 5m)
  {
    const atBullValue =
      !supRetestWait &&
      (curr.low <= ind.ema9 || curr.low <= ind.bbLower || curr.low <= ind.supportLevel + atr * 0.5);
    const atBearValue =
      !resRetestWait &&
      (curr.high >= ind.ema9 || curr.high >= ind.bbUpper || curr.high >= ind.resistanceLevel - atr * 0.5);
    const twoBullFlip =
      atBullValue &&
      trends['5m'] !== 'BEARISH' &&
      prev2.close < prev2.open &&
      prev.close < prev.open &&
      curr.close > curr.open &&
      curr.close > prev.open &&
      ind.rsi9 <= 60 &&
      ind.anatomy.upperWickRatio < 0.22;
    const twoBearFlip =
      atBearValue &&
      trends['5m'] !== 'BULLISH' &&
      prev2.close > prev2.open &&
      prev.close > prev.open &&
      curr.close < curr.open &&
      curr.close < prev.open &&
      ind.rsi9 >= 40 &&
      ind.anatomy.lowerWickRatio < 0.22;
    if (twoBullFlip) {
      const conf = trends['5m'] === 'BULLISH' ? 81 : 76;
      evals.push(makeEval('double_candle_reversal', 'UP', conf, conf, ['Two-bar pullback into value zone reclaimed decisively'], [], statsMap));
    } else if (twoBearFlip) {
      const conf = trends['5m'] === 'BEARISH' ? 81 : 76;
      evals.push(makeEval('double_candle_reversal', 'DOWN', conf, conf, ['Two-bar bounce into resistance/EMA rejected decisively'], [], statsMap));
    } else {
      evals.push(makeEval('double_candle_reversal', 'NEUTRAL', 15, 20, [], ['No aligned value-zone flip'], statsMap));
    }
  }

  // 8. Candle Streak & Controlled Marubozu Continuation (Strictly aligned with 5m trend, ER >= 0.24 & cr25 >= 0.48)
  {
    const bullDrive =
      !resRetestWait &&
      trendContinuationReady &&
      trends['5m'] === 'BULLISH' &&
      ind.ema6 > ind.ema18 &&
      ((ind.anatomy.bullishStreak >= 1 && ind.anatomy.bullishStreak <= 2 && pat.code === 'CONTROLLED_MARUBOZU_UP') ||
        pat.code === 'INSIDE_BAR_BREAK_UP' ||
        (ind.anatomy.bullishStreak === 2 && ind.anatomy.bodyRatio >= 0.42 && ind.anatomy.upperWickRatio < 0.2)) &&
      ind.atrRatio <= 1.55 &&
      ind.rsi9 < 64;
    const bearDrive =
      !supRetestWait &&
      trendContinuationReady &&
      trends['5m'] === 'BEARISH' &&
      ind.ema6 < ind.ema18 &&
      ((ind.anatomy.bearishStreak >= 1 && ind.anatomy.bearishStreak <= 2 && pat.code === 'CONTROLLED_MARUBOZU_DOWN') ||
        pat.code === 'INSIDE_BAR_BREAK_DOWN' ||
        (ind.anatomy.bearishStreak === 2 && ind.anatomy.bodyRatio >= 0.42 && ind.anatomy.lowerWickRatio < 0.2)) &&
      ind.atrRatio <= 1.55 &&
      ind.rsi9 > 36;
    if (bullDrive) {
      const conf = trends['5m'] === 'BULLISH' ? 80 : 75;
      evals.push(
        makeEval(
          'candle_streak_continuation',
          'UP',
          conf,
          conf,
          [`${pat.name} controlled bullish continuation without overextension`],
          [],
          statsMap
        )
      );
    } else if (bearDrive) {
      const conf = trends['5m'] === 'BEARISH' ? 80 : 75;
      evals.push(
        makeEval(
          'candle_streak_continuation',
          'DOWN',
          conf,
          conf,
          [`${pat.name} controlled bearish continuation without overextension`],
          [],
          statsMap
        )
      );
    } else {
      evals.push(makeEval('candle_streak_continuation', 'NEUTRAL', 20, 25, [], ['Outside clean controlled continuation criteria'], statsMap));
    }
  }

  // 9. Liquidity Sweep Reversal (Blocked if same level already reversed within 5-6m)
  {
    const recentSlice = candles1m.slice(-12, -1);
    const priorLow = recentSlice.length ? Math.min(...recentSlice.map((c) => c.low)) : curr.low;
    const priorHigh = recentSlice.length ? Math.max(...recentSlice.map((c) => c.high)) : curr.high;
    const bullSweep =
      !supRetestWait &&
      curr.low < priorLow &&
      curr.close > priorLow &&
      curr.close >= curr.open &&
      ind.anatomy.lowerWickRatio >= 0.34 &&
      ind.anatomy.upperWickRatio < 0.22 &&
      (trends['5m'] !== 'BEARISH' || ind.rsi9 <= 40);
    const bearSweep =
      !resRetestWait &&
      curr.high > priorHigh &&
      curr.close < priorHigh &&
      curr.close <= curr.open &&
      ind.anatomy.upperWickRatio >= 0.34 &&
      ind.anatomy.lowerWickRatio < 0.22 &&
      (trends['5m'] !== 'BULLISH' || ind.rsi9 >= 60);
    if (bullSweep) {
      evals.push(makeEval('liquidity_sweep_reversal', 'UP', 85, 84, ['Lower wick swept 11-bar low (stop-run) and reclaimed inside range'], [], statsMap));
    } else if (bearSweep) {
      evals.push(makeEval('liquidity_sweep_reversal', 'DOWN', 85, 84, ['Upper wick swept 11-bar high (stop-run) and closed inside range'], [], statsMap));
    } else {
      evals.push(makeEval('liquidity_sweep_reversal', 'NEUTRAL', 18, 22, [], ['No confirmed swing liquidity sweep'], statsMap));
    }
  }

  // 10. False Breakout Reversal (Uses priorSwingHigh/Low BEFORE trap bar + candle reclaim confirmation)
  {
    const fakeBreakDownConfirmed =
      ind.breakoutState === 'CONFIRMED_FAKE_BREAKDOWN_REV' &&
      curr.close > curr.open &&
      ind.anatomy.upperWickRatio < 0.22 &&
      trends['5m'] !== 'BEARISH' &&
      (ind.ema6 >= ind.ema18 || trends['5m'] === 'RANGING' || curr.close > ind.ema9);
    const fakeBreakUpConfirmed =
      ind.breakoutState === 'CONFIRMED_FAKE_BREAKOUT_REV' &&
      curr.close < curr.open &&
      ind.anatomy.lowerWickRatio < 0.22 &&
      trends['5m'] !== 'BULLISH' &&
      (ind.ema6 <= ind.ema18 || trends['5m'] === 'RANGING' || curr.close < ind.ema9);

    if (fakeBreakDownConfirmed) {
      evals.push(
        makeEval(
          'false_breakout_reversal',
          'UP',
          86,
          86,
          ['Confirmed fake breakdown trap reclaimed prior swing support cleanly'],
          [],
          statsMap
        )
      );
    } else if (fakeBreakUpConfirmed) {
      evals.push(
        makeEval(
          'false_breakout_reversal',
          'DOWN',
          86,
          86,
          ['Confirmed fake breakout trap closed decisively back below prior swing resistance'],
          [],
          statsMap
        )
      );
    } else {
      evals.push(
        makeEval(
          'false_breakout_reversal',
          'NEUTRAL',
          15,
          20,
          [],
          ['No confirmed fake breakout/breakdown trap reversal'],
          statsMap
        )
      );
    }
  }

  // 11. Breakout Retest & Confirmed Repeated-Level Break Hold (Requires actual pullback retest)
  {
    const lvl = ind.repeatedLevelPrice ?? ind.priorSwingHigh;
    const confirmedLvlUp =
      ind.repeatedLevelState === 'LEVEL_BREAK_CONFIRMED_UP' &&
      ind.ema6 > ind.ema18 &&
      trends['5m'] !== 'BEARISH' &&
      curr.low <= lvl + atr * 0.5 &&
      ind.anatomy.lowerWickRatio >= 0.18 &&
      ind.anatomy.bodyRatio >= 0.3 &&
      ind.continuationRate25 >= 0.48 &&
      ind.efficiencyRatio12 >= 0.24 &&
      ind.atrRatio <= 1.35 &&
      ind.rsi9 < 60;
    const confirmedLvlDown =
      ind.repeatedLevelState === 'LEVEL_BREAK_CONFIRMED_DOWN' &&
      ind.ema6 < ind.ema18 &&
      trends['5m'] !== 'BULLISH' &&
      curr.high >= (ind.repeatedLevelPrice ?? ind.priorSwingLow) - atr * 0.5 &&
      ind.anatomy.upperWickRatio >= 0.18 &&
      ind.anatomy.bodyRatio >= 0.3 &&
      ind.continuationRate25 >= 0.48 &&
      ind.efficiencyRatio12 >= 0.24 &&
      ind.atrRatio <= 1.35 &&
      ind.rsi9 > 40;
    const bullBreakRetest =
      confirmedLvlUp ||
      (ind.breakoutState === 'CONFIRMED_BREAKOUT_HOLD' &&
        curr.low <= ind.priorSwingHigh + atr * 0.35 &&
        ind.anatomy.lowerWickRatio >= 0.18 &&
        ind.anatomy.bodyRatio >= 0.3 &&
        ind.continuationRate25 >= 0.48 &&
        ind.efficiencyRatio12 >= 0.24 &&
        ind.ema6 > ind.ema18 &&
        trends['5m'] !== 'BEARISH' &&
        ind.atrRatio <= 1.35 &&
        ind.rsi9 < 60);
    const bearBreakRetest =
      confirmedLvlDown ||
      (ind.breakoutState === 'CONFIRMED_BREAKDOWN_HOLD' &&
        curr.high >= ind.priorSwingLow - atr * 0.35 &&
        ind.anatomy.upperWickRatio >= 0.18 &&
        ind.anatomy.bodyRatio >= 0.3 &&
        ind.continuationRate25 >= 0.48 &&
        ind.efficiencyRatio12 >= 0.24 &&
        ind.ema6 < ind.ema18 &&
        trends['5m'] !== 'BULLISH' &&
        ind.atrRatio <= 1.35 &&
        ind.rsi9 > 40);

    if (bullBreakRetest) {
      evals.push(
        makeEval(
          'breakout_retest',
          'UP',
          confirmedLvlUp ? 85 : 81,
          confirmedLvlUp ? 85 : 81,
          [
            confirmedLvlUp
              ? 'Exhausted resistance broke cleanly and retested from above with hold'
              : 'Confirmed breakout retested broken swing high from above',
          ],
          [],
          statsMap
        )
      );
    } else if (bearBreakRetest) {
      evals.push(
        makeEval(
          'breakout_retest',
          'DOWN',
          confirmedLvlDown ? 85 : 81,
          confirmedLvlDown ? 85 : 81,
          [
            confirmedLvlDown
              ? 'Exhausted support broke cleanly and retested from below with hold'
              : 'Confirmed breakdown retested broken swing low from below',
          ],
          [],
          statsMap
        )
      );
    } else {
      evals.push(
        makeEval(
          'breakout_retest',
          'NEUTRAL',
          15,
          20,
          [],
          ['Awaiting clean pullback retest of broken level'],
          statsMap
        )
      );
    }
  }

  // 12. Market Structure BOS/MSS (Measured 2-bar structure hold, non-climax)
  {
    const swingWindow = candles1m.slice(-14, -2);
    const localHigh = swingWindow.length ? Math.max(...swingWindow.map((c) => c.high)) : curr.high;
    const localLow = swingWindow.length ? Math.min(...swingWindow.map((c) => c.low)) : curr.low;
    const confirmedBosUp =
      !resRetestWait &&
      prev.close > localHigh &&
      curr.close > localHigh &&
      curr.close > curr.open &&
      ind.ema6 > ind.ema18 &&
      trends['5m'] !== 'BEARISH' &&
      ind.anatomy.bodyRatio <= 0.68 &&
      ind.anatomy.upperWickRatio < 0.22 &&
      ind.atrRatio <= 1.3 &&
      ind.rsi9 < 67;
    const confirmedBosDown =
      !supRetestWait &&
      prev.close < localLow &&
      curr.close < localLow &&
      curr.close < curr.open &&
      ind.ema6 < ind.ema18 &&
      trends['5m'] !== 'BULLISH' &&
      ind.anatomy.bodyRatio <= 0.68 &&
      ind.anatomy.lowerWickRatio < 0.22 &&
      ind.atrRatio <= 1.3 &&
      ind.rsi9 > 33;

    if (confirmedBosUp) {
      evals.push(makeEval('market_structure_bos_mss', 'UP', 79, 80, ['Measured 2-bar bullish BOS held above swing resistance'], [], statsMap));
    } else if (confirmedBosDown) {
      evals.push(makeEval('market_structure_bos_mss', 'DOWN', 79, 80, ['Measured 2-bar bearish BOS held below swing support'], [], statsMap));
    } else {
      evals.push(makeEval('market_structure_bos_mss', 'NEUTRAL', 20, 25, [], ['Structure unconfirmed — awaiting measured BOS hold'], statsMap));
    }
  }

  // 13. Midrange Avoidance
  {
    const alignedTrendFlow =
      (trends['1m'] === 'BULLISH' && trends['5m'] === 'BULLISH' && ind.ema6 > ind.ema18 && ind.efficiencyRatio12 >= 0.22) ||
      (trends['1m'] === 'BEARISH' && trends['5m'] === 'BEARISH' && ind.ema6 < ind.ema18 && ind.efficiencyRatio12 >= 0.22);
    const inMidrange =
      pricePosInRange > 0.37 &&
      pricePosInRange < 0.63 &&
      (trends['1m'] === 'RANGING' || (trends['5m'] === 'RANGING' && !alignedTrendFlow));
    if (inMidrange) {
      evals.push(
        makeEval(
          'midrange_avoidance',
          'NEUTRAL',
          75,
          80,
          ['Midrange zone detected — warns against low-edge entries'],
          ['Price trapped in middle 26% of sideways/choppy range'],
          statsMap
        )
      );
    } else {
      const bias = pricePosInRange >= 0.63 && trends['1m'] === 'BULLISH' ? 'UP' : pricePosInRange <= 0.37 && trends['1m'] === 'BEARISH' ? 'DOWN' : 'NEUTRAL';
      evals.push(makeEval('midrange_avoidance', bias, bias === 'NEUTRAL' ? 40 : 68, 70, ['Clear of dead midrange zone'], [], statsMap));
    }
  }

  // 14. Buyer/Seller Power Shift & Candle Psychology
  {
    const patUp = pat.bias === 'UP' && pat.reliability >= 77;
    const patDown = pat.bias === 'DOWN' && pat.reliability >= 77;
    if ((ind.anatomy.buyerPowerPct >= 64 && prev.close <= prev.open) || (patUp && ind.anatomy.buyerPowerPct >= 62)) {
      evals.push(
        makeEval(
          'buyer_seller_power_shift',
          'UP',
          patUp ? 81 : 76,
          patUp ? 81 : 77,
          [`${pat.name}: buyer dominance ${ind.anatomy.buyerPowerPct}% shifted control UP`],
          [],
          statsMap
        )
      );
    } else if ((ind.anatomy.sellerPowerPct >= 64 && prev.close >= prev.open) || (patDown && ind.anatomy.sellerPowerPct >= 62)) {
      evals.push(
        makeEval(
          'buyer_seller_power_shift',
          'DOWN',
          patDown ? 81 : 76,
          patDown ? 81 : 77,
          [`${pat.name}: seller dominance ${ind.anatomy.sellerPowerPct}% shifted control DOWN`],
          [],
          statsMap
        )
      );
    } else {
      evals.push(makeEval('buyer_seller_power_shift', 'NEUTRAL', 25, 30, [], ['No sharp buyer/seller dominance shift'], statsMap));
    }
  }

  // 15. Multi-Timeframe Confirmation (1m/5m/15m/30m/1h/4h coherence — supports healthy trends without triggering overextended OTC chases)
  {
    const tfList: TrendState[] = [
      trends['1m'],
      trends['5m'],
      trends['15m'],
      trends['30m'],
      trends['1h'],
      trends['4h'],
    ];
    const bullCount = tfList.filter((t) => t === 'BULLISH').length;
    const bearCount = tfList.filter((t) => t === 'BEARISH').length;
    if (
      ind.rsi9 >= 36 &&
      ind.rsi9 <= 62 &&
      ((bullCount >= 3 && bearCount <= 1) ||
        bullCount >= 4 ||
        (bullCount >= 2 && bearCount === 0 && trends['1m'] === 'BULLISH'))
    ) {
      const conf = bullCount >= 4 ? 86 : bullCount >= 3 ? 82 : 75;
      evals.push(makeEval('multi_timeframe_confirmation', 'UP', conf, conf, [`${bullCount}/6 timeframes BULLISH with healthy RSI`], [], statsMap));
    } else if (
      ind.rsi9 >= 38 &&
      ind.rsi9 <= 64 &&
      ((bearCount >= 3 && bullCount <= 1) ||
        bearCount >= 4 ||
        (bearCount >= 2 && bullCount === 0 && trends['1m'] === 'BEARISH'))
    ) {
      const conf = bearCount >= 4 ? 86 : bearCount >= 3 ? 82 : 75;
      evals.push(makeEval('multi_timeframe_confirmation', 'DOWN', conf, conf, [`${bearCount}/6 timeframes BEARISH with healthy RSI`], [], statsMap));
    } else {
      evals.push(makeEval('multi_timeframe_confirmation', 'NEUTRAL', 30, 35, [], ['Mixed or extended 1m-4h multi-timeframe alignment'], statsMap));
    }
  }

  // 16. Momentum Reversal (RSI 9 extreme + MACD inflection or reversal pattern)
  {
    if (!supRetestWait && ind.rsi9 <= 34 && (ind.macdHistogram > 0 || (pat.bias === 'UP' && pat.setupType === 'REVERSAL'))) {
      evals.push(makeEval('momentum_reversal', 'UP', 80, 80, [`RSI 9 oversold (${ind.rsi9.toFixed(1)}) turning UP`], [], statsMap));
    } else if (!resRetestWait && ind.rsi9 >= 66 && (ind.macdHistogram < 0 || (pat.bias === 'DOWN' && pat.setupType === 'REVERSAL'))) {
      evals.push(makeEval('momentum_reversal', 'DOWN', 80, 80, [`RSI 9 overbought (${ind.rsi9.toFixed(1)}) turning DOWN`], [], statsMap));
    } else if (ind.rsi9 <= 28) {
      evals.push(makeEval('momentum_reversal', 'UP', 66, 68, [`RSI 9 oversold (${ind.rsi9.toFixed(1)})`], ['MACD histogram still negative'], statsMap));
    } else if (ind.rsi9 >= 72) {
      evals.push(makeEval('momentum_reversal', 'DOWN', 66, 68, [`RSI 9 overbought (${ind.rsi9.toFixed(1)})`], ['MACD histogram still positive'], statsMap));
    } else {
      evals.push(makeEval('momentum_reversal', 'NEUTRAL', 20, 25, [], ['RSI 9 inside neutral 34-66 band'], statsMap));
    }
  }

  // 17. Round-Number Reaction (Currency psychological levels & confirmed S/R confluence only — avoids arbitrary Crypto round-number noise)
  {
    const step = getRoundNumberStep(ind.price, atr);
    const nearest = Math.round(ind.price / step) * step;
    const dist = Math.abs(ind.price - nearest);
    const nearZoneSup = curr.low <= ind.supportLevel + atr * 0.55 || curr.low <= ind.bbLower;
    const nearZoneRes = curr.high >= ind.resistanceLevel - atr * 0.55 || curr.high >= ind.bbUpper;
    const allowRoundCat = category === 'Currency' || (nearZoneSup || nearZoneRes);
    if (allowRoundCat && dist <= atr * 0.35) {
      if (
        !supRetestWait &&
        curr.low <= nearest &&
        curr.close > nearest &&
        ind.anatomy.lowerWickRatio >= 0.24 &&
        trends['5m'] !== 'BEARISH' &&
        (category === 'Currency' || nearZoneSup)
      ) {
        evals.push(makeEval('round_number_reaction', 'UP', 82, 83, [`Bounced off psychological level ${nearest.toFixed(4)}`], [], statsMap));
      } else if (
        !resRetestWait &&
        curr.high >= nearest &&
        curr.close < nearest &&
        ind.anatomy.upperWickRatio >= 0.24 &&
        trends['5m'] !== 'BULLISH' &&
        (category === 'Currency' || nearZoneRes)
      ) {
        evals.push(makeEval('round_number_reaction', 'DOWN', 82, 83, [`Rejected psychological level ${nearest.toFixed(4)}`], [], statsMap));
      } else {
        evals.push(makeEval('round_number_reaction', 'NEUTRAL', 25, 30, [], ['Near round number without clean reversal rejection'], statsMap));
      }
    } else {
      evals.push(makeEval('round_number_reaction', 'NEUTRAL', 15, 20, [], ['Not near institutional round-number confluence'], statsMap));
    }
  }

  // 18. Trend Exhaustion (3+ stretched climax bars into BB outer + RSI extreme / rejection wick)
  {
    if (
      !resRetestWait &&
      ((ind.anatomy.bullishStreak >= 4 && ind.price >= ind.bbUpper && ind.rsi9 >= 66) ||
        (ind.anatomy.bullishStreak >= 3 && ind.price >= ind.bbUpper && ind.rsi9 >= 72 && ind.anatomy.upperWickRatio >= 0.22))
    ) {
      evals.push(
        makeEval(
          'trend_exhaustion',
          'DOWN',
          77,
          78,
          [`${ind.anatomy.bullishStreak}-bar bullish climax stretched into upper BB (RSI ${ind.rsi9.toFixed(0)})`],
          [],
          statsMap
        )
      );
    } else if (
      !supRetestWait &&
      ((ind.anatomy.bearishStreak >= 4 && ind.price <= ind.bbLower && ind.rsi9 <= 34) ||
        (ind.anatomy.bearishStreak >= 3 && ind.price <= ind.bbLower && ind.rsi9 <= 28 && ind.anatomy.lowerWickRatio >= 0.22))
    ) {
      evals.push(
        makeEval(
          'trend_exhaustion',
          'UP',
          77,
          78,
          [`${ind.anatomy.bearishStreak}-bar bearish climax stretched into lower BB (RSI ${ind.rsi9.toFixed(0)})`],
          [],
          statsMap
        )
      );
    } else {
      evals.push(makeEval('trend_exhaustion', 'NEUTRAL', 15, 20, [], ['No stretched Bollinger exhaustion climax'], statsMap));
    }
  }

  // 19. Range Reversal (Sideways or mean-reverting outer BB / swing band fade)
  {
    const isSidewaysOrMR =
      (trends['1m'] === 'RANGING' && trends['5m'] !== 'BEARISH') ||
      (trends['1m'] === 'RANGING' && trends['5m'] !== 'BULLISH') ||
      isMeanReverting;
    if (
      !supRetestWait &&
      isSidewaysOrMR &&
      trends['5m'] !== 'BEARISH' &&
      (ind.price <= ind.bbLower || curr.low <= ind.bbLower) &&
      ind.rsi9 <= 42 &&
      (ind.anatomy.lowerWickRatio >= 0.2 || (pat.bias === 'UP' && pat.setupType === 'REVERSAL'))
    ) {
      evals.push(makeEval('range_reversal', 'UP', 79, 80, ['Range bottom + lower Bollinger Band rejection'], [], statsMap));
    } else if (
      !resRetestWait &&
      isSidewaysOrMR &&
      trends['5m'] !== 'BULLISH' &&
      (ind.price >= ind.bbUpper || curr.high >= ind.bbUpper) &&
      ind.rsi9 >= 58 &&
      (ind.anatomy.upperWickRatio >= 0.2 || (pat.bias === 'DOWN' && pat.setupType === 'REVERSAL'))
    ) {
      evals.push(makeEval('range_reversal', 'DOWN', 79, 80, ['Range top + upper Bollinger Band rejection'], [], statsMap));
    } else {
      evals.push(makeEval('range_reversal', 'NEUTRAL', 20, 25, [], ['Market not in clean BB range extreme'], statsMap));
    }
  }

  // 20. FVG Liquidity Magnet (Trades WITH nearby unmitigated 1m Fair Value Gap draw-on-liquidity)
  {
    const bullFvgMagnet =
      ind.fvgState === 'BULLISH_FVG_MAGNET' &&
      curr.close > curr.open &&
      ind.anatomy.upperWickRatio < 0.24 &&
      trends['5m'] !== 'BEARISH' &&
      ind.rsi9 < 65;
    const bearFvgMagnet =
      ind.fvgState === 'BEARISH_FVG_MAGNET' &&
      curr.close < curr.open &&
      ind.anatomy.lowerWickRatio < 0.24 &&
      trends['5m'] !== 'BULLISH' &&
      ind.rsi9 > 35;

    if (bullFvgMagnet) {
      const conf = ind.ema6 > ind.ema18 ? 86 : 80;
      evals.push(
        makeEval(
          'fvg_liquidity_magnet',
          'UP',
          conf,
          conf,
          [
            ind.fvgZone
              ? `Unmitigated overhead FVG [${ind.fvgZone[0].toFixed(5)}-${ind.fvgZone[1].toFixed(5)}] drawing price UP`
              : 'Unmitigated overhead FVG imbalance magnet aligned with structure',
          ],
          [],
          statsMap
        )
      );
    } else if (bearFvgMagnet) {
      const conf = ind.ema6 < ind.ema18 ? 86 : 80;
      evals.push(
        makeEval(
          'fvg_liquidity_magnet',
          'DOWN',
          conf,
          conf,
          [
            ind.fvgZone
              ? `Unmitigated lower FVG [${ind.fvgZone[0].toFixed(5)}-${ind.fvgZone[1].toFixed(5)}] drawing price DOWN`
              : 'Unmitigated lower FVG imbalance magnet aligned with structure',
          ],
          [],
          statsMap
        )
      );
    } else {
      evals.push(
        makeEval(
          'fvg_liquidity_magnet',
          'NEUTRAL',
          20,
          25,
          [],
          ['No single-sided unmitigated FVG draw-on-liquidity aligned with close'],
          statsMap
        )
      );
    }
  }

  return evals;
}

export interface AnalyzeMarketInput {
  symbolInfo: QxSymbolInfo;
  candlesByTf: MultiTimeframeCandles;
  delayedMinutes: number;
  minConfidenceScore: number;
  minPayoutPct: number;
  strategyStats?: Record<string, StrategyStats>;
  marketMemory?: MarketMemory;
  nowMs?: number;
  subscriptionBlocked?: boolean;
  subscriptionError?: string | null;
  overviewPrice?: number | null;
  overviewChange1h?: number | null;
  streamConnected?: boolean;
}

export function analyzeOtcMarket(input: AnalyzeMarketInput): MarketAnalysisCard {
  const {
    symbolInfo,
    candlesByTf,
    delayedMinutes,
    minConfidenceScore,
    minPayoutPct,
    strategyStats,
    marketMemory,
    subscriptionBlocked = false,
    subscriptionError = null,
    overviewPrice = null,
    overviewChange1h = null,
    streamConnected = false,
  } = input;
  const nowMs = input.nowMs ?? Date.now();
  const m1 = candlesByTf.m1;

  if (subscriptionBlocked || m1.length === 0) {
    const emptyInd = computeIndicatorSnapshot([]);
    if (typeof overviewPrice === 'number' && overviewPrice > 0) {
      emptyInd.price = overviewPrice;
    }
    const reason =
      subscriptionError ??
      'OHLC candles unavailable under current OTCFeed subscription limit';
    return {
      symbol: symbolInfo.symbol,
      name: symbolInfo.name,
      category: symbolInfo.category,
      price: typeof overviewPrice === 'number' && overviewPrice > 0 ? overviewPrice : 0,
      payout: symbolInfo.payout,
      live: symbolInfo.live,
      dataQuality: subscriptionBlocked ? 'SUBSCRIPTION_LIMITED' : 'OFFLINE',
      delayedMinutes,
      subscriptionBlocked,
      subscriptionError: reason,
      overviewChange1h,
      streamConnected: false,
      bias: 'NEUTRAL',
      confidenceScore: 0,
      marketQualityScore: 0,
      marketRegime: 'CHOPPY_TRAP',
      setupType: 'NEUTRAL',
      candlePsychology: 'Market OHLC unavailable under active key limit.',
      fvgCondition: 'Unavailable',
      bullishEvidenceScore: 0,
      bearishEvidenceScore: 0,
      candleStrength: 0,
      trends: {
        m1: 'RANGING',
        m5: 'RANGING',
        m15: 'RANGING',
        m30: 'RANGING',
        h1: 'RANGING',
        h4: 'RANGING',
      },
      supportResistanceCondition: 'OHLC Blocked',
      supplyDemandCondition: 'OHLC Blocked',
      liquidityReaction: 'Unavailable',
      strategyConfirmation: subscriptionBlocked ? 'OTCFeed Plan Limit Reached' : 'No OHLC Feed',
      confirmingStrategies: [],
      contradictions: [reason],
      validForSignal: false,
      rejectionReason: reason,
      aiKnowledgeStatus:
        marketMemory && marketMemory.verifiedCycles > 0
          ? `${marketMemory.verifiedCycles} Verified`
          : 'Observing Baseline',
      ranking: 0,
      indicators: emptyInd,
      strategies: [],
      analyzedAt: nowMs,
      lastCandleTime: 0,
    };
  }

  const trends: Record<Timeframe, TrendState> = {
    '1m': determineTrend(m1),
    '5m': determineTrend(candlesByTf.m5),
    '15m': determineTrend(candlesByTf.m15),
    '30m': determineTrend(candlesByTf.m30),
    '1h': determineTrend(candlesByTf.h1),
    '4h': determineTrend(candlesByTf.h4),
  };

  const ind = computeIndicatorSnapshot(m1);
  const strategies = evaluateAllNineteenStrategies(m1, ind, trends, strategyStats, symbolInfo.category);

  let bullWeightedSum = 0;
  let bearWeightedSum = 0;
  const confirmingUp: StrategyEvaluation[] = [];
  const confirmingDown: StrategyEvaluation[] = [];
  const contradictions: string[] = [];

  for (const s of strategies) {
    if (s.direction === 'UP' && s.confidence >= 60) {
      bullWeightedSum += s.confidence * s.weight;
      confirmingUp.push(s);
    } else if (s.direction === 'DOWN' && s.confidence >= 60) {
      bearWeightedSum += s.confidence * s.weight;
      confirmingDown.push(s);
    }
    for (const c of s.contradictions) {
      if (!contradictions.includes(c)) contradictions.push(c);
    }
  }

  // Calibrated evidence scale (250 pts = 3 strong weighted confirmations -> 100/100 evidence)
  const maxPossibleEvidence = 250;
  const bullishEvidenceScore = Math.min(100, Math.round((bullWeightedSum / maxPossibleEvidence) * 100));
  const bearishEvidenceScore = Math.min(100, Math.round((bearWeightedSum / maxPossibleEvidence) * 100));

  let bias: BiasDirection = 'NEUTRAL';
  if (bullishEvidenceScore > bearishEvidenceScore + 8 && confirmingUp.length >= 2) {
    bias = 'UP';
  } else if (bearishEvidenceScore > bullishEvidenceScore + 8 && confirmingDown.length >= 2) {
    bias = 'DOWN';
  }

  const dominantConfirming = (bias === 'UP' ? confirmingUp : bias === 'DOWN' ? confirmingDown : [])
    .slice()
    .sort((a, b) => b.confidence * b.weight - a.confidence * a.weight);
  const opposingEvidence = bias === 'UP' ? bearishEvidenceScore : bias === 'DOWN' ? bullishEvidenceScore : 0;
  const dominantEvidence = bias === 'UP' ? bullishEvidenceScore : bias === 'DOWN' ? bearishEvidenceScore : 0;

  // Real-Time OTC Behavior & Market Quality Assessment
  // Empirically: >= 4 dojis OR >= 8 flips is hard ping-pong chop; moderate flips (5-7) with cr25 >= 0.46 are healthy pullback waves
  const isChoppyOtc =
    ind.dojiCount10 >= 4 ||
    (ind.dojiCount10 >= 3 && ind.colorFlips10 >= 5 && ind.continuationRate25 < 0.46) ||
    ind.colorFlips10 >= 8 ||
    (ind.colorFlips10 >= 7 && ind.continuationRate25 < 0.46);
  const isMeanRevertingBehavior = ind.continuationRate25 < 0.46;
  const marketRegime: OtcMarketRegime = isChoppyOtc
    ? 'CHOPPY_TRAP'
    : isMeanRevertingBehavior
    ? 'MEAN_REVERTING'
    : (trends['5m'] !== 'RANGING' || trends['1m'] !== 'RANGING') && ind.efficiencyRatio12 >= 0.2
    ? 'TRENDING_CLEAN'
    : 'REVERSAL_SWING';

  const marketQualityScore = Math.max(
    10,
    Math.min(
      99,
      Math.round(
        58 +
          ind.efficiencyRatio12 * 36 +
          (ind.continuationRate25 >= 0.5 ? 6 : ind.continuationRate25 < 0.42 ? -8 : 0) -
          ind.dojiCount10 * 5 -
          Math.max(0, ind.colorFlips10 - (ind.continuationRate25 >= 0.46 ? 5 : 4)) * 4 +
          (trends['1m'] !== 'RANGING' ? 5 : 0) +
          (trends['5m'] !== 'RANGING' ? 9 : 0) +
          (trends['15m'] !== 'RANGING' ? 5 : 0) +
          (trends['30m'] !== 'RANGING' ? 3 : 0) +
          (trends['1h'] !== 'RANGING' ? 2 : 0) +
          (trends['4h'] !== 'RANGING' ? 2 : 0) +
          (ind.fvgState === 'BULLISH_FVG_MAGNET' || ind.fvgState === 'BEARISH_FVG_MAGNET' ? 5 : 0)
      )
    )
  );

  const fvgCondition =
    ind.fvgState === 'BULLISH_FVG_MAGNET'
      ? 'Bullish FVG Magnet Above'
      : ind.fvgState === 'BEARISH_FVG_MAGNET'
      ? 'Bearish FVG Magnet Below'
      : ind.fvgState === 'BOTH_SIDED_FVG'
      ? 'Two-Sided FVG Liquidity'
      : 'Clean Flow (No FVG Gap)';

  // Dual Reversal vs Continuation classification from institutional anchor strategies + Candlestick Psychology
  const REVERSAL_STRAT_IDS = new Set<StrategyId>([
    'support_reversal',
    'resistance_reversal',
    'liquidity_sweep_reversal',
    'false_breakout_reversal',
    'engulfing_reversal',
    'double_candle_reversal',
    'momentum_reversal',
    'round_number_reaction',
    'trend_exhaustion',
    'range_reversal',
  ]);
  const CONTINUATION_STRAT_IDS = new Set<StrategyId>([
    'ema_pullback',
    'ema_trend_continuation',
    'candle_streak_continuation',
    'breakout_retest',
    'market_structure_bos_mss',
  ]);
  const topStructuralStrat = dominantConfirming.find((s) => s.id !== 'supply_demand_reaction' && s.id !== 'buyer_seller_power_shift' && s.id !== 'midrange_avoidance');
  const reversalConfirmCount = dominantConfirming.filter((s) => REVERSAL_STRAT_IDS.has(s.id)).length;
  const contConfirmCount = dominantConfirming.filter((s) => CONTINUATION_STRAT_IDS.has(s.id)).length;
  const isReversalSetup =
    bias !== 'NEUTRAL' &&
    ((topStructuralStrat !== undefined && REVERSAL_STRAT_IDS.has(topStructuralStrat.id)) ||
      (reversalConfirmCount > contConfirmCount) ||
      (contConfirmCount === 0 && ind.candlePattern.bias === bias && ind.candlePattern.setupType === 'REVERSAL'));
  const setupType: SignalSetupType =
    bias === 'NEUTRAL' ? 'NEUTRAL' : isReversalSetup ? 'REVERSAL' : 'CONTINUATION';

  // 100-point balanced scoring model
  const strategyPts = Math.min(46, (dominantEvidence / 100) * 35 + Math.min(11, dominantConfirming.length * 2.6));
  const allTrends: TrendState[] = [
    trends['1m'],
    trends['5m'],
    trends['15m'],
    trends['30m'],
    trends['1h'],
    trends['4h'],
  ];
  const tfMatches =
    bias === 'UP'
      ? allTrends.filter((t) => t === 'BULLISH').length
      : bias === 'DOWN'
      ? allTrends.filter((t) => t === 'BEARISH').length
      : 0;
  const tfPts =
    bias === 'NEUTRAL'
      ? 4
      : isReversalSetup
      ? 8 + Math.min(8, tfMatches * 2.0)
      : 6 + Math.min(13, tfMatches * 2.4);

  const candleStrength = Math.round(
    Math.min(
      100,
      ind.anatomy.bodyRatio * 52 +
        (bias === 'UP' ? ind.anatomy.buyerPowerPct * 0.48 : bias === 'DOWN' ? ind.anatomy.sellerPowerPct * 0.48 : 22)
    )
  );
  const candlePts = (candleStrength / 100) * 14;

  const volatilityGood = ind.atrRatio >= 0.4 && ind.atrRatio <= 2.1 && !ind.anatomy.isDoji;
  const qualityPts = (volatilityGood ? 7 : 2) + (symbolInfo.payout >= 80 ? 4 : symbolInfo.payout >= minPayoutPct ? 2.5 : 0);

  let memoryPts = 5;
  let aiColdMarketCaution = false;
  let aiHotMarketVerified = false;
  if (marketMemory && marketMemory.verifiedCycles >= 3) {
    const winRate =
      (marketMemory.directWins + marketMemory.mtgWins) / Math.max(1, marketMemory.verifiedCycles);
    const directDecisive = marketMemory.directWins + marketMemory.directLosses;
    const directWr = directDecisive > 0 ? marketMemory.directWins / directDecisive : winRate;
    memoryPts = Math.min(11, Math.max(1, 2 + winRate * 9));
    if (
      (marketMemory.verifiedCycles === 3 && winRate < 0.45) ||
      (marketMemory.verifiedCycles >= 4 && winRate < 0.7 && directWr < 0.42)
    ) {
      aiColdMarketCaution = true;
    } else if (winRate >= 0.78 && directWr >= 0.5) {
      aiHotMarketVerified = true;
    }
  }

  const hasPrecisionStrat = dominantConfirming.some((s) => s.confidence >= 80);
  const precisionBonus = hasPrecisionStrat ? 7 : 0;

  const isPatternAligned =
    ind.candlePattern.bias === bias && ind.candlePattern.reliability >= 77;
  const patternBonus = isPatternAligned ? 6 : 0;

  const isFvgAligned =
    (bias === 'UP' && ind.fvgState === 'BULLISH_FVG_MAGNET') ||
    (bias === 'DOWN' && ind.fvgState === 'BEARISH_FVG_MAGNET');
  const fvgBonus = isFvgAligned ? 5 : 0;
  const otcBehaviorBonus = !isChoppyOtc && marketQualityScore >= 68 ? 4 : 0;

  const lastBar = m1[m1.length - 1];
  const sameBarBearishSweepReject =
    bias === 'DOWN' &&
    lastBar.close < ind.priorSwingHigh &&
    !ind.anatomy.isBullish &&
    ind.anatomy.upperWickRatio >= 0.3 &&
    lastBar.close < lastBar.open;
  const sameBarBullishSweepReject =
    bias === 'UP' &&
    lastBar.close > ind.priorSwingLow &&
    ind.anatomy.isBullish &&
    ind.anatomy.lowerWickRatio >= 0.3 &&
    lastBar.close > lastBar.open;

  const isUnconfirmedBreakout =
    ind.breakoutState === 'UNCONFIRMED_BREAKOUT' && !sameBarBearishSweepReject;
  const isUnconfirmedBreakdown =
    ind.breakoutState === 'UNCONFIRMED_BREAKDOWN' && !sameBarBullishSweepReject;
  const unconfirmedBreakPenalty =
    bias !== 'NEUTRAL' && (isUnconfirmedBreakout || isUnconfirmedBreakdown) ? 18 : 0;

  const wickOpposingRatio =
    bias === 'UP'
      ? ind.anatomy.upperWickRatio
      : bias === 'DOWN'
      ? ind.anatomy.lowerWickRatio
      : 0;
  const wickTrapRisk = wickOpposingRatio >= 0.23;
  const wickTrapPenalty = wickTrapRisk ? 12 : 0;

  const missingCandleConfirm =
    (bias === 'UP' && !ind.anatomy.isBullish && ind.anatomy.lowerWickRatio < 0.34) ||
    (bias === 'DOWN' && ind.anatomy.isBullish && ind.anatomy.upperWickRatio < 0.34);

  const t15Opposes =
    (bias === 'UP' && trends['15m'] === 'BEARISH') ||
    (bias === 'DOWN' && trends['15m'] === 'BULLISH');
  const t15Penalty = t15Opposes ? (isReversalSetup ? 3 : 6) : 0;

  const isRepeatedSupportWait = ind.repeatedLevelState === 'RETESTED_SUPPORT_WAIT';
  const isRepeatedResistanceWait = ind.repeatedLevelState === 'RETESTED_RESISTANCE_WAIT';
  const isRepeatedLevelTrap =
    (isRepeatedSupportWait || isRepeatedResistanceWait) && bias !== 'NEUTRAL';

  const rsiStretchedTrap = isReversalSetup
    ? (bias === 'UP' && ind.rsi9 >= 63) || (bias === 'DOWN' && ind.rsi9 <= 37)
    : (bias === 'UP' && ind.rsi9 >= 66) || (bias === 'DOWN' && ind.rsi9 <= 34);

  const oversizedBodyExhaustion =
    bias !== 'NEUTRAL' &&
    ((!isReversalSetup && ind.anatomy.bodyRatio >= 0.68) ||
      (isReversalSetup &&
        ind.anatomy.bodyRatio >= 0.66 &&
        ind.continuationRate25 < 0.48 &&
        ind.atrRatio >= 1.15));

  const weakPinBreakout =
    dominantConfirming.some((s) => s.id === 'breakout_retest') && ind.anatomy.bodyRatio < 0.24;

  const coiledBreakoutTrap =
    (!isReversalSetup && ind.efficiencyRatio12 < 0.14) ||
    (isReversalSetup && ind.efficiencyRatio12 < 0.12);

  const opposingFvgTrap =
    !isReversalSetup &&
    ind.efficiencyRatio12 < 0.18 &&
    ((bias === 'UP' && ind.fvgState === 'BEARISH_FVG_MAGNET') ||
      (bias === 'DOWN' && ind.fvgState === 'BULLISH_FVG_MAGNET'));

  const overextendedStreakChase =
    !isReversalSetup &&
    ((bias === 'UP' && (ind.rsi9 >= 66 || ind.anatomy.bullishStreak >= 3)) ||
      (bias === 'DOWN' && (ind.rsi9 <= 34 || ind.anatomy.bearishStreak >= 3)));
  const overextPenalty = overextendedStreakChase ? 11 : 0;

  const conflictPenalty = opposingEvidence >= 32 ? Math.min(22, (opposingEvidence - 24) * 0.65) : 0;
  const midrangeEval = strategies.find((s) => s.id === 'midrange_avoidance');
  const midrangePenalty =
    midrangeEval && midrangeEval.direction === 'NEUTRAL' && midrangeEval.confidence >= 75 ? 14 : 0;

  const opposingHtfNames = (['15m', '30m', '1h', '4h'] as const).filter((tfKey) =>
    (bias === 'UP' && trends[tfKey] === 'BEARISH') ||
    (bias === 'DOWN' && trends[tfKey] === 'BULLISH')
  );
  const macroHtfPenalty =
    opposingHtfNames.length >= 2
      ? isReversalSetup
        ? Math.min(6, opposingHtfNames.length * 2)
        : Math.min(10, opposingHtfNames.length * 3)
      : 0;
  if (bias !== 'NEUTRAL' && opposingHtfNames.length >= 2) {
    contradictions.push(`Opposes ${opposingHtfNames.join('/')} higher-timeframe direction`);
  }

  const macroOpposes =
    (bias === 'UP' && trends['5m'] === 'BEARISH') ||
    (bias === 'DOWN' && trends['5m'] === 'BULLISH');
  const macroPenalty = macroOpposes ? (isReversalSetup ? 4 : 15) : 0;

  const chopPenalty = isChoppyOtc ? 22 : 0;
  const meanRevPenalty = !isReversalSetup && isMeanRevertingBehavior && !isFvgAligned ? 10 : 0;

  const rawScore = Math.round(
    strategyPts +
      tfPts +
      candlePts +
      qualityPts +
      memoryPts +
      precisionBonus +
      patternBonus +
      fvgBonus +
      otcBehaviorBonus -
      conflictPenalty -
      midrangePenalty -
      macroPenalty -
      macroHtfPenalty -
      t15Penalty -
      overextPenalty -
      unconfirmedBreakPenalty -
      wickTrapPenalty -
      chopPenalty -
      meanRevPenalty -
      (isRepeatedLevelTrap ? 18 : 0)
  );
  const confidenceScore = bias === 'NEUTRAL' ? Math.min(54, Math.max(15, rawScore)) : Math.max(0, Math.min(99, rawScore));

  // Quality, Breakout-Confirmation, Repeated-Level, FVG & OTC Anti-Trap gates
  let rejectionReason: string | null = null;
  const dataQuality: MarketAnalysisCard['dataQuality'] =
    !symbolInfo.live || m1.length < 20
      ? m1.length === 0
        ? 'OFFLINE'
        : 'INCOMPLETE'
      : delayedMinutes > 0
      ? 'DELAYED_PREVIEW'
      : 'LIVE';

  const blockContinuationAgainstMacro = !isReversalSetup && macroOpposes;
  const blockExtremeMacroBreakoutRev = isReversalSetup && macroOpposes;

  const INSTITUTIONAL_TRIGGER_IDS = new Set<StrategyId>([
    'resistance_reversal',
    'support_reversal',
    'engulfing_reversal',
    'double_candle_reversal',
    'false_breakout_reversal',
    'ema_pullback',
    'liquidity_sweep_reversal',
    'round_number_reaction',
    'breakout_retest',
    'trend_exhaustion',
    'momentum_reversal',
    'range_reversal',
  ]);
  const hasInstitutionalTrigger =
    dominantConfirming.some((s) => INSTITUTIONAL_TRIGGER_IDS.has(s.id)) ||
    (dominantConfirming.some((s) => s.id === 'ema_trend_continuation') &&
      !macroOpposes &&
      trends['5m'] !== 'RANGING' &&
      ind.efficiencyRatio12 >= 0.24);

  const patCode = ind.candlePattern.code;
  const lowEdgeUpRanging =
    bias === 'UP' &&
    trends['5m'] === 'RANGING' &&
    patCode !== 'BULLISH_ENGULFING' &&
    patCode !== 'MORNING_STAR_SHIFT' &&
    ind.breakoutState !== 'CONFIRMED_FAKE_BREAKDOWN_REV';
  const lowEdgePatternTrap =
    patCode === 'PIERCING_RECLAIM' ||
    patCode === 'TWEEZER_BOTTOM' ||
    patCode === 'TWEEZER_TOP' ||
    patCode === 'TRAP_WICK_REJECTION' ||
    (patCode === 'NEUTRAL_FLOW' &&
      !dominantConfirming.some(
        (s) =>
          s.id === 'false_breakout_reversal' ||
          s.id === 'ema_pullback' ||
          s.id === 'double_candle_reversal'
      )) ||
    (patCode === 'CONTROLLED_MARUBOZU_UP' &&
      (trends['5m'] !== 'BULLISH' || ind.efficiencyRatio12 < 0.25) &&
      !dominantConfirming.some((s) => s.id === 'ema_pullback' || s.id === 'false_breakout_reversal'));

  if (!symbolInfo.live || !symbolInfo.payoutActive) {
    rejectionReason = 'Market is currently closed/inactive on Quotex';
  } else if (m1.length < 25) {
    rejectionReason = 'Insufficient 1m OHLC candle history';
  } else if (symbolInfo.payout < minPayoutPct) {
    rejectionReason = `Payout ${symbolInfo.payout}% below ${minPayoutPct}% minimum`;
  } else if (isChoppyOtc) {
    contradictions.push(`OTC micro-chop (${ind.dojiCount10} dojis, ${ind.colorFlips10} color flips in 10m)`);
    rejectionReason = 'OTC chop/doji ping-pong trap — awaiting clean directional flow';
  } else if (isRepeatedSupportWait) {
    contradictions.push('Support already bounced within last 5-6m — awaiting clean break vs hold');
    rejectionReason = 'Support already reversed <6m ago — waiting for break vs hold';
  } else if (isRepeatedResistanceWait) {
    contradictions.push('Resistance already rejected within last 5-6m — awaiting clean break vs hold');
    rejectionReason = 'Resistance already reversed <6m ago — waiting for break vs hold';
  } else if (isUnconfirmedBreakout) {
    contradictions.push('Unconfirmed breakout spike — fake breakout reversal risk');
    rejectionReason = 'Unconfirmed breakout — waiting for candle hold/retest';
  } else if (isUnconfirmedBreakdown) {
    contradictions.push('Unconfirmed breakdown spike — fake breakdown reversal risk');
    rejectionReason = 'Unconfirmed breakdown — waiting for candle hold/retest';
  } else if (bias === 'NEUTRAL') {
    rejectionReason = 'No clear directional consensus';
  } else if (wickTrapRisk) {
    contradictions.push(
      bias === 'UP'
        ? `Upper-wick rejection ${(wickOpposingRatio * 100).toFixed(0)}% warns of reversal`
        : `Lower-wick rejection ${(wickOpposingRatio * 100).toFixed(0)}% warns of bounce`
    );
    rejectionReason =
      bias === 'UP'
        ? 'Upper-wick rejection trap — awaiting clean bullish confirmation'
        : 'Lower-wick rejection trap — awaiting clean bearish confirmation';
  } else if (missingCandleConfirm) {
    rejectionReason =
      bias === 'UP'
        ? 'Awaiting bullish candle close confirmation'
        : 'Awaiting bearish candle close confirmation';
  } else if (
    ind.anatomy.bodyRatio < 0.24 &&
    !(bias === 'UP' && ind.anatomy.lowerWickRatio >= 0.34) &&
    !(bias === 'DOWN' && ind.anatomy.upperWickRatio >= 0.34)
  ) {
    rejectionReason = 'Weak candle body — awaiting decisive close confirmation';
  } else if (blockContinuationAgainstMacro || blockExtremeMacroBreakoutRev) {
    contradictions.push('Opposes 5m higher-timeframe trend');
    rejectionReason = 'Blocked: continuation opposes 5m trend';
  } else if (!hasInstitutionalTrigger) {
    contradictions.push('No high-conviction S/R, Engulfing, EMA Pullback, or Fakeout trigger');
    rejectionReason = 'Awaiting clean S/R, Engulfing, EMA Pullback, or Fakeout anchor';
  } else if (lowEdgeUpRanging && !(patCode === 'HAMMER_PINBAR' && (ind.rsi9 <= 38 || dominantConfirming.some((s) => s.id === 'liquidity_sweep_reversal' || s.id === 'support_reversal')))) {
    contradictions.push('Bullish UP setup inside ranging 5m chop without Engulfing/Star/Support-Pin confirmation');
    rejectionReason = 'Ranging 5m UP trap — awaiting Bullish Engulfing or 5m trend alignment';
  } else if (lowEdgePatternTrap) {
    contradictions.push(`Low-edge OTC candle pattern (${ind.candlePattern.name}) blocked to avoid liquidity fade`);
    rejectionReason = `Blocked low-edge pattern (${ind.candlePattern.name}) — awaiting stronger structure`;
  } else if (marketQualityScore < 58) {
    contradictions.push(`Market quality score (${marketQualityScore}/100) below 58 minimum`);
    rejectionReason = `Low market quality (${marketQualityScore}/100) — scanning cleaner OTC pairs`;
  } else if (isMeanRevertingBehavior) {
    contradictions.push(`Mean-reverting whipsaw regime (${Math.round(ind.continuationRate25 * 100)}% follow-through)`);
    rejectionReason = 'Mean-reverting OTC whipsaw — awaiting clean >=46% candle follow-through';
  } else if (coiledBreakoutTrap) {
    contradictions.push(`Low path efficiency (${ind.efficiencyRatio12}) indicates sideways coil`);
    rejectionReason = 'Sideways coil trap — awaiting clean directional expansion';
  } else if (isReversalSetup && ind.efficiencyRatio12 >= 0.5) {
    contradictions.push(`Runaway OTC trend (ER ${ind.efficiencyRatio12}) — reversal against freight train blocked`);
    rejectionReason = 'Runaway OTC momentum (ER >= 0.50) — awaiting exhaustion stall before reversing';
  } else if (opposingFvgTrap) {
    contradictions.push('Opposing unmitigated FVG magnet behind price risks pullback snap');
    rejectionReason = 'Opposing FVG magnet trap — waiting for clean imbalance clearance';
  } else if (rsiStretchedTrap) {
    contradictions.push(`RSI 9 (${ind.rsi9.toFixed(1)}) stretched in trade direction`);
    rejectionReason =
      bias === 'UP'
        ? `RSI (${ind.rsi9.toFixed(0)}) stretched high — awaiting healthier pullback`
        : `RSI (${ind.rsi9.toFixed(0)}) stretched low — awaiting healthier bounce`;
  } else if (oversizedBodyExhaustion) {
    contradictions.push(`Oversized ${(ind.anatomy.bodyRatio * 100).toFixed(0)}% climax bar risks OTC snap-back`);
    rejectionReason = 'Oversized candle exhaustion — waiting to avoid OTC snap-back';
  } else if (weakPinBreakout) {
    rejectionReason = 'Weak pin-bar breakout retest — awaiting decisive close body';
  } else if (overextendedStreakChase) {
    rejectionReason = 'Chasing extended climax streak — waiting for pullback confirmation';
  } else if (ind.atrRatio < 0.4 || ind.atrRatio > 1.85) {
    rejectionReason = `Volatility spike/chop risk (ATR ratio ${ind.atrRatio.toFixed(2)})`;
  } else if (opposingEvidence >= 28) {
    contradictions.push(`Conflicting counter-evidence (${opposingEvidence}/100)`);
    rejectionReason = `Conflicting opposing evidence (${opposingEvidence}/100)`;
  } else if (midrangePenalty > 0) {
    rejectionReason = 'Blocked by Midrange Avoidance filter';
  } else if (
    isReversalSetup &&
    trends['5m'] === 'RANGING' &&
    ind.supportLevel < ind.resistanceLevel &&
    (ind.price - ind.supportLevel) / Math.max(ind.resistanceLevel - ind.supportLevel, 1e-8) > 0.32 &&
    (ind.price - ind.supportLevel) / Math.max(ind.resistanceLevel - ind.supportLevel, 1e-8) < 0.68 &&
    ind.breakoutState !== 'CONFIRMED_FAKE_BREAKOUT_REV' &&
    ind.breakoutState !== 'CONFIRMED_FAKE_BREAKDOWN_REV'
  ) {
    rejectionReason = 'Unanchored midrange reversal blocked — awaiting outer S/R rejection';
  } else if (ind.anatomy.isDoji) {
    rejectionReason = 'Current candle is indecision doji';
  } else if (dominantConfirming.length < 2) {
    rejectionReason = 'Fewer than 2 confirming strategies';
  } else if (aiColdMarketCaution) {
    contradictions.push('AI Knowledge flagged cold anti-pattern market regime (<74% cycle or <36% direct win rate)');
    rejectionReason = 'AI Cold-Market Quarantine — waiting for virtual pattern recovery';
  } else if (confidenceScore < minConfidenceScore) {
    rejectionReason = `Score ${confidenceScore}/100 below ${minConfidenceScore} threshold`;
  }

  const lastCandle = m1[m1.length - 1];
  const atr = Math.max(ind.atr14, 1e-8);
  const rangeSpan = Math.max(ind.resistanceLevel - ind.supportLevel, atr);
  const distSup = Math.abs(ind.price - ind.supportLevel) / atr;
  const distRes = Math.abs(ind.resistanceLevel - ind.price) / atr;
  const supportResistanceCondition =
    ind.repeatedLevelState === 'RETESTED_SUPPORT_WAIT'
      ? 'Re-tested Support (<6m) — Wait'
      : ind.repeatedLevelState === 'RETESTED_RESISTANCE_WAIT'
      ? 'Re-tested Resistance (<6m) — Wait'
      : ind.repeatedLevelState === 'LEVEL_BREAK_CONFIRMED_UP'
      ? 'Repeated Resistance Broken UP'
      : ind.repeatedLevelState === 'LEVEL_BREAK_CONFIRMED_DOWN'
      ? 'Repeated Support Broken DOWN'
      : distSup <= 0.65
      ? 'Testing Support'
      : distRes <= 0.65
      ? 'Testing Resistance'
      : `Mid-Range (${Math.round(((ind.price - ind.supportLevel) / rangeSpan) * 100)}%)`;

  const supplyDemandCondition =
    ind.price <= ind.demandZone[1]
      ? 'Inside Demand Zone'
      : ind.price >= ind.supplyZone[0]
      ? 'Inside Supply Zone'
      : fvgCondition;

  const liqStrat = strategies.find((s) => s.id === 'liquidity_sweep_reversal');
  const falseBrk = strategies.find((s) => s.id === 'false_breakout_reversal');
  const liquidityReaction =
    ind.repeatedLevelState === 'LEVEL_BREAK_CONFIRMED_UP'
      ? 'Confirmed Level Break UP'
      : ind.repeatedLevelState === 'LEVEL_BREAK_CONFIRMED_DOWN'
      ? 'Confirmed Level Break DOWN'
      : ind.repeatedLevelState === 'RETESTED_SUPPORT_WAIT' ||
        ind.repeatedLevelState === 'RETESTED_RESISTANCE_WAIT'
      ? 'Re-tested Level (<6m Wait)'
      : ind.breakoutState === 'CONFIRMED_BREAKOUT_HOLD'
      ? 'Confirmed Breakout Hold'
      : ind.breakoutState === 'CONFIRMED_BREAKDOWN_HOLD'
      ? 'Confirmed Breakdown Hold'
      : ind.breakoutState === 'CONFIRMED_FAKE_BREAKOUT_REV'
      ? 'Fake Breakout Reversal Confirmed'
      : ind.breakoutState === 'CONFIRMED_FAKE_BREAKDOWN_REV'
      ? 'Fake Breakdown Reversal Confirmed'
      : ind.breakoutState === 'UNCONFIRMED_BREAKOUT'
      ? 'Unconfirmed Breakout (Wait)'
      : ind.breakoutState === 'UNCONFIRMED_BREAKDOWN'
      ? 'Unconfirmed Breakdown (Wait)'
      : isFvgAligned
      ? 'FVG Liquidity Magnet Aligned'
      : liqStrat && liqStrat.direction !== 'NEUTRAL'
      ? `Sweep ${liqStrat.direction}`
      : falseBrk && falseBrk.direction !== 'NEUTRAL'
      ? `False Break ${falseBrk.direction}`
      : 'No Trap';

  const topStratNames = dominantConfirming
    .slice(0, 3)
    .map((s) => s.name);

  const strategyConfirmation =
    topStratNames.length > 0 ? topStratNames.join(' + ') : 'Awaiting 2+ Confirmations';

  const aiKnowledgeStatus =
    marketMemory && marketMemory.verifiedCycles > 0
      ? `${aiHotMarketVerified ? 'HOT · ' : aiColdMarketCaution ? 'COLD · ' : ''}${
          marketMemory.verifiedCycles
        } Verified (${Math.round(
          ((marketMemory.directWins + marketMemory.mtgWins) / marketMemory.verifiedCycles) * 100
        )}% Win)`
      : 'Observing Baseline';

  const trapClearSummary = rejectionReason
    ? `Trap Filter: ${rejectionReason}`
    : `Trap Filters Cleared (${liquidityReaction})`;

  const candlePsychology = `${ind.candlePattern.name}: ${ind.candlePattern.psychology} | ${setupType} · ${trapClearSummary}`;

  return {
    symbol: symbolInfo.symbol,
    name: symbolInfo.name,
    category: symbolInfo.category,
    price: ind.price,
    payout: symbolInfo.payout,
    live: symbolInfo.live,
    dataQuality,
    delayedMinutes,
    subscriptionBlocked: false,
    subscriptionError: null,
    overviewChange1h,
    streamConnected,
    bias,
    confidenceScore,
    marketQualityScore,
    marketRegime,
    setupType,
    candlePsychology,
    fvgCondition,
    bullishEvidenceScore,
    bearishEvidenceScore,
    candleStrength,
    trends: {
      m1: trends['1m'],
      m5: trends['5m'],
      m15: trends['15m'],
      m30: trends['30m'],
      h1: trends['1h'],
      h4: trends['4h'],
    },
    supportResistanceCondition,
    supplyDemandCondition,
    liquidityReaction,
    strategyConfirmation,
    confirmingStrategies: topStratNames,
    contradictions,
    validForSignal: rejectionReason === null,
    rejectionReason,
    aiKnowledgeStatus,
    ranking: 0, // Ranked across selected markets by rankCandidates()
    indicators: ind,
    strategies,
    analyzedAt: nowMs,
    lastCandleTime: lastCandle ? lastCandle.time : 0,
  };
}

export function isTrapFreeCandidate(card: MarketAnalysisCard): boolean {
  if (card.subscriptionBlocked || !card.live) return false;
  if (card.dataQuality === 'OFFLINE' || card.dataQuality === 'INCOMPLETE' || card.dataQuality === 'SUBSCRIPTION_LIMITED') {
    return false;
  }
  if (card.bias === 'NEUTRAL') return false;
  if (card.marketRegime === 'CHOPPY_TRAP' || card.marketRegime === 'MEAN_REVERTING') return false;
  if ((card.marketQualityScore ?? 0) < 52) return false;
  if (card.confirmingStrategies.length < 2) return false;
  if (card.aiKnowledgeStatus.startsWith('COLD ·')) return false;

  const ind = card.indicators;
  if (ind.anatomy.isDoji) return false;
  if (ind.efficiencyRatio12 < 0.12 || ind.continuationRate25 < 0.46) return false;
  if (card.setupType === 'REVERSAL' && ind.efficiencyRatio12 >= 0.5) return false;
  const patCode = ind.candlePattern?.code;
  if (
    patCode === 'EXHAUSTION_CLIMAX' ||
    patCode === 'PIERCING_RECLAIM' ||
    patCode === 'TWEEZER_BOTTOM' ||
    patCode === 'TWEEZER_TOP' ||
    patCode === 'TRAP_WICK_REJECTION'
  ) {
    return false;
  }
  const sameBarBearSweepReject =
    card.bias === 'DOWN' &&
    card.price < ind.priorSwingHigh &&
    !ind.anatomy.isBullish &&
    ind.anatomy.upperWickRatio >= 0.3;
  const sameBarBullSweepReject =
    card.bias === 'UP' &&
    card.price > ind.priorSwingLow &&
    ind.anatomy.isBullish &&
    ind.anatomy.lowerWickRatio >= 0.3;
  if (ind.breakoutState === 'UNCONFIRMED_BREAKOUT' && !sameBarBearSweepReject) {
    return false;
  }
  if (ind.breakoutState === 'UNCONFIRMED_BREAKDOWN' && !sameBarBullSweepReject) {
    return false;
  }
  if (
    ind.repeatedLevelState === 'RETESTED_SUPPORT_WAIT' ||
    ind.repeatedLevelState === 'RETESTED_RESISTANCE_WAIT'
  ) {
    return false;
  }
  const opposingWick =
    card.bias === 'UP' ? ind.anatomy.upperWickRatio : ind.anatomy.lowerWickRatio;
  if (opposingWick >= 0.24) return false;

  const missingCloseConfirm =
    (card.bias === 'UP' && !ind.anatomy.isBullish && ind.anatomy.lowerWickRatio < 0.34) ||
    (card.bias === 'DOWN' && ind.anatomy.isBullish && ind.anatomy.upperWickRatio < 0.34);
  if (missingCloseConfirm) return false;

  // Enforce 5m compatibility for tier-2 fallback candidates (never fight 5m trend or unanchored ranging UP trap)
  const m5Opposes =
    (card.bias === 'UP' && card.trends.m5 === 'BEARISH') ||
    (card.bias === 'DOWN' && card.trends.m5 === 'BULLISH');
  if (m5Opposes) return false;
  if (
    card.bias === 'UP' &&
    card.trends.m5 === 'RANGING' &&
    patCode !== 'BULLISH_ENGULFING' &&
    patCode !== 'MORNING_STAR_SHIFT' &&
    !(
      patCode === 'HAMMER_PINBAR' &&
      (ind.rsi9 <= 40 || card.confirmingStrategies.some((s) => /Sweep|Support|False Breakout/i.test(s)))
    )
  ) {
    return false;
  }

  const oppScore = card.bias === 'UP' ? card.bearishEvidenceScore : card.bullishEvidenceScore;
  if (oppScore >= 36) return false;

  // Block hard risk stops (closed/payout/RSI extreme/volatility/oversized exhaustion/opposing FVG/AI cold/mean-reverting whipsaw)
  if (card.rejectionReason) {
    if (
      /closed|payout|below .* minimum|RSI .* stretched|Volatility|Oversized|Opposing FVG|Mean-reverting|AI Cold-Market|Blocked: continuation opposes|Ranging 5m UP|<6m ago|chop\/doji/i.test(
        card.rejectionReason
      )
    ) {
      return false;
    }
    const isScoreOnly = /^Score \d+\/100 below \d+ threshold$/i.test(card.rejectionReason);
    const isHighEdgeReversal =
      card.setupType === 'REVERSAL' &&
      (patCode === 'BULLISH_ENGULFING' ||
        patCode === 'BEARISH_ENGULFING' ||
        patCode === 'DARK_CLOUD_REJECTION' ||
        patCode === 'MORNING_STAR_SHIFT' ||
        patCode === 'EVENING_STAR_SHIFT' ||
        patCode === 'SHOOTING_STAR_PINBAR' ||
        patCode === 'HAMMER_PINBAR');
    const isCleanTrendFlow =
      (card.marketQualityScore ?? 0) >= 58 &&
      ind.continuationRate25 >= 0.46 &&
      ((card.bias === 'UP' && card.trends.m5 === 'BULLISH') ||
        (card.bias === 'DOWN' && card.trends.m5 === 'BEARISH'));
    const isCleanFvgZoneSetup =
      (card.marketQualityScore ?? 0) >= 58 &&
      ind.continuationRate25 >= 0.48 &&
      card.confirmingStrategies.some((s) => /Supply\/Demand|FVG|Sweep|Double-Candle|Momentum|Resistance|Support/i.test(s));
    if (!isScoreOnly && !isHighEdgeReversal && !isCleanTrendFlow && !isCleanFvgZoneSetup) {
      return false;
    }
  }

  return true;
}

export function selectBestMinuteCandidate(
  analyses: MarketAnalysisCard[],
  minConfidenceScore: number,
  allowBestTrapClearedFallback = true
): {
  card: MarketAnalysisCard | null;
  usedBestFallback: boolean;
} {
  const ranked = rankMarketAnalyses(analyses);
  const directMatch = ranked.find((a) => a.validForSignal && a.bias !== 'NEUTRAL') ?? null;
  if (directMatch) {
    return { card: directMatch, usedBestFallback: false };
  }

  if (!allowBestTrapClearedFallback) {
    return { card: null, usedBestFallback: false };
  }

  const floorScore = Math.max(60, minConfidenceScore - 18);
  const trapFreeClean =
    ranked.find((a) => isTrapFreeCandidate(a) && a.confidenceScore >= floorScore) ?? null;

  return {
    card: trapFreeClean,
    usedBestFallback: Boolean(trapFreeClean),
  };
}

export function rankMarketAnalyses(cards: MarketAnalysisCard[]): MarketAnalysisCard[] {
  const sorted = cards.slice().sort((a, b) => {
    if (a.validForSignal !== b.validForSignal) return a.validForSignal ? -1 : 1;
    const ta = isTrapFreeCandidate(a);
    const tb = isTrapFreeCandidate(b);
    if (ta !== tb) return ta ? -1 : 1;
    const aHot = a.aiKnowledgeStatus.startsWith('HOT ·');
    const bHot = b.aiKnowledgeStatus.startsWith('HOT ·');
    if (aHot !== bHot) return aHot ? -1 : 1;
    const aBonus = a.indicators.continuationRate25 >= 0.48 ? 3 : 0;
    const bBonus = b.indicators.continuationRate25 >= 0.48 ? 3 : 0;
    if (b.confidenceScore + bBonus !== a.confidenceScore + aBonus) {
      return b.confidenceScore + bBonus - (a.confidenceScore + aBonus);
    }
    const qa = a.marketQualityScore ?? 50;
    const qb = b.marketQualityScore ?? 50;
    if (qb !== qa) return qb - qa;
    return b.payout - a.payout;
  });

  return sorted.map((card, idx) => ({
    ...card,
    ranking: idx + 1,
  }));
}
