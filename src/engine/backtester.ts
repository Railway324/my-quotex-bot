import { aggregateCandlesFrom1m } from './indicators.ts';
import { createEmptyMarketMemory } from './knowledgeEngine.ts';
import { analyzeOtcMarket } from './strategies.ts';
import type { Candle, MarketMemory, QxSymbolInfo, TradeDirection } from './types.ts';

export interface BacktestTradeSample {
  entryTime: number;
  symbol: string;
  marketName: string;
  direction: TradeDirection;
  confidence: number;
  directOutcome: 'WIN' | 'LOSS' | 'DRAW';
  mtgOutcome: 'WIN' | 'LOSS' | 'DRAW' | 'NOT_NEEDED';
  finalOutcome: 'DIRECT_WIN' | 'MTG_WIN' | 'LOSS' | 'DRAW';
  setupType?: string;
  marketRegime?: string;
  candlePattern?: string;
  m5Aligned?: 'ALIGNED' | 'RANGING' | 'COUNTER';
  efficiencyRatio12?: number;
  continuationRate25?: number;
  dojiCount10?: number;
  colorFlips10?: number;
  rsi9?: number;
  strategies?: string[];
}

export interface MarketBacktestResult {
  symbol: string;
  marketName: string;
  payout: number;
  barsTested: number;
  totalTrades: number;
  directWins: number;
  directLosses: number;
  mtgWins: number;
  mtgLosses: number;
  draws: number;
  directWinRate: number;
  cycleWinRate: number;
  netSimulatedPnl: number;
  recentTrades: BacktestTradeSample[];
  allTrades?: BacktestTradeSample[];
  subscriptionBlocked?: boolean;
  error?: string;
}

export interface RunOtcBacktestInput {
  symbolInfo: QxSymbolInfo;
  candles1m: Candle[];
  minConfidenceScore?: number;
  minPayoutPct?: number;
  maxBars?: number;
  includeAllTrades?: boolean;
}

/**
 * Walk-forward backtester over real OTCFeed completed 1m candles.
 * Uses strictly causal slices (<= i) and strictly causal rolling AI MarketMemory
 * to prevent lookahead bias, evaluating Direct 1m entry (i+1) + 1-step MTG (i+2).
 */
export function runOtcBacktest(input: RunOtcBacktestInput): MarketBacktestResult {
  const {
    symbolInfo,
    candles1m,
    minConfidenceScore = 85,
    minPayoutPct = 65,
    maxBars = 1500,
    includeAllTrades = false,
  } = input;

  const completed = candles1m
    .filter((c) => c.complete !== false)
    .slice(-maxBars)
    .sort((a, b) => a.time - b.time);

  let totalTrades = 0;
  let directWins = 0;
  let directLosses = 0;
  let mtgWins = 0;
  let mtgLosses = 0;
  let draws = 0;
  let netSimulatedPnl = 0;
  const allTrades: BacktestTradeSample[] = [];

  const payoutFactor = Math.max(50, symbolInfo.payout || 80) / 100;

  // Strictly causal rolling window of last 6 resolved observations (real OR shadow)
  const rollingWindow: Array<'D' | 'M' | 'L'> = [];
  const pendingResolved: Array<{ resolveAtIdx: number; code: 'D' | 'M' | 'L' }> = [];

  const buildCausalMemory = (): MarketMemory => {
    const mem = createEmptyMarketMemory(symbolInfo.symbol, symbolInfo.name);
    const dw = rollingWindow.filter((x) => x === 'D').length;
    const mw = rollingWindow.filter((x) => x === 'M').length;
    const l = rollingWindow.filter((x) => x === 'L').length;
    mem.verifiedCycles = rollingWindow.length;
    mem.observedCycles = rollingWindow.length;
    mem.directWins = dw;
    mem.directLosses = mw + l;
    mem.mtgWins = mw;
    mem.mtgLosses = l;
    return mem;
  };

  // Adaptive warmup: 120 bars for deep histories, >=40 bars for 120-bar preview windows
  const warmup = completed.length >= 240 ? 120 : Math.min(40, Math.floor(completed.length / 3));
  for (let i = warmup; i < completed.length - 2; i++) {
    // Flush only observations whose settlement candle has completed strictly on or before bar i
    while (pendingResolved.length > 0 && pendingResolved[0].resolveAtIdx <= i) {
      const item = pendingResolved.shift()!;
      rollingWindow.push(item.code);
      if (rollingWindow.length > 10) rollingWindow.shift();
    }

    const curr = completed[i];
    const next1 = completed[i + 1];
    const next2 = completed[i + 2];

    if (next1.time !== curr.time + 60) continue;

    // Strictly causal window ending at i (no future candles leaked)
    const windowStart = Math.max(0, i - 180);
    const slice = completed.slice(windowStart, i + 1);
    const causalMemory = buildCausalMemory();

    const analysis = analyzeOtcMarket({
      symbolInfo: {
        ...symbolInfo,
        live: true,
        payoutActive: true,
        payout: Math.max(minPayoutPct, symbolInfo.payout || 80),
      },
      candlesByTf: {
        m1: slice,
        m5: aggregateCandlesFrom1m(slice, 5),
        m15: aggregateCandlesFrom1m(slice, 15),
        m30: aggregateCandlesFrom1m(slice, 30),
        h1: aggregateCandlesFrom1m(slice, 60),
        h4: aggregateCandlesFrom1m(slice, 240),
      },
      delayedMinutes: 0,
      minConfidenceScore,
      minPayoutPct,
      marketMemory: causalMemory,
      nowMs: curr.time * 1000,
    });

    // If paused solely by AI Cold-Market Quarantine, shadow-track virtual outcome cleanly for causal recovery
    const isAiColdPaused =
      !analysis.validForSignal &&
      analysis.bias !== 'NEUTRAL' &&
      Boolean(analysis.rejectionReason && /AI Cold-Market Quarantine/i.test(analysis.rejectionReason));

    if (isAiColdPaused) {
      const sDir: TradeDirection = analysis.bias === 'UP' ? 'UP' : 'DOWN';
      if (next1.close !== next1.open) {
        const sWin1 = sDir === 'UP' ? next1.close > next1.open : next1.close < next1.open;
        if (sWin1) {
          pendingResolved.push({ resolveAtIdx: i + 1, code: 'D' });
        } else if (next2.time === next1.time + 60 && next2.close !== next2.open) {
          const sWin2 = sDir === 'UP' ? next2.close > next2.open : next2.close < next2.open;
          pendingResolved.push({ resolveAtIdx: i + 2, code: sWin2 ? 'M' : 'L' });
          i++;
        } else {
          pendingResolved.push({ resolveAtIdx: i + 1, code: 'L' });
        }
      }
      continue;
    }

    if (!analysis.validForSignal || analysis.bias === 'NEUTRAL') continue;

    const dir: TradeDirection = analysis.bias === 'UP' ? 'UP' : 'DOWN';
    const m5Aligned: 'ALIGNED' | 'RANGING' | 'COUNTER' =
      (dir === 'UP' && analysis.trends.m5 === 'BULLISH') ||
      (dir === 'DOWN' && analysis.trends.m5 === 'BEARISH')
        ? 'ALIGNED'
        : analysis.trends.m5 === 'RANGING'
        ? 'RANGING'
        : 'COUNTER';
    const tradeMeta = {
      setupType: analysis.setupType,
      marketRegime: analysis.marketRegime,
      candlePattern: analysis.indicators.candlePattern?.code ?? 'NONE',
      m5Aligned,
      efficiencyRatio12: analysis.indicators.efficiencyRatio12,
      continuationRate25: analysis.indicators.continuationRate25,
      dojiCount10: analysis.indicators.dojiCount10,
      colorFlips10: analysis.indicators.colorFlips10,
      rsi9: Number(analysis.indicators.rsi9.toFixed(1)),
      strategies: analysis.confirmingStrategies,
    };
    totalTrades++;

    if (next1.close === next1.open) {
      draws++;
      allTrades.push({
        entryTime: next1.time,
        symbol: symbolInfo.symbol,
        marketName: symbolInfo.name,
        direction: dir,
        confidence: analysis.confidenceScore,
        directOutcome: 'DRAW',
        mtgOutcome: 'NOT_NEEDED',
        finalOutcome: 'DRAW',
        ...tradeMeta,
      });
      continue;
    }

    const dWin = dir === 'UP' ? next1.close > next1.open : next1.close < next1.open;
    if (dWin) {
      directWins++;
      netSimulatedPnl += payoutFactor;
      pendingResolved.push({ resolveAtIdx: i + 1, code: 'D' });
      allTrades.push({
        entryTime: next1.time,
        symbol: symbolInfo.symbol,
        marketName: symbolInfo.name,
        direction: dir,
        confidence: analysis.confidenceScore,
        directOutcome: 'WIN',
        mtgOutcome: 'NOT_NEEDED',
        finalOutcome: 'DIRECT_WIN',
        ...tradeMeta,
      });
      continue;
    }

    // Direct lost -> evaluate 1-step MTG on next2 if contiguous
    directLosses++;
    if (next2.time === next1.time + 60) {
      if (next2.close === next2.open) {
        mtgLosses++;
        netSimulatedPnl -= 1;
        pendingResolved.push({ resolveAtIdx: i + 2, code: 'L' });
        allTrades.push({
          entryTime: next1.time,
          symbol: symbolInfo.symbol,
          marketName: symbolInfo.name,
          direction: dir,
          confidence: analysis.confidenceScore,
          directOutcome: 'LOSS',
          mtgOutcome: 'DRAW',
          finalOutcome: 'LOSS',
          ...tradeMeta,
        });
      } else {
        const mWin = dir === 'UP' ? next2.close > next2.open : next2.close < next2.open;
        if (mWin) {
          mtgWins++;
          netSimulatedPnl += -1 + 2.2 * payoutFactor;
          pendingResolved.push({ resolveAtIdx: i + 2, code: 'M' });
          allTrades.push({
            entryTime: next1.time,
            symbol: symbolInfo.symbol,
            marketName: symbolInfo.name,
            direction: dir,
            confidence: analysis.confidenceScore,
            directOutcome: 'LOSS',
            mtgOutcome: 'WIN',
            finalOutcome: 'MTG_WIN',
            ...tradeMeta,
          });
        } else {
          mtgLosses++;
          netSimulatedPnl -= 3.2;
          pendingResolved.push({ resolveAtIdx: i + 2, code: 'L' });
          allTrades.push({
            entryTime: next1.time,
            symbol: symbolInfo.symbol,
            marketName: symbolInfo.name,
            direction: dir,
            confidence: analysis.confidenceScore,
            directOutcome: 'LOSS',
            mtgOutcome: 'LOSS',
            finalOutcome: 'LOSS',
            ...tradeMeta,
          });
        }
      }
      // Advance past MTG candle so backtest never overlaps an active MTG trade
      i++;
    } else {
      mtgLosses++;
      netSimulatedPnl -= 1;
      pendingResolved.push({ resolveAtIdx: i + 1, code: 'L' });
    }
  }

  const totalWins = directWins + mtgWins;
  const totalLosses = mtgLosses;
  const decisive = totalWins + totalLosses;
  const directDecisive = directWins + directLosses;

  return {
    symbol: symbolInfo.symbol,
    marketName: symbolInfo.name,
    payout: symbolInfo.payout,
    barsTested: completed.length,
    totalTrades,
    directWins,
    directLosses,
    mtgWins,
    mtgLosses,
    draws,
    directWinRate: directDecisive > 0 ? Number(((directWins / directDecisive) * 100).toFixed(1)) : 0,
    cycleWinRate: decisive > 0 ? Number(((totalWins / decisive) * 100).toFixed(1)) : 0,
    netSimulatedPnl: Number(netSimulatedPnl.toFixed(2)),
    recentTrades: allTrades.slice(-15).reverse(),
    ...(includeAllTrades ? { allTrades } : {}),
  };
}
