import type { PyQuotexNormalizedCandle } from '../pyquotex';
import {
  analyzeOtcCandles,
  isOtcQuantSymbol,
  validateOtcCandleSeries,
  type SimpleBar,
} from './candleAnalyzer';
import { detectOtcMarketCondition } from './marketCondition';
import { analyzeMultiTimeframe } from './multiTimeframe';
import { runAllFiveOtcStrategies } from './strategies';
import { validateOtcStrategies } from './validator';
import type { OtcQuantAnalysisSnapshot, OtcTimeframeKey } from './types';

export * from './types';
export * from './candleAnalyzer';
export * from './multiTimeframe';
export * from './marketCondition';
export * from './strategies';
export * from './validator';
export * from './performanceAndBacktest';

/**
 * Full single-pair OTC Quantitative Analysis pipeline.
 * Strictly OTC-only: throws if invoked on a Real Market symbol.
 */
export function evaluateOtcQuantPair(input: {
  symbol: string;
  candles1m: ReadonlyArray<Pick<PyQuotexNormalizedCandle, 'time' | 'open' | 'high' | 'low' | 'close'>>;
  externalByTf?: Partial<Record<OtcTimeframeKey, SimpleBar[]>>;
  nowMs?: number;
  minScore?: number;
}): OtcQuantAnalysisSnapshot {
  const { symbol, candles1m, externalByTf } = input;
  const nowMs = input.nowMs ?? Date.now();
  const nowSec = Math.floor(nowMs / 1000);

  if (!isOtcQuantSymbol(symbol)) {
    throw new Error(`OTC Quant Engine strictly rejects non-OTC symbol: ${symbol}`);
  }

  const { cleanBars, quality } = validateOtcCandleSeries(candles1m, 60, nowSec);
  const analyzed = analyzeOtcCandles(cleanBars);
  const mtf = analyzeMultiTimeframe(cleanBars, externalByTf);
  const marketCondition = detectOtcMarketCondition(analyzed, quality, mtf);
  const strategies = runAllFiveOtcStrategies(cleanBars, analyzed, mtf, marketCondition);

  const lastBar = cleanBars.length > 0 ? cleanBars[cleanBars.length - 1] : null;
  const candleTimeSec = lastBar ? lastBar.time : Math.floor(nowSec / 60) * 60;
  const entryTimeSec = Math.floor(nowSec / 60) * 60 + 60;

  const signal = validateOtcStrategies({
    symbol,
    signalTimeMs: nowMs,
    candleTimeSec,
    entryTimeSec,
    dataQuality: quality,
    mtf,
    marketCondition,
    strategies,
    minScore: input.minScore ?? 65,
  });

  return {
    symbol,
    marketType: 'OTC',
    generatedAtMs: nowMs,
    dataQuality: quality,
    latestCandle: analyzed.length > 0 ? analyzed[analyzed.length - 1] : null,
    candleCount1m: cleanBars.length,
    mtf,
    marketCondition,
    strategies,
    signal,
  };
}
