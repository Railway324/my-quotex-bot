import 'dotenv/config';
import express from 'express';
import { createServer } from 'http';
import path from 'path';
import type { Timeframe } from './src/engine/types.ts';
import { registerPyQuotexBridge } from './src/server/pyquotexBridge.ts';
import { getSharedAiKnowledgeSnapshot, registerAiKnowledgeRoutes } from './src/server/aiKnowledgeRoutes.ts';
import { registerSelfLearningRoutes } from './src/server/selfLearningRoutes.ts';
import { GeminiOtcAnalyst } from './src/server/geminiAnalyst.ts';
import { SniperService } from './src/server/sniperService.ts';

const PORT = Number(process.env.PORT) || 3000;
const ALLOWED_TFS = new Set<Timeframe>(['1m', '5m', '15m', '30m', '1h', '4h']);

async function startServer() {
  const app = express();
  const httpServer = createServer(app);
  app.use(express.json({ limit: '1mb' }));

  const geminiAnalyst = new GeminiOtcAnalyst((uid?: string) => getSharedAiKnowledgeSnapshot(uid));
  const sniper = new SniperService(geminiAnalyst);
  registerPyQuotexBridge(app, httpServer);
  registerAiKnowledgeRoutes(app, { geminiAnalyst });
  registerSelfLearningRoutes(app, {
    getLegacyKnowledge: () => getSharedAiKnowledgeSnapshot(),
  });

  app.get('/api/state', (_req, res) => {
    res.json(sniper.getSnapshot());
  });

  app.get('/api/biquote/status', (_req, res) => {
    res.json(sniper.getBiquoteStatus());
  });

  app.get('/api/stream', (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    const sendSnapshot = (snap: unknown) => {
      res.write(`data: ${JSON.stringify(snap)}\n\n`);
    };

    sendSnapshot(sniper.getSnapshot());
    const unsub = sniper.subscribe(sendSnapshot);

    req.on('close', () => {
      unsub();
    });
  });

  app.post('/api/markets/select', async (req, res) => {
    const symbols = Array.isArray(req.body?.symbols) ? (req.body.symbols as string[]) : [];
    const snapshot = await sniper.setSelectedSymbols(symbols);
    res.json(snapshot);
  });

  app.post('/api/markets/focus', (req, res) => {
    const symbol = typeof req.body?.symbol === 'string' ? req.body.symbol : '';
    if (!symbol) {
      res.status(400).json({ error: 'Symbol is required.' });
      return;
    }
    res.json(sniper.setFocusedSymbol(symbol));
  });

  app.post('/api/sniper/control', (req, res) => {
    const action = req.body?.action;
    if (action !== 'START' && action !== 'STOP' && action !== 'PAUSE' && action !== 'RESUME') {
      res.status(400).json({ error: 'Invalid sniper control action.' });
      return;
    }
    res.json(sniper.setControl(action));
  });

  app.post('/api/config', async (req, res) => {
    const snapshot = await sniper.updateConfig({
      minConfidenceScore: req.body?.minConfidenceScore,
      minPayoutPct: req.body?.minPayoutPct,
      mtgEnabled: req.body?.mtgEnabled,
    });
    res.json(snapshot);
  });

  app.get('/api/candles', async (req, res) => {
    const symbol = typeof req.query.symbol === 'string' ? req.query.symbol : '';
    const tfRaw = typeof req.query.tf === 'string' ? (req.query.tf.toLowerCase() as Timeframe) : '1m';
    const tf: Timeframe = ALLOWED_TFS.has(tfRaw) ? tfRaw : '1m';
    if (!symbol) {
      res.status(400).json({ error: 'Missing symbol query parameter.' });
      return;
    }
    try {
      const data = await sniper.getChartCandles(symbol, tf);
      if (data.subscriptionBlocked) {
        res.json({
          ok: false,
          symbol,
          tf,
          subscriptionBlocked: true,
          error: data.error,
          candles: [],
        });
        return;
      }
      res.json({ ok: true, symbol, tf, ...data });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to load OTCFeed candles';
      res.status(502).json({ ok: false, error: msg });
    }
  });

  app.get('/api/backtest', async (req, res) => {
    const symbol = typeof req.query.symbol === 'string' && req.query.symbol ? req.query.symbol : undefined;
    const detailed = req.query.detailed === '1' || req.query.detailed === 'true';
    try {
      const report = await sniper.runBacktest(symbol, detailed);
      res.json({ ok: true, ...report });
    } catch (err) {
      res.status(502).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Backtest failed',
      });
    }
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`OTC AI AUTO SNIPER server running on http://0.0.0.0:${PORT}`);
    void sniper.init();
  });
}

startServer().catch((err) => {
  console.error('Fatal startup error:', err);
  process.exit(1);
});
