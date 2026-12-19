"""Strict data validation checks for PyQuotex market data before analysis use."""

from __future__ import annotations

import time
from typing import Any, Dict, List, Optional

from normalizer import MIN_VALID_UTC_SEC, SUPPORTED_PERIODS, classify_market_type


def validate_symbol_and_category(symbol: str, market_type: str) -> Optional[str]:
    clean_symbol = (symbol or "").strip()
    clean_type = (market_type or "").strip().upper()
    if not clean_symbol:
        return "Symbol is required."
    if len(clean_symbol) > 32 or not all(ch.isalnum() or ch in ("_", "-") for ch in clean_symbol):
        return f"Invalid symbol format: {clean_symbol}"
    if clean_type not in ("REAL", "OTC"):
        return f"Invalid marketType '{market_type}'. Must be REAL or OTC."
    actual_type = classify_market_type(clean_symbol)
    if actual_type != clean_type:
        return (
            f"Market category mismatch: symbol '{clean_symbol}' belongs to {actual_type}, "
            f"not {clean_type}. Mixing Real and OTC markets is prohibited."
        )
    return None


def validate_dataset(
    *,
    symbol: str,
    market_type: str,
    period: int,
    candles: List[Dict[str, Any]],
    connection_active: bool,
    realtime_active: bool,
    last_realtime_at_ms: Optional[int] = None,
    server_now_sec: Optional[int] = None,
) -> Dict[str, Any]:
    """Run all 11 strict quality checks and report an honest qualityStatus."""
    now_sec = server_now_sec if server_now_sec is not None else int(time.time())
    issues: List[str] = []

    symbol_err = validate_symbol_and_category(symbol, market_type)
    period_valid = period in SUPPORTED_PERIODS
    if not period_valid:
        issues.append(f"Unsupported period {period}s.")
    if symbol_err:
        issues.append(symbol_err)
    if not connection_active:
        issues.append("Quotex connection is not active.")

    timestamps_valid = True
    no_duplicates = True
    no_missing_intervals = True
    ohlc_valid = True
    chronological = True
    period_aligned = True

    seen_ts = set()
    prev_ts: Optional[int] = None
    duplicate_count = 0
    gap_count = 0
    invalid_ohlc_count = 0
    unaligned_count = 0

    for c in candles:
        ts = c.get("time")
        o = c.get("open")
        h = c.get("high")
        l = c.get("low")
        cl = c.get("close")

        if not isinstance(ts, int) or ts < MIN_VALID_UTC_SEC or ts > now_sec + period * 2:
            timestamps_valid = False
        if isinstance(ts, int):
            if period_valid and ts % period != 0:
                period_aligned = False
                unaligned_count += 1
            if ts in seen_ts:
                no_duplicates = False
                duplicate_count += 1
            seen_ts.add(ts)
            if prev_ts is not None:
                if ts < prev_ts:
                    chronological = False
                elif period_valid and (ts - prev_ts) > period:
                    no_missing_intervals = False
                    gap_count += 1
            prev_ts = ts

        if (
            not isinstance(o, (int, float))
            or not isinstance(h, (int, float))
            or not isinstance(l, (int, float))
            or not isinstance(cl, (int, float))
            or o <= 0
            or h <= 0
            or l <= 0
            or cl <= 0
            or h < max(o, cl)
            or l > min(o, cl)
            or h < l
        ):
            ohlc_valid = False
            invalid_ohlc_count += 1

    if not candles:
        issues.append("No candle data returned from PyQuotex.")
    if not timestamps_valid:
        issues.append("Invalid or future UTC candle timestamps detected.")
    if not no_duplicates:
        issues.append(f"Duplicate candle timestamps detected ({duplicate_count}).")
    if not chronological:
        issues.append("Candles are not in chronological ascending order.")
    if not no_missing_intervals:
        issues.append(f"Missing candle intervals detected ({gap_count} gap(s)).")
    if not ohlc_valid:
        issues.append(f"OHLC consistency check failed on {invalid_ohlc_count} candle(s).")
    if not period_aligned:
        issues.append(f"Candle timestamps not aligned to {period}s boundary ({unaligned_count}).")

    max_fresh_age = max(period * 2 + 30, 150)
    latest_ts = candles[-1]["time"] if candles and isinstance(candles[-1].get("time"), int) else None
    candle_fresh = latest_ts is not None and (now_sec - latest_ts) <= max_fresh_age
    if candles and not candle_fresh:
        issues.append(f"Latest candle is stale (age {now_sec - (latest_ts or 0)}s > {max_fresh_age}s).")

    realtime_fresh = False
    if realtime_active and last_realtime_at_ms is not None:
        rt_age_sec = (now_sec * 1000 - last_realtime_at_ms) / 1000.0
        realtime_fresh = rt_age_sec <= 90

    checks = {
        "connectionActive": connection_active,
        "symbolValid": symbol_err is None,
        "categorySeparated": symbol_err is None,
        "timestampsValid": timestamps_valid and len(candles) > 0,
        "dataFresh": candle_fresh,
        "noDuplicates": no_duplicates,
        "noMissingIntervals": no_missing_intervals,
        "ohlcConsistent": ohlc_valid and len(candles) > 0,
        "chronologicalOrder": chronological,
        "realtimeUpdatesArriving": realtime_fresh,
        "periodAligned": period_aligned,
    }

    if not connection_active:
        quality_status = "DISCONNECTED"
    elif not candles:
        quality_status = "NO_DATA"
    elif not candle_fresh:
        quality_status = "STALE"
    elif not (ohlc_valid and timestamps_valid and no_duplicates and chronological and period_aligned and symbol_err is None):
        quality_status = "INVALID"
    elif not no_missing_intervals:
        quality_status = "INCOMPLETE_GAPS"
    else:
        quality_status = "VALID"

    return {
        "valid": quality_status == "VALID",
        "qualityStatus": quality_status,
        "candleCount": len(candles),
        "latestCandleTimestamp": latest_ts,
        "checks": checks,
        "issues": issues,
    }
