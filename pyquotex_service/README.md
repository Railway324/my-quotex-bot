# PyQuotex Direct Chart Data Service (Python 3.12+)

Standalone FastAPI service wrapping [`cleitonleonel/pyquotex`](https://github.com/cleitonleonel/pyquotex) strictly as a **read-only Quotex chart data provider** for the Quotex AI Signal Engine.

## Entry Point & Startup Command

- **Entry point**: `pyquotex_service/main.py` (`app`)
- **Dependencies**: `pyquotex_service/requirements.txt` (Python 3.12+ Docker image)
- **Startup command**:
  ```bash
  uvicorn main:app --host 0.0.0.0 --port ${PORT:-8001} --proxy-headers --ws-ping-interval 20 --ws-ping-timeout 20
  ```
- **Health check**: `GET /health`

## Deploy on Render (Blueprint Included)

1. Push this repository to GitHub.
2. In Render, choose **New -> Blueprint** and select this repository (reads `/render.yaml`).
3. Render automatically creates `pyquotex-chart-service` using Docker and **auto-generates a secure random `PYQUOTEX_API_TOKEN`** (`generateValue: true`).
4. Enter these environment variables in Render:
   - `QUOTEX_EMAIL` — your Quotex demo account email
   - `QUOTEX_PASSWORD` — your Quotex demo account password
   - `PYQUOTEX_ALLOWED_ORIGINS` — your AI Studio app URL (comma-separated, never `*`)
5. Wait until Render shows **Live**, then copy:
   - The public HTTPS URL (e.g. `https://<your-service>.onrender.com`) -> set as `PYQUOTEX_SERVICE_URL` in AI Studio Secrets.
   - The generated `PYQUOTEX_API_TOKEN` value -> set as `PYQUOTEX_API_TOKEN` in AI Studio Secrets.
6. Keep `PYQUOTEX_ENABLED=true` in AI Studio Secrets and restart/refresh the app.

## Deploy on Railway (`railway.toml` Included)

1. Create a **New Project -> Deploy from GitHub Repo** in Railway.
2. Set the **Root Directory** to `pyquotex_service` (Railway auto-detects `railway.toml` and `Dockerfile`).
3. Generate a token securely using `python3 pyquotex_service/generate_token.py` and add these variables in Railway:
   - `QUOTEX_EMAIL`
   - `QUOTEX_PASSWORD`
   - `QUOTEX_ACCOUNT_MODE=PRACTICE`
   - `PYQUOTEX_API_TOKEN` (same value in AI Studio Secrets)
   - `PYQUOTEX_REQUIRE_AUTH=true`
   - `PYQUOTEX_ALLOWED_ORIGINS` (your app URL, never `*`)
4. Generate a public domain under **Settings -> Networking -> Generate Domain** and set that HTTPS URL as `PYQUOTEX_SERVICE_URL` in AI Studio Secrets.

## Security Guarantees

- `QUOTEX_EMAIL`, `QUOTEX_PASSWORD`, and `PYQUOTEX_API_TOKEN` remain backend-only.
- Cookies, SSID, and session tokens are never exposed in responses or logs.
- `PYQUOTEX_REQUIRE_AUTH=true` fails closed (HTTP 503) if the service token is missing.
- Demo/PRACTICE verification only; no automatic order execution.
- Real Market (`force_open=False`) and OTC Market (`*_otc`) remain strictly separated.
- Persistent WebSocket streams auto-reconnect with backoff and re-subscribe active symbols automatically.
