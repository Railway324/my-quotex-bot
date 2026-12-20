import type { Express, Request, Response } from 'express';
import {
  evaluateOtcQuantPair,
  isOtcQuantSymbol,
  runOtcWalkForwardBacktest,
  validateOtcCandleSeries,
} from '../engine/otcQuant/index.ts';
import type { PyQuotexMarketType, PyQuotexNormalizedCandle } from '../engine/pyquotex.ts';

interface OtcQuantRouteDeps {
  isEnabled: () => boolean;
  isConfigured: () => boolean;
  fetchCandles: (
    symbol: string,
    marketType: PyQuotexMarketType,
    period: number,
    limit: number
  ) => Promise<
    | { ok: true; data: Record<string, unknown> }
    | { ok: false; status?: number; error: string }
  >;
}

export function registerOtcQuantRoutes(app: Express, deps: OtcQuantRouteDeps): void {
  // Strictly OTC-only live quantitative analysis endpoint (never alters existing routes/strategies)
  app.get('/api/otc-quant/analyze', async (req: Request, res: Response) => {
    const symbol = typeof req.query.symbol === 'string' ? req.query.symbol.trim() : '';
    if (!symbol || !isOtcQuantSymbol(symbol)) {
      res.status(400).json({
        ok: false,
        error: 'OTC Quant Engine only accepts Quotex OTC symbols (e.g., EURUSD_otc). Real Market symbols are rejected.',
      });
      return;
    }

    if (!deps.isEnabled() || !deps.isConfigured()) {
      res.json({
        ok: false,
        symbol,
        marketType: 'OTC',
        error: !deps.isEnabled()
          ? 'PyQuotex connector is disabled.'
          : 'PyQuotex service URL is not configured.',
      });
      return;
    }

    const minScoreRaw = Number(req.query.minScore ?? 65);
    const minScore = Number.isFinite(minScoreRaw) ? Math.max(50, Math.min(95, Math.floor(minScoreRaw))) : 65;

    const upstream = await deps.fetchCandles(symbol, 'OTC', 60, 240);
    if (!upstream.ok) {
      res.json({
        ok: false,
        symbol,
        marketType: 'OTC',
        error: upstream.error,
      });
      return;
    }

    const candles = Array.isArray(upstream.data.candles)
      ? (upstream.data.candles as PyQuotexNormalizedCandle[])
      : [];

    try {
      const snapshot = evaluateOtcQuantPair({
        symbol,
        candles1m: candles,
        nowMs: Date.now(),
        minScore,
      });
      res.json({ ok: true, ...snapshot });
    } catch (err) {
      res.status(500).json({
        ok: false,
        symbol,
        error: err instanceof Error ? err.message : 'OTC Quant analysis error.',
      });
    }
  });

  // Zero-look-ahead walk-forward backtest strictly for OTC symbols (requires >= 200 eligible setups)
  app.get('/api/otc-quant/backtest', async (req: Request, res: Response) => {
    const symbol = typeof req.query.symbol === 'string' ? req.query.symbol.trim() : '';
    if (!symbol || !isOtcQuantSymbol(symbol)) {
      res.status(400).json({
        ok: false,
        error: 'OTC Quant Backtest only accepts Quotex OTC symbols (e.g., EURUSD_otc).',
      });
      return;
    }

    if (!deps.isEnabled() || !deps.isConfigured()) {
      res.json({
        ok: false,
        symbol,
        marketType: 'OTC',
        error: !deps.isEnabled()
          ? 'PyQuotex connector is disabled.'
          : 'PyQuotex service URL is not configured.',
      });
      return;
    }

    const payoutRaw = Number(req.query.payout ?? 82);
    const payoutPct = Number.isFinite(payoutRaw) ? Math.max(50, Math.min(98, payoutRaw)) : 82;

    const upstream = await deps.fetchCandles(symbol, 'OTC', 60, 400);
    if (!upstream.ok) {
      res.json({
        ok: false,
        symbol,
        marketType: 'OTC',
        error: upstream.error,
      });
      return;
    }

    const raw = Array.isArray(upstream.data.candles)
      ? (upstream.data.candles as PyQuotexNormalizedCandle[])
      : [];
    const { cleanBars } = validateOtcCandleSeries(raw, 60, Math.floor(Date.now() / 1000));
    const report = runOtcWalkForwardBacktest(symbol, cleanBars, { payoutPct });
    res.json({ ok: true, ...report });
  });
}
