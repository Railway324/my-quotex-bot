import test from 'node:test';
import assert from 'node:assert/strict';
import { runOtcBacktest } from './backtester.ts';
import {
  aggregateCandlesFrom1m,
  computeIndicatorSnapshot,
  detectCandlePatternAndPsychology,
} from './indicators.ts';
import {
  collectConfiguredOtcFeedKeys,
  getCombinedUnlockedSymbols,
  isPoolGloballyLimited,
  mergeUnlockedOpenMarkets,
  pickAccountForSymbol,
  pruneInactiveAccountQuotas,
  shouldLockUnopenedMarkets,
  type AccountQuotaMap,
} from './otcFeedPool.ts';
import {
  APPROVED_QX_CATALOGUE,
  DAILY_PREFERRED_UNLOCK_SYMBOLS,
  filterApprovedQxSymbols,
  isMarketLocked,
  parseOpenedChartsNotice,
  pickDefaultSixSymbols,
  prioritizeDailyUnlockCandidates,
  sortMarketsOpenFirst,
} from './qxCatalog.ts';
import {
  analyzeOtcMarket,
  rankMarketAnalyses,
  selectBestMinuteCandidate,
} from './strategies.ts';
import {
  canPublishSignalForCycle,
  computePerformanceSummary,
  computeTradeStakeBreakdown,
  formatDhakaTime,
  getCandleCountdown,
  getCycleClock,
  settleSignalWithCandles,
} from './timingAndSettlement.ts';
import {
  applyVerifiedSignalToKnowledge,
  createInitialStrategyStats,
} from './knowledgeEngine.ts';
import type { Candle, QxSymbolInfo, SignalRecord } from './types.ts';
import { fetchWithRetry } from '../server/fetchRetry.ts';

function buildBullishTrendCandles(count = 60, startPrice = 1.1, step = 0.00025): Candle[] {
  const baseTime = 1797312000;
  const out: Candle[] = [];
  let price = startPrice;
  for (let i = 0; i < count; i++) {
    const open = price;
    // Healthy 2-bar pullbacks every 5-bar cycle, otherwise clean bullish expansion
    const mod = i % 5;
    const delta = mod === 2 || mod === 3 ? -step * 0.65 : step;
    const close = Number((open + delta).toFixed(5));
    const high = Number((Math.max(open, close) + step * 0.2).toFixed(5));
    const low = Number((Math.min(open, close) - step * 0.3).toFixed(5));
    out.push({
      time: baseTime + i * 60,
      open,
      high,
      low,
      close,
      complete: true,
    });
    price = close;
  }
  return out;
}

function buildEmaPullbackWaveCandles(count = 120, startPrice = 1.1, step = 0.00025): Candle[] {
  const baseTime = 1797312000;
  const out: Candle[] = [];
  let price = startPrice;
  for (let i = 0; i < count; i++) {
    const open = price;
    const mod = i % 10;
    let delta = step;
    let lowerWick = step * 0.14;
    let upperWick = step * 0.1;
    if (mod === 6 || mod === 7 || mod === 8) {
      // Measured 3-bar pullback toward EMA 9/21 without overbuying RSI 9 (>= 62)
      delta = -step * 1.15;
      lowerWick = step * 0.2;
      upperWick = step * 0.1;
    } else if (mod === 9) {
      // EMA 9/21 pullback rejection candle with clean lower wick & solid bullish close
      delta = step * 0.85;
      lowerWick = step * 1.15;
      upperWick = step * 0.05;
    }
    const close = Number((open + delta).toFixed(5));
    const high = Number((Math.max(open, close) + upperWick).toFixed(5));
    const low = Number((Math.min(open, close) - lowerWick).toFixed(5));
    out.push({
      time: baseTime + i * 60,
      open,
      high,
      low,
      close,
      complete: true,
    });
    price = close;
  }
  return out;
}

test('QX Catalogue contains exact 62 instruments and rejects Pocket Option or Forex symbols', () => {
  assert.equal(APPROVED_QX_CATALOGUE.length, 62);
  const raw = [
    { symbol: 'EURGBP_otc', name: 'EUR/GBP (OTC)', broker: 'quotex', market: 'otc', live: true, payout: { value: 85, active: true } },
    { symbol: 'po.EURGBP_otc', name: 'EUR/GBP (OTC)', broker: 'pocketoption', market: 'otc', live: true, payout: { value: 92, active: true } },
    { symbol: 'EURUSD', name: 'EUR/USD', broker: 'quotex', market: 'forex', live: true, payout: { value: 60, active: true } },
    { symbol: 'USDBDT_otc', name: 'USD/BDT (OTC)', broker: 'quotex', market: 'otc', live: true, payout: { value: 88, active: true } },
    { symbol: 'UNKNOWN_otc', name: 'Unknown (OTC)', broker: 'quotex', market: 'otc', live: true, payout: { value: 90, active: true } },
  ];

  const filtered = filterApprovedQxSymbols(raw);
  assert.equal(filtered.length, 2);
  assert.deepEqual(
    filtered.map((s) => s.symbol),
    ['USDBDT_otc', 'EURGBP_otc'] // 88% payout comes before 85% payout
  );
  for (const s of filtered) {
    assert.ok(s.name.endsWith('(OTC)'));
  }

  const defaults = pickDefaultSixSymbols(filtered);
  assert.equal(defaults.length, 2);
});

test('Multi-market analysis evaluates 19 strategies independently and ranks candidates', () => {
  const confirmedBull = buildEmaPullbackWaveCandles(60);
  const unconfirmedBreak = buildBullishTrendCandles(61);
  const symA: QxSymbolInfo = {
    symbol: 'USDBDT_otc',
    name: 'USD/BDT (OTC)',
    category: 'Currency',
    live: true,
    payout: 88,
    payoutActive: true,
    payoutUpdatedAt: 1797312000,
    bars1m: 1000,
    firstTime: 1797000000,
    lastTime: 1797315600,
  };
  const symB: QxSymbolInfo = {
    ...symA,
    symbol: 'USDINR_otc',
    name: 'USD/INR (OTC)',
    payout: 50, // below min payout threshold 65
  };

  // Fresh 1-bar breakout above prior swing must wait for confirmation
  const unconfirmedCard = analyzeOtcMarket({
    symbolInfo: symA,
    candlesByTf: {
      m1: unconfirmedBreak,
      m5: unconfirmedBreak,
      m15: unconfirmedBreak,
      m30: unconfirmedBreak,
      h1: unconfirmedBreak,
      h4: unconfirmedBreak,
    },
    delayedMinutes: 0,
    minConfidenceScore: 70,
    minPayoutPct: 65,
  });
  assert.equal(unconfirmedCard.indicators.breakoutState, 'UNCONFIRMED_BREAKOUT');
  assert.equal(unconfirmedCard.validForSignal, false);
  assert.match(unconfirmedCard.rejectionReason ?? '', /Unconfirmed breakout/);

  // Confirmed post-pullback resumption inside trend scores valid
  const steadyUp = buildBullishTrendCandles(60);
  const cardA = analyzeOtcMarket({
    symbolInfo: symA,
    candlesByTf: {
      m1: confirmedBull,
      m5: steadyUp,
      m15: steadyUp,
      m30: steadyUp,
      h1: steadyUp,
      h4: steadyUp,
    },
    delayedMinutes: 0,
    minConfidenceScore: 70,
    minPayoutPct: 65,
  });

  const cardB = analyzeOtcMarket({
    symbolInfo: symB,
    candlesByTf: {
      m1: confirmedBull,
      m5: steadyUp,
      m15: steadyUp,
      m30: steadyUp,
      h1: steadyUp,
      h4: steadyUp,
    },
    delayedMinutes: 0,
    minConfidenceScore: 70,
    minPayoutPct: 65,
  });

  assert.equal(cardA.strategies.length, 20);
  assert.equal(cardA.bias, 'UP');
  assert.equal(cardA.validForSignal, true);
  assert.ok((cardA.marketQualityScore ?? 0) >= 60);
  assert.equal(cardB.validForSignal, false);
  assert.match(cardB.rejectionReason ?? '', /below 65%/);

  const ranked = rankMarketAnalyses([cardB, cardA]);
  assert.equal(ranked[0].symbol, 'USDBDT_otc');
  assert.equal(ranked[0].ranking, 1);
  assert.equal(ranked[1].ranking, 2);
});

test('Timing window strictly publishes 7-8s before target candle and blocks late or duplicate signals', () => {
  // 2026-12-14T11:43:52.200Z -> 7.8s before 11:44:00Z
  const t52 = Date.UTC(2026, 11, 14, 11, 43, 52, 200);
  const clock52 = getCycleClock(t52);
  assert.equal(clock52.isPublishWindow, true);
  assert.equal(clock52.targetCandleTimeSec, Math.floor(Date.UTC(2026, 11, 14, 11, 44, 0) / 1000));

  // Dhaka UTC+6 formatting check: 11:43:52 UTC -> 17:43:52 UTC+6
  assert.equal(formatDhakaTime(t52), '17:43:52');

  const seen = new Set<string>();
  const ok = canPublishSignalForCycle(t52, clock52.targetCandleTimeSec, seen);
  assert.equal(ok.allowed, true);

  // Duplicate target candle blocked
  seen.add(String(clock52.targetCandleTimeSec));
  const dup = canPublishSignalForCycle(t52 + 800, clock52.targetCandleTimeSec, seen);
  assert.equal(dup.allowed, false);

  // Late (after target candle open at :00) blocked
  const late = canPublishSignalForCycle(
    clock52.targetCandleTimeSec * 1000 + 500,
    clock52.targetCandleTimeSec,
    new Set()
  );
  assert.equal(late.allowed, false);
});

test('Direct and 1-step MTG settlement counts accurately without double-counting', () => {
  const entryTime = 1797314400;
  const baseSignal: SignalRecord = {
    id: 'sig-1',
    cycleKey: String(entryTime),
    symbol: 'USDBDT_otc',
    marketName: 'USD/BDT (OTC)',
    direction: 'UP',
    action: 'BUY',
    timeframe: '1 MINUTE',
    publishedAt: (entryTime - 8) * 1000,
    entryTime,
    expiryTime: entryTime + 60,
    entryPrice: 120.0,
    exitPrice: null,
    confidence: 88,
    payout: 80,
    strategies: ['EMA Trend Continuation', 'Multi-Timeframe Confirmation'],
    candleStructure: 'Strong bullish body',
    trendContext: '1m BULLISH / 5m BULLISH',
    indicatorSummary: {
      ema6: 120.1,
      ema18: 119.9,
      rsi9: 58,
      macdHistogram: 0.02,
      atr14: 0.1,
      bbPosition: 'Upper Half',
    },
    directOutcome: 'PENDING',
    mtgEnabled: true,
    mtgEntryTime: null,
    mtgExpiryTime: null,
    mtgEntryPrice: null,
    mtgExitPrice: null,
    mtgOutcome: 'PENDING',
    finalOutcome: 'PENDING',
    simulatedPnlUnits: 0,
    aiRationale: 'Strong trend alignment',
    failureDiagnosis: null,
    winningPatternNote: null,
    verifiedAt: null,
    isDelayedReference: false,
  };

  // Scenario 1: Direct Loss on entry candle, then MTG Win on next candle
  const candles: Candle[] = [
    { time: entryTime, open: 120.0, high: 120.05, low: 119.8, close: 119.85, complete: true },
    { time: entryTime + 60, open: 119.85, high: 120.2, low: 119.82, close: 120.15, complete: true },
  ];

  const afterDirect = settleSignalWithCandles(baseSignal, [candles[0]], (entryTime + 65) * 1000);
  assert.equal(afterDirect.directOutcome, 'LOSS');
  assert.equal(afterDirect.mtgOutcome, 'PENDING');
  assert.equal(afterDirect.finalOutcome, 'PENDING');

  const afterMtg = settleSignalWithCandles(afterDirect, candles, (entryTime + 125) * 1000);
  assert.equal(afterMtg.directOutcome, 'LOSS');
  assert.equal(afterMtg.mtgOutcome, 'WIN');
  assert.equal(afterMtg.finalOutcome, 'MTG_WIN');
  // -1 + 2.2 * 0.80 = +0.76
  assert.equal(afterMtg.simulatedPnlUnits, 0.76);

  const summary = computePerformanceSummary([afterMtg]);
  assert.equal(summary.totalCycles, 1);
  assert.equal(summary.directLosses, 1);
  assert.equal(summary.mtgWins, 1);
  assert.equal(summary.totalWins, 1);
  assert.equal(summary.totalLosses, 0); // NEVER double-counted as loss + win
  assert.equal(summary.overallCycleWinRate, 100);

  // Scenario 2: OTCFeed sets complete=false on a finished 1m bar (e.g. missing second) -> must still settle Win/Loss once closed!
  const incompleteWinCandles: Candle[] = [
    { time: entryTime, open: 120.0, high: 120.4, low: 119.95, close: 120.25, complete: false },
    { time: entryTime + 60, open: 120.25, high: 120.3, low: 120.2, close: 120.28, complete: false },
  ];
  // Still forming 20s into candle without newer bar -> PENDING
  const whileForming = settleSignalWithCandles(
    baseSignal,
    [incompleteWinCandles[0]],
    (entryTime + 20) * 1000
  );
  assert.equal(whileForming.finalOutcome, 'PENDING');

  // After minute closes (+65s) or newer bar exists -> DIRECT_WIN counted cleanly!
  const settledWin = settleSignalWithCandles(
    baseSignal,
    incompleteWinCandles,
    (entryTime + 66) * 1000
  );
  assert.equal(settledWin.directOutcome, 'WIN');
  assert.equal(settledWin.finalOutcome, 'DIRECT_WIN');
  const winPerf = computePerformanceSummary([settledWin]);
  assert.equal(winPerf.totalWins, 1);
  assert.equal(winPerf.totalLosses, 0);
});

test('Self-learning AI knowledge waits for 30 verified observations before adjusting strategy weights', () => {
  let stats = createInitialStrategyStats();
  let memories = {};
  let notes = {
    latestProfitDiscovery: '',
    latestLossDiagnosis: '',
    latestAdaptiveAdjustment: 'Awaiting 30 verified observations',
  };

  const makeVerifiedSig = (idx: number, win: boolean): SignalRecord => ({
    id: `sig-${idx}`,
    cycleKey: String(1797314400 + idx * 60),
    symbol: 'USDBDT_otc',
    marketName: 'USD/BDT (OTC)',
    direction: 'UP',
    action: 'BUY',
    timeframe: '1 MINUTE',
    publishedAt: 1797314392000,
    entryTime: 1797314400 + idx * 60,
    expiryTime: 1797314460 + idx * 60,
    entryPrice: 120,
    exitPrice: win ? 120.5 : 119.5,
    confidence: 84,
    payout: 80,
    strategies: ['EMA Trend Continuation'],
    candleStructure: 'Body 65%',
    trendContext: 'BULLISH',
    indicatorSummary: {
      ema6: 120.1,
      ema18: 119.9,
      rsi9: 56,
      macdHistogram: 0.01,
      atr14: 0.1,
      bbPosition: 'Middle',
    },
    directOutcome: win ? 'WIN' : 'LOSS',
    mtgEnabled: false,
    mtgEntryTime: null,
    mtgExpiryTime: null,
    mtgEntryPrice: null,
    mtgExitPrice: null,
    mtgOutcome: 'SKIPPED',
    finalOutcome: win ? 'DIRECT_WIN' : 'LOSS',
    simulatedPnlUnits: win ? 0.8 : -1,
    aiRationale: 'Test',
    failureDiagnosis: null,
    winningPatternNote: null,
    verifiedAt: Date.now(),
    isDelayedReference: false,
  });

  // 29 verified observations -> weight must remain 1.0
  for (let i = 0; i < 29; i++) {
    const res = applyVerifiedSignalToKnowledge(makeVerifiedSig(i, true), memories, stats, i, notes);
    memories = res.marketMemories;
    stats = res.strategyStats;
    notes = {
      latestProfitDiscovery: res.latestProfitDiscovery,
      latestLossDiagnosis: res.latestLossDiagnosis,
      latestAdaptiveAdjustment: res.latestAdaptiveAdjustment,
    };
  }
  assert.equal(stats.ema_trend_continuation.weight, 1.0);

  // 30th verified observation unlocks smoothed adaptive weight adjustment
  const res30 = applyVerifiedSignalToKnowledge(makeVerifiedSig(29, true), memories, stats, 29, notes);
  assert.ok(res30.strategyStats.ema_trend_continuation.weight > 1.0);
});

test('aggregateCandlesFrom1m accurately aggregates 1m bars into 5m OHLC buckets', () => {
  const base = 1797314400; // aligned to 300s
  const bars: Candle[] = [
    { time: base, open: 10, high: 12, low: 9, close: 11, complete: true },
    { time: base + 60, open: 11, high: 15, low: 10, close: 13, complete: true },
    { time: base + 120, open: 13, high: 14, low: 8, close: 12, complete: true },
  ];
  const agg = aggregateCandlesFrom1m(bars, 5);
  assert.equal(agg.length, 1);
  assert.equal(agg[0].time, base);
  assert.equal(agg[0].open, 10);
  assert.equal(agg[0].high, 15);
  assert.equal(agg[0].low, 8);
  assert.equal(agg[0].close, 12);
});

test('analyzeOtcMarket honestly flags subscriptionBlocked markets without fabricating OHLC signals', () => {
  const sym: QxSymbolInfo = {
    symbol: 'AUDNZD_otc',
    name: 'AUD/NZD (OTC)',
    category: 'Currency',
    live: true,
    payout: 90,
    payoutActive: true,
    payoutUpdatedAt: 1797314400,
    bars1m: 1000,
    firstTime: 1797000000,
    lastTime: 1797314400,
  };
  const card = analyzeOtcMarket({
    symbolInfo: sym,
    candlesByTf: { m1: [], m5: [], m15: [], m30: [], h1: [], h4: [] },
    delayedMinutes: 0,
    minConfidenceScore: 75,
    minPayoutPct: 65,
    subscriptionBlocked: true,
    subscriptionError: 'Free plan: 5 charts a day.',
    overviewPrice: 1.28881,
    overviewChange1h: 0.14,
  });

  assert.equal(card.dataQuality, 'SUBSCRIPTION_LIMITED');
  assert.equal(card.validForSignal, false);
  assert.equal(card.price, 1.28881);
  assert.equal(card.overviewChange1h, 0.14);
  assert.match(card.rejectionReason ?? '', /Free plan: 5 charts a day/);
});

test('Walk-forward backtester evaluates causal historical 1m bars and 1-step MTG cleanly', () => {
  const candles = buildEmaPullbackWaveCandles(240, 1.1, 0.00025);
  const sym: QxSymbolInfo = {
    symbol: 'USDBDT_otc',
    name: 'USD/BDT (OTC)',
    category: 'Currency',
    live: true,
    payout: 85,
    payoutActive: true,
    payoutUpdatedAt: 1797314400,
    bars1m: candles.length,
    firstTime: candles[0].time,
    lastTime: candles[candles.length - 1].time,
  };

  const report = runOtcBacktest({
    symbolInfo: sym,
    candles1m: candles,
    minConfidenceScore: 75,
    minPayoutPct: 65,
    maxBars: 240,
  });

  assert.equal(report.barsTested, 240);
  assert.ok(report.totalTrades > 0);
  assert.equal(report.directWins + report.mtgWins + report.mtgLosses + report.draws, report.totalTrades);
  assert.ok(report.cycleWinRate >= report.directWinRate);
});

test('parseOpenedChartsNotice extracts unlocked Quotex symbols and pickDefaultSixSymbols prioritizes them', () => {
  const msg =
    'Free plan: 5 charts a day. Today you opened: 100/GBP (OTC), EUR/JPY, BRL/USD (OTC), EUR/GBP (OTC), GBP/NZD (OTC), USD/BDT (OTC). Upgrade to Pro to open every chart.';
  const unlocked = parseOpenedChartsNotice(msg);
  assert.deepEqual(unlocked, ['BRLUSD_otc', 'EURGBP_otc', 'GBPNZD_otc', 'USDBDT_otc']);

  const mk = (symbol: string, name: string, payout: number): QxSymbolInfo => ({
    symbol,
    name,
    category: 'Currency',
    live: true,
    payout,
    payoutActive: true,
    payoutUpdatedAt: 1797314400,
    bars1m: 1000,
    firstTime: 1797000000,
    lastTime: 1797314400,
  });

  const picked = pickDefaultSixSymbols(
    [
      mk('AUDNZD_otc', 'AUD/NZD (OTC)', 93),
      mk('USDINR_otc', 'USD/INR (OTC)', 93),
      mk('BRLUSD_otc', 'BRL/USD (OTC)', 93),
      mk('USDBDT_otc', 'USD/BDT (OTC)', 90),
      mk('EURGBP_otc', 'EUR/GBP (OTC)', 88),
    ],
    unlocked
  );

  assert.equal(picked[0], 'BRLUSD_otc');
  assert.ok(picked.includes('USDBDT_otc'));
  assert.ok(picked.includes('EURGBP_otc'));
});

test('sortMarketsOpenFirst puts open unlocked markets at top and blocks closed, low-payout, or quota-locked markets', () => {
  const mk = (symbol: string, name: string, payout: number, live: boolean): QxSymbolInfo => ({
    symbol,
    name,
    category: 'Currency',
    live,
    payout,
    payoutActive: live,
    payoutUpdatedAt: 1797314400,
    bars1m: 1000,
    firstTime: 1797000000,
    lastTime: 1797314400,
  });

  const markets = [
    mk('EURUSD_otc', 'EUR/USD (OTC)', 94, false), // closed
    mk('AUDNZD_otc', 'AUD/NZD (OTC)', 93, true), // open, not in unlocked list
    mk('GBPNZD_otc', 'GBP/NZD (OTC)', 52, true), // unlocked but payout < 65%
    mk('BRLUSD_otc', 'BRL/USD (OTC)', 88, true), // open & unlocked & >= 65%
    mk('USDBDT_otc', 'USD/BDT (OTC)', 92, true), // open & unlocked & >= 65%
  ];

  // With Free Plan limit reached, only live unlocked >= 65% markets come first; locked/closed/low-payout below
  const sortedLimited = sortMarketsOpenFirst(
    markets,
    true,
    ['BRLUSD_otc', 'USDBDT_otc', 'GBPNZD_otc'],
    65
  );
  assert.deepEqual(
    sortedLimited.map((m) => m.symbol),
    ['USDBDT_otc', 'BRLUSD_otc', 'AUDNZD_otc', 'GBPNZD_otc', 'EURUSD_otc']
  );

  const unlockedSet = new Set(['BRLUSD_otc', 'USDBDT_otc', 'GBPNZD_otc']);
  assert.equal(isMarketLocked(markets[0], true, unlockedSet, 65), true); // closed
  assert.equal(isMarketLocked(markets[1], true, unlockedSet, 65), true); // quota-locked
  assert.equal(isMarketLocked(markets[2], true, unlockedSet, 65), true); // low payout 52% < 65%
  assert.equal(isMarketLocked(markets[3], true, unlockedSet, 65), false); // open & tradable
  assert.equal(isMarketLocked(markets[4], true, unlockedSet, 65), false); // open & tradable
});

test('fetchWithRetry retries transient TimeoutError and 503 responses without retrying 429', async () => {
  let timeoutCalls = 0;
  const okRes = await fetchWithRetry(
    'https://example.test/symbols',
    {},
    {
      timeoutMs: 2000,
      retries: 2,
      retryDelayMs: 5,
      fetchImpl: (async () => {
        timeoutCalls += 1;
        if (timeoutCalls < 3) {
          throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }) as typeof fetch,
    }
  );
  assert.equal(timeoutCalls, 3);
  assert.equal(okRes.status, 200);

  let rateLimitCalls = 0;
  const rlRes = await fetchWithRetry(
    'https://example.test/candles',
    {},
    {
      timeoutMs: 2000,
      retries: 2,
      retryDelayMs: 5,
      fetchImpl: (async () => {
        rateLimitCalls += 1;
        return new Response(JSON.stringify({ ok: false }), { status: 429 });
      }) as typeof fetch,
    }
  );
  assert.equal(rateLimitCalls, 1);
  assert.equal(rlRes.status, 429);
});

test('Anti-fakeout engine blocks unconfirmed breakdowns/wick traps and confirms fakeout reversals', () => {
  const baseTime = 1797312000;
  // Flat consolidation range [1.1000..1.1010] for 28 bars
  const rangeBars: Candle[] = [];
  for (let i = 0; i < 28; i++) {
    const up = i % 2 === 0;
    rangeBars.push({
      time: baseTime + i * 60,
      open: up ? 1.1002 : 1.1008,
      high: 1.101,
      low: 1.1,
      close: up ? 1.1008 : 1.1002,
      complete: true,
    });
  }

  const sym: QxSymbolInfo = {
    symbol: 'EURGBP_otc',
    name: 'EUR/GBP (OTC)',
    category: 'Currency',
    live: true,
    payout: 88,
    payoutActive: true,
    payoutUpdatedAt: baseTime,
    bars1m: 1000,
    firstTime: baseTime,
    lastTime: baseTime + 3000,
  };

  // 1) Unconfirmed fresh breakdown candle (pierces 1.1000 range floor without follow-through hold)
  const freshBreakdown: Candle[] = [
    ...rangeBars,
    { time: baseTime + 28 * 60, open: 1.1002, high: 1.1003, low: 1.0994, close: 1.0995, complete: true },
  ];
  const cardBreakdownWait = analyzeOtcMarket({
    symbolInfo: sym,
    candlesByTf: { m1: freshBreakdown, m5: freshBreakdown, m15: freshBreakdown, m30: freshBreakdown, h1: freshBreakdown, h4: freshBreakdown },
    delayedMinutes: 0,
    minConfidenceScore: 70,
    minPayoutPct: 65,
  });
  assert.equal(cardBreakdownWait.indicators.breakoutState, 'UNCONFIRMED_BREAKDOWN');
  assert.equal(cardBreakdownWait.validForSignal, false);

  // 2) Fake breakdown trap followed by strong bullish reclaim close back inside/above 1.1000
  const fakeBreakdownReclaim: Candle[] = [
    ...rangeBars,
    { time: baseTime + 28 * 60, open: 1.1002, high: 1.1003, low: 1.0994, close: 1.0998, complete: true },
    { time: baseTime + 29 * 60, open: 1.0998, high: 1.1007, low: 1.0997, close: 1.1006, complete: true },
  ];
  const cardFakeRev = analyzeOtcMarket({
    symbolInfo: sym,
    candlesByTf: { m1: fakeBreakdownReclaim, m5: fakeBreakdownReclaim, m15: fakeBreakdownReclaim, m30: fakeBreakdownReclaim, h1: fakeBreakdownReclaim, h4: fakeBreakdownReclaim },
    delayedMinutes: 0,
    minConfidenceScore: 70,
    minPayoutPct: 65,
  });
  assert.equal(cardFakeRev.indicators.breakoutState, 'CONFIRMED_FAKE_BREAKDOWN_REV');
  const falseBrkStrat = cardFakeRev.strategies.find((s) => s.id === 'false_breakout_reversal');
  assert.equal(falseBrkStrat?.direction, 'UP');
});

test('Repeated level within 5-6m blocks instant reversal and allows confirmed break-retest hold', () => {
  const baseTime = 1797312000;
  // Base steady non-choppy 2-bar blocks around 1.1000..1.1008
  const bars: Candle[] = [];
  for (let i = 0; i < 20; i++) {
    const up = Math.floor(i / 2) % 2 === 0;
    const stepBase = i % 2 === 0;
    const open = up ? (stepBase ? 1.1001 : 1.1004) : (stepBase ? 1.1008 : 1.1005);
    const close = up ? (stepBase ? 1.1004 : 1.1008) : (stepBase ? 1.1005 : 1.1001);
    bars.push({
      time: baseTime + i * 60,
      open,
      high: 1.1009,
      low: 1.1,
      close,
      complete: true,
    });
  }

  // 4 minutes before current bar: price tests 1.1020 resistance and reverses sharply down to 1.1004
  const resistanceTestSequence: Candle[] = [
    ...bars,
    { time: baseTime + 20 * 60, open: 1.1005, high: 1.1014, low: 1.1004, close: 1.1013, complete: true },
    { time: baseTime + 21 * 60, open: 1.1013, high: 1.102, low: 1.1009, close: 1.101, complete: true }, // swing high = 1.1020
    { time: baseTime + 22 * 60, open: 1.101, high: 1.1011, low: 1.1003, close: 1.1004, complete: true },
    { time: baseTime + 23 * 60, open: 1.1004, high: 1.101, low: 1.1003, close: 1.1009, complete: true },
    { time: baseTime + 24 * 60, open: 1.1009, high: 1.1016, low: 1.1008, close: 1.1015, complete: true },
    // Returns to same 1.1020 level within 5m and prints a bearish candle -> must WAIT, not short blindly
    { time: baseTime + 25 * 60, open: 1.1015, high: 1.102, low: 1.1013, close: 1.1014, complete: true },
  ];

  const sym: QxSymbolInfo = {
    symbol: 'BRLUSD_otc',
    name: 'BRL/USD (OTC)',
    category: 'Currency',
    live: true,
    payout: 87,
    payoutActive: true,
    payoutUpdatedAt: baseTime,
    bars1m: 1000,
    firstTime: baseTime,
    lastTime: baseTime + 3000,
  };

  const retestWaitCard = analyzeOtcMarket({
    symbolInfo: sym,
    candlesByTf: {
      m1: resistanceTestSequence,
      m5: resistanceTestSequence,
      m15: resistanceTestSequence,
      m30: resistanceTestSequence,
      h1: resistanceTestSequence,
      h4: resistanceTestSequence,
    },
    delayedMinutes: 0,
    minConfidenceScore: 70,
    minPayoutPct: 65,
  });

  assert.equal(retestWaitCard.indicators.repeatedLevelState, 'RETESTED_RESISTANCE_WAIT');
  assert.ok(retestWaitCard.indicators.levelTestsLast6m >= 2);
  assert.equal(retestWaitCard.validForSignal, false);
  assert.match(retestWaitCard.rejectionReason ?? '', /already reversed <6m ago/i);

  // Clean break above 1.1020 followed by retest & bullish hold -> LEVEL_BREAK_CONFIRMED_UP
  const breakRetestSequence: Candle[] = [
    ...resistanceTestSequence.slice(0, 25),
    { time: baseTime + 25 * 60, open: 1.1015, high: 1.1026, low: 1.1014, close: 1.1025, complete: true },
    { time: baseTime + 26 * 60, open: 1.1022, high: 1.1029, low: 1.102, close: 1.1028, complete: true },
  ];

  const breakConfirmedCard = analyzeOtcMarket({
    symbolInfo: sym,
    candlesByTf: {
      m1: breakRetestSequence,
      m5: breakRetestSequence,
      m15: breakRetestSequence,
      m30: breakRetestSequence,
      h1: breakRetestSequence,
      h4: breakRetestSequence,
    },
    delayedMinutes: 0,
    minConfidenceScore: 70,
    minPayoutPct: 65,
  });

  assert.equal(breakConfirmedCard.indicators.repeatedLevelState, 'LEVEL_BREAK_CONFIRMED_UP');
});

test('Fast pre-entry publish window (:48-:57) and chart candle countdown timer work accurately', () => {
  const t47 = Date.UTC(2026, 11, 14, 11, 43, 47, 500);
  const t48 = Date.UTC(2026, 11, 14, 11, 43, 48, 100);
  const t57 = Date.UTC(2026, 11, 14, 11, 43, 57, 400);
  const t58 = Date.UTC(2026, 11, 14, 11, 43, 58, 100);

  const c47 = getCycleClock(t47);
  const c48 = getCycleClock(t48);
  const c57 = getCycleClock(t57);
  const c58 = getCycleClock(t58);

  assert.equal(c47.isPublishWindow, false);
  assert.equal(c48.isPublishWindow, true);
  assert.equal(c57.isPublishWindow, true);
  assert.equal(c58.isPublishWindow, false);
  assert.equal(c58.isPastPublishWindow, true);

  assert.equal(canPublishSignalForCycle(t47, c47.targetCandleTimeSec, new Set()).allowed, false);
  assert.equal(canPublishSignalForCycle(t48, c48.targetCandleTimeSec, new Set()).allowed, true);

  const cd48 = getCandleCountdown(Date.UTC(2026, 11, 14, 11, 43, 48, 0), 60);
  assert.equal(cd48.formatted, '00:12');
  assert.equal(cd48.inConfirmWindow, true);

  const cd15 = getCandleCountdown(Date.UTC(2026, 11, 14, 11, 43, 15, 0), 60);
  assert.equal(cd15.formatted, '00:45');
  assert.equal(cd15.inConfirmWindow, false);
});

test('computeTradeStakeBreakdown computes exact $1.00 stake profit, payout return, and losses', () => {
  const win88 = computeTradeStakeBreakdown(88, 'DIRECT_WIN', true, 'NOT_NEEDED', 1);
  assert.equal(win88.baseStakeUsd, 1);
  assert.equal(win88.directProfitUsd, 0.88);
  assert.equal(win88.directReturnUsd, 1.88);
  assert.equal(win88.actualNetPnlUsd, 0.88);
  assert.equal(win88.actualReturnUsd, 1.88);

  const mtgWin80 = computeTradeStakeBreakdown(80, 'MTG_WIN', true, 'WIN', 1);
  assert.equal(mtgWin80.mtgNetProfitUsd, 0.76);
  assert.equal(mtgWin80.mtgReturnUsd, 3.96);
  assert.equal(mtgWin80.actualNetPnlUsd, 0.76);
  assert.equal(mtgWin80.actualReturnUsd, 3.96);

  const directLoss = computeTradeStakeBreakdown(88, 'LOSS', false, 'SKIPPED', 1);
  assert.equal(directLoss.actualNetPnlUsd, -1);
  assert.equal(directLoss.actualReturnUsd, 0);

  const mtgLoss = computeTradeStakeBreakdown(88, 'LOSS', true, 'LOSS', 1);
  assert.equal(mtgLoss.actualNetPnlUsd, -3.2);
  assert.equal(mtgLoss.actualReturnUsd, 0);

  const draw = computeTradeStakeBreakdown(88, 'DRAW', true, 'NOT_NEEDED', 1);
  assert.equal(draw.actualNetPnlUsd, 0);
  assert.equal(draw.actualReturnUsd, 1);
});

test('FVG Liquidity Magnet detects unmitigated overhead FVG and scores fvg_liquidity_magnet UP', () => {
  const baseTime = 1797312000;
  // Build steady overlapping base bars without leaving prior lower FVGs
  const baseBars: Candle[] = [];
  let p = 1.1;
  for (let i = 0; i < 36; i++) {
    const up = i % 3 !== 2;
    const close = Number((up ? p + 0.0001 : p - 0.00008).toFixed(5));
    baseBars.push({
      time: baseTime + i * 60,
      open: p,
      high: Number((Math.max(p, close) + 0.00015).toFixed(5)),
      low: Number((Math.min(p, close) - 0.00015).toFixed(5)),
      close,
      complete: true,
    });
    p = close;
  }
  const lastPrice = baseBars[baseBars.length - 1].close;
  // Create a clean bearish displacement candle leaving an unfilled overhead FVG gap,
  // then print a controlled bullish bounce candle starting to draw up toward the FVG.
  const tStart = baseBars[baseBars.length - 1].time + 60;
  const fvgSeq: Candle[] = [
    ...baseBars,
    { time: tStart, open: lastPrice, high: lastPrice + 0.0001, low: lastPrice - 0.00025, close: lastPrice - 0.00015, complete: true }, // candle A: a.low = lastPrice - 0.00025
    { time: tStart + 60, open: lastPrice - 0.00015, high: lastPrice - 0.0001, low: lastPrice - 0.00075, close: lastPrice - 0.0007, complete: true }, // candle B: displacement down
    { time: tStart + 120, open: lastPrice - 0.0007, high: lastPrice - 0.00055, low: lastPrice - 0.00085, close: lastPrice - 0.00078, complete: true }, // candle C: c.high < a.low -> FVG
    { time: tStart + 180, open: lastPrice - 0.00078, high: lastPrice - 0.00058, low: lastPrice - 0.00082, close: lastPrice - 0.0006, complete: true }, // current bullish close below FVG
  ];

  const sym: QxSymbolInfo = {
    symbol: 'EURGBP_otc',
    name: 'EUR/GBP (OTC)',
    category: 'Currency',
    live: true,
    payout: 90,
    payoutActive: true,
    payoutUpdatedAt: tStart,
    bars1m: 1000,
    firstTime: baseTime,
    lastTime: tStart + 180,
  };

  const trendBars = buildEmaPullbackWaveCandles(40, 1.1, 0.0002);
  const card = analyzeOtcMarket({
    symbolInfo: sym,
    candlesByTf: {
      m1: fvgSeq,
      m5: trendBars,
      m15: trendBars,
      m30: trendBars,
      h1: trendBars,
      h4: trendBars,
    },
    delayedMinutes: 0,
    minConfidenceScore: 70,
    minPayoutPct: 65,
  });

  assert.equal(card.indicators.fvgState, 'BULLISH_FVG_MAGNET');
  assert.ok(card.indicators.fvgZone !== null);
  const fvgStrat = card.strategies.find((s) => s.id === 'fvg_liquidity_magnet');
  assert.equal(fvgStrat?.direction, 'UP');
  assert.ok((fvgStrat?.confidence ?? 0) >= 80);
});

test('OTC Chop Trap Gate classifies alternating doji ping-pong as CHOPPY_TRAP and blocks entries', () => {
  const baseTime = 1797312000;
  const steady = buildEmaPullbackWaveCandles(30, 1.1, 0.0002);
  const last = steady[steady.length - 1];
  const chopBars: Candle[] = [...steady];
  // Append 10 alternating color/doji ping-pong bars
  let p = last.close;
  for (let i = 0; i < 10; i++) {
    const up = i % 2 === 0;
    const body = i < 4 ? 0.00001 : 0.00008; // several micro dojis + constant alternation
    const close = Number((up ? p + body : p - body).toFixed(5));
    chopBars.push({
      time: last.time + (i + 1) * 60,
      open: p,
      high: Number((Math.max(p, close) + 0.00012).toFixed(5)),
      low: Number((Math.min(p, close) - 0.00012).toFixed(5)),
      close,
      complete: true,
    });
    p = close;
  }

  const sym: QxSymbolInfo = {
    symbol: 'USDBDT_otc',
    name: 'USD/BDT (OTC)',
    category: 'Currency',
    live: true,
    payout: 92,
    payoutActive: true,
    payoutUpdatedAt: baseTime,
    bars1m: 1000,
    firstTime: baseTime,
    lastTime: baseTime + 3000,
  };

  const card = analyzeOtcMarket({
    symbolInfo: sym,
    candlesByTf: {
      m1: chopBars,
      m5: steady,
      m15: steady,
      m30: steady,
      h1: steady,
      h4: steady,
    },
    delayedMinutes: 0,
    minConfidenceScore: 70,
    minPayoutPct: 65,
  });

  assert.equal(card.marketRegime, 'CHOPPY_TRAP');
  assert.equal(card.validForSignal, false);
  assert.match(card.rejectionReason ?? '', /chop|ping-pong|consensus/i);
});

test('collectConfiguredOtcFeedKeys collects primary plus 3 additional accounts safely without duplicates', () => {
  const keys = collectConfiguredOtcFeedKeys({
    OTCFEED_API_KEY: 'key-alpha-111',
    OTCFEED_API_KEY_2: '  "key-beta-222" ',
    OTCFEED_API_KEY_3: 'key-gamma-333',
    OTCFEED_API_KEY_4: 'key-delta-444',
    OTCFEED_API_KEY_5: 'MY_PLACEHOLDER_KEY',
    OTCFEED_API_KEYS: 'key-beta-222, key-epsilon-555',
  });

  assert.equal(keys.length, 5);
  assert.deepEqual(
    keys.map((k) => k.envName),
    ['OTCFEED_API_KEY', 'OTCFEED_API_KEY_2', 'OTCFEED_API_KEY_3', 'OTCFEED_API_KEY_4', 'OTCFEED_API_KEYS[2]']
  );
  for (const k of keys) {
    assert.ok(k.keyId.startsWith('k_'));
    assert.ok(!k.keyId.includes('key-'));
  }
});

test('Multi-account OTCFeed pool routes unlocked symbols to owning key, pools up to 20 slots, and auto-selects open unlocked markets', () => {
  const keys = collectConfiguredOtcFeedKeys({
    OTCFEED_API_KEY: 'acct-1-token',
    OTCFEED_API_KEY_2: 'acct-2-token',
    OTCFEED_API_KEY_3: 'acct-3-token',
    OTCFEED_API_KEY_4: 'acct-4-token',
  });
  const quotas: AccountQuotaMap = {
    [keys[0].keyId]: {
      freePlanLimitReached: true,
      unlockedSymbols: ['USDBDT_otc', 'BRLUSD_otc', 'USDCOP_otc', 'NZDJPY_otc', 'USDINR_otc'],
      probedToday: true,
    },
    [keys[1].keyId]: {
      freePlanLimitReached: true,
      unlockedSymbols: ['USDARS_otc', 'USDIDR_otc', 'EURGBP_otc', 'AUDNZD_otc', 'NZDUSD_otc'],
      probedToday: true,
    },
    [keys[2].keyId]: {
      freePlanLimitReached: false,
      unlockedSymbols: ['BTCUSD_otc'],
      probedToday: true,
    },
    [keys[3].keyId]: {
      freePlanLimitReached: false,
      unlockedSymbols: [],
      probedToday: false,
    },
  };

  const combined = getCombinedUnlockedSymbols(quotas, keys.map((k) => k.keyId));
  assert.equal(combined.length, 11);
  assert.equal(isPoolGloballyLimited(quotas, keys), false);

  // Owning account routing for already-unlocked symbol
  const ownerForUsdArs = pickAccountForSymbol(quotas, keys, 'USDARS_otc');
  assert.equal(ownerForUsdArs?.envName, 'OTCFEED_API_KEY_2');

  // New symbol routes to least-used non-limited account (acct 4 with 0 unlocked)
  const routeNew = pickAccountForSymbol(quotas, keys, 'ETHUSD_otc');
  assert.equal(routeNew?.envName, 'OTCFEED_API_KEY_4');

  // If all accounts hit limit, globally limited becomes true
  quotas[keys[2].keyId].freePlanLimitReached = true;
  quotas[keys[3].keyId].freePlanLimitReached = true;
  assert.equal(isPoolGloballyLimited(quotas, keys), true);

  const mk = (symbol: string, live = true, payout = 88): QxSymbolInfo => ({
    symbol,
    name: symbol,
    category: 'Currency',
    live,
    payout,
    payoutActive: live,
    payoutUpdatedAt: 1797312000,
    bars1m: 1000,
    firstTime: 1797000000,
    lastTime: 1797315600,
  });

  const markets = [
    mk('USDBDT_otc', true, 90),
    mk('USDARS_otc', true, 93),
    mk('BTCUSD_otc', true, 91),
    mk('EURGBP_otc', false, 85), // closed -> must NOT be selected even if unlocked earlier
    mk('USDINR_otc', true, 55), // below minPayout 65 -> must NOT be selected
  ];

  const merged = mergeUnlockedOpenMarkets(['USDBDT_otc'], markets, combined, true, 65);
  assert.deepEqual(merged, ['USDBDT_otc', 'USDARS_otc', 'BTCUSD_otc']);
});

test('Overlapping markets across accounts deduplicate cleanly, load-balance owners, and keep un-unlocked markets locked during partial/invalid key states', () => {
  const keys = collectConfiguredOtcFeedKeys({
    OTCFEED_API_KEY: 'acct-a',
    OTCFEED_API_KEY_2: 'acct-b',
    OTCFEED_API_KEY_3: 'acct-c',
    OTCFEED_API_KEY_4: 'acct-d',
  });

  const quotas: AccountQuotaMap = {
    [keys[0].keyId]: {
      freePlanLimitReached: true,
      unlockedSymbols: ['NZDJPY_otc', 'BRLUSD_otc', 'USDBDT_otc', 'USDINR_otc', 'USDCOP_otc'],
      probedToday: true,
    },
    [keys[1].keyId]: {
      freePlanLimitReached: true,
      unlockedSymbols: ['CADCHF_otc', 'NZDJPY_otc', 'USDEGP_otc'],
      probedToday: true,
    },
    [keys[2].keyId]: {
      freePlanLimitReached: false,
      unlockedSymbols: [],
      probedToday: false,
      invalid: true,
    },
    [keys[3].keyId]: {
      freePlanLimitReached: false,
      unlockedSymbols: ['GBPNZD_otc'],
      probedToday: true, // partial free account while others are limited -> still lock un-unlocked markets!
    },
    k_stale_old_key: {
      freePlanLimitReached: false,
      unlockedSymbols: ['ETHUSD_otc'],
      probedToday: true,
    },
  };

  const pruned = pruneInactiveAccountQuotas(
    quotas,
    keys.map((k) => k.keyId)
  );
  assert.equal('k_stale_old_key' in pruned, false);

  // NZDJPY_otc exists on keys[0] and keys[1] -> deduplicated once in combined list
  const combined = getCombinedUnlockedSymbols(
    pruned,
    keys.map((k) => k.keyId)
  );
  assert.equal(combined.filter((s) => s === 'NZDJPY_otc').length, 1);
  assert.equal(combined.length, 8);

  // Load-balancing picks least-loaded valid owner (keys[1] has 3 vs keys[0] has 5)
  const pickedOwner = pickAccountForSymbol(pruned, keys, 'NZDJPY_otc');
  assert.equal(pickedOwner?.envName, 'OTCFEED_API_KEY_2');

  // If keys[1] fails, failover selects keys[0]
  const failoverOwner = pickAccountForSymbol(
    pruned,
    keys,
    'NZDJPY_otc',
    new Set([keys[1].keyId])
  );
  assert.equal(failoverOwner?.envName, 'OTCFEED_API_KEY');

  // Even while keys[3] is still discovering or partial and keys[2] is invalid,
  // non-unlocked markets stay locked while unlocked ones remain available
  assert.equal(shouldLockUnopenedMarkets(pruned, keys, true), true);
  assert.equal(isPoolGloballyLimited(pruned, keys), false);

  // When keys[3] hits 5/5 limit too, pool is globally limited (ignoring invalid keys[2])
  pruned[keys[3].keyId].freePlanLimitReached = true;
  assert.equal(isPoolGloballyLimited(pruned, keys), true);
  assert.equal(shouldLockUnopenedMarkets(pruned, keys, false), true);

  // Confirming Pro key unlocks all live markets
  pruned[keys[3].keyId].isPro = true;
  assert.equal(isPoolGloballyLimited(pruned, keys), false);
  assert.equal(shouldLockUnopenedMarkets(pruned, keys, false), false);
});

test('Candlestick pattern, candle psychology, Reversal vs Continuation, and per-minute trap-cleared candidate selection work cleanly', () => {
  const baseTime = 1797312000;
  // Build clean sideways swing down to a Hammer Pin Bar at support (reversal psychology)
  const swingBars: Candle[] = [];
  let p = 1.102;
  for (let i = 0; i < 24; i++) {
    const down = i % 3 !== 2;
    const close = Number((down ? p - 0.00012 : p + 0.00009).toFixed(5));
    swingBars.push({
      time: baseTime + i * 60,
      open: p,
      high: Number((Math.max(p, close) + 0.00005).toFixed(5)),
      low: Number((Math.min(p, close) - 0.00005).toFixed(5)),
      close,
      complete: true,
    });
    p = close;
  }
  const supportFloor = Math.min(...swingBars.map((c) => c.low));
  // Append decisive Bullish Engulfing / Hammer reclaim bar at support
  const revSeq: Candle[] = [
    ...swingBars,
    {
      time: baseTime + 24 * 60,
      open: p,
      high: Number((p + 0.00003).toFixed(5)),
      low: Number((p - 0.00024).toFixed(5)),
      close: Number((p - 0.00021).toFixed(5)),
      complete: true,
    },
    {
      time: baseTime + 25 * 60,
      open: Number((p - 0.00022).toFixed(5)),
      high: Number((p + 0.00009).toFixed(5)),
      low: Number((supportFloor - 0.00025).toFixed(5)),
      close: Number((p + 0.00007).toFixed(5)),
      complete: true,
    },
  ];

  const indRev = computeIndicatorSnapshot(revSeq);
  assert.equal(indRev.candlePattern.bias, 'UP');
  assert.equal(indRev.candlePattern.setupType, 'REVERSAL');
  assert.ok(indRev.candlePattern.psychology.length > 15);

  // Confirm climax bar detection flags EXHAUSTION_CLIMAX
  const climaxPat = detectCandlePatternAndPsychology(
    [
      { time: baseTime, open: 1.1, high: 1.1002, low: 1.0999, close: 1.1001, complete: true },
      { time: baseTime + 60, open: 1.1001, high: 1.1003, low: 1.1, close: 1.1002, complete: true },
      { time: baseTime + 120, open: 1.1002, high: 1.1025, low: 1.10015, close: 1.1024, complete: true },
    ],
    {
      bodyRatio: 0.9,
      upperWickRatio: 0.05,
      lowerWickRatio: 0.05,
      closePosition: 0.96,
      range: 0.00235,
      isBullish: true,
      isDoji: false,
      bullishStreak: 3,
      bearishStreak: 0,
      buyerPowerPct: 88,
      sellerPowerPct: 12,
    },
    0.0006
  );
  assert.equal(climaxPat.code, 'EXHAUSTION_CLIMAX');

  // Verify selectBestMinuteCandidate picks clean candidate under score threshold fallback while skipping trapped ones
  const mkSym = (symbol: string): QxSymbolInfo => ({
    symbol,
    name: `${symbol.slice(0, 3)}/${symbol.slice(3, 6)} (OTC)`,
    category: 'Currency',
    live: true,
    payout: 88,
    payoutActive: true,
    payoutUpdatedAt: baseTime,
    bars1m: 1000,
    firstTime: baseTime,
    lastTime: baseTime + 3000,
  });

  const bullishCont = buildEmaPullbackWaveCandles(60, 1.1, 0.00025);
  const steadyUp = buildBullishTrendCandles(60, 1.1, 0.00025);
  const cleanCard = analyzeOtcMarket({
    symbolInfo: mkSym('USDBDT_otc'),
    candlesByTf: {
      m1: bullishCont,
      m5: steadyUp,
      m15: steadyUp,
      m30: steadyUp,
      h1: steadyUp,
      h4: steadyUp,
    },
    delayedMinutes: 0,
    minConfidenceScore: 78,
    minPayoutPct: 65,
  });

  // Trapped unconfirmed breakdown candidate should NEVER be selected by fallback
  const unconfirmedBreak = buildBullishTrendCandles(61, 1.1, 0.00025);
  const trappedCard = analyzeOtcMarket({
    symbolInfo: mkSym('EURGBP_otc'),
    candlesByTf: {
      m1: unconfirmedBreak,
      m5: unconfirmedBreak,
      m15: unconfirmedBreak,
      m30: unconfirmedBreak,
      h1: unconfirmedBreak,
      h4: unconfirmedBreak,
    },
    delayedMinutes: 0,
    minConfidenceScore: 95,
    minPayoutPct: 65,
  });

  assert.equal(cleanCard.validForSignal, true);
  assert.ok(cleanCard.confidenceScore >= 78);
  assert.equal(trappedCard.validForSignal, false);

  // Test best-of-pool trap-cleared fallback when score sits cleanly below threshold (e.g. 74 vs 85)
  const nearThresholdCleanCard = {
    ...cleanCard,
    confidenceScore: 74,
    validForSignal: false,
    rejectionReason: 'Score 74/100 below 85 threshold',
  };

  const pick = selectBestMinuteCandidate([trappedCard, nearThresholdCleanCard], 85, true);
  assert.equal(pick.usedBestFallback, true);
  assert.equal(pick.card?.symbol, 'USDBDT_otc');
  assert.ok(pick.card?.setupType === 'REVERSAL' || pick.card?.setupType === 'CONTINUATION');

  // If ONLY trapped markets exist, even fallback returns null (never forces a trapped trade)
  const trappedOnlyPick = selectBestMinuteCandidate([trappedCard], 85, true);
  assert.equal(trappedOnlyPick.card, null);
});

test('Causal AI Cold-Market Quarantine pauses cold markets without bypass and supports Double-Candle Reversal anchor', () => {
  const baseTime = 1797312000;
  const steadyUp = buildBullishTrendCandles(60, 1.1, 0.00025);
  const confirmedBull = buildEmaPullbackWaveCandles(60, 1.1, 0.00025);

  const sym: QxSymbolInfo = {
    symbol: 'USDARS_otc',
    name: 'USD/ARS (OTC)',
    category: 'Currency',
    live: true,
    payout: 92,
    payoutActive: true,
    payoutUpdatedAt: baseTime,
    bars1m: 1000,
    firstTime: baseTime,
    lastTime: baseTime + 3600,
  };

  // Cold market memory (1 win + 4 losses over 5 verified cycles) must quarantine even high-scoring setup
  const coldCard = analyzeOtcMarket({
    symbolInfo: sym,
    candlesByTf: {
      m1: confirmedBull,
      m5: steadyUp,
      m15: steadyUp,
      m30: steadyUp,
      h1: steadyUp,
      h4: steadyUp,
    },
    delayedMinutes: 0,
    minConfidenceScore: 70,
    minPayoutPct: 65,
    marketMemory: {
      symbol: 'USDARS_otc',
      marketName: 'USD/ARS (OTC)',
      marketState: 'Choppy / Elevated Caution',
      bestHistoricalSetup: 'None',
      observedCycles: 5,
      verifiedCycles: 5,
      directWins: 1,
      directLosses: 4,
      mtgWins: 0,
      mtgLosses: 4,
      draws: 0,
      netPnlUnits: -11.08,
      bestTimeHoursUtc6: [],
      recentPatterns: [],
      recentDiagnoses: [],
      lastUpdatedAt: baseTime * 1000,
    },
  });

  assert.equal(coldCard.validForSignal, false);
  assert.match(coldCard.aiKnowledgeStatus, /^COLD ·/);
  assert.match(coldCard.rejectionReason ?? '', /AI Cold-Market Quarantine/i);
  assert.equal(selectBestMinuteCandidate([coldCard], 70, true).card, null);

  // Hot market memory unlocks normally
  const hotCard = analyzeOtcMarket({
    symbolInfo: sym,
    candlesByTf: {
      m1: confirmedBull,
      m5: steadyUp,
      m15: steadyUp,
      m30: steadyUp,
      h1: steadyUp,
      h4: steadyUp,
    },
    delayedMinutes: 0,
    minConfidenceScore: 70,
    minPayoutPct: 65,
    marketMemory: {
      symbol: 'USDARS_otc',
      marketName: 'USD/ARS (OTC)',
      marketState: 'High-Clarity Trend/Structure',
      bestHistoricalSetup: 'EMA Pullback',
      observedCycles: 5,
      verifiedCycles: 5,
      directWins: 4,
      directLosses: 1,
      mtgWins: 1,
      mtgLosses: 0,
      draws: 0,
      netPnlUnits: 4.52,
      bestTimeHoursUtc6: [],
      recentPatterns: [],
      recentDiagnoses: [],
      lastUpdatedAt: baseTime * 1000,
    },
  });
  assert.equal(hotCard.validForSignal, true);
  assert.match(hotCard.aiKnowledgeStatus, /^HOT ·/);

  // Build Double-Candle Reversal (two bearish pullback bars into EMA9 followed by decisive bullish reclaim)
  const wave = buildEmaPullbackWaveCandles(48, 1.1, 0.00025);
  const tail = wave[wave.length - 1].time;
  const p0 = wave[wave.length - 1].close;
  const dblSeq: Candle[] = [
    ...wave,
    {
      time: tail + 60,
      open: p0,
      high: Number((p0 + 0.00003).toFixed(5)),
      low: Number((p0 - 0.00032).toFixed(5)),
      close: Number((p0 - 0.00028).toFixed(5)),
      complete: true,
    },
    {
      time: tail + 120,
      open: Number((p0 - 0.00028).toFixed(5)),
      high: Number((p0 - 0.00024).toFixed(5)),
      low: Number((p0 - 0.00062).toFixed(5)),
      close: Number((p0 - 0.00056).toFixed(5)),
      complete: true,
    },
    {
      time: tail + 180,
      open: Number((p0 - 0.00056).toFixed(5)),
      high: Number((p0 - 0.00014).toFixed(5)),
      low: Number((p0 - 0.00064).toFixed(5)),
      close: Number((p0 - 0.00016).toFixed(5)),
      complete: true,
    },
  ];
  const dblCard = analyzeOtcMarket({
    symbolInfo: sym,
    candlesByTf: {
      m1: dblSeq,
      m5: steadyUp,
      m15: steadyUp,
      m30: steadyUp,
      h1: steadyUp,
      h4: steadyUp,
    },
    delayedMinutes: 0,
    minConfidenceScore: 70,
    minPayoutPct: 65,
  });
  const dblStrat = dblCard.strategies.find((s) => s.id === 'double_candle_reversal');
  assert.equal(dblStrat?.direction, 'UP');
  assert.ok((dblStrat?.confidence ?? 0) >= 60);
});

test('prioritizeDailyUnlockCandidates unlocks user 12 preferred pairs first then other open markets by payout', () => {
  const mk = (symbol: string, name: string, payout: number, live = true): QxSymbolInfo => ({
    symbol,
    name,
    category: 'Currency',
    live,
    payout,
    payoutActive: live,
    payoutUpdatedAt: 1797312000,
    bars1m: 1000,
    firstTime: 1797000000,
    lastTime: 1797315600,
  });

  // Simulate highest-payout non-preferred markets alongside the user's 12 preferred pairs
  // (plus 1 closed preferred pair USDPKR_otc and 1 low-payout preferred pair USDPHP_otc)
  const pool: QxSymbolInfo[] = [
    mk('EURNZD_otc', 'EUR/NZD (OTC)', 94, true),
    mk('XRPUSD_otc', 'Ripple (OTC)', 92, true),
    mk('AUDNZD_otc', 'AUD/NZD (OTC)', 91, true),
    mk('BRLUSD_otc', 'BRL/USD (OTC)', 77, true),
    mk('USDNGN_otc', 'USD/NGN (OTC)', 82, true),
    mk('USDARS_otc', 'USD/ARS (OTC)', 93, true),
    mk('USDINR_otc', 'USD/INR (OTC)', 85, true),
    mk('USDBDT_otc', 'USD/BDT (OTC)', 88, true),
    mk('NZDJPY_otc', 'NZD/JPY (OTC)', 77, true),
    mk('USDDZD_otc', 'USD/DZD (OTC)', 79, true),
    mk('USDMXN_otc', 'USD/MXN (OTC)', 80, true),
    mk('USDCOP_otc', 'USD/COP (OTC)', 79, true),
    mk('USDPHP_otc', 'USD/PHP (OTC)', 50, true), // below 65% minPayout -> skip unlocking
    mk('USDIDR_otc', 'USD/IDR (OTC)', 84, true),
    mk('USDPKR_otc', 'USD/PKR (OTC)', 89, false), // closed -> skip unlocking
  ];

  const ordered = prioritizeDailyUnlockCandidates(pool, 65);
  assert.equal(DAILY_PREFERRED_UNLOCK_SYMBOLS.length, 12);

  // First 10 must be the 10 open >= 65% preferred pairs in exact user order
  assert.deepEqual(ordered.slice(0, 10), [
    'BRLUSD_otc',
    'USDNGN_otc',
    'USDARS_otc',
    'USDINR_otc',
    'USDBDT_otc',
    'NZDJPY_otc',
    'USDDZD_otc',
    'USDMXN_otc',
    'USDCOP_otc',
    'USDIDR_otc',
  ]);
  // Followed by non-preferred open markets sorted by highest payout descending
  assert.deepEqual(ordered.slice(10), ['EURNZD_otc', 'XRPUSD_otc', 'AUDNZD_otc']);

  // Parse notice handles USD/BRL alias safely as BRLUSD_otc
  const parsed = parseOpenedChartsNotice(
    'Free plan: 5 charts a day. Today you opened: USD/BRL (OTC), USD/NGN (OTC). Upgrade to Pro.'
  );
  assert.deepEqual(parsed, ['BRLUSD_otc', 'USDNGN_otc']);
});






