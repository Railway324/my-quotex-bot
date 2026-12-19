"""Pure OHLC candle, tick, and sentiment normalization for PyQuotex v1.1.0 payloads.

Guarantees:
- Never fabricates missing candles, volume, price ticks, or buyer/seller volume.
- Returns volume=None when volume is missing, null, or unavailable from the feed.
- Preserves exact Quotex array ordering [time, open, close, high, low] as well as dict candles.
- Keeps trader sentiment strictly separate from exchange volume.
"""

from __future__ import annotations

import math
import time
from typing import Any, Dict, List, Literal, Optional, Tuple

MarketType = Literal["REAL", "OTC"]

SUPPORTED_PERIODS: Tuple[int, ...] = (60, 300, 900, 1800, 3600, 14400)

PERIOD_LABELS: Dict[int, str] = {
    60: "1m",
    300: "5m",
    900: "15m",
    1800: "30m",
    3600: "1h",
    14400: "4h",
}

MIN_VALID_UTC_SEC = 1577836800  # 2020-01-01T00:00:00Z


def is_otc_symbol(symbol: str) -> bool:
    return symbol.strip().lower().endswith("_otc")


def classify_market_type(symbol: str) -> MarketType:
    return "OTC" if is_otc_symbol(symbol) else "REAL"


def _to_finite_float(value: Any) -> Optional[float]:
    if value is None or isinstance(value, bool):
        return None
    try:
        parsed = float(value)
    except (TypeError, ValueError):
        return None
    if not math.isfinite(parsed):
        return None
    return parsed


def _to_unix_seconds(value: Any) -> Optional[int]:
    parsed = _to_finite_float(value)
    if parsed is None or parsed <= 0:
        return None
    # Convert milliseconds to seconds when needed
    if parsed > 1e12:
        parsed = parsed / 1000.0
    ts = int(parsed)
    if ts < MIN_VALID_UTC_SEC:
        return None
    return ts


def _clean_volume(raw_volume: Any) -> Optional[float]:
    """Return volume only if explicitly provided and non-negative; otherwise None."""
    vol = _to_finite_float(raw_volume)
    if vol is None or vol <= 0:
        return None
    return vol


def floor_to_period(unix_sec: int, period: int) -> int:
    return (unix_sec // period) * period


def normalize_single_candle(
    raw: Any,
    period: int,
    received_at_ms: Optional[int] = None,
    server_now_sec: Optional[int] = None,
    is_realtime_tick: bool = False,
) -> Optional[Dict[str, Any]]:
    """Normalize a single PyQuotex candle dict or [t, o, c, h, l] array.

    Returns None when required OHLC/timestamp fields are missing or invalid.
    """
    recv_ms = received_at_ms if received_at_ms is not None else int(time.time() * 1000)
    now_sec = server_now_sec if server_now_sec is not None else int(recv_ms / 1000)

    raw_ts: Any = None
    open_v: Optional[float] = None
    high_v: Optional[float] = None
    low_v: Optional[float] = None
    close_v: Optional[float] = None
    vol_v: Optional[float] = None
    source_ts: Optional[int] = None

    if isinstance(raw, dict):
        raw_ts = raw.get("time") or raw.get("timestamp") or raw.get("at") or raw.get("t")
        source_ts = _to_unix_seconds(raw.get("timestamp") or raw.get("time") or raw.get("at"))
        open_v = _to_finite_float(raw.get("open") if "open" in raw else raw.get("o"))
        high_v = _to_finite_float(raw.get("high") if "high" in raw else raw.get("h"))
        low_v = _to_finite_float(raw.get("low") if "low" in raw else raw.get("l"))
        close_v = _to_finite_float(raw.get("close") if "close" in raw else raw.get("c"))
        if "volume" in raw:
            vol_v = _clean_volume(raw.get("volume"))
        elif "v" in raw:
            vol_v = _clean_volume(raw.get("v"))
        else:
            vol_v = None
    elif isinstance(raw, (list, tuple)) and len(raw) >= 5:
        # Quotex raw websocket candle array format: [time, open, close, high, low, (optional volume)]
        raw_ts = raw[0]
        source_ts = _to_unix_seconds(raw[0])
        open_v = _to_finite_float(raw[1])
        close_v = _to_finite_float(raw[2])
        high_v = _to_finite_float(raw[3])
        low_v = _to_finite_float(raw[4])
        vol_v = _clean_volume(raw[5]) if len(raw) >= 6 else None
    else:
        return None

    candle_ts = _to_unix_seconds(raw_ts)
    if (
        candle_ts is None
        or open_v is None
        or high_v is None
        or low_v is None
        or close_v is None
        or open_v <= 0
        or high_v <= 0
        or low_v <= 0
        or close_v <= 0
    ):
        return None

    aligned_start = floor_to_period(candle_ts, period)
    complete = (now_sec >= aligned_start + period) and not is_realtime_tick

    return {
        "time": aligned_start,
        "candleStartTimestamp": aligned_start,
        "open": open_v,
        "high": high_v,
        "low": low_v,
        "close": close_v,
        "volume": vol_v,  # Strictly None when unavailable — never fabricated
        "period": period,
        "complete": complete,
        "latestPrice": close_v,
        "sourceTimestamp": source_ts if source_ts is not None else candle_ts,
        "receivedAtTimestamp": recv_ms,
    }


def normalize_candle_collection(
    raw_data: Any,
    period: int,
    received_at_ms: Optional[int] = None,
    server_now_sec: Optional[int] = None,
    limit: Optional[int] = None,
) -> List[Dict[str, Any]]:
    """Normalize a list or dict of PyQuotex candles while preserving raw duplicates/gaps for validation."""
    recv_ms = received_at_ms if received_at_ms is not None else int(time.time() * 1000)
    now_sec = server_now_sec if server_now_sec is not None else int(recv_ms / 1000)

    items: List[Any] = []
    if isinstance(raw_data, list):
        items = raw_data
    elif isinstance(raw_data, dict):
        if "candles" in raw_data and isinstance(raw_data["candles"], list):
            items = raw_data["candles"]
        elif "data" in raw_data and isinstance(raw_data["data"], list):
            items = raw_data["data"]
        else:
            # Handle mapping keyed by timestamp or single candle dict
            if all(k in raw_data for k in ("open", "high", "low", "close")):
                items = [raw_data]
            else:
                for val in raw_data.values():
                    if isinstance(val, (dict, list, tuple)):
                        items.append(val)

    normalized: List[Dict[str, Any]] = []
    for entry in items:
        candle = normalize_single_candle(
            entry,
            period=period,
            received_at_ms=recv_ms,
            server_now_sec=now_sec,
            is_realtime_tick=False,
        )
        if candle is not None:
            normalized.append(candle)

    if limit is not None and limit > 0 and len(normalized) > limit:
        normalized = normalized[-limit:]
    return normalized


def normalize_realtime_price(
    raw_price: Any,
    symbol: str,
    received_at_ms: Optional[int] = None,
) -> Optional[Dict[str, Any]]:
    """Normalize get_realtime_price(asset) return payload without inventing ticks."""
    recv_ms = received_at_ms if received_at_ms is not None else int(time.time() * 1000)
    entry: Any = None
    if isinstance(raw_price, list) and len(raw_price) > 0:
        entry = raw_price[-1]
    elif isinstance(raw_price, dict):
        entry = raw_price

    if not isinstance(entry, dict):
        return None

    price_val = _to_finite_float(entry.get("price") or entry.get("value") or entry.get("close"))
    if price_val is None or price_val <= 0:
        return None

    source_ts = _to_unix_seconds(entry.get("time") or entry.get("timestamp") or entry.get("at"))
    return {
        "symbol": symbol,
        "marketType": classify_market_type(symbol),
        "price": price_val,
        "sourceTimestamp": source_ts,
        "receivedAtTimestamp": recv_ms,
        "source": "pyquotex",
    }


def normalize_sentiment(
    raw_sentiment: Any,
    symbol: str,
    received_at_ms: Optional[int] = None,
) -> Optional[Dict[str, Any]]:
    """Normalize optional Quotex trader sentiment.

    Explicitly marked as retail sentiment percentage (NOT exchange volume).
    """
    recv_ms = received_at_ms if received_at_ms is not None else int(time.time() * 1000)
    if not isinstance(raw_sentiment, dict):
        return None

    buy_pct: Optional[float] = None
    sell_pct: Optional[float] = None

    nested = raw_sentiment.get("sentiment") if isinstance(raw_sentiment.get("sentiment"), dict) else raw_sentiment
    if isinstance(nested, dict):
        buy_pct = _to_finite_float(nested.get("buy"))
        sell_pct = _to_finite_float(nested.get("sell"))

    if buy_pct is None and sell_pct is None:
        return None

    if buy_pct is not None and (buy_pct < 0 or buy_pct > 100):
        buy_pct = None
    if sell_pct is not None and (sell_pct < 0 or sell_pct > 100):
        sell_pct = None

    return {
        "symbol": symbol,
        "marketType": classify_market_type(symbol),
        "buyPct": buy_pct,
        "sellPct": sell_pct,
        "isExchangeVolume": False,
        "label": "Quotex Trader Sentiment (Not Exchange Volume)",
        "receivedAtTimestamp": recv_ms,
        "source": "pyquotex",
    }


def normalize_instruments(raw_instruments: Any) -> List[Dict[str, Any]]:
    """Normalize PyQuotex get_instruments() output with strict REAL vs OTC separation.

    Verified PyQuotex v1.1.0 tuple layout:
    i[0]=id, i[1]=symbol, i[2]=display_name, i[14]=is_open, i[-9]=payout_1m, i[-8]=payout_5m.
    """
    if not isinstance(raw_instruments, list):
        return []

    markets: List[Dict[str, Any]] = []
    seen = set()
    for row in raw_instruments:
        if not isinstance(row, (list, tuple)) or len(row) < 15:
            continue
        symbol = str(row[1]).strip() if row[1] is not None else ""
        if not symbol or symbol in seen:
            continue
        seen.add(symbol)
        display_name = str(row[2]).strip() if len(row) > 2 and row[2] is not None else symbol
        is_open = bool(row[14]) if len(row) > 14 else False
        payout_1m = _to_finite_float(row[-9]) if len(row) >= 9 else None
        payout_5m = _to_finite_float(row[-8]) if len(row) >= 8 else None
        markets.append(
            {
                "id": row[0],
                "symbol": symbol,
                "name": display_name,
                "marketType": classify_market_type(symbol),
                "isOpen": is_open,
                "payout1m": payout_1m,
                "payout5m": payout_5m,
                "source": "pyquotex",
            }
        )
    return markets
