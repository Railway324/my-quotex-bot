import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Database,
  Power,
  RefreshCw,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import {
  PYQUOTEX_PERIOD_TO_TF,
  PYQUOTEX_SUPPORTED_PERIODS,
  type PyQuotexMarketItem,
  type PyQuotexMarketType,
  type PyQuotexNormalizedCandle,
  type PyQuotexSentiment,
  type PyQuotexValidationReport,
  formatUtc6,
  formatUtcIso,
  isPyQuotexOtcSymbol,
} from '../engine/pyquotex';

interface PyQuotexStatusResponse {
  provider: string;
  enabled: boolean;
  serviceConfigured: boolean;
  apiTokenConfigured?: boolean;
  libraryInstalled?: boolean;
  credentialsConfigured?: boolean;
  authState?: string;
  accountMode?: string;
  status: string;
  connected: boolean;
  dataAvailable?: boolean;
  lastDataAt?: number | null;
  reconnectAttempts?: number;
  otpRequired: boolean;
  otpHint?: string | null;
  lastConnectedAt?: number | null;
  lastUpdateAt?: number | null;
  activeStreamCount?: number;
  orderExecutionEnabled: boolean;
  credentialsExposedToClient: boolean;
  error?: string | null;
}

interface VerifyResponse {
  enabled: boolean;
  serviceConfigured: boolean;
  apiTokenConfigured: boolean;
  healthOk: boolean;
  backendAuthOk: boolean;
  quotexConnected: boolean;
  dataAvailable: boolean;
  status: string;
  error: string | null;
}

interface MarketsResponse {
  ok: boolean;
  liveCatalogue?: boolean;
  status?: string;
  realMarkets: PyQuotexMarketItem[];
  otcMarkets: PyQuotexMarketItem[];
  error?: string | null;
}

interface CandlesResponse {
  ok: boolean;
  source?: string;
  symbol?: string;
  marketType?: PyQuotexMarketType;
  period?: number;
  timeframe?: string;
  currentPrice?: number | null;
  latestCandle?: PyQuotexNormalizedCandle | null;
  volumeAvailable?: boolean;
  candleCount?: number;
  timeframeAvailability?: Record<string, boolean | null>;
  qualityStatus?: string;
  validation?: PyQuotexValidationReport;
  candles?: PyQuotexNormalizedCandle[];
  receivedAtTimestamp?: number;
  error?: string | null;
}

interface PriceResponse {
  ok: boolean;
  price?: number;
  sourceTimestamp?: number | null;
  receivedAtTimestamp?: number;
  error?: string;
}

interface AnalyzePreviewResponse {
  ok: boolean;
  engineBlocked?: boolean;
  engineModified?: boolean;
  qualityStatus?: string;
  error?: string;
  analysis?: {
    symbol: string;
    name: string;
    bias: string;
    confidenceScore: number;
    validForSignal: boolean;
    rejectionReason: string | null;
    setupType: string;
    strategyCount: number;
    confirmingStrategies: string[];
    contradictions: string[];
    lastCandleTime: number;
  };
}

interface PyQuotexPageProps {
  onBackToDashboard: () => void;
}

const VALIDATION_LABELS: Array<{ key: keyof PyQuotexValidationReport['checks']; label: string }> = [
  { key: 'connectionActive', label: 'WebSocket Active' },
  { key: 'symbolValid', label: 'Valid Symbol' },
  { key: 'categorySeparated', label: 'Real/OTC Separated' },
  { key: 'timestampsValid', label: 'Valid UTC Timestamps' },
  { key: 'dataFresh', label: 'Fresh Data' },
  { key: 'noDuplicates', label: 'No Duplicates' },
  { key: 'noMissingIntervals', label: 'No Missing Intervals' },
  { key: 'ohlcConsistent', label: 'OHLC Bounds Valid' },
  { key: 'chronologicalOrder', label: 'Chronological Order' },
  { key: 'realtimeUpdatesArriving', label: 'Realtime Ticks Live' },
  { key: 'periodAligned', label: 'Period Aligned' },
];

export function PyQuotexPage({ onBackToDashboard }: PyQuotexPageProps) {
  const [status, setStatus] = useState<PyQuotexStatusResponse | null>(null);
  const [marketType, setMarketType] = useState<PyQuotexMarketType>('REAL');
  const [realMarkets, setRealMarkets] = useState<PyQuotexMarketItem[]>([]);
  const [otcMarkets, setOtcMarkets] = useState<PyQuotexMarketItem[]>([]);
  const [liveCatalogue, setLiveCatalogue] = useState(false);

  const [selectedSymbol, setSelectedSymbol] = useState<string>('EURUSD');
  const [selectedPeriod, setSelectedPeriod] = useState<number>(60);

  const [candleData, setCandleData] = useState<CandlesResponse | null>(null);
  const [priceData, setPriceData] = useState<PriceResponse | null>(null);
  const [sentimentData, setSentimentData] = useState<
    (PyQuotexSentiment & { ok: true }) | { ok: false; error?: string } | null
  >(null);
  const [wsStatus, setWsStatus] = useState<'IDLE' | 'OPEN' | 'RECONNECTING' | 'CLOSED' | 'ERROR'>('IDLE');
  const [lastWsUpdateMs, setLastWsUpdateMs] = useState<number | null>(null);

  const [loading, setLoading] = useState(false);
  const [toggling, setToggling] = useState(false);
  const [reconnecting, setReconnecting] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [verifyResult, setVerifyResult] = useState<VerifyResponse | null>(null);
  const [otpCode, setOtpCode] = useState('');
  const [otpMessage, setOtpMessage] = useState<string | null>(null);
  const [enginePreview, setEnginePreview] = useState<AnalyzePreviewResponse | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const wsRef = useRef<WebSocket | null>(null);

  const activeList = marketType === 'REAL' ? realMarkets : otcMarkets;

  const loadStatus = useCallback(async () => {
    try {
      const res = await fetch('/api/pyquotex/status');
      const data = (await res.json()) as PyQuotexStatusResponse;
      setStatus(data);
      return data;
    } catch {
      return null;
    }
  }, []);

  const loadMarkets = useCallback(async () => {
    try {
      const res = await fetch('/api/pyquotex/markets');
      const data = (await res.json()) as MarketsResponse;
      setRealMarkets(data.realMarkets ?? []);
      setOtcMarkets(data.otcMarkets ?? []);
      setLiveCatalogue(Boolean(data.liveCatalogue));
    } catch {
      // Keep current list on transient error
    }
  }, []);

  const loadMarketData = useCallback(async (sym: string, type: PyQuotexMarketType, period: number) => {
    if (!sym) return;
    setLoading(true);
    try {
      const qs = new URLSearchParams({
        symbol: sym,
        marketType: type,
        period: String(period),
        limit: '120',
      }).toString();

      const [candlesRes, priceRes, sentRes] = await Promise.all([
        fetch(`/api/pyquotex/candles?${qs}`),
        fetch(`/api/pyquotex/price?symbol=${encodeURIComponent(sym)}&marketType=${type}&period=${period}`),
        fetch(`/api/pyquotex/sentiment?symbol=${encodeURIComponent(sym)}&marketType=${type}&period=${period}`),
      ]);

      const [candlesJson, priceJson, sentJson] = await Promise.all([
        candlesRes.json() as Promise<CandlesResponse>,
        priceRes.json() as Promise<PriceResponse>,
        sentRes.json() as Promise<(PyQuotexSentiment & { ok: true }) | { ok: false; error?: string }>,
      ]);

      setCandleData(candlesJson);
      setPriceData(priceJson);
      setSentimentData(sentJson);
    } finally {
      setLoading(false);
    }
  }, []);

  // Initial load + periodic status sync
  useEffect(() => {
    void loadStatus();
    void loadMarkets();
    const id = setInterval(() => {
      void loadStatus();
    }, 6000);
    return () => clearInterval(id);
  }, [loadStatus, loadMarkets]);

  // Helper that updates market category and symbol atomically (prevents cross-category requests)
  const handleSwitchMarketType = useCallback(
    (nextType: PyQuotexMarketType) => {
      const list = nextType === 'REAL' ? realMarkets : otcMarkets;
      setMarketType(nextType);
      setEnginePreview(null);
      if (list.length > 0) {
        setSelectedSymbol(list[0].symbol);
      } else {
        setSelectedSymbol(nextType === 'REAL' ? 'EURUSD' : 'USDBDT_otc');
      }
    },
    [realMarkets, otcMarkets]
  );

  const symbolMatchesCategory =
    Boolean(selectedSymbol) &&
    ((marketType === 'OTC' && isPyQuotexOtcSymbol(selectedSymbol)) ||
      (marketType === 'REAL' && !isPyQuotexOtcSymbol(selectedSymbol)));

  // Fetch REST data whenever selection or enabled state changes (strict category guard)
  useEffect(() => {
    if (!symbolMatchesCategory) return;
    void loadMarketData(selectedSymbol, marketType, selectedPeriod);
  }, [selectedSymbol, marketType, selectedPeriod, status?.enabled, symbolMatchesCategory, loadMarketData]);

  // Persistent WebSocket bridge with automatic exponential backoff reconnect
  useEffect(() => {
    if (wsRef.current) {
      wsRef.current.close();
      wsRef.current = null;
    }
    if (!status?.enabled || !status?.serviceConfigured || !symbolMatchesCategory) {
      setWsStatus('IDLE');
      return;
    }

    let cancelled = false;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let delayMs = 2000;

    const openSocket = () => {
      if (cancelled) return;
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const url = `${proto}//${window.location.host}/ws/pyquotex/market?symbol=${encodeURIComponent(
        selectedSymbol
      )}&marketType=${marketType}&period=${selectedPeriod}`;

      const ws = new WebSocket(url);
      wsRef.current = ws;

      ws.onopen = () => {
        if (cancelled) return;
        delayMs = 2000;
        setWsStatus('OPEN');
      };
      ws.onerror = () => {
        if (!cancelled) setWsStatus('ERROR');
      };
      ws.onclose = (ev) => {
        if (cancelled) return;
        if (ev.code === 1008 || ev.code === 1003) {
          setWsStatus('CLOSED');
          return;
        }
        setWsStatus('RECONNECTING');
        retryTimer = setTimeout(openSocket, delayMs);
        delayMs = Math.min(Math.floor(delayMs * 1.5), 30_000);
      };
      ws.onmessage = (ev) => {
        try {
          const msg = JSON.parse(String(ev.data)) as {
            type?: string;
            status?: string;
            currentPrice?: number | null;
            latestCandle?: PyQuotexNormalizedCandle | null;
            receivedAtTimestamp?: number;
          };
          if (msg.type === 'status' && msg.status === 'RECONNECTING') {
            setWsStatus('RECONNECTING');
          } else if (msg.type === 'market_update') {
            setWsStatus('OPEN');
            setLastWsUpdateMs(msg.receivedAtTimestamp ?? Date.now());
            if (typeof msg.currentPrice === 'number') {
              setPriceData((prev) => ({
                ok: true,
                price: msg.currentPrice as number,
                sourceTimestamp: msg.latestCandle?.sourceTimestamp ?? prev?.sourceTimestamp ?? null,
                receivedAtTimestamp: msg.receivedAtTimestamp ?? Date.now(),
              }));
            }
            if (msg.latestCandle) {
              setCandleData((prev) => {
                if (!prev) return prev;
                const existing = prev.candles ?? [];
                const next = [...existing];
                const idx = next.findIndex((c) => c.time === msg.latestCandle!.time);
                if (idx >= 0) next[idx] = msg.latestCandle!;
                else next.push(msg.latestCandle!);
                return {
                  ...prev,
                  latestCandle: msg.latestCandle,
                  currentPrice: msg.latestCandle!.close,
                  candles: next,
                  candleCount: next.length,
                  receivedAtTimestamp: msg.receivedAtTimestamp ?? Date.now(),
                };
              });
            }
          }
        } catch {
          // Ignore malformed frame
        }
      };
    };

    openSocket();

    return () => {
      cancelled = true;
      if (retryTimer) clearTimeout(retryTimer);
      if (wsRef.current) {
        wsRef.current.close();
        wsRef.current = null;
      }
    };
  }, [status?.enabled, status?.serviceConfigured, selectedSymbol, marketType, selectedPeriod, symbolMatchesCategory]);

  const handleToggleEnabled = async () => {
    setToggling(true);
    try {
      const next = !(status?.enabled ?? false);
      await fetch('/api/pyquotex/toggle', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: next }),
      });
      await loadStatus();
      await loadMarkets();
      await loadMarketData(selectedSymbol, marketType, selectedPeriod);
    } finally {
      setToggling(false);
    }
  };

  const handleReconnect = async () => {
    setReconnecting(true);
    try {
      await fetch('/api/pyquotex/reconnect', { method: 'POST' });
      await loadStatus();
      await loadMarkets();
      await loadMarketData(selectedSymbol, marketType, selectedPeriod);
    } finally {
      setReconnecting(false);
    }
  };

  const handleVerifyBackend = async () => {
    setVerifying(true);
    try {
      const res = await fetch('/api/pyquotex/verify');
      const data = (await res.json()) as VerifyResponse;
      setVerifyResult(data);
      await loadStatus();
    } finally {
      setVerifying(false);
    }
  };

  const handleSubmitOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    setOtpMessage(null);
    const res = await fetch('/api/pyquotex/auth/otp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: otpCode.trim() }),
    });
    const data = (await res.json()) as { ok?: boolean; message?: string; error?: string };
    if (res.ok && data.ok) {
      setOtpMessage(data.message ?? 'OTP submitted.');
      setOtpCode('');
      await loadStatus();
    } else {
      setOtpMessage(data.error ?? 'Failed to submit OTP code.');
    }
  };

  const handleAnalyzePreview = async () => {
    setPreviewLoading(true);
    try {
      const res = await fetch(
        `/api/pyquotex/analyze-preview?symbol=${encodeURIComponent(selectedSymbol)}&marketType=${marketType}`
      );
      const data = (await res.json()) as AnalyzePreviewResponse;
      setEnginePreview(data);
    } finally {
      setPreviewLoading(false);
    }
  };

  const latestCandle = candleData?.latestCandle ?? null;
  const validation = candleData?.validation ?? null;
  const currentPrice = priceData?.ok ? priceData.price : candleData?.currentPrice ?? null;
  const qualityStatus = validation?.qualityStatus ?? candleData?.qualityStatus ?? status?.status ?? 'DISCONNECTED';
  const lastUpdateAt = lastWsUpdateMs ?? candleData?.receivedAtTimestamp ?? status?.lastUpdateAt ?? null;
  const statusTone = status?.connected
    ? 'border-emerald-500/40 bg-emerald-500/10 text-[#16C784]'
    : status?.otpRequired
    ? 'border-amber-400/50 bg-amber-500/10 text-amber-300'
    : 'border-rose-500/40 bg-rose-500/10 text-[#EA3943]';

  const chartCandles = useMemo(() => (candleData?.candles ?? []).slice(-40), [candleData?.candles]);

  return (
    <div className="min-h-screen bg-[radial-gradient(ellipse_at_top,_rgba(34,211,238,0.06),_transparent_50%),#050912] text-slate-100">
      <header className="md:sticky md:top-0 z-30 bg-[#050912]/90 backdrop-blur-md border-b border-slate-800/80">
        <div className="max-w-6xl mx-auto px-3 sm:px-4 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={onBackToDashboard}
              className="flex items-center gap-1.5 rounded-xl border border-slate-700 bg-[#0B1220] hover:border-slate-500 px-3 py-1.5 text-xs font-semibold text-slate-200 transition cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              Dashboard
            </button>
            <div className="min-w-0">
              <h1 className="text-sm sm:text-base font-extrabold tracking-wide text-white truncate flex items-center gap-2">
                <Database className="w-4 h-4 text-[#22D3EE] shrink-0" />
                PyQuotex Direct Chart Data
              </h1>
              <p className="text-[11px] text-slate-400 truncate">
                Standalone data provider verification · Demo / Practice only · No auto-trading
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 font-mono">
            <button
              type="button"
              data-testid="pyquotex-toggle-btn"
              disabled={toggling}
              onClick={() => void handleToggleEnabled()}
              className={`flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-bold transition cursor-pointer ${
                status?.enabled
                  ? 'border-emerald-500/50 bg-emerald-500/15 text-[#16C784] hover:bg-emerald-500/25'
                  : 'border-slate-700 bg-slate-900 text-slate-300 hover:border-slate-500'
              }`}
            >
              <Power className="w-3.5 h-3.5" />
              {status?.enabled ? 'Connector ON' : 'Connector OFF'}
            </button>
            <button
              type="button"
              disabled={reconnecting || !status?.enabled}
              onClick={() => void handleReconnect()}
              className="flex items-center gap-1.5 rounded-xl border border-cyan-500/40 bg-cyan-500/10 hover:bg-cyan-500/20 disabled:opacity-40 px-3 py-1.5 text-xs font-bold text-[#22D3EE] transition cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${reconnecting ? 'animate-spin' : ''}`} />
              Reconnect
            </button>
          </div>
        </div>
      </header>

      <main className="max-w-6xl mx-auto px-4 py-5 space-y-5">
        {/* Connection, Authentication & Data Availability Status Banner */}
        <section className={`rounded-2xl border p-4 space-y-3 ${statusTone}`}>
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="space-y-1 min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-extrabold tracking-wide uppercase">
                  Status: {status?.status ?? 'LOADING'}
                </span>
                <span className="text-[11px] font-mono opacity-80">
                  WS Bridge: {wsStatus}
                </span>
                <span className="text-[11px] font-mono opacity-80">
                  Mode: {status?.accountMode ?? 'PRACTICE'} (Read-Only)
                </span>
              </div>
              <p className="text-xs text-slate-200 leading-relaxed">
                {status?.connected
                  ? 'Persistent Quotex chart data connection is active. Candles are validated before any read-only AI engine preview.'
                  : status?.error ??
                    'Waiting for standalone Python 3.12+ FastAPI service under /pyquotex_service/.'}
              </p>
            </div>
            <div className="flex flex-col items-end gap-1.5 font-mono text-[11px] text-slate-300 shrink-0">
              <div className="flex items-center gap-1 text-[#16C784]">
                <ShieldCheck className="w-3.5 h-3.5" />
                Credentials Server-Only
              </div>
              <button
                type="button"
                data-testid="pyquotex-verify-btn"
                disabled={verifying}
                onClick={() => void handleVerifyBackend()}
                className="rounded-lg border border-slate-600/80 bg-[#050912]/70 hover:border-[#22D3EE] px-2.5 py-1 text-[11px] font-bold text-[#22D3EE] transition cursor-pointer"
              >
                {verifying ? 'Verifying...' : 'Verify Backend Link'}
              </button>
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-2 border-t border-white/10 font-mono text-[11px]">
            <div className="rounded-lg bg-[#050912]/70 border border-slate-800/80 px-2.5 py-2">
              <div className="text-[9px] font-sans uppercase tracking-wider text-slate-400">
                Service URL
              </div>
              <div className={status?.serviceConfigured ? 'text-[#16C784] font-bold' : 'text-amber-300 font-bold'}>
                {status?.serviceConfigured ? 'CONFIGURED' : 'NOT SET'}
              </div>
            </div>
            <div className="rounded-lg bg-[#050912]/70 border border-slate-800/80 px-2.5 py-2">
              <div className="text-[9px] font-sans uppercase tracking-wider text-slate-400">
                Shared API Token
              </div>
              <div className={status?.apiTokenConfigured ? 'text-[#16C784] font-bold' : 'text-amber-300 font-bold'}>
                {status?.apiTokenConfigured ? 'CONFIGURED' : 'NOT SET'}
              </div>
            </div>
            <div className="rounded-lg bg-[#050912]/70 border border-slate-800/80 px-2.5 py-2">
              <div className="text-[9px] font-sans uppercase tracking-wider text-slate-400">
                Quotex Auth
              </div>
              <div
                className={
                  status?.authState === 'AUTHENTICATED'
                    ? 'text-[#16C784] font-bold'
                    : status?.authState === 'OTP_REQUIRED'
                    ? 'text-amber-300 font-bold'
                    : 'text-slate-300 font-bold'
                }
              >
                {status?.authState ?? 'UNKNOWN'}
              </div>
            </div>
            <div className="rounded-lg bg-[#050912]/70 border border-slate-800/80 px-2.5 py-2">
              <div className="text-[9px] font-sans uppercase tracking-wider text-slate-400">
                Data Availability
              </div>
              <div className={status?.dataAvailable ? 'text-[#16C784] font-bold' : 'text-slate-400 font-bold'}>
                {status?.dataAvailable ? 'LIVE' : 'NO DATA'}
                {typeof status?.reconnectAttempts === 'number' && status.reconnectAttempts > 0
                  ? ` · ${status.reconnectAttempts}r`
                  : ''}
              </div>
            </div>
          </div>

          {verifyResult && (
            <div
              data-testid="pyquotex-verify-result"
              className="rounded-lg bg-[#050912]/80 border border-slate-700/80 px-3 py-2 font-mono text-[11px] flex flex-wrap items-center gap-x-4 gap-y-1 text-slate-200"
            >
              <span>
                Health:{' '}
                <strong className={verifyResult.healthOk ? 'text-[#16C784]' : 'text-[#EA3943]'}>
                  {verifyResult.healthOk ? 'OK' : 'FAIL'}
                </strong>
              </span>
              <span>
                Token Auth:{' '}
                <strong className={verifyResult.backendAuthOk ? 'text-[#16C784]' : 'text-[#EA3943]'}>
                  {verifyResult.backendAuthOk ? 'OK' : 'FAIL'}
                </strong>
              </span>
              <span>
                Quotex Session:{' '}
                <strong className={verifyResult.quotexConnected ? 'text-[#16C784]' : 'text-amber-300'}>
                  {verifyResult.quotexConnected ? 'CONNECTED' : verifyResult.status}
                </strong>
              </span>
              <span>
                Data:{' '}
                <strong className={verifyResult.dataAvailable ? 'text-[#16C784]' : 'text-slate-400'}>
                  {verifyResult.dataAvailable ? 'AVAILABLE' : 'UNAVAILABLE'}
                </strong>
              </span>
              {verifyResult.error && (
                <span className="text-amber-300 w-full font-sans">{verifyResult.error}</span>
              )}
            </div>
          )}
        </section>

        {/* Setup Guide when Python backend service is not running yet */}
        {(!status?.serviceConfigured || status?.status === 'SERVICE_UNREACHABLE' || status?.status === 'DISABLED') && (
          <section className="rounded-2xl border border-amber-500/30 bg-[#0B1220] p-4 space-y-2">
            <div className="flex items-center gap-2 text-amber-300 text-sm font-bold">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              Python 3.12+ Service Setup Required for Live Quotex Data
            </div>
            <p className="text-xs text-slate-300 leading-relaxed">
              Browsers cannot execute Python libraries directly. Deploy the included standalone service in{' '}
              <code className="font-mono text-[#22D3EE]">/pyquotex_service/</code> (Python 3.12+ / Docker) with{' '}
              <code className="font-mono text-[#F5B82E]">QUOTEX_EMAIL</code>,{' '}
              <code className="font-mono text-[#F5B82E]">QUOTEX_PASSWORD</code>, and{' '}
              <code className="font-mono text-[#F5B82E]">PYQUOTEX_API_TOKEN</code>. Then set{' '}
              <code className="font-mono text-[#22D3EE]">PYQUOTEX_ENABLED=true</code> and{' '}
              <code className="font-mono text-[#22D3EE]">PYQUOTEX_SERVICE_URL</code> on this Node.js backend.
              OTCFeed and Biquote on the main dashboard remain completely unaffected.
            </p>
          </section>
        )}

        {/* Conditional OTP Challenge Form */}
        {status?.otpRequired && (
          <section className="rounded-2xl border border-amber-400/50 bg-amber-950/20 p-4 space-y-3">
            <div className="text-sm font-bold text-amber-300">
              Quotex 2FA / OTP Verification Required
            </div>
            <p className="text-xs text-slate-300">
              {status.otpHint ?? 'Enter the verification code sent to your account email/device.'}
            </p>
            <form onSubmit={(e) => void handleSubmitOtp(e)} className="flex flex-wrap gap-2">
              <input
                type="text"
                inputMode="numeric"
                value={otpCode}
                onChange={(e) => setOtpCode(e.target.value)}
                placeholder="Enter OTP code"
                className="rounded-xl border border-slate-700 bg-[#050912] px-3 py-2 text-sm font-mono text-white focus:outline-none focus:border-amber-400"
              />
              <button
                type="submit"
                className="rounded-xl bg-amber-400 hover:bg-amber-300 px-4 py-2 text-xs font-extrabold text-slate-950 uppercase cursor-pointer"
              >
                Verify OTP
              </button>
            </form>
            {otpMessage && <div className="text-xs text-amber-200">{otpMessage}</div>}
          </section>
        )}

        {/* Separate Market Category Controls (REAL vs OTC — never mixed) */}
        <section className="rounded-2xl border border-slate-800 bg-[#0B1220] p-4 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <button
                type="button"
                data-testid="tab-real-market"
                onClick={() => handleSwitchMarketType('REAL')}
                className={`px-4 py-2 rounded-xl text-xs font-extrabold tracking-wide border transition cursor-pointer ${
                  marketType === 'REAL'
                    ? 'border-[#22D3EE] bg-cyan-500/20 text-[#22D3EE]'
                    : 'border-slate-700 bg-[#050912] text-slate-400 hover:text-white'
                }`}
              >
                A. REAL MARKET ({realMarkets.length})
              </button>
              <button
                type="button"
                data-testid="tab-otc-market"
                onClick={() => handleSwitchMarketType('OTC')}
                className={`px-4 py-2 rounded-xl text-xs font-extrabold tracking-wide border transition cursor-pointer ${
                  marketType === 'OTC'
                    ? 'border-[#F5B82E] bg-amber-500/20 text-[#F5B82E]'
                    : 'border-slate-700 bg-[#050912] text-slate-400 hover:text-white'
                }`}
              >
                B. OTC MARKET ({otcMarkets.length})
              </button>
            </div>
            <div className="text-[11px] font-mono text-slate-400">
              {liveCatalogue ? 'Live Quotex Instrument List' : 'Preserved Reference Catalogue (Offline)'}
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <label className="space-y-1.5 block">
              <span className="text-xs font-semibold text-slate-300">
                Selected {marketType === 'REAL' ? 'Real' : 'OTC'} Symbol
              </span>
              <select
                value={selectedSymbol}
                onChange={(e) => {
                  setSelectedSymbol(e.target.value);
                  setEnginePreview(null);
                }}
                className="w-full rounded-xl border border-slate-700 bg-[#050912] px-3 py-2.5 text-sm font-mono text-white focus:outline-none focus:border-[#22D3EE]"
              >
                {activeList.map((m) => (
                  <option key={m.symbol} value={m.symbol}>
                    {m.name} ({m.symbol}){m.payout1m ? ` · ${m.payout1m}%` : ''}
                  </option>
                ))}
              </select>
            </label>

            <div className="space-y-1.5">
              <span className="text-xs font-semibold text-slate-300">Timeframe Period (Seconds)</span>
              <div className="grid grid-cols-6 gap-1.5">
                {PYQUOTEX_SUPPORTED_PERIODS.map((period) => {
                  const tfLabel = PYQUOTEX_PERIOD_TO_TF[period].toUpperCase();
                  const active = selectedPeriod === period;
                  return (
                    <button
                      key={period}
                      type="button"
                      onClick={() => setSelectedPeriod(period)}
                      className={`py-2 rounded-lg text-[11px] font-mono font-bold border transition cursor-pointer ${
                        active
                          ? 'border-[#22D3EE] bg-cyan-500/20 text-[#22D3EE]'
                          : 'border-slate-700 bg-[#050912] text-slate-400 hover:text-white'
                      }`}
                    >
                      <div>{tfLabel}</div>
                      <div className="text-[9px] opacity-70">{period}s</div>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        </section>

        {/* REQUIRED 11-FIELD DATA PROVIDER TEST PANEL */}
        <section
          aria-label="Data Provider Test Panel"
          className="rounded-2xl border border-slate-800 bg-[#0B1220] p-4 sm:p-5 space-y-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-extrabold uppercase tracking-wider text-white flex items-center gap-2">
              <Activity className="w-4 h-4 text-[#F5B82E]" />
              Data Provider Test Panel
            </h2>
            <button
              type="button"
              disabled={loading}
              onClick={() => void loadMarketData(selectedSymbol, marketType, selectedPeriod)}
              className="flex items-center gap-1.5 rounded-lg border border-slate-700 bg-[#050912] hover:border-slate-500 px-3 py-1.5 text-xs font-mono text-slate-200 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              Refresh Snapshot
            </button>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3 font-mono">
            <InfoCell label="1. Selected Market" value={selectedSymbol || '—'} accent="text-white" />
            <InfoCell
              label="2. Market Category"
              value={marketType === 'REAL' ? 'REAL MARKET' : 'OTC MARKET'}
              accent={marketType === 'REAL' ? 'text-[#22D3EE]' : 'text-[#F5B82E]'}
            />
            <InfoCell label="3. Data Source" value="PyQuotex" accent="text-[#22D3EE]" />
            <InfoCell
              label="4. Connection Status"
              value={status?.status ?? 'LOADING'}
              accent={status?.connected ? 'text-[#16C784]' : 'text-[#EA3943]'}
            />
            <InfoCell label="5. Last Update Time" value={formatUtc6(lastUpdateAt)} />
            <InfoCell
              label="6. Current Price"
              value={typeof currentPrice === 'number' ? currentPrice.toFixed(5) : '—'}
              accent="text-[#F5B82E]"
            />
            <InfoCell
              label="7. Latest Candle OHLC & Volume"
              value={
                latestCandle
                  ? `O ${latestCandle.open.toFixed(5)} · H ${latestCandle.high.toFixed(5)} · L ${latestCandle.low.toFixed(5)} · C ${latestCandle.close.toFixed(5)} · Vol ${latestCandle.volume === null ? 'null' : latestCandle.volume}`
                  : 'No live candle · Vol: null'
              }
              wide
            />
            <InfoCell
              label="8. Candle Timestamp (UTC)"
              value={formatUtcIso(latestCandle?.candleStartTimestamp)}
            />
            <InfoCell
              label="Display Time (UTC+6)"
              value={formatUtc6(latestCandle?.candleStartTimestamp)}
            />
            <InfoCell
              label="9. Data Quality Status"
              value={qualityStatus}
              accent={qualityStatus === 'VALID' ? 'text-[#16C784]' : 'text-amber-300'}
            />
            <InfoCell
              label="10. Historical Candle Count"
              value={String(candleData?.candleCount ?? 0)}
            />
          </div>

          {/* 11. Timeframe Availability */}
          <div className="space-y-2">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
              11. Timeframe Availability
            </div>
            <div className="grid grid-cols-3 sm:grid-cols-6 gap-2 font-mono text-xs">
              {PYQUOTEX_SUPPORTED_PERIODS.map((p) => {
                const tf = PYQUOTEX_PERIOD_TO_TF[p];
                const avail = candleData?.timeframeAvailability?.[tf];
                return (
                  <div
                    key={p}
                    className={`rounded-lg border px-2.5 py-2 text-center ${
                      avail === true
                        ? 'border-emerald-500/40 bg-emerald-500/10 text-[#16C784]'
                        : avail === false
                        ? 'border-rose-500/40 bg-rose-500/10 text-[#EA3943]'
                        : 'border-slate-800 bg-[#050912] text-slate-500'
                    }`}
                  >
                    <div className="font-bold">{tf.toUpperCase()}</div>
                    <div className="text-[10px]">
                      {avail === true ? 'READY' : avail === false ? 'EMPTY' : 'UNCHECKED'}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </section>

        {/* 11-Check Strict Validation Grid + Optional Sentiment + Engine Verification */}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
          <section className="lg:col-span-2 rounded-2xl border border-slate-800 bg-[#0B1220] p-4 space-y-3">
            <h3 className="text-xs font-extrabold uppercase tracking-wider text-white">
              Validation Checklist (Analysis Blocked Until Valid)
            </h3>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
              {VALIDATION_LABELS.map(({ key, label }) => {
                const passed = validation?.checks?.[key] === true;
                return (
                  <div
                    key={key}
                    className={`flex items-center gap-2 rounded-lg border px-2.5 py-2 text-[11px] font-medium ${
                      passed
                        ? 'border-emerald-500/30 bg-emerald-500/10 text-[#16C784]'
                        : 'border-slate-800 bg-[#050912] text-slate-400'
                    }`}
                  >
                    {passed ? (
                      <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                    ) : (
                      <XCircle className="w-3.5 h-3.5 shrink-0 text-slate-600" />
                    )}
                    <span className="truncate">{label}</span>
                  </div>
                );
              })}
            </div>
            {validation?.issues && validation.issues.length > 0 && (
              <ul className="space-y-1 text-xs text-rose-300 bg-rose-950/20 border border-rose-500/20 rounded-xl p-3">
                {validation.issues.map((issue) => (
                  <li key={issue}>• {issue}</li>
                ))}
              </ul>
            )}
          </section>

          <section className="space-y-4">
            {/* Optional Retail Sentiment (strictly separated from exchange volume) */}
            <div className="rounded-2xl border border-slate-800 bg-[#0B1220] p-4 space-y-2.5">
              <div className="text-xs font-extrabold uppercase tracking-wider text-white">
                Optional Quotex Trader Sentiment
              </div>
              <p className="text-[11px] text-slate-400">
                Retail trader positioning only — <strong className="text-slate-200">NOT</strong> exchange buyer/seller volume.
              </p>
              {sentimentData?.ok ? (
                <div className="space-y-2 font-mono text-xs">
                  <div className="flex justify-between">
                    <span className="text-[#16C784]">Buy: {sentimentData.buyPct ?? '—'}%</span>
                    <span className="text-[#EA3943]">Sell: {sentimentData.sellPct ?? '—'}%</span>
                  </div>
                  <div className="h-2.5 w-full rounded-full overflow-hidden bg-slate-800 flex">
                    <div
                      className="bg-[#16C784] h-full"
                      style={{ width: `${sentimentData.buyPct ?? 0}%` }}
                    />
                    <div
                      className="bg-[#EA3943] h-full"
                      style={{ width: `${sentimentData.sellPct ?? 0}%` }}
                    />
                  </div>
                </div>
              ) : (
                <div className="text-xs font-mono text-slate-500">
                  {sentimentData?.error ?? 'Unavailable while disconnected.'}
                </div>
              )}
            </div>

            {/* Unmodified AI Engine Compatibility Check */}
            <div className="rounded-2xl border border-slate-800 bg-[#0B1220] p-4 space-y-3">
              <div className="text-xs font-extrabold uppercase tracking-wider text-white">
                Existing AI Engine Verification
              </div>
              <p className="text-[11px] text-slate-400">
                Runs validated PyQuotex candles read-only through the unmodified existing strategy engine.
              </p>
              <button
                type="button"
                disabled={previewLoading}
                onClick={() => void handleAnalyzePreview()}
                className="w-full rounded-xl bg-cyan-500/20 hover:bg-cyan-500/30 border border-cyan-400/50 py-2 text-xs font-extrabold text-[#22D3EE] transition cursor-pointer"
              >
                {previewLoading ? 'Checking Engine...' : 'Verify Read-Only Engine Feed'}
              </button>
              {enginePreview && (
                <div
                  className={`rounded-xl border p-3 text-xs space-y-1 ${
                    enginePreview.ok
                      ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-200'
                      : 'border-amber-500/40 bg-amber-500/10 text-amber-200'
                  }`}
                >
                  {enginePreview.ok && enginePreview.analysis ? (
                    <>
                      <div className="font-bold">
                        Accepted (Unmodified Engine · {enginePreview.analysis.strategyCount} strategies)
                      </div>
                      <div className="font-mono text-[11px]">
                        Bias: {enginePreview.analysis.bias} · Confidence:{' '}
                        {enginePreview.analysis.confidenceScore} · Setup:{' '}
                        {enginePreview.analysis.setupType}
                      </div>
                    </>
                  ) : (
                    <>
                      <div className="font-bold">Blocked ({enginePreview.qualityStatus ?? 'INVALID'})</div>
                      <div className="text-[11px]">{enginePreview.error}</div>
                    </>
                  )}
                </div>
              )}
            </div>
          </section>
        </div>

        {/* Mini Candle Chart & Raw Normalized OHLC Table */}
        <section className="rounded-2xl border border-slate-800 bg-[#0B1220] p-4 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-extrabold uppercase tracking-wider text-white">
              Normalized PyQuotex OHLC Candles ({chartCandles.length} shown)
            </h3>
            <span className="text-[11px] font-mono text-slate-400">
              Volume returned as null if unavailable
            </span>
          </div>

          {chartCandles.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-800 bg-[#050912] py-10 text-center text-xs text-slate-500 font-mono">
              No live PyQuotex candles received yet. Missing candles are never fabricated.
            </div>
          ) : (
            <>
              <MiniOhlcChart candles={chartCandles} />
              <div className="overflow-x-auto max-h-64 rounded-xl border border-slate-800">
                <table className="w-full text-left text-[11px] font-mono tabular-nums">
                  <thead className="bg-[#050912] text-slate-400 sticky top-0">
                    <tr>
                      <th className="px-3 py-2">Start (UTC)</th>
                      <th className="px-3 py-2">Open</th>
                      <th className="px-3 py-2">High</th>
                      <th className="px-3 py-2">Low</th>
                      <th className="px-3 py-2">Close</th>
                      <th className="px-3 py-2">Volume</th>
                      <th className="px-3 py-2">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70">
                    {[...chartCandles].reverse().map((c) => (
                      <tr key={c.time} className="hover:bg-slate-900/50">
                        <td className="px-3 py-1.5 text-slate-300">{formatUtcIso(c.time)}</td>
                        <td className="px-3 py-1.5">{c.open.toFixed(5)}</td>
                        <td className="px-3 py-1.5 text-emerald-300">{c.high.toFixed(5)}</td>
                        <td className="px-3 py-1.5 text-rose-300">{c.low.toFixed(5)}</td>
                        <td className="px-3 py-1.5 font-bold">{c.close.toFixed(5)}</td>
                        <td className="px-3 py-1.5 text-slate-500">{c.volume ?? 'null'}</td>
                        <td className="px-3 py-1.5 text-cyan-300">{c.complete ? 'CLOSED' : 'LIVE'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </section>
      </main>
    </div>
  );
}

function InfoCell({
  label,
  value,
  accent = 'text-slate-100',
  wide = false,
}: {
  label: string;
  value: string;
  accent?: string;
  wide?: boolean;
}) {
  return (
    <div
      className={`rounded-xl border border-slate-800/90 bg-[#050912] p-3 space-y-1 min-w-0 ${
        wide ? 'col-span-2' : ''
      }`}
    >
      <div className="text-[10px] font-sans font-semibold uppercase tracking-wide text-slate-400 truncate">
        {label}
      </div>
      <div className={`text-xs font-bold break-words ${accent}`}>{value}</div>
    </div>
  );
}

function MiniOhlcChart({ candles }: { candles: PyQuotexNormalizedCandle[] }) {
  const width = 960;
  const height = 220;
  const pad = 14;
  const minLow = Math.min(...candles.map((c) => c.low));
  const maxHigh = Math.max(...candles.map((c) => c.high));
  const span = Math.max(maxHigh - minLow, 1e-6);
  const y = (price: number) => height - pad - ((price - minLow) / span) * (height - pad * 2);
  const slot = (width - pad * 2) / Math.max(candles.length, 1);
  const bodyW = Math.max(4, slot * 0.58);

  return (
    <div className="w-full rounded-xl border border-slate-800 bg-[#050912] p-2 overflow-hidden">
      <svg viewBox={`0 0 ${width} ${height}`} className="w-full h-48 block">
        {candles.map((c, idx) => {
          const cx = pad + idx * slot + slot / 2;
          const up = c.close >= c.open;
          const color = up ? '#16C784' : '#EA3943';
          const top = y(Math.max(c.open, c.close));
          const bot = y(Math.min(c.open, c.close));
          return (
            <g key={c.time}>
              <line x1={cx} y1={y(c.high)} x2={cx} y2={y(c.low)} stroke={color} strokeWidth="1.4" />
              <rect
                x={cx - bodyW / 2}
                y={top}
                width={bodyW}
                height={Math.max(bot - top, 2)}
                fill={color}
                rx="1"
              />
            </g>
          );
        })}
      </svg>
    </div>
  );
}
