"""FastAPI REST & WebSocket service exposing PyQuotex chart data safely."""

from __future__ import annotations

import asyncio
import hmac
import os
from contextlib import asynccontextmanager
from typing import Optional

from dotenv import load_dotenv
from fastapi import Depends, FastAPI, Header, HTTPException, Query, Request, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

load_dotenv()

from connector import PyQuotexConnector  # noqa: E402
from validator import validate_symbol_and_category  # noqa: E402

API_TOKEN = os.getenv("PYQUOTEX_API_TOKEN", "").strip()
REQUIRE_AUTH = os.getenv("PYQUOTEX_REQUIRE_AUTH", "false").strip().lower() == "true"
ALLOWED_ORIGINS = [
    origin.strip()
    for origin in os.getenv("PYQUOTEX_ALLOWED_ORIGINS", "http://localhost:3000,http://127.0.0.1:3000").split(",")
    if origin.strip() and origin.strip() != "*"
]

connector = PyQuotexConnector()


def verify_bearer_token(authorization: Optional[str] = Header(default=None)) -> None:
    """Require constant-time Bearer token check when PYQUOTEX_API_TOKEN is set or required."""
    if not API_TOKEN:
        if REQUIRE_AUTH:
            raise HTTPException(
                status_code=503,
                detail="Service misconfigured: PYQUOTEX_API_TOKEN is required but not set.",
            )
        return
    if not authorization or not authorization.lower().startswith("bearer "):
        raise HTTPException(status_code=401, detail="Missing or invalid Authorization header.")
    supplied = authorization[7:].strip()
    if not hmac.compare_digest(supplied, API_TOKEN):
        raise HTTPException(status_code=403, detail="Forbidden: invalid service token.")


def verify_ws_token(token_header: Optional[str], token_query: Optional[str]) -> bool:
    if not API_TOKEN:
        return not REQUIRE_AUTH
    candidate = ""
    if token_header and token_header.lower().startswith("bearer "):
        candidate = token_header[7:].strip()
    elif token_query:
        candidate = token_query.strip()
    if not candidate:
        return False
    return hmac.compare_digest(candidate, API_TOKEN)


@asynccontextmanager
async def lifespan(_app: FastAPI):
    await connector.start()
    yield
    await connector.stop()


app = FastAPI(
    title="PyQuotex Direct Chart Data Service",
    version="1.0.0",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=ALLOWED_ORIGINS,
    allow_credentials=False,
    allow_methods=["GET", "POST"],
    allow_headers=["Authorization", "Content-Type"],
)


@app.exception_handler(Exception)
async def global_exception_handler(_request: Request, exc: Exception):
    safe_msg = connector._safe_error_text(exc) if hasattr(connector, "_safe_error_text") else "Transient service error."
    return JSONResponse(
        status_code=503,
        content={
            "ok": False,
            "source": "pyquotex",
            "error": safe_msg,
        },
    )


class OtpPayload(BaseModel):
    code: str = Field(..., min_length=4, max_length=12)


@app.get("/health")
async def health():
    return {"ok": True, "service": "pyquotex-chart-data"}


@app.get("/api/pyquotex/status", dependencies=[Depends(verify_bearer_token)])
async def get_status():
    return connector.get_status()


@app.get("/api/pyquotex/markets", dependencies=[Depends(verify_bearer_token)])
async def get_markets(market_type: Optional[str] = Query(default=None, alias="marketType")):
    return await connector.get_markets(market_type=market_type)


@app.get("/api/pyquotex/candles", dependencies=[Depends(verify_bearer_token)])
async def get_candles(
    symbol: str = Query(..., min_length=3, max_length=32),
    market_type: str = Query(..., alias="marketType"),
    period: int = Query(default=60),
    limit: int = Query(default=120, ge=1, le=1000),
):
    err = validate_symbol_and_category(symbol, market_type)
    if err:
        raise HTTPException(status_code=400, detail=err)
    return await connector.get_candles(
        symbol=symbol,
        market_type=market_type,
        period=period,
        limit=limit,
    )


@app.get("/api/pyquotex/candles/history", dependencies=[Depends(verify_bearer_token)])
async def get_candles_history(
    symbol: str = Query(..., min_length=3, max_length=32),
    market_type: str = Query(..., alias="marketType"),
    period: int = Query(default=60),
    limit: int = Query(default=240, ge=1, le=1000),
    before: Optional[int] = Query(default=None, ge=1),
):
    err = validate_symbol_and_category(symbol, market_type)
    if err:
        raise HTTPException(status_code=400, detail=err)
    return await connector.get_candles_history(
        symbol=symbol,
        market_type=market_type,
        period=period,
        limit=limit,
        before=before,
    )


@app.get("/api/pyquotex/price", dependencies=[Depends(verify_bearer_token)])
async def get_price(
    symbol: str = Query(..., min_length=3, max_length=32),
    market_type: str = Query(..., alias="marketType"),
    period: int = Query(default=60),
):
    err = validate_symbol_and_category(symbol, market_type)
    if err:
        raise HTTPException(status_code=400, detail=err)
    return await connector.get_price(symbol=symbol, market_type=market_type, period=period)


@app.get("/api/pyquotex/sentiment", dependencies=[Depends(verify_bearer_token)])
async def get_sentiment(
    symbol: str = Query(..., min_length=3, max_length=32),
    market_type: str = Query(..., alias="marketType"),
    period: int = Query(default=60),
):
    err = validate_symbol_and_category(symbol, market_type)
    if err:
        raise HTTPException(status_code=400, detail=err)
    return await connector.get_sentiment(symbol=symbol, market_type=market_type, period=period)


@app.post("/api/pyquotex/reconnect", dependencies=[Depends(verify_bearer_token)])
async def trigger_reconnect():
    return await connector.reconnect()


@app.post("/api/pyquotex/auth/otp", dependencies=[Depends(verify_bearer_token)])
async def submit_otp(payload: OtpPayload):
    result = await connector.submit_otp(payload.code)
    if not result.get("ok"):
        raise HTTPException(status_code=400, detail=result.get("error", "OTP rejected."))
    return result


@app.post("/api/pyquotex/session-reset", dependencies=[Depends(verify_bearer_token)])
async def reset_session():
    return await connector.reset_session_streams()


@app.websocket("/ws/pyquotex/market")
async def ws_market_stream(
    websocket: WebSocket,
    symbol: str = Query(...),
    market_type: str = Query(..., alias="marketType"),
    period: int = Query(default=60),
    token: Optional[str] = Query(default=None),
):
    auth_header = websocket.headers.get("authorization")
    if not verify_ws_token(auth_header, token):
        await websocket.close(code=1008, reason="Unauthorized")
        return

    err = validate_symbol_and_category(symbol, market_type)
    if err:
        await websocket.accept()
        await websocket.send_json({"type": "error", "error": err})
        await websocket.close(code=1003, reason="Invalid parameters")
        return

    await websocket.accept()
    backoff_sec = 1.0
    last_heartbeat_at = asyncio.get_running_loop().time()
    try:
        while True:
            cycle_start = asyncio.get_running_loop().time()
            try:
                snapshot = await connector.get_realtime_snapshot(
                    symbol=symbol,
                    market_type=market_type,
                    period=period,
                )
                await websocket.send_json(snapshot)
                backoff_sec = 1.0
                now_mono = asyncio.get_running_loop().time()
                if now_mono - last_heartbeat_at >= 20.0:
                    await websocket.send_json(
                        {
                            "type": "heartbeat",
                            "source": "pyquotex",
                            "connected": bool(snapshot.get("connected")),
                            "status": snapshot.get("status", "UNKNOWN"),
                        }
                    )
                    last_heartbeat_at = now_mono
            except WebSocketDisconnect:
                raise
            except Exception:
                try:
                    await websocket.send_json(
                        {
                            "type": "status",
                            "source": "pyquotex",
                            "connected": False,
                            "status": "RECONNECTING",
                            "error": "Transient stream interruption. Retrying automatically.",
                        }
                    )
                except Exception:
                    break
                backoff_sec = min(backoff_sec * 1.5, 15.0)
            elapsed = asyncio.get_running_loop().time() - cycle_start
            await asyncio.sleep(max(0.25, backoff_sec - elapsed))
    except WebSocketDisconnect:
        return
    except Exception:
        try:
            await websocket.close(code=1011)
        except Exception:
            pass
