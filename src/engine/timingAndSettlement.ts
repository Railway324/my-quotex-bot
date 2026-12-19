import type {
  Candle,
  DirectOutcome,
  FinalCycleOutcome,
  MtgOutcome,
  PerformanceSummary,
  SignalRecord,
  TradeDirection,
} from './types.ts';

export const DHAKA_OFFSET_MS = 6 * 60 * 60 * 1000;

export function formatDhakaTime(utcMs: number, includeDate = false): string {
  const shifted = new Date(utcMs + DHAKA_OFFSET_MS);
  const hh = String(shifted.getUTCHours()).padStart(2, '0');
  const mm = String(shifted.getUTCMinutes()).padStart(2, '0');
  const ss = String(shifted.getUTCSeconds()).padStart(2, '0');
  if (!includeDate) return `${hh}:${mm}:${ss}`;
  const yyyy = shifted.getUTCFullYear();
  const mo = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(shifted.getUTCDate()).padStart(2, '0');
  return `${yyyy}-${mo}-${dd} ${hh}:${mm}:${ss}`;
}

export function getDhakaDayKey(utcMs: number): string {
  const shifted = new Date(utcMs + DHAKA_OFFSET_MS);
  const yyyy = shifted.getUTCFullYear();
  const mo = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(shifted.getUTCDate()).padStart(2, '0');
  return `${yyyy}-${mo}-${dd}`;
}

export interface CycleClockInfo {
  currentMinuteStartSec: number;
  targetCandleTimeSec: number;
  expiryTimeSec: number;
  signalWindowStartSec: number; // :48 (fast confirm & publish)
  signalWindowEndSec: number; // :57
  lockTimeSec: number; // :44
  secondInMinute: number;
  secondsToEntry: number;
  secondsToSignalWindow: number;
  isLockWindow: boolean;
  isPublishWindow: boolean;
  isPastPublishWindow: boolean;
}

export function getCycleClock(nowMs: number): CycleClockInfo {
  const nowSecFloat = nowMs / 1000;
  const nowSec = Math.floor(nowSecFloat);
  const currentMinuteStartSec = Math.floor(nowSec / 60) * 60;
  const targetCandleTimeSec = currentMinuteStartSec + 60;
  const expiryTimeSec = targetCandleTimeSec + 60;
  const signalWindowStartSec = currentMinuteStartSec + 48; // up to 12s before entry
  const signalWindowEndSec = currentMinuteStartSec + 57; // up to 3s before entry
  const lockTimeSec = currentMinuteStartSec + 44; // 16s before entry

  const secondInMinute = nowSec - currentMinuteStartSec;
  const secondsToEntry = Math.max(0, targetCandleTimeSec - nowSecFloat);
  const secondsToSignalWindow = Math.max(0, signalWindowStartSec - nowSecFloat);

  const isLockWindow = secondInMinute >= 44 && secondInMinute <= 55;
  // Publish immediately once confirmed inside :48..:57 (3-12s before target candle open)
  const isPublishWindow = secondInMinute >= 48 && secondInMinute <= 57;
  const isPastPublishWindow = secondInMinute >= 58;

  return {
    currentMinuteStartSec,
    targetCandleTimeSec,
    expiryTimeSec,
    signalWindowStartSec,
    signalWindowEndSec,
    lockTimeSec,
    secondInMinute,
    secondsToEntry,
    secondsToSignalWindow,
    isLockWindow,
    isPublishWindow,
    isPastPublishWindow,
  };
}

export function getCandleCountdown(nowMs: number, timeframeSec = 60): {
  remainingSec: number;
  formatted: string;
  progressPct: number;
  inConfirmWindow: boolean;
} {
  const secFloat = nowMs / 1000;
  const elapsed = secFloat % timeframeSec;
  const remainingSec = Math.max(0, Math.ceil(timeframeSec - elapsed));
  const mins = Math.floor(remainingSec / 60);
  const secs = remainingSec % 60;
  const formatted = `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  const progressPct = Math.min(100, Math.max(0, (elapsed / timeframeSec) * 100));
  const secInMin = Math.floor(secFloat) % 60;
  const inConfirmWindow = secInMin >= 45 && secInMin <= 57;
  return { remainingSec, formatted, progressPct, inConfirmWindow };
}

export interface TradeStakeBreakdown {
  baseStakeUsd: number;
  directProfitUsd: number;
  directReturnUsd: number;
  mtgStakeTotalUsd: number;
  mtgNetProfitUsd: number;
  mtgReturnUsd: number;
  maxLossUsd: number;
  actualNetPnlUsd: number;
  actualReturnUsd: number;
}

export function computeTradeStakeBreakdown(
  payoutPct: number,
  finalOutcome: FinalCycleOutcome,
  mtgEnabled: boolean,
  mtgOutcome?: MtgOutcome,
  baseStakeUsd = 1
): TradeStakeBreakdown {
  const factor = Math.max(0, payoutPct) / 100;
  const directProfitUsd = Number((baseStakeUsd * factor).toFixed(2));
  const directReturnUsd = Number((baseStakeUsd + directProfitUsd).toFixed(2));
  const mtgShotUsd = Number((baseStakeUsd * 2.2).toFixed(2));
  const mtgStakeTotalUsd = Number((baseStakeUsd + mtgShotUsd).toFixed(2));
  const mtgReturnUsd = Number((mtgShotUsd * (1 + factor)).toFixed(2));
  const mtgNetProfitUsd = Number((-baseStakeUsd + mtgShotUsd * factor).toFixed(2));
  const maxLossUsd = mtgEnabled ? -mtgStakeTotalUsd : -baseStakeUsd;

  let actualNetPnlUsd = 0;
  let actualReturnUsd = 0;
  if (finalOutcome === 'DIRECT_WIN') {
    actualNetPnlUsd = directProfitUsd;
    actualReturnUsd = directReturnUsd;
  } else if (finalOutcome === 'MTG_WIN') {
    actualNetPnlUsd = mtgNetProfitUsd;
    actualReturnUsd = mtgReturnUsd;
  } else if (finalOutcome === 'DRAW') {
    actualNetPnlUsd = 0;
    actualReturnUsd = baseStakeUsd;
  } else if (finalOutcome === 'LOSS') {
    if (!mtgEnabled || mtgOutcome === 'DRAW' || mtgOutcome === 'SKIPPED') {
      actualNetPnlUsd = -baseStakeUsd;
      actualReturnUsd = mtgOutcome === 'DRAW' ? mtgShotUsd : 0;
    } else {
      actualNetPnlUsd = -mtgStakeTotalUsd;
      actualReturnUsd = 0;
    }
  }

  return {
    baseStakeUsd,
    directProfitUsd,
    directReturnUsd,
    mtgStakeTotalUsd,
    mtgNetProfitUsd,
    mtgReturnUsd,
    maxLossUsd,
    actualNetPnlUsd,
    actualReturnUsd,
  };
}

export function canPublishSignalForCycle(
  nowMs: number,
  targetCandleTimeSec: number,
  existingCycleKeys: Set<string>
): { allowed: boolean; reason: string | null } {
  const clock = getCycleClock(nowMs);
  if (existingCycleKeys.has(String(targetCandleTimeSec))) {
    return { allowed: false, reason: 'Signal already issued for this target candle' };
  }
  if (Math.floor(nowMs / 1000) >= targetCandleTimeSec) {
    return { allowed: false, reason: 'Late signal blocked: target candle already started' };
  }
  if (targetCandleTimeSec !== clock.targetCandleTimeSec) {
    return { allowed: false, reason: 'Target candle does not match upcoming minute cycle' };
  }
  if (!clock.isPublishWindow) {
    return { allowed: false, reason: 'Outside pre-entry publication window (:48-:57)' };
  }
  return { allowed: true, reason: null };
}

export function evaluateCandleDirectionOutcome(
  direction: TradeDirection,
  candle: Candle | undefined,
  nowMs?: number,
  hasNewerCandle = false
): DirectOutcome {
  if (!candle) return 'PENDING';
  const nowSec = typeof nowMs === 'number' ? Math.floor(nowMs / 1000) : null;
  // OTCFeed sets complete=false if any second/tick was missing inside a minute;
  // once a newer bar appears or 65s have elapsed since bar open, the 1m bar is definitively closed.
  const isSettledBar =
    candle.complete ||
    hasNewerCandle ||
    (nowSec !== null && nowSec >= candle.time + 65);
  if (!isSettledBar) return 'PENDING';
  if (candle.close === candle.open) return 'DRAW';
  if (direction === 'UP') {
    return candle.close > candle.open ? 'WIN' : 'LOSS';
  }
  return candle.close < candle.open ? 'WIN' : 'LOSS';
}

export function settleSignalWithCandles(
  signal: SignalRecord,
  candles1m: Candle[],
  nowMs: number,
  gracePeriodSec = 150
): SignalRecord {
  if (
    signal.finalOutcome !== 'PENDING' &&
    signal.finalOutcome !== 'UNVERIFIED'
  ) {
    return signal;
  }

  const nowSec = Math.floor(nowMs / 1000);
  const directCandle = candles1m.find((c) => c.time === signal.entryTime);
  const hasNewerAfterDirect = directCandle
    ? candles1m.some((c) => c.time > directCandle.time)
    : false;
  const next = { ...signal };

  // Evaluate direct candle if still pending/unverified
  if (next.directOutcome === 'PENDING' || next.directOutcome === 'UNVERIFIED') {
    const directEval = evaluateCandleDirectionOutcome(
      next.direction,
      directCandle,
      nowMs,
      hasNewerAfterDirect
    );
    if (directEval === 'PENDING') {
      if (nowSec >= next.expiryTime + gracePeriodSec) {
        next.directOutcome = 'UNVERIFIED';
        next.finalOutcome = 'UNVERIFIED';
        next.mtgOutcome = next.mtgEnabled ? 'UNVERIFIED' : 'SKIPPED';
        next.simulatedPnlUnits = 0;
      }
      return next;
    }

    next.directOutcome = directEval;
    next.exitPrice = directCandle!.close;
    next.stakeUsd = 1;
    next.expectedWinProfitUsd = Number((next.payout / 100).toFixed(2));
    next.expectedPayoutReturnUsd = Number((1 + next.payout / 100).toFixed(2));

    if (directEval === 'WIN') {
      next.mtgOutcome = 'NOT_NEEDED';
      next.finalOutcome = 'DIRECT_WIN';
      next.simulatedPnlUnits = Number((next.payout / 100).toFixed(4));
      next.actualReturnUsd = next.expectedPayoutReturnUsd;
      next.verifiedAt = nowMs;
      return next;
    }

    if (directEval === 'DRAW') {
      next.mtgOutcome = 'NOT_NEEDED';
      next.finalOutcome = 'DRAW';
      next.simulatedPnlUnits = 0;
      next.actualReturnUsd = 1;
      next.verifiedAt = nowMs;
      return next;
    }

    // Direct LOSS -> check MTG
    if (!next.mtgEnabled) {
      next.mtgOutcome = 'SKIPPED';
      next.finalOutcome = 'LOSS';
      next.simulatedPnlUnits = -1;
      next.actualReturnUsd = 0;
      next.verifiedAt = nowMs;
      return next;
    }

    next.mtgEntryTime = next.expiryTime;
    next.mtgExpiryTime = next.expiryTime + 60;
    next.mtgOutcome = 'PENDING';
  }

  // Evaluate 1-step MTG candle when directOutcome === 'LOSS' and mtgEnabled
  if (next.directOutcome === 'LOSS' && next.mtgEnabled && next.mtgEntryTime) {
    const mtgCandle = candles1m.find((c) => c.time === next.mtgEntryTime);
    const hasNewerAfterMtg = mtgCandle
      ? candles1m.some((c) => c.time > mtgCandle.time)
      : false;
    const mtgEval = evaluateCandleDirectionOutcome(
      next.direction,
      mtgCandle,
      nowMs,
      hasNewerAfterMtg
    );
    if (mtgEval === 'PENDING') {
      if (nowSec >= (next.mtgExpiryTime ?? next.expiryTime + 60) + gracePeriodSec) {
        next.mtgOutcome = 'UNVERIFIED';
        next.finalOutcome = 'UNVERIFIED';
        next.simulatedPnlUnits = -1;
        next.actualReturnUsd = 0;
      }
      return next;
    }

    next.mtgEntryPrice = mtgCandle!.open;
    next.mtgExitPrice = mtgCandle!.close;
    next.stakeUsd = 1;
    next.expectedWinProfitUsd = Number((next.payout / 100).toFixed(2));
    next.expectedPayoutReturnUsd = Number((1 + next.payout / 100).toFixed(2));

    if (mtgEval === 'WIN') {
      next.mtgOutcome = 'WIN';
      next.finalOutcome = 'MTG_WIN';
      // Initial 1 unit lost (-1) + recovery 2.2x * (payout / 100)
      next.simulatedPnlUnits = Number((-1 + 2.2 * (next.payout / 100)).toFixed(4));
      next.actualReturnUsd = Number((2.2 * (1 + next.payout / 100)).toFixed(2));
      next.verifiedAt = nowMs;
    } else if (mtgEval === 'DRAW') {
      next.mtgOutcome = 'DRAW';
      next.finalOutcome = 'LOSS';
      next.simulatedPnlUnits = -1;
      next.actualReturnUsd = 2.2;
      next.verifiedAt = nowMs;
    } else {
      next.mtgOutcome = 'LOSS';
      next.finalOutcome = 'LOSS';
      next.simulatedPnlUnits = -3.2;
      next.actualReturnUsd = 0;
      next.verifiedAt = nowMs;
    }
  }

  return next;
}

export function computePerformanceSummary(
  records: SignalRecord[],
  filterDayKeyUtc6?: string
): PerformanceSummary {
  const filtered = filterDayKeyUtc6
    ? records.filter((r) => getDhakaDayKey(r.entryTime * 1000) === filterDayKeyUtc6)
    : records;

  // Chronological oldest -> newest for streak calculation
  const ordered = filtered.slice().sort((a, b) => a.entryTime - b.entryTime);

  let directWins = 0;
  let directLosses = 0;
  let mtgWins = 0;
  let mtgLosses = 0;
  let draws = 0;
  let unverified = 0;
  let netSimulatedPnl = 0;

  let highestWinStreak = 0;
  let highestLossStreak = 0;
  let currentWinStreak = 0;
  let currentLossStreak = 0;

  for (const r of ordered) {
    if (r.directOutcome === 'WIN') directWins++;
    else if (r.directOutcome === 'LOSS') directLosses++;

    if (r.mtgOutcome === 'WIN') mtgWins++;
    else if (r.mtgOutcome === 'LOSS') mtgLosses++;

    if (r.finalOutcome === 'DRAW') draws++;
    else if (r.finalOutcome === 'UNVERIFIED') unverified++;

    if (r.finalOutcome !== 'PENDING') {
      netSimulatedPnl += r.simulatedPnlUnits;
    }

    if (r.finalOutcome === 'DIRECT_WIN' || r.finalOutcome === 'MTG_WIN') {
      currentWinStreak++;
      currentLossStreak = 0;
      if (currentWinStreak > highestWinStreak) highestWinStreak = currentWinStreak;
    } else if (r.finalOutcome === 'LOSS') {
      currentLossStreak++;
      currentWinStreak = 0;
      if (currentLossStreak > highestLossStreak) highestLossStreak = currentLossStreak;
    }
  }

  // Final cycle totals: NEVER double-count Direct Loss + MTG Win
  const totalWins = directWins + mtgWins;
  const totalLosses = ordered.filter((r) => r.finalOutcome === 'LOSS').length;
  const verifiedDecisiveCycles = totalWins + totalLosses;
  const totalCycles = ordered.length;

  const directDecisive = directWins + directLosses;
  const mtgAttempted = mtgWins + mtgLosses;

  return {
    totalCycles,
    directWins,
    directLosses,
    mtgWins,
    mtgLosses,
    totalWins,
    totalLosses,
    draws,
    unverified,
    netSimulatedPnl: Number(netSimulatedPnl.toFixed(2)),
    overallCycleWinRate:
      verifiedDecisiveCycles > 0 ? Number(((totalWins / verifiedDecisiveCycles) * 100).toFixed(1)) : 0,
    directWinRate: directDecisive > 0 ? Number(((directWins / directDecisive) * 100).toFixed(1)) : 0,
    mtgWinRate: mtgAttempted > 0 ? Number(((mtgWins / mtgAttempted) * 100).toFixed(1)) : 0,
    highestWinStreak,
    highestLossStreak,
    currentWinStreak,
    currentLossStreak,
  };
}
