import type { IncomingMessage, Server as HttpServer } from 'http';
import type { Duplex } from 'stream';
import type { Express, Request, Response } from 'express';
import WebSocket, { WebSocketServer } from 'ws';
import {
  PYQUOTEX_SUPPORTED_PERIODS,
  type PyQuotexMarketType,
  buildMultiTimeframeFromValidated,
  getDefaultPyQuotexMarketLists,
  isValidPyQuotexPeriod,
  normalizePyQuotexCandles,
  toEngineCandlesFromPyQuotex,
  toPyQuotexSymbolInfo,
  validatePyQuotexSymbolAndCategory,
} from '../engine/pyquotex.ts';
import { analyzeOtcMarket } from '../engine/strategies.ts';

const REQUEST_TIMEOUT_MS = 10_000;

interface BridgeConfig {
  enabled: boolean;
  serviceUrl: string | null;
  apiToken: string;
}

function parseSafeServiceUrl(raw: string | undefined): string | null {
  const trimmed = (raw ?? '').trim().replace(/\/+$/, '');
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed.origin + parsed.pathname.replace(/\/+$/, '');
  } catch {
    return null;
  }
}

function toWsBaseUrl(httpBaseUrl: string): string {
  const parsed = new URL(httpBaseUrl);
  parsed.protocol = parsed.protocol === 'https:' ? 'wss:' : 'ws:';
  return parsed.origin + parsed.pathname.replace(/\/+$/, '');
}

function isSameOrigin(req: Request): boolean {
  const origin = req.headers.origin;
  if (!origin) return true; // Non-browser/same-origin curl
  const host = req.headers.host;
  if (!host) return false;
  try {
    const parsed = new URL(origin);
    return parsed.host === host;
  } catch {
    return false;
  }
}

function parseMarketType(raw: unknown): PyQuotexMarketType | null {
  const upper = String(raw ?? '').trim().toUpperCase();
  if (upper === 'REAL' || upper === 'OTC') return upper;
  return null;
}

function parsePeriod(raw: unknown): number {
  const n = Number(raw ?? 60);
  return isValidPyQuotexPeriod(n) ? n : 60;
}

function parseLimit(raw: unknown): number {
  const n = Number(raw ?? 120);
  if (!Number.isFinite(n)) return 120;
  return Math.max(1, Math.min(Math.floor(n), 1000));
}

function scrubSensitive(text: string): string {
  const lower = text.toLowerCase();
  if (
    lower.includes('ssid=') ||
    lower.includes('"ssid"') ||
    lower.includes('cookie:') ||
    lower.includes('set-cookie') ||
    lower.includes('authorization:') ||
    lower.includes('password=') ||
    lower.includes('bearer ') ||
    lower.includes('token=')
  ) {
    return 'Upstream authentication or session error (details redacted).';
  }
  return text.slice(0, 260);
}

export function registerPyQuotexBridge(app: Express, httpServer: HttpServer): void {
  const config: BridgeConfig = {
    enabled: String(process.env.PYQUOTEX_ENABLED ?? '').toLowerCase() === 'true',
    serviceUrl: parseSafeServiceUrl(process.env.PYQUOTEX_SERVICE_URL),
    apiToken: (process.env.PYQUOTEX_API_TOKEN ?? '').trim(),
  };

  const authHeaders = (): Record<string, string> => {
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (config.apiToken) {
      headers.Authorization = `Bearer ${config.apiToken}`;
    }
    return headers;
  };

  async function proxyJson(
    pathWithQuery: string,
    init?: RequestInit
  ): Promise<{ ok: true; status: number; data: Record<string, unknown> } | { ok: false; status: number; error: string }> {
    if (!config.serviceUrl) {
      return {
        ok: false,
        status: 503,
        error: 'PYQUOTEX_SERVICE_URL is not configured on the Node.js backend.',
      };
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const response = await fetch(`${config.serviceUrl}${pathWithQuery}`, {
        ...init,
        signal: controller.signal,
        headers: {
          ...authHeaders(),
          ...(init?.headers ?? {}),
        },
      });
      const text = await response.text();
      let parsed: Record<string, unknown> = {};
      try {
        parsed = text ? (JSON.parse(text) as Record<string, unknown>) : {};
      } catch {
        parsed = { detail: scrubSensitive(text || 'Invalid JSON from PyQuotex service') };
      }
      if (!response.ok) {
        const detail =
          typeof parsed.detail === 'string'
            ? parsed.detail
            : typeof parsed.error === 'string'
            ? parsed.error
            : `Upstream PyQuotex service returned HTTP ${response.status}.`;
        return { ok: false, status: response.status, error: scrubSensitive(detail) };
      }
      return { ok: true, status: response.status, data: parsed };
    } catch (err) {
      const msg =
        err instanceof Error && err.name === 'AbortError'
          ? 'PyQuotex Python service request timed out.'
          : 'PyQuotex Python service is unreachable. Start pyquotex_service on Python 3.12+ and set PYQUOTEX_SERVICE_URL.';
      return { ok: false, status: 503, error: msg };
    } finally {
      clearTimeout(timer);
    }
  }

  // Independent enable/disable toggle (never impacts OTCFeed or Biquote)
  app.post('/api/pyquotex/toggle', (req: Request, res: Response) => {
    if (!isSameOrigin(req)) {
      res.status(403).json({ ok: false, error: 'Cross-origin request rejected.' });
      return;
    }
    if (typeof req.body?.enabled !== 'boolean') {
      res.status(400).json({ ok: false, error: 'Body must contain boolean "enabled".' });
      return;
    }
    config.enabled = req.body.enabled;
    res.json({
      ok: true,
      enabled: config.enabled,
      serviceConfigured: Boolean(config.serviceUrl),
    });
  });

  app.get('/api/pyquotex/status', async (_req: Request, res: Response) => {
    const base = {
      provider: 'pyquotex',
      enabled: config.enabled,
      serviceConfigured: Boolean(config.serviceUrl),
      apiTokenConfigured: Boolean(config.apiToken),
      supportedPeriods: [...PYQUOTEX_SUPPORTED_PERIODS],
      orderExecutionEnabled: false,
      credentialsExposedToClient: false,
    };

    if (!config.enabled) {
      res.json({
        ...base,
        status: 'DISABLED',
        authState: 'DISABLED',
        connected: false,
        dataAvailable: false,
        otpRequired: false,
        error: 'PyQuotex connector is disabled. Enable it on this page or set PYQUOTEX_ENABLED=true.',
      });
      return;
    }

    if (!config.serviceUrl) {
      res.json({
        ...base,
        status: 'NOT_CONFIGURED',
        authState: 'NOT_CONFIGURED',
        connected: false,
        dataAvailable: false,
        otpRequired: false,
        error:
          'PYQUOTEX_SERVICE_URL is not configured yet. Deploy /pyquotex_service/ on Render or Railway and add its public HTTPS URL plus the shared PYQUOTEX_API_TOKEN to backend Secrets.',
      });
      return;
    }

    const upstream = await proxyJson('/api/pyquotex/status');
    if (!upstream.ok) {
      const isTokenErr = upstream.status === 401 || upstream.status === 403;
      res.json({
        ...base,
        status: isTokenErr ? 'TOKEN_AUTH_FAILED' : 'SERVICE_UNREACHABLE',
        authState: isTokenErr ? 'TOKEN_MISMATCH' : 'UNREACHABLE',
        connected: false,
        dataAvailable: false,
        otpRequired: false,
        error: isTokenErr
          ? 'Backend-to-backend token mismatch (HTTP ' + upstream.status + '). Ensure PYQUOTEX_API_TOKEN matches on both services.'
          : upstream.error,
      });
      return;
    }

    // Explicitly whitelist safe status fields (never forward raw tokens/cookies/SSID)
    const d = upstream.data;
    res.json({
      ...base,
      libraryInstalled: Boolean(d.libraryInstalled),
      credentialsConfigured: Boolean(d.credentialsConfigured),
      authState: typeof d.authState === 'string' ? d.authState : 'DISCONNECTED',
      accountMode: typeof d.accountMode === 'string' ? d.accountMode : 'PRACTICE',
      status: typeof d.status === 'string' ? d.status : 'DISCONNECTED',
      connected: Boolean(d.connected),
      dataAvailable: Boolean(d.dataAvailable),
      lastDataAt: typeof d.lastDataAt === 'number' ? d.lastDataAt : null,
      reconnectAttempts: typeof d.reconnectAttempts === 'number' ? d.reconnectAttempts : 0,
      otpRequired: Boolean(d.otpRequired),
      otpHint: typeof d.otpHint === 'string' ? d.otpHint : null,
      lastConnectedAt: typeof d.lastConnectedAt === 'number' ? d.lastConnectedAt : null,
      lastUpdateAt: typeof d.lastUpdateAt === 'number' ? d.lastUpdateAt : null,
      activeStreamCount: typeof d.activeStreamCount === 'number' ? d.activeStreamCount : 0,
      error: typeof d.error === 'string' ? scrubSensitive(d.error) : null,
    });
  });

  // Safe backend-to-backend connectivity & auth verification endpoint (never exposes secrets or URLs)
  app.get('/api/pyquotex/verify', async (_req: Request, res: Response) => {
    const result = {
      enabled: config.enabled,
      serviceConfigured: Boolean(config.serviceUrl),
      apiTokenConfigured: Boolean(config.apiToken),
      healthOk: false,
      backendAuthOk: false,
      quotexConnected: false,
      dataAvailable: false,
      status: 'NOT_CONFIGURED' as string,
      error: null as string | null,
    };

    if (!config.enabled) {
      result.status = 'DISABLED';
      result.error = 'PYQUOTEX_ENABLED is false.';
      res.json(result);
      return;
    }
    if (!config.serviceUrl) {
      result.status = 'NOT_CONFIGURED';
      result.error = 'PYQUOTEX_SERVICE_URL is not configured yet.';
      res.json(result);
      return;
    }

    const health = await proxyJson('/health');
    result.healthOk = health.ok;
    if (!health.ok) {
      result.status = 'SERVICE_UNREACHABLE';
      result.error = health.error;
      res.json(result);
      return;
    }

    const statusCheck = await proxyJson('/api/pyquotex/status');
    if (!statusCheck.ok) {
      const isTokenErr = statusCheck.status === 401 || statusCheck.status === 403;
      result.status = isTokenErr ? 'TOKEN_AUTH_FAILED' : 'SERVICE_UNREACHABLE';
      result.error = isTokenErr
        ? 'Shared PYQUOTEX_API_TOKEN was rejected by the Python service (HTTP ' + statusCheck.status + ').'
        : statusCheck.error;
      res.json(result);
      return;
    }

    result.backendAuthOk = true;
    result.quotexConnected = Boolean(statusCheck.data.connected);
    result.dataAvailable = Boolean(statusCheck.data.dataAvailable);
    result.status = typeof statusCheck.data.status === 'string' ? statusCheck.data.status : 'DISCONNECTED';
    result.error = typeof statusCheck.data.error === 'string' ? scrubSensitive(statusCheck.data.error) : null;
    res.json(result);
  });

  app.get('/api/pyquotex/markets', async (req: Request, res: Response) => {
    const requestedType = req.query.marketType ? parseMarketType(req.query.marketType) : null;
    if (req.query.marketType && !requestedType) {
      res.status(400).json({ ok: false, error: 'marketType must be REAL or OTC.' });
      return;
    }

    const fallbackLists = getDefaultPyQuotexMarketLists();
    if (!config.enabled || !config.serviceUrl) {
      res.json({
        ok: false,
        source: 'pyquotex',
        status: !config.enabled ? 'DISABLED' : 'NOT_CONFIGURED',
        liveCatalogue: false,
        realMarkets: requestedType === 'OTC' ? [] : fallbackLists.realMarkets,
        otcMarkets: requestedType === 'REAL' ? [] : fallbackLists.otcMarkets,
        realCount: requestedType === 'OTC' ? 0 : fallbackLists.realMarkets.length,
        otcCount: requestedType === 'REAL' ? 0 : fallbackLists.otcMarkets.length,
        error: !config.enabled
          ? 'PyQuotex is disabled. Showing preserved Real and OTC reference market lists separately.'
          : 'PyQuotex backend service not configured. Showing preserved Real and OTC reference market lists separately.',
      });
      return;
    }

    const qs = requestedType ? `?marketType=${encodeURIComponent(requestedType)}` : '';
    const upstream = await proxyJson(`/api/pyquotex/markets${qs}`);
    if (!upstream.ok) {
      res.json({
        ok: false,
        source: 'pyquotex',
        status: 'SERVICE_UNREACHABLE',
        liveCatalogue: false,
        realMarkets: requestedType === 'OTC' ? [] : fallbackLists.realMarkets,
        otcMarkets: requestedType === 'REAL' ? [] : fallbackLists.otcMarkets,
        realCount: requestedType === 'OTC' ? 0 : fallbackLists.realMarkets.length,
        otcCount: requestedType === 'REAL' ? 0 : fallbackLists.otcMarkets.length,
        error: upstream.error,
      });
      return;
    }

    const upstreamData = upstream.data;
    if (!upstreamData.ok) {
      res.json({
        ...upstreamData,
        liveCatalogue: false,
        realMarkets: requestedType === 'OTC' ? [] : fallbackLists.realMarkets,
        otcMarkets: requestedType === 'REAL' ? [] : fallbackLists.otcMarkets,
        realCount: requestedType === 'OTC' ? 0 : fallbackLists.realMarkets.length,
        otcCount: requestedType === 'REAL' ? 0 : fallbackLists.otcMarkets.length,
      });
      return;
    }

    res.json({ ...upstreamData, liveCatalogue: true });
  });

  app.get('/api/pyquotex/candles', async (req: Request, res: Response) => {
    const symbol = typeof req.query.symbol === 'string' ? req.query.symbol : '';
    const marketType = parseMarketType(req.query.marketType);
    if (!marketType) {
      res.status(400).json({ ok: false, error: 'marketType query parameter must be REAL or OTC.' });
      return;
    }
    const check = validatePyQuotexSymbolAndCategory(symbol, marketType);
    if (!check.ok) {
      res.status(400).json({ ok: false, error: check.error });
      return;
    }
    const period = parsePeriod(req.query.period);
    if (!isValidPyQuotexPeriod(Number(req.query.period ?? 60))) {
      res.status(400).json({
        ok: false,
        error: `Invalid period. Supported seconds: ${PYQUOTEX_SUPPORTED_PERIODS.join(', ')}.`,
      });
      return;
    }
    const limit = parseLimit(req.query.limit);

    if (!config.enabled || !config.serviceUrl) {
      res.json({
        ok: false,
        source: 'pyquotex',
        symbol: check.symbol,
        marketType: check.marketType,
        period,
        qualityStatus: !config.enabled ? 'DISABLED' : 'SERVICE_UNREACHABLE',
        candles: [],
        candleCount: 0,
        error: !config.enabled
          ? 'PyQuotex connector is disabled.'
          : 'PYQUOTEX_SERVICE_URL is not configured.',
      });
      return;
    }

    const qs = new URLSearchParams({
      symbol: check.symbol,
      marketType: check.marketType,
      period: String(period),
      limit: String(limit),
    });
    const upstream = await proxyJson(`/api/pyquotex/candles?${qs.toString()}`);
    if (!upstream.ok) {
      res.json({
        ok: false,
        source: 'pyquotex',
        symbol: check.symbol,
        marketType: check.marketType,
        period,
        qualityStatus: 'SERVICE_UNREACHABLE',
        candles: [],
        candleCount: 0,
        error: upstream.error,
      });
      return;
    }

    res.json(upstream.data);
  });

  app.get('/api/pyquotex/price', async (req: Request, res: Response) => {
    const symbol = typeof req.query.symbol === 'string' ? req.query.symbol : '';
    const marketType = parseMarketType(req.query.marketType);
    if (!marketType) {
      res.status(400).json({ ok: false, error: 'marketType must be REAL or OTC.' });
      return;
    }
    const check = validatePyQuotexSymbolAndCategory(symbol, marketType);
    if (!check.ok) {
      res.status(400).json({ ok: false, error: check.error });
      return;
    }
    const period = parsePeriod(req.query.period);

    if (!config.enabled || !config.serviceUrl) {
      res.json({
        ok: false,
        source: 'pyquotex',
        symbol: check.symbol,
        marketType: check.marketType,
        error: !config.enabled ? 'PyQuotex connector is disabled.' : 'PyQuotex service is not configured.',
      });
      return;
    }

    const qs = new URLSearchParams({
      symbol: check.symbol,
      marketType: check.marketType,
      period: String(period),
    });
    const upstream = await proxyJson(`/api/pyquotex/price?${qs.toString()}`);
    if (!upstream.ok) {
      res.json({ ok: false, source: 'pyquotex', symbol: check.symbol, error: upstream.error });
      return;
    }
    res.json(upstream.data);
  });

  app.get('/api/pyquotex/sentiment', async (req: Request, res: Response) => {
    const symbol = typeof req.query.symbol === 'string' ? req.query.symbol : '';
    const marketType = parseMarketType(req.query.marketType);
    if (!marketType) {
      res.status(400).json({ ok: false, error: 'marketType must be REAL or OTC.' });
      return;
    }
    const check = validatePyQuotexSymbolAndCategory(symbol, marketType);
    if (!check.ok) {
      res.status(400).json({ ok: false, error: check.error });
      return;
    }
    const period = parsePeriod(req.query.period);

    if (!config.enabled || !config.serviceUrl) {
      res.json({
        ok: false,
        source: 'pyquotex',
        symbol: check.symbol,
        marketType: check.marketType,
        isExchangeVolume: false,
        error: !config.enabled ? 'PyQuotex connector is disabled.' : 'PyQuotex service is not configured.',
      });
      return;
    }

    const qs = new URLSearchParams({
      symbol: check.symbol,
      marketType: check.marketType,
      period: String(period),
    });
    const upstream = await proxyJson(`/api/pyquotex/sentiment?${qs.toString()}`);
    if (!upstream.ok) {
      res.json({
        ok: false,
        source: 'pyquotex',
        symbol: check.symbol,
        isExchangeVolume: false,
        error: upstream.error,
      });
      return;
    }
    res.json(upstream.data);
  });

  // Read-only verification route: feeds ONLY validated PyQuotex candles into unmodified analyzeOtcMarket()
  app.get('/api/pyquotex/analyze-preview', async (req: Request, res: Response) => {
    const symbol = typeof req.query.symbol === 'string' ? req.query.symbol : '';
    const marketType = parseMarketType(req.query.marketType);
    if (!marketType) {
      res.status(400).json({ ok: false, error: 'marketType must be REAL or OTC.' });
      return;
    }
    const check = validatePyQuotexSymbolAndCategory(symbol, marketType);
    if (!check.ok) {
      res.status(400).json({ ok: false, error: check.error });
      return;
    }
    if (!config.enabled || !config.serviceUrl) {
      res.json({
        ok: false,
        engineBlocked: true,
        qualityStatus: !config.enabled ? 'DISABLED' : 'SERVICE_UNREACHABLE',
        error: 'Analysis refused: PyQuotex live feed is disabled or service is unreachable.',
      });
      return;
    }

    const qs = new URLSearchParams({
      symbol: check.symbol,
      marketType: check.marketType,
      period: '60',
      limit: '120',
    });
    const upstream = await proxyJson(`/api/pyquotex/candles?${qs.toString()}`);
    if (!upstream.ok) {
      res.json({
        ok: false,
        engineBlocked: true,
        qualityStatus: 'SERVICE_UNREACHABLE',
        error: upstream.error,
      });
      return;
    }

    const rawCandles = Array.isArray(upstream.data.candles) ? upstream.data.candles : [];
    const normalized = normalizePyQuotexCandles(rawCandles, 60);
    const converted = toEngineCandlesFromPyQuotex({
      symbol: check.symbol,
      marketType: check.marketType,
      period: 60,
      candles: normalized,
      connectionActive: Boolean(upstream.data.ok),
      realtimeActive: Boolean(
        (upstream.data.validation as Record<string, unknown> | undefined)?.checks &&
          ((upstream.data.validation as Record<string, Record<string, unknown>>).checks.realtimeUpdatesArriving)
      ),
      lastRealtimeAtMs:
        typeof upstream.data.receivedAtTimestamp === 'number'
          ? upstream.data.receivedAtTimestamp
          : null,
    });

    if (!converted.ok) {
      res.json({
        ok: false,
        engineBlocked: true,
        qualityStatus: converted.validation.qualityStatus,
        validation: converted.validation,
        error: 'Existing AI engine refused input because PyQuotex data failed validation.',
      });
      return;
    }

    const card = analyzeOtcMarket({
      symbolInfo: toPyQuotexSymbolInfo(check.symbol, check.marketType, converted.candles, 85),
      candlesByTf: buildMultiTimeframeFromValidated(converted.candles),
      delayedMinutes: 0,
      minConfidenceScore: 75,
      minPayoutPct: 65,
      streamConnected: true,
    });

    res.json({
      ok: true,
      engineBlocked: false,
      engineModified: false,
      validation: converted.validation,
      analysis: {
        symbol: card.symbol,
        name: card.name,
        bias: card.bias,
        confidenceScore: card.confidenceScore,
        validForSignal: card.validForSignal,
        rejectionReason: card.rejectionReason,
        setupType: card.setupType ?? 'NEUTRAL',
        strategyCount: card.strategies.length,
        confirmingStrategies: card.confirmingStrategies.slice(0, 6),
        contradictions: card.contradictions.slice(0, 4),
        lastCandleTime: card.lastCandleTime,
      },
    });
  });

  app.post('/api/pyquotex/reconnect', async (req: Request, res: Response) => {
    if (!isSameOrigin(req)) {
      res.status(403).json({ ok: false, error: 'Cross-origin request rejected.' });
      return;
    }
    if (!config.enabled || !config.serviceUrl) {
      res.status(503).json({ ok: false, error: 'PyQuotex connector is disabled or not configured.' });
      return;
    }
    const upstream = await proxyJson('/api/pyquotex/reconnect', { method: 'POST' });
    if (!upstream.ok) {
      res.status(upstream.status).json({ ok: false, error: upstream.error });
      return;
    }
    res.json({ ok: true, ...upstream.data });
  });

  app.post('/api/pyquotex/auth/otp', async (req: Request, res: Response) => {
    if (!isSameOrigin(req)) {
      res.status(403).json({ ok: false, error: 'Cross-origin request rejected.' });
      return;
    }
    const code = typeof req.body?.code === 'string' ? req.body.code.trim() : '';
    if (!code || code.length < 4 || code.length > 12 || !/^[A-Za-z0-9]+$/.test(code)) {
      res.status(400).json({ ok: false, error: 'Enter a valid 4–12 character OTP code.' });
      return;
    }
    if (!config.enabled || !config.serviceUrl) {
      res.status(503).json({ ok: false, error: 'PyQuotex service is not enabled or configured.' });
      return;
    }
    const upstream = await proxyJson('/api/pyquotex/auth/otp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code }),
    });
    if (!upstream.ok) {
      res.status(upstream.status).json({ ok: false, error: upstream.error });
      return;
    }
    res.json(upstream.data);
  });

  // WebSocket bridge: /ws/pyquotex/market on Express HTTP server
  const wss = new WebSocketServer({ noServer: true });

  httpServer.on('upgrade', (request: IncomingMessage, socket: Duplex, head: Buffer) => {
    let url: URL;
    try {
      url = new URL(request.url ?? '', `http://${request.headers.host ?? 'localhost'}`);
    } catch {
      return;
    }
    if (url.pathname !== '/ws/pyquotex/market') {
      return; // Leave all other upgrade paths untouched
    }

    wss.handleUpgrade(request, socket, head, (clientWs) => {
      const symbol = url.searchParams.get('symbol') ?? '';
      const marketType = parseMarketType(url.searchParams.get('marketType'));
      const period = parsePeriod(url.searchParams.get('period'));

      if (!marketType) {
        clientWs.send(JSON.stringify({ type: 'error', error: 'marketType must be REAL or OTC.' }));
        clientWs.close(1003, 'Invalid marketType');
        return;
      }
      const check = validatePyQuotexSymbolAndCategory(symbol, marketType);
      if (!check.ok) {
        clientWs.send(JSON.stringify({ type: 'error', error: check.error }));
        clientWs.close(1003, 'Invalid symbol');
        return;
      }

      if (!config.enabled || !config.serviceUrl) {
        clientWs.send(
          JSON.stringify({
            type: 'status',
            source: 'pyquotex',
            connected: false,
            status: !config.enabled ? 'DISABLED' : 'NOT_CONFIGURED',
            error: !config.enabled
              ? 'PyQuotex connector is disabled.'
              : 'PYQUOTEX_SERVICE_URL is not configured.',
            timestamp: Date.now(),
          })
        );
        clientWs.close(1000, 'Unavailable');
        return;
      }

      const wsBase = toWsBaseUrl(config.serviceUrl);
      const qs = new URLSearchParams({
        symbol: check.symbol,
        marketType: check.marketType,
        period: String(period),
      });
      const headers: Record<string, string> = {};
      if (config.apiToken) {
        headers.Authorization = `Bearer ${config.apiToken}`;
      }

      let clientClosed = false;
      let retryTimer: NodeJS.Timeout | null = null;
      let retryDelayMs = 2000;
      let currentUpstream: WebSocket | null = null;

      const sendSafe = (payload: Record<string, unknown>) => {
        if (clientWs.readyState === WebSocket.OPEN) {
          clientWs.send(JSON.stringify(payload));
        }
      };

      const connectUpstream = () => {
        if (clientClosed || clientWs.readyState !== WebSocket.OPEN) return;
        const upstreamWs = new WebSocket(`${wsBase}/ws/pyquotex/market?${qs.toString()}`, { headers });
        currentUpstream = upstreamWs;

        upstreamWs.on('open', () => {
          retryDelayMs = 2000;
        });

        upstreamWs.on('message', (payload) => {
          if (clientWs.readyState === WebSocket.OPEN) {
            clientWs.send(payload.toString());
          }
        });

        upstreamWs.on('error', () => {
          sendSafe({
            type: 'status',
            source: 'pyquotex',
            connected: false,
            status: 'RECONNECTING',
            error: 'PyQuotex Python WebSocket interrupted. Reconnecting automatically...',
            timestamp: Date.now(),
          });
        });

        upstreamWs.on('close', (code) => {
          currentUpstream = null;
          if (clientClosed || clientWs.readyState !== WebSocket.OPEN) return;
          if (code === 1008 || code === 1003) {
            sendSafe({
              type: 'status',
              source: 'pyquotex',
              connected: false,
              status: code === 1008 ? 'TOKEN_AUTH_FAILED' : 'INVALID_PARAMS',
              error:
                code === 1008
                  ? 'WebSocket rejected: verify PYQUOTEX_API_TOKEN matches on both services.'
                  : 'WebSocket rejected: invalid market symbol or category.',
              timestamp: Date.now(),
            });
            clientWs.close(code, 'Rejected');
            return;
          }
          retryTimer = setTimeout(connectUpstream, retryDelayMs);
          retryDelayMs = Math.min(Math.floor(retryDelayMs * 1.5), 30_000);
        });
      };

      connectUpstream();

      clientWs.on('close', () => {
        clientClosed = true;
        if (retryTimer) {
          clearTimeout(retryTimer);
          retryTimer = null;
        }
        if (
          currentUpstream &&
          (currentUpstream.readyState === WebSocket.OPEN ||
            currentUpstream.readyState === WebSocket.CONNECTING)
        ) {
          currentUpstream.close();
        }
      });
    });
  });
}
