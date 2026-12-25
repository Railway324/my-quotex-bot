"""Persistent async PyQuotex v1.1.0 chart data connector.

Uses ONLY verified public methods from cleitonleonel/pyquotex (master / v1.1.0):
- Quotex(...)
- set_account_mode("PRACTICE")
- await connect() / check_connect() / reconnect() / close()
- await get_instruments()
- await check_asset_open(asset)
- await get_available_asset(asset, force_open=False)  # NEVER allows OTC fallback on Real!
- await get_candles(asset, end_from_time, offset, period)
- await get_historical_candles(asset, amount_of_seconds, period)
- await start_candles_stream(asset, period) / stop_candles_stream(asset)
- await get_realtime_candles(asset)
- await start_realtime_price(asset, period) / get_realtime_price(asset)
- await start_realtime_sentiment(asset, period) / get_realtime_sentiment(asset)

Security guarantees:
- Credentials stay strictly inside backend environment variables.
- Passwords, cookies, SSID, and session tokens are NEVER logged or returned.
- Demo/PRACTICE verification only; NO automatic order execution methods exposed.
"""

from __future__ import annotations

import asyncio
import logging
import os
import time
from typing import Any, Awaitable, Callable, Dict, List, Optional, Set, Tuple
from urllib.parse import urlparse

from normalizer import (
    PERIOD_LABELS,
    SUPPORTED_PERIODS,
    classify_market_type,
    normalize_candle_collection,
    normalize_instruments,
    normalize_realtime_price,
    normalize_sentiment,
)
from validator import validate_dataset, validate_symbol_and_category

logger = logging.getLogger("pyquotex_connector")

try:
    from curl_cffi.requests import Response as _CurlResponse  # type: ignore[import-not-found]
    if not hasattr(_CurlResponse, "reason_phrase"):
        _CurlResponse.reason_phrase = property(
            lambda self: getattr(self, "reason", None) or f"HTTP {getattr(self, 'status_code', 'unknown')}"
        )
except Exception:
    pass

try:
    from pyquotex.stable_api import Quotex  # type: ignore[import-not-found]
    PYQUOTEX_INSTALLED = True
    PYQUOTEX_IMPORT_ERROR: Optional[str] = None
except Exception as exc:  # pragma: no cover - depends on Python 3.12 runtime
    Quotex = None  # type: ignore[assignment]
    PYQUOTEX_INSTALLED = False
    PYQUOTEX_IMPORT_ERROR = f"pyquotex package unavailable: {type(exc).__name__}"


class PyQuotexConnector:
    def __init__(self) -> None:
        self._email = os.getenv("QUOTEX_EMAIL", "").strip()
        self._password = os.getenv("QUOTEX_PASSWORD", "").strip()
        raw_host = os.getenv("QUOTEX_HOST", "").strip()
        if raw_host:
            parsed_host = urlparse(raw_host if "://" in raw_host else f"https://{raw_host}")
            self._host = parsed_host.hostname or raw_host.split("/")[0]
        else:
            self._host = None
        self._proxy = os.getenv("QUOTEX_PROXY", "").strip() or None
        self._ssid = os.getenv("QUOTEX_SSID", "").strip() or None
        self._user_agent = os.getenv(
            "QUOTEX_USER_AGENT",
            "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36",
        ).strip()
        self._account_mode = (os.getenv("QUOTEX_ACCOUNT_MODE", "PRACTICE") or "PRACTICE").strip().upper()
        if self._account_mode != "PRACTICE":
            # Enforce demo verification safety until explicitly opted in externally
            logger.warning("Forcing QUOTEX_ACCOUNT_MODE=PRACTICE for read-only chart data verification.")
            self._account_mode = "PRACTICE"
        self._user_data_dir = os.getenv("QUOTEX_USER_DATA_DIR", "./session_data").strip()

        self._client: Any = None
        self._connect_lock = asyncio.Lock()
        self._state_lock = asyncio.Lock()
        self._candle_lock = asyncio.Lock()
        self._asset_verify_lock = asyncio.Lock()

        self._status: str = "DISCONNECTED"
        self._auth_state: str = "NOT_CONFIGURED" if not (self._ssid or (self._email and self._password)) else "IDLE"
        self._last_error: Optional[str] = None
        self._last_connected_at_ms: Optional[int] = None
        self._last_update_at_ms: Optional[int] = None
        self._last_data_at_ms: Optional[int] = None
        self._reconnect_attempts: int = 0
        self._otp_required: bool = False
        self._otp_future: Optional[asyncio.Future[str]] = None
        self._otp_hint: Optional[str] = None

        self._reconnect_task: Optional[asyncio.Task[None]] = None
        self._shutdown_event = asyncio.Event()
        self._active_streams: Set[Tuple[str, int]] = set()
        self._active_streams_last_used_ms: Dict[Tuple[str, int], int] = {}
        self._MAX_ACTIVE_STREAMS: int = 24
        self._realtime_last_seen_ms: Dict[str, int] = {}
        self._instruments_cache: List[Dict[str, Any]] = []
        self._instruments_cached_at_ms: int = 0
        self._availability_cache: Dict[str, Dict[str, bool]] = {}
        self._asset_verify_cache: Dict[Tuple[str, str], Tuple[int, bool, Optional[str]]] = {}
        self._candle_cache: Dict[Tuple[str, int], List[Dict[str, Any]]] = {}
        self._MAX_CACHE_KEYS: int = 160
        self._MAX_CACHED_CANDLES: int = 480

    @property
    def credentials_configured(self) -> bool:
        return bool(self._ssid or (self._email and self._password))

    def _safe_error_text(self, message: Any) -> str:
        """Strip any accidental email/password/token echoes from library error messages."""
        text = str(message or "Unknown Quotex error")
        if self._email:
            text = text.replace(self._email, "[redacted-email]")
        if self._password:
            text = text.replace(self._password, "[redacted-password]")
        if self._proxy:
            text = text.replace(self._proxy, "[redacted-proxy]")
        if self._ssid:
            text = text.replace(self._ssid, "[redacted-ssid]")
        for sensitive in ("ssid=", "\"ssid\"", "cookie:", "set-cookie", "authorization:", "bearer ", "token="):
            if sensitive in text.lower():
                return "Authentication or session error (details redacted for security)."
        if "HTTP 403" in text or "Cloudflare" in text:
            return (
                "HTTP 403: Quotex/Cloudflare blocked this server's login page. "
                "Set QUOTEX_SSID (preferred), QUOTEX_HOST=qxbroker.com, or QUOTEX_PROXY in Render Environment."
            )
        return text[:240]

    async def _on_otp_callback(self) -> str:
        """Pause connection attempt safely until an OTP code is posted via /api/pyquotex/auth/otp."""
        loop = asyncio.get_running_loop()
        self._otp_required = True
        self._status = "OTP_REQUIRED"
        self._auth_state = "OTP_REQUIRED"
        self._otp_hint = "Quotex requested a 2FA/OTP verification code. Submit it securely to continue."
        self._otp_future = loop.create_future()
        try:
            code = await asyncio.wait_for(self._otp_future, timeout=180.0)
            return code
        except asyncio.TimeoutError:
            self._last_error = "OTP verification timed out after 180 seconds."
            self._auth_state = "AUTH_FAILED"
            raise
        finally:
            self._otp_required = False
            self._otp_hint = None
            self._otp_future = None

    async def submit_otp(self, code: str) -> Dict[str, Any]:
        clean = (code or "").strip()
        if not clean or len(clean) > 12 or not clean.isalnum():
            return {"ok": False, "error": "OTP code must be a short alphanumeric value."}
        if not self._otp_required or self._otp_future is None or self._otp_future.done():
            return {"ok": False, "error": "No OTP challenge is currently pending."}
        self._otp_future.set_result(clean)
        return {"ok": True, "message": "OTP code submitted to active authentication challenge."}

    async def start(self) -> None:
        self._shutdown_event.clear()
        if not PYQUOTEX_INSTALLED:
            self._status = "LIBRARY_MISSING"
            self._last_error = PYQUOTEX_IMPORT_ERROR
            return
        if not self.credentials_configured:
            self._status = "NOT_CONFIGURED"
            self._last_error = "QUOTEX_EMAIL and QUOTEX_PASSWORD are not set in backend environment variables."
            return
        asyncio.create_task(self.connect())
        if self._reconnect_task is None or self._reconnect_task.done():
            self._reconnect_task = asyncio.create_task(self._monitor_loop())

    async def stop(self) -> None:
        self._shutdown_event.set()
        if self._reconnect_task and not self._reconnect_task.done():
            self._reconnect_task.cancel()
        await self.disconnect()

    async def connect(self) -> Tuple[bool, str]:
        async with self._connect_lock:
            if not PYQUOTEX_INSTALLED:
                self._status = "LIBRARY_MISSING"
                self._last_error = PYQUOTEX_IMPORT_ERROR
                return False, self._last_error or "pyquotex not installed"

            if not self.credentials_configured:
                self._status = "NOT_CONFIGURED"
                self._auth_state = "NOT_CONFIGURED"
                self._last_error = "QUOTEX_EMAIL and QUOTEX_PASSWORD are required on the backend."
                return False, self._last_error

            self._status = "CONNECTING"
            self._auth_state = "AUTHENTICATING"
            self._last_error = None
            try:
                client = Quotex(
                    email=self._email,
                    password=self._password,
                    host=self._host,
                    lang="en",
                    user_data_dir=self._user_data_dir,
                    asset_default="EURUSD",
                    period_default=60,
                    proxies=self._proxy,
                    on_otp_callback=self._on_otp_callback,
                )
                client.set_account_mode(self._account_mode)
                if self._ssid:
                    client.set_session(user_agent=self._user_agent, ssid=self._ssid)
                connected, reason = await asyncio.wait_for(client.connect(), timeout=200.0)
                if not connected:
                    self._client = None
                    is_auth_err = "auth" in str(reason).lower() or "pass" in str(reason).lower() or "login" in str(reason).lower()
                    self._status = "AUTH_FAILED" if is_auth_err else "DISCONNECTED"
                    self._auth_state = "AUTH_FAILED" if is_auth_err else "DISCONNECTED"
                    self._last_error = self._safe_error_text(reason or "Quotex connection failed.")
                    return False, self._last_error

                self._client = client
                self._status = "CONNECTED"
                self._auth_state = "AUTHENTICATED"
                self._reconnect_attempts = 0
                now_ms = int(time.time() * 1000)
                self._last_connected_at_ms = now_ms
                self._last_update_at_ms = now_ms
                self._last_error = None
                await self._resubscribe_active_streams()
                return True, "Connected to Quotex demo data feed."
            except Exception as exc:
                self._client = None
                self._status = "DISCONNECTED"
                if self._auth_state != "OTP_REQUIRED":
                    self._auth_state = "DISCONNECTED"
                self._last_error = self._safe_error_text(exc)
                return False, self._last_error

    async def _resubscribe_active_streams(self) -> None:
        """Restore active candle streams automatically after a reconnect."""
        if self._client is None or not self._active_streams:
            return
        restored: Set[Tuple[str, int]] = set()
        for sym, period in list(self._active_streams)[: self._MAX_ACTIVE_STREAMS]:
            try:
                m_type = classify_market_type(sym)
                ok, _ = await self._verify_asset_no_fallback(sym, m_type)
                if ok:
                    await asyncio.wait_for(self._client.start_candles_stream(sym, period), timeout=2.5)
                    restored.add((sym, period))
                    self._active_streams_last_used_ms[(sym, period)] = int(time.time() * 1000)
            except Exception:
                continue
        self._active_streams = restored

    async def disconnect(self, preserve_streams: bool = False) -> None:
        async with self._connect_lock:
            if self._client is not None:
                try:
                    await asyncio.wait_for(self._client.close(), timeout=3.0)
                except Exception:
                    pass
                self._client = None
            if not preserve_streams:
                self._active_streams.clear()
                self._active_streams_last_used_ms.clear()
                self._candle_cache.clear()
            self._asset_verify_cache.clear()
            self._status = "DISCONNECTED"
            if self._auth_state == "AUTHENTICATED":
                self._auth_state = "DISCONNECTED"

    async def reconnect(self) -> Dict[str, Any]:
        self._reconnect_attempts += 1
        self._asset_verify_cache.clear()
        if self._client is not None:
            try:
                self._status = "RECONNECTING"
                await asyncio.wait_for(self._client.reconnect(), timeout=10.0)
                if await asyncio.wait_for(self._client.check_connect(), timeout=3.0):
                    self._status = "CONNECTED"
                    self._auth_state = "AUTHENTICATED"
                    self._reconnect_attempts = 0
                    self._last_connected_at_ms = int(time.time() * 1000)
                    self._last_error = None
                    await self._resubscribe_active_streams()
                    return self.get_status()
            except Exception as exc:
                self._last_error = self._safe_error_text(exc)
        await self.disconnect(preserve_streams=True)
        await self.connect()
        return self.get_status()

    async def reset_session_streams(self) -> Dict[str, Any]:
        """Stop ephemeral candle streams on session exit to keep Render light while staying connected."""
        stopped = 0
        if self._client is not None:
            for sym, period in list(self._active_streams):
                try:
                    await asyncio.wait_for(self._client.stop_candles_stream(sym, period), timeout=1.5)
                    stopped += 1
                except Exception:
                    try:
                        await asyncio.wait_for(self._client.stop_candles_stream(sym), timeout=1.5)
                        stopped += 1
                    except Exception:
                        pass
        self._active_streams.clear()
        self._active_streams_last_used_ms.clear()
        self._realtime_last_seen_ms.clear()
        self._asset_verify_cache.clear()
        self._candle_cache.clear()
        return {"ok": True, "stoppedStreams": stopped}

    async def _is_connected_live(self) -> bool:
        if self._client is None:
            return False
        try:
            ok = bool(await asyncio.wait_for(self._client.check_connect(), timeout=2.0))
            if ok:
                self._status = "CONNECTED"
                self._auth_state = "AUTHENTICATED"
            elif self._status == "CONNECTED":
                self._status = "DISCONNECTED"
                self._auth_state = "DISCONNECTED"
            return ok
        except Exception:
            self._status = "DISCONNECTED"
            self._auth_state = "DISCONNECTED"
            return False

    async def _monitor_loop(self) -> None:
        backoff_sec = 30.0
        while not self._shutdown_event.is_set():
            try:
                await asyncio.sleep(backoff_sec)
                if self._shutdown_event.is_set() or self._otp_required:
                    continue
                if not await self._is_connected_live():
                    self._status = "RECONNECTING"
                    self._reconnect_attempts += 1
                    ok, _ = await self.connect()
                    backoff_sec = 15.0 if ok else min(backoff_sec * 1.5, 180.0)
                else:
                    backoff_sec = 15.0
            except asyncio.CancelledError:
                break
            except Exception as exc:
                self._last_error = self._safe_error_text(exc)
                backoff_sec = min(backoff_sec * 1.5, 180.0)

    def get_status(self) -> Dict[str, Any]:
        now_ms = int(time.time() * 1000)
        data_available = self._last_data_at_ms is not None and (now_ms - self._last_data_at_ms) <= 180_000
        return {
            "provider": "pyquotex",
            "libraryInstalled": PYQUOTEX_INSTALLED,
            "credentialsConfigured": self.credentials_configured,
            "authState": self._auth_state,
            "accountMode": self._account_mode,
            "orderExecutionEnabled": False,
            "status": self._status,
            "connected": self._status == "CONNECTED" and self._client is not None,
            "dataAvailable": data_available,
            "lastDataAt": self._last_data_at_ms,
            "reconnectAttempts": self._reconnect_attempts,
            "otpRequired": self._otp_required,
            "otpHint": self._otp_hint,
            "lastConnectedAt": self._last_connected_at_ms,
            "lastUpdateAt": self._last_update_at_ms,
            "activeStreamCount": len(self._active_streams),
            "supportedPeriods": list(SUPPORTED_PERIODS),
            "error": self._last_error,
        }

    async def get_markets(self, market_type: Optional[str] = None) -> Dict[str, Any]:
        if not await self._is_connected_live():
            return {
                "ok": False,
                "source": "pyquotex",
                "status": self._status,
                "error": self._last_error or "Quotex connection is not active.",
                "realMarkets": [],
                "otcMarkets": [],
            }

        now_ms = int(time.time() * 1000)
        if not self._instruments_cache or (now_ms - self._instruments_cached_at_ms) > 30_000:
            try:
                raw_instruments = await asyncio.wait_for(self._client.get_instruments(), timeout=5.0)
                parsed = normalize_instruments(raw_instruments)
                if parsed:
                    self._instruments_cache = parsed
                    self._instruments_cached_at_ms = now_ms
                    self._last_update_at_ms = now_ms
            except Exception as exc:
                self._last_error = self._safe_error_text(exc)
                if not self._instruments_cache:
                    return {
                        "ok": False,
                        "source": "pyquotex",
                        "status": self._status,
                        "error": self._last_error or "Failed to fetch live Quotex instruments.",
                        "realMarkets": [],
                        "otcMarkets": [],
                    }

        real_markets = [m for m in self._instruments_cache if m["marketType"] == "REAL"]
        otc_markets = [m for m in self._instruments_cache if m["marketType"] == "OTC"]

        filter_type = (market_type or "").strip().upper()
        if filter_type == "REAL":
            otc_markets = []
        elif filter_type == "OTC":
            real_markets = []

        return {
            "ok": True,
            "source": "pyquotex",
            "status": self._status,
            "realMarkets": real_markets,
            "otcMarkets": otc_markets,
            "realCount": len(real_markets),
            "otcCount": len(otc_markets),
            "updatedAt": self._instruments_cached_at_ms,
        }

    async def _verify_asset_no_fallback(self, symbol: str, market_type: str) -> Tuple[bool, Optional[str]]:
        err = validate_symbol_and_category(symbol, market_type)
        if err:
            return False, err

        cache_key = (symbol, market_type.upper())
        now_ms = int(time.time() * 1000)
        cached = self._asset_verify_cache.get(cache_key)
        if cached is not None:
            cached_at_ms, cached_ok, cached_err = cached
            ttl_ms = 20_000 if cached_ok else 5_000
            if now_ms - cached_at_ms < ttl_ms:
                return cached_ok, cached_err

        async with self._asset_verify_lock:
            now_ms = int(time.time() * 1000)
            cached = self._asset_verify_cache.get(cache_key)
            if cached is not None:
                cached_at_ms, cached_ok, cached_err = cached
                ttl_ms = 20_000 if cached_ok else 5_000
                if now_ms - cached_at_ms < ttl_ms:
                    return cached_ok, cached_err

            # STRICT: force_open=False so PyQuotex NEVER silently switches Real Market to *_otc!
            try:
                resolved_name, asset_data = await asyncio.wait_for(
                    self._client.get_available_asset(symbol, force_open=False),
                    timeout=3.0,
                )
            except Exception as exc:
                err_msg = f"Asset availability check timed out or failed for '{symbol}': {self._safe_error_text(exc)}"
                self._asset_verify_cache[cache_key] = (now_ms, False, err_msg)
                return False, err_msg

            if not resolved_name or not asset_data:
                err_msg = f"Asset '{symbol}' is not available in PyQuotex instruments."
                self._asset_verify_cache[cache_key] = (now_ms, False, err_msg)
                return False, err_msg

            resolved_type = classify_market_type(str(resolved_name))
            if resolved_type != market_type.upper():
                err_msg = (
                    f"Rejected unexpected category switch: requested {market_type}, "
                    f"library returned '{resolved_name}' ({resolved_type})."
                )
                self._asset_verify_cache[cache_key] = (now_ms, False, err_msg)
                return False, err_msg

            try:
                _, open_info = await asyncio.wait_for(self._client.check_asset_open(symbol), timeout=3.0)
            except Exception as exc:
                err_msg = f"Asset open-state check failed for '{symbol}': {self._safe_error_text(exc)}"
                self._asset_verify_cache[cache_key] = (now_ms, False, err_msg)
                return False, err_msg

            is_open = bool(open_info[2]) if isinstance(open_info, (list, tuple)) and len(open_info) >= 3 else False
            if not is_open:
                err_msg = f"Asset '{symbol}' is currently closed on Quotex."
                self._asset_verify_cache[cache_key] = (now_ms, False, err_msg)
                return False, err_msg

            self._asset_verify_cache[cache_key] = (now_ms, True, None)
            return True, None

    @staticmethod
    def _merge_normalized_candles(
        *batches: List[Dict[str, Any]],
        limit: int = 480,
        preserve_existing_open: bool = False,
    ) -> List[Dict[str, Any]]:
        """Deduplicate normalized candles by aligned Unix start time and sort ascending."""
        by_time: Dict[int, Dict[str, Any]] = {}
        for batch in batches:
            if not batch:
                continue
            for bar in batch:
                ts = bar.get("time")
                if not isinstance(ts, int):
                    continue
                existing = by_time.get(ts)
                if existing is None:
                    by_time[ts] = dict(bar)
                else:
                    merged_bar = dict(bar)
                    if preserve_existing_open:
                        merged_bar["open"] = existing["open"]
                        if existing.get("complete") and not merged_bar.get("complete"):
                            merged_bar["close"] = existing["close"]
                            merged_bar["high"] = existing["high"]
                            merged_bar["low"] = existing["low"]
                            merged_bar["complete"] = True
                        else:
                            merged_bar["high"] = max(existing["high"], merged_bar["high"], merged_bar["open"], merged_bar["close"])
                            merged_bar["low"] = min(existing["low"], merged_bar["low"], merged_bar["open"], merged_bar["close"])
                    if merged_bar.get("volume") is None and existing.get("volume") is not None:
                        merged_bar["volume"] = existing["volume"]
                    by_time[ts] = merged_bar
        ordered = sorted(by_time.values(), key=lambda c: int(c["time"]))
        if limit > 0 and len(ordered) > limit:
            ordered = ordered[-limit:]
        return ordered

    def _store_candle_cache(
        self,
        symbol: str,
        period: int,
        candles: List[Dict[str, Any]],
    ) -> List[Dict[str, Any]]:
        key = (symbol, period)
        existing = self._candle_cache.pop(key, [])
        merged = self._merge_normalized_candles(existing, candles, limit=self._MAX_CACHED_CANDLES)
        if merged:
            self._candle_cache[key] = merged
            while len(self._candle_cache) > self._MAX_CACHE_KEYS:
                oldest_key = next(iter(self._candle_cache))
                self._candle_cache.pop(oldest_key, None)
        return merged

    async def _ensure_stream(self, symbol: str, period: int) -> None:
        stream_key = (symbol, period)
        now_ms = int(time.time() * 1000)
        self._active_streams_last_used_ms[stream_key] = now_ms
        if stream_key in self._active_streams or self._client is None:
            return
        while len(self._active_streams) >= self._MAX_ACTIVE_STREAMS:
            oldest_key = min(
                self._active_streams,
                key=lambda k: self._active_streams_last_used_ms.get(k, 0),
            )
            self._active_streams.discard(oldest_key)
            self._active_streams_last_used_ms.pop(oldest_key, None)
            try:
                await asyncio.wait_for(
                    self._client.stop_candles_stream(oldest_key[0], oldest_key[1]),
                    timeout=1.0,
                )
            except Exception:
                pass
        try:
            await asyncio.wait_for(self._client.start_candles_stream(symbol, period), timeout=2.5)
            self._active_streams.add(stream_key)
        except Exception:
            pass

    async def _fetch_candles_internal(
        self,
        *,
        symbol: str,
        market_type: str,
        period: int = 60,
        limit: int = 120,
        deep_history: bool = False,
        before: Optional[int] = None,
    ) -> Dict[str, Any]:
        err = validate_symbol_and_category(symbol, market_type)
        if err:
            return {"ok": False, "error": err, "qualityStatus": "INVALID", "candles": []}
        if period not in SUPPORTED_PERIODS:
            return {
                "ok": False,
                "error": f"Unsupported period {period}s. Allowed: {list(SUPPORTED_PERIODS)}.",
                "qualityStatus": "INVALID",
                "candles": [],
            }

        connected = await self._is_connected_live()
        if not connected:
            return {
                "ok": False,
                "source": "pyquotex",
                "symbol": symbol,
                "marketType": market_type.upper(),
                "period": period,
                "qualityStatus": "DISCONNECTED",
                "error": self._last_error or "Quotex connection is not active.",
                "candles": [],
            }

        asset_ok, asset_err = await self._verify_asset_no_fallback(symbol, market_type)
        if not asset_ok:
            return {
                "ok": False,
                "source": "pyquotex",
                "symbol": symbol,
                "marketType": market_type.upper(),
                "period": period,
                "qualityStatus": "MARKET_UNAVAILABLE",
                "error": asset_err,
                "candles": [],
            }

        bounded_limit = max(1, min(limit, 1000))
        collected: List[Dict[str, Any]] = []
        working: List[Dict[str, Any]] = []
        merged_session: List[Dict[str, Any]] = []
        now_sec = int(time.time())
        recv_ms = int(time.time() * 1000)
        initial_count = 0

        async with self._candle_lock:
            cached_existing = self._candle_cache.get((symbol, period), [])
            now_sec = int(time.time())
            recv_ms = int(time.time() * 1000)
            # When cache is already warm (>=180) on a normal poll, fetch only the missing tail gap (25..60 bars)
            if before is None:
                if not deep_history and len(cached_existing) >= 180:
                    gap_bars = max(0, (now_sec - int(cached_existing[-1]["time"])) // max(period, 1))
                    primary_count = min(bounded_limit, max(25, min(60, gap_bars + 8)))
                else:
                    primary_count = min(bounded_limit, 180) if not deep_history else min(bounded_limit, 240)
                raw_candles: Any = []
                try:
                    raw_candles = await asyncio.wait_for(
                        self._client.get_candles(symbol, now_sec, primary_count * period, period),
                        timeout=4.5,
                    )
                except Exception as exc:
                    self._last_error = self._safe_error_text(exc)
                    raw_candles = []

                collected = normalize_candle_collection(
                    raw_candles,
                    period=period,
                    received_at_ms=recv_ms,
                    server_now_sec=now_sec,
                )
                collected = self._merge_normalized_candles(collected, limit=self._MAX_CACHED_CANDLES)
                initial_count = len(collected)

                # Merge any live forming tick/bar currently buffered in PyQuotex's realtime stream
                stream_key = (symbol, period)
                if stream_key in self._active_streams and hasattr(self._client, "get_realtime_candles"):
                    try:
                        raw_rt = await asyncio.wait_for(self._client.get_realtime_candles(symbol), timeout=1.2)
                        rt_norm = normalize_candle_collection(
                            raw_rt,
                            period=period,
                            received_at_ms=recv_ms,
                            server_now_sec=now_sec,
                        )
                        if rt_norm:
                            collected = self._merge_normalized_candles(
                                collected,
                                rt_norm,
                                limit=self._MAX_CACHED_CANDLES,
                                preserve_existing_open=True,
                            )
                    except Exception:
                        pass
            else:
                primary_count = min(bounded_limit, 120)

            # CRITICAL: Always start backward cursor from the EARLIEST cached+fresh bar so repeated calls
            # strictly walk deeper into real history instead of re-fetching the exact same 11-25 bars!
            working = self._merge_normalized_candles(
                cached_existing,
                collected,
                limit=self._MAX_CACHED_CANDLES,
            )
            target_bars = bounded_limit if deep_history else min(bounded_limit, 180)
            needs_backfill = len(working) < target_bars or (before is not None)

            if needs_backfill:
                loop_start = time.monotonic()
                max_budget_sec = 9.0 if deep_history else 3.2

                # 1. Try library's get_historical_candles when available and caller didn't ask for an explicit cursor
                if deep_history and before is None and len(working) < target_bars and hasattr(self._client, "get_historical_candles"):
                    try:
                        hist_seconds = min(bounded_limit, 400) * period
                        raw_hist = await asyncio.wait_for(
                            self._client.get_historical_candles(symbol, hist_seconds, period),
                            timeout=4.2,
                        )
                        hist_norm = normalize_candle_collection(
                            raw_hist,
                            period=period,
                            received_at_ms=recv_ms,
                            server_now_sec=now_sec,
                        )
                        if hist_norm:
                            working = self._merge_normalized_candles(
                                hist_norm,
                                working,
                                limit=self._MAX_CACHED_CANDLES,
                            )
                    except Exception:
                        pass

                # 2. Bounded backward cursor stepping strictly older than earliest known timestamp
                max_chunks = 12 if deep_history else 6
                earliest_ts: Optional[int] = int(working[0]["time"]) if working else None
                if before is not None and (earliest_ts is None or before < earliest_ts):
                    cursor_end = int(before)
                    earliest_ts = int(before) + 1
                else:
                    cursor_end = (earliest_ts - 1) if earliest_ts is not None else (now_sec - primary_count * period)

                for _ in range(max_chunks):
                    if len(working) >= target_bars and before is None:
                        break
                    if (time.monotonic() - loop_start) >= max_budget_sec:
                        break

                    remaining_needed = max(30, target_bars - len(working))
                    chunk_bars = min(150, remaining_needed)
                    chunk_span_sec = chunk_bars * period
                    try:
                        extra_raw = await asyncio.wait_for(
                            self._client.get_candles(symbol, cursor_end, chunk_span_sec, period),
                            timeout=3.0,
                        )
                    except Exception:
                        break

                    extra_norm = normalize_candle_collection(
                        extra_raw,
                        period=period,
                        received_at_ms=recv_ms,
                        server_now_sec=now_sec,
                    )
                    if not extra_norm:
                        break

                    extra_norm = self._merge_normalized_candles(extra_norm, limit=self._MAX_CACHED_CANDLES)
                    chunk_earliest = int(extra_norm[0]["time"])

                    # Stop only if zero strictly older bars were discovered
                    if earliest_ts is not None and chunk_earliest >= earliest_ts:
                        break

                    working = self._merge_normalized_candles(
                        extra_norm,
                        working,
                        limit=self._MAX_CACHED_CANDLES,
                    )
                    earliest_ts = int(working[0]["time"]) if working else chunk_earliest
                    cursor_end = earliest_ts - 1

            merged_session = self._store_candle_cache(symbol, period, working) if working else cached_existing

        # Keep stream subscription outside _candle_lock so it never blocks candle reads
        await self._ensure_stream(symbol, period)

        candles = merged_session[-bounded_limit:] if merged_session else []

        # Track per-timeframe availability truthfully
        tf_map = self._availability_cache.setdefault(symbol, {})
        tf_map[PERIOD_LABELS[period]] = len(candles) > 0

        if candles:
            self._last_update_at_ms = recv_ms
            self._last_data_at_ms = recv_ms

        validation = validate_dataset(
            symbol=symbol,
            market_type=market_type,
            period=period,
            candles=candles,
            connection_active=connected,
            realtime_active=(symbol, period) in self._active_streams,
            last_realtime_at_ms=self._realtime_last_seen_ms.get(symbol),
            server_now_sec=now_sec,
        )

        latest = candles[-1] if candles else None
        return {
            "ok": True,
            "source": "pyquotex",
            "symbol": symbol,
            "marketType": market_type.upper(),
            "period": period,
            "timeframe": PERIOD_LABELS[period],
            "currentPrice": latest["close"] if latest else None,
            "latestCandle": latest,
            "volumeAvailable": any(c.get("volume") is not None for c in candles),
            "candleCount": len(candles),
            "historyBackfilled": len(candles) > initial_count,
            "timeframeAvailability": {
                PERIOD_LABELS[p]: tf_map.get(PERIOD_LABELS[p])
                for p in SUPPORTED_PERIODS
            },
            "validation": validation,
            "candles": candles,
            "receivedAtTimestamp": recv_ms,
        }

    async def get_candles(
        self,
        *,
        symbol: str,
        market_type: str,
        period: int = 60,
        limit: int = 120,
    ) -> Dict[str, Any]:
        try:
            return await self._fetch_candles_internal(
                symbol=symbol,
                market_type=market_type,
                period=period,
                limit=limit,
                deep_history=False,
            )
        except Exception as exc:
            err_text = self._safe_error_text(exc)
            self._last_error = err_text
            return {
                "ok": False,
                "source": "pyquotex",
                "symbol": symbol,
                "marketType": market_type.upper(),
                "period": period,
                "qualityStatus": "ERROR",
                "error": err_text,
                "candles": [],
            }

    async def get_candles_history(
        self,
        *,
        symbol: str,
        market_type: str,
        period: int = 60,
        limit: int = 240,
        before: Optional[int] = None,
    ) -> Dict[str, Any]:
        try:
            return await self._fetch_candles_internal(
                symbol=symbol,
                market_type=market_type,
                period=period,
                limit=limit,
                deep_history=True,
                before=before,
            )
        except Exception as exc:
            err_text = self._safe_error_text(exc)
            self._last_error = err_text
            return {
                "ok": False,
                "source": "pyquotex",
                "symbol": symbol,
                "marketType": market_type.upper(),
                "period": period,
                "qualityStatus": "ERROR",
                "error": err_text,
                "candles": [],
            }

    async def get_price(self, *, symbol: str, market_type: str, period: int = 60) -> Dict[str, Any]:
        err = validate_symbol_and_category(symbol, market_type)
        if err:
            return {"ok": False, "error": err}
        if not await self._is_connected_live():
            return {"ok": False, "status": self._status, "error": self._last_error or "Not connected."}

        asset_ok, asset_err = await self._verify_asset_no_fallback(symbol, market_type)
        if not asset_ok:
            return {"ok": False, "error": asset_err}

        try:
            await asyncio.wait_for(self._client.start_realtime_price(symbol, period), timeout=2.5)
            raw_price = await asyncio.wait_for(self._client.get_realtime_price(symbol), timeout=2.5)
        except Exception as exc:
            return {
                "ok": False,
                "source": "pyquotex",
                "symbol": symbol,
                "marketType": market_type.upper(),
                "error": f"Realtime price unavailable: {self._safe_error_text(exc)}",
            }

        recv_ms = int(time.time() * 1000)
        normalized = normalize_realtime_price(raw_price, symbol, received_at_ms=recv_ms)
        if normalized is None:
            return {
                "ok": False,
                "source": "pyquotex",
                "symbol": symbol,
                "marketType": market_type.upper(),
                "error": "No realtime price tick available yet.",
            }
        self._realtime_last_seen_ms[symbol] = recv_ms
        self._last_update_at_ms = recv_ms
        return {"ok": True, **normalized}

    async def get_sentiment(self, *, symbol: str, market_type: str, period: int = 60) -> Dict[str, Any]:
        err = validate_symbol_and_category(symbol, market_type)
        if err:
            return {"ok": False, "error": err}
        if not await self._is_connected_live():
            return {"ok": False, "status": self._status, "error": self._last_error or "Not connected."}

        asset_ok, asset_err = await self._verify_asset_no_fallback(symbol, market_type)
        if not asset_ok:
            return {"ok": False, "error": asset_err}

        try:
            await asyncio.wait_for(self._client.start_realtime_sentiment(symbol, period), timeout=2.5)
            raw_sent = await asyncio.wait_for(self._client.get_realtime_sentiment(symbol), timeout=2.5)
        except Exception as exc:
            return {
                "ok": False,
                "source": "pyquotex",
                "symbol": symbol,
                "marketType": market_type.upper(),
                "isExchangeVolume": False,
                "error": f"Trader sentiment unavailable: {self._safe_error_text(exc)}",
            }

        recv_ms = int(time.time() * 1000)
        normalized = normalize_sentiment(raw_sent, symbol, received_at_ms=recv_ms)
        if normalized is None:
            return {
                "ok": False,
                "source": "pyquotex",
                "symbol": symbol,
                "marketType": market_type.upper(),
                "isExchangeVolume": False,
                "error": "Trader sentiment unavailable for this market.",
            }
        return {"ok": True, **normalized}

    async def get_realtime_snapshot(self, *, symbol: str, market_type: str, period: int = 60) -> Dict[str, Any]:
        """Single poll frame for WebSocket push consumers using get_realtime_candles(asset)."""
        if not await self._is_connected_live():
            return {
                "type": "status",
                "source": "pyquotex",
                "connected": False,
                "status": self._status,
                "error": self._last_error or "Disconnected",
                "timestamp": int(time.time() * 1000),
            }

        stream_key = (symbol, period)
        if stream_key not in self._active_streams:
            asset_ok, asset_err = await self._verify_asset_no_fallback(symbol, market_type)
            if not asset_ok:
                return {
                    "type": "error",
                    "source": "pyquotex",
                    "symbol": symbol,
                    "marketType": market_type.upper(),
                    "error": asset_err,
                    "timestamp": int(time.time() * 1000),
                }
            await self._ensure_stream(symbol, period)

        try:
            # Verified v1.1.0 signature: get_realtime_candles(asset) accepts ONLY asset
            raw_rt = await asyncio.wait_for(self._client.get_realtime_candles(symbol), timeout=2.5)
        except Exception as exc:
            return {
                "type": "status",
                "source": "pyquotex",
                "symbol": symbol,
                "marketType": market_type.upper(),
                "connected": True,
                "status": "RETRYING",
                "error": f"Transient snapshot timeout: {self._safe_error_text(exc)}",
                "timestamp": int(time.time() * 1000),
            }

        recv_ms = int(time.time() * 1000)
        candles = normalize_candle_collection(raw_rt, period=period, received_at_ms=recv_ms)
        candles = self._merge_normalized_candles(candles, limit=60)
        if candles:
            self._store_candle_cache(symbol, period, candles)
        latest = candles[-1] if candles else None
        if latest:
            self._realtime_last_seen_ms[symbol] = recv_ms
            self._last_update_at_ms = recv_ms
            self._last_data_at_ms = recv_ms

        return {
            "type": "market_update",
            "source": "pyquotex",
            "symbol": symbol,
            "marketType": market_type.upper(),
            "period": period,
            "connected": True,
            "status": self._status,
            "currentPrice": latest["close"] if latest else None,
            "latestCandle": latest,
            "receivedAtTimestamp": recv_ms,
        }
