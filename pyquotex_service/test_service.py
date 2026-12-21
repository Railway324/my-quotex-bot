"""Unit tests for pyquotex_service normalizer, validator, and hardened connector."""

from __future__ import annotations

import asyncio
import sys
import time
import unittest
from pathlib import Path
from typing import Any, Dict, List

SERVICE_DIR = Path(__file__).resolve().parent
if str(SERVICE_DIR) not in sys.path:
    sys.path.insert(0, str(SERVICE_DIR))

from connector import PyQuotexConnector  # noqa: E402
from normalizer import normalize_candle_collection  # noqa: E402
from validator import validate_dataset  # noqa: E402


def _make_raw_candles(start_sec: int, count: int, period: int = 60, base_price: float = 1.0850) -> List[Dict[str, Any]]:
    rows: List[Dict[str, Any]] = []
    for idx in range(count):
        ts = start_sec + idx * period
        open_p = round(base_price + idx * 0.0001, 5)
        close_p = round(open_p + 0.00005, 5)
        rows.append(
            {
                "time": ts,
                "open": open_p,
                "high": round(max(open_p, close_p) + 0.00003, 5),
                "low": round(min(open_p, close_p) - 0.00003, 5),
                "close": close_p,
            }
        )
    return rows


class _MockQuotexClient:
    """Simulated Quotex client that returns only ~13 bars per call & fails safely on edge cases."""

    def __init__(self, now_sec: int, *, fail_price: bool = False, fail_history: bool = False) -> None:
        self.now_sec = (now_sec // 60) * 60
        self.fail_price = fail_price
        self.fail_history = fail_history
        self.candles_calls: List[tuple[str, int, int, int]] = []
        self.active_candle_calls = 0
        self.max_concurrent_candle_calls = 0
        self.verify_calls = 0
        self.started_streams: List[tuple[str, int]] = []
        self.stopped_streams: List[tuple[str, int]] = []

    async def check_connect(self) -> bool:
        return True

    async def get_available_asset(self, symbol: str, force_open: bool = False):
        self.verify_calls += 1
        assert force_open is False
        return symbol, {"symbol": symbol}

    async def check_asset_open(self, symbol: str):
        return symbol, (0, symbol, True)

    async def get_candles(self, symbol: str, end_from_time: int, offset: int, period: int):
        self.active_candle_calls += 1
        if self.active_candle_calls > self.max_concurrent_candle_calls:
            self.max_concurrent_candle_calls = self.active_candle_calls
        self.candles_calls.append((symbol, end_from_time, offset, period))
        await asyncio.sleep(0.01)
        try:
            aligned_end = (min(end_from_time, self.now_sec) // period) * period
            # Simulate remote Quotex returning at most 13 candles per get_candles call
            chunk_count = 13
            start = aligned_end - (chunk_count - 1) * period
            return _make_raw_candles(start, chunk_count, period=period)
        finally:
            self.active_candle_calls -= 1

    async def get_historical_candles(self, symbol: str, amount_of_seconds: int, period: int):
        if self.fail_history:
            raise RuntimeError("Simulated get_historical_candles error")
        return []

    async def get_realtime_candles(self, symbol: str):
        return _make_raw_candles(self.now_sec, 1, period=60)

    async def start_candles_stream(self, symbol: str, period: int):
        self.started_streams.append((symbol, period))

    async def stop_candles_stream(self, symbol: str, period: int = 60):
        self.stopped_streams.append((symbol, period))

    async def start_realtime_price(self, symbol: str, period: int):
        if self.fail_price:
            raise TimeoutError("Simulated WS tick timeout")

    async def get_realtime_price(self, symbol: str):
        if self.fail_price:
            raise RuntimeError("Simulated price failure")
        return {"price": 1.0912, "time": self.now_sec}

    async def start_realtime_sentiment(self, symbol: str, period: int):
        raise RuntimeError("Simulated sentiment unsupported")

    async def get_realtime_sentiment(self, symbol: str):
        return None


class PyQuotexServiceTests(unittest.TestCase):
    def test_volume_is_never_fabricated(self):
        now_sec = int(time.time())
        rows = _make_raw_candles((now_sec // 60) * 60 - 300, 5)
        normalized = normalize_candle_collection(rows, period=60, server_now_sec=now_sec)
        self.assertEqual(len(normalized), 5)
        self.assertTrue(all(bar["volume"] is None for bar in normalized))

    def test_history_backfills_beyond_13_candles_and_serializes_concurrent_calls(self):
        async def run():
            now_sec = int(time.time())
            client = _MockQuotexClient(now_sec, fail_history=True)
            connector = PyQuotexConnector()
            connector._client = client
            connector._status = "CONNECTED"
            connector._auth_state = "AUTHENTICATED"

            res_hist, res_fast = await asyncio.gather(
                connector.get_candles_history(symbol="EURUSD_otc", market_type="OTC", period=60, limit=90),
                connector.get_candles(symbol="EURUSD_otc", market_type="OTC", period=60, limit=90),
            )

            self.assertTrue(res_hist["ok"])
            self.assertGreaterEqual(res_hist["candleCount"], 90)
            self.assertTrue(res_hist["historyBackfilled"])
            self.assertTrue(res_fast["ok"])
            self.assertGreaterEqual(res_fast["candleCount"], 90)
            # Concurrency lock ensures Quotex single-WS candle calls never run simultaneously
            self.assertEqual(client.max_concurrent_candle_calls, 1)
            # Asset verify TTL cache avoids redundant get_available_asset RPCs
            self.assertEqual(client.verify_calls, 1)

            # Dataset must have zero duplicates and be strictly ascending
            times = [c["time"] for c in res_hist["candles"]]
            self.assertEqual(len(times), len(set(times)))
            self.assertEqual(times, sorted(times))

            validation = validate_dataset(
                symbol="EURUSD_otc",
                market_type="OTC",
                period=60,
                candles=res_hist["candles"],
                connection_active=True,
                realtime_active=True,
                last_realtime_at_ms=res_hist["receivedAtTimestamp"],
                server_now_sec=(now_sec // 60) * 60,
            )
            self.assertEqual(validation["qualityStatus"], "VALID")

        asyncio.run(run())

    def test_transient_failures_never_crash_price_sentiment_or_snapshot(self):
        async def run():
            now_sec = int(time.time())
            client = _MockQuotexClient(now_sec, fail_price=True)
            connector = PyQuotexConnector()
            connector._client = client
            connector._status = "CONNECTED"
            connector._auth_state = "AUTHENTICATED"

            price_res = await connector.get_price(symbol="EURUSD_otc", market_type="OTC", period=60)
            self.assertFalse(price_res["ok"])
            self.assertIn("error", price_res)

            sent_res = await connector.get_sentiment(symbol="EURUSD_otc", market_type="OTC", period=60)
            self.assertFalse(sent_res["ok"])
            self.assertIn("error", sent_res)

            # Stream eviction cap keeps active streams <= _MAX_ACTIVE_STREAMS (12)
            connector._MAX_ACTIVE_STREAMS = 3
            for i in range(5):
                await connector._ensure_stream(f"EURUSD{i}_otc", 60)
            self.assertLessEqual(len(connector._active_streams), 3)
            self.assertEqual(len(client.stopped_streams), 2)

        asyncio.run(run())

    def test_progressive_backfill_accumulates_from_cache_and_before_cursor(self):
        async def run():
            now_sec = int(time.time())
            client = _MockQuotexClient(now_sec, fail_history=True)
            connector = PyQuotexConnector()
            connector._client = client
            connector._status = "CONNECTED"
            connector._auth_state = "AUTHENTICATED"

            # First fast fetch simulates a thin pair returning only ~26-39 bars
            first = await connector.get_candles(symbol="AXSUSD_otc", market_type="OTC", period=60, limit=120)
            self.assertTrue(first["ok"])
            first_count = first["candleCount"]
            first_earliest = first["candles"][0]["time"]
            self.assertGreater(first_count, 0)

            # Second history call without explicit cursor must step strictly earlier than cached earliest
            second = await connector.get_candles_history(symbol="AXSUSD_otc", market_type="OTC", period=60, limit=120)
            self.assertTrue(second["ok"])
            self.assertGreater(second["candleCount"], first_count)
            self.assertLess(second["candles"][0]["time"], first_earliest)

            # Explicit `before` cursor must fetch strictly older bars and merge without duplicates
            prev_count = second["candleCount"]
            prev_earliest = second["candles"][0]["time"]
            third = await connector.get_candles_history(
                symbol="AXSUSD_otc",
                market_type="OTC",
                period=60,
                limit=240,
                before=prev_earliest - 1,
            )
            self.assertTrue(third["ok"])
            self.assertGreater(third["candleCount"], prev_count)
            self.assertLess(third["candles"][0]["time"], prev_earliest)

            times = [c["time"] for c in third["candles"]]
            self.assertEqual(len(times), len(set(times)))
            self.assertEqual(times, sorted(times))

        asyncio.run(run())

    def test_real_vs_otc_category_isolation_remains_strict(self):
        async def run():
            now_sec = int(time.time())
            connector = PyQuotexConnector()
            connector._client = _MockQuotexClient(now_sec)
            connector._status = "CONNECTED"
            res = await connector.get_candles_history(symbol="EURUSD_otc", market_type="REAL", period=60, limit=60)
            self.assertFalse(res["ok"])
            self.assertEqual(res["qualityStatus"], "INVALID")

        asyncio.run(run())

    def test_preserve_existing_open_protects_green_inverted_hammer(self):
        ts = 1765000020
        official = [{
            "time": ts,
            "open": 1.10000,
            "high": 1.10045,
            "low": 1.09998,
            "close": 1.10002,
            "volume": None,
            "complete": False,
        }]
        mid_bar_rt = [{
            "time": ts,
            "open": 1.10005,
            "high": 1.10046,
            "low": 1.09998,
            "close": 1.10003,
            "volume": None,
            "complete": False,
        }]
        merged = PyQuotexConnector._merge_normalized_candles(
            official,
            mid_bar_rt,
            preserve_existing_open=True,
        )
        self.assertEqual(len(merged), 1)
        self.assertEqual(merged[0]["open"], 1.10000)
        self.assertEqual(merged[0]["close"], 1.10003)
        self.assertEqual(merged[0]["high"], 1.10046)
        self.assertGreater(merged[0]["close"], merged[0]["open"])


if __name__ == "__main__":
    unittest.main()
