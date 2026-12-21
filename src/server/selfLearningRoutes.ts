/**
 * Self-Learning AI Knowledge & Use — Authenticated Backend API Routes
 *
 * All endpoints live under /api/self-learning/* and integrate with existing
 * PyQuotex candle fetching & AI Knowledge storage without duplicating connections
 * or exposing credentials/tokens.
 */

import type { Express, Request, Response } from 'express';
import {
  detectMarketRegime,
  evaluateAdaptiveSignalDecision,
} from '../engine/selfLearningCore.ts';
import type {
  AiResultStatus,
  CandleWindowItem,
  KnowledgeStatus,
  MarketKind,
  SignalDirection,
} from '../engine/selfLearningTypes.ts';
import type { PersistentAiKnowledgeState } from '../engine/aiKnowledgeEngine.ts';
import { SelfLearningStore } from './selfLearningStore.ts';

function isSameOrigin(req: Request): boolean {
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    const originHost = new URL(origin).host.toLowerCase();
    const directHost = String(req.headers.host ?? '').split(',')[0].trim().toLowerCase();
    const forwardedHost = String(req.headers['x-forwarded-host'] ?? '').split(',')[0].trim().toLowerCase();
    return Boolean(originHost) && (originHost === directHost || (Boolean(forwardedHost) && originHost === forwardedHost));
  } catch {
    return false;
  }
}

function getActor(req: Request): string {
  const raw = typeof req.body?.actor === 'string' ? req.body.actor.trim() : '';
  if (raw && /^[A-Za-z0-9_.@ -]{2,64}$/.test(raw)) return raw;
  return 'authenticated_user';
}

function requireAdminAuth(req: Request, res: Response): boolean {
  if (!isSameOrigin(req)) {
    res.status(403).json({ ok: false, error: 'Cross-origin mutation rejected.' });
    return false;
  }
  const configuredToken = process.env.AI_ADMIN_TOKEN?.trim();
  if (configuredToken) {
    const authHeader = String(req.headers.authorization ?? '');
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (token !== configuredToken) {
      res.status(401).json({ ok: false, error: 'Admin authorization token required for this action.' });
      return false;
    }
  }
  return true;
}

const VALID_KNOWLEDGE_STATUSES = new Set<KnowledgeStatus>([
  'OBSERVED',
  'CANDIDATE',
  'TESTING',
  'VALIDATED',
  'APPROVED',
  'ACTIVE',
  'SUSPENDED',
  'EXPIRED',
  'REJECTED',
  'ROLLED_BACK',
]);

export function registerSelfLearningRoutes(
  app: Express,
  deps?: {
    getLegacyKnowledge?: () => PersistentAiKnowledgeState | null;
    store?: SelfLearningStore;
  }
): SelfLearningStore {
  const store =
    deps?.store ??
    new SelfLearningStore({
      legacyKnowledge: deps?.getLegacyKnowledge?.() ?? null,
    });
  store.startBackgroundWorker(60_000);

  // Dashboard summary & learning status
  app.get('/api/self-learning/summary', (_req: Request, res: Response) => {
    const state = store.getState();
    res.json({
      ok: true,
      summary: store.getSummary(),
      workerHealth: state.workerHealth,
      settings: state.ai_settings,
      adminTokenRequired: Boolean(process.env.AI_ADMIN_TOKEN?.trim()),
    });
  });

  app.get('/api/self-learning/status', (_req: Request, res: Response) => {
    const state = store.getState();
    res.json({
      ok: true,
      operatingMode: state.ai_settings.operatingMode,
      workerHealth: state.workerHealth,
      dataVersion: state.dataVersion,
      updatedAtUtc: state.updatedAtUtc,
    });
  });

  // Fast cached assistance profile for live Auto AI candidate scoring
  app.get('/api/self-learning/assist-profile', (_req: Request, res: Response) => {
    res.json({ ok: true, profile: store.getAssistProfile() });
  });

  // Independent settings & operating mode
  app.get('/api/self-learning/settings', (_req: Request, res: Response) => {
    res.json({ ok: true, settings: store.getState().ai_settings });
  });

  app.put('/api/self-learning/settings', (req: Request, res: Response) => {
    if (!requireAdminAuth(req, res)) return;
    const patch = req.body?.settings && typeof req.body.settings === 'object' ? req.body.settings : req.body;
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
      res.status(400).json({ ok: false, error: 'Settings payload must be an object.' });
      return;
    }
    const updated = store.updateSettings(patch, getActor(req));
    res.json({ ok: true, settings: updated, summary: store.getSummary() });
  });

  // Trade Memory (immutable snapshots joined with separate results)
  app.get('/api/self-learning/memory', (req: Request, res: Response) => {
    const state = store.getState();
    const limit = Math.max(1, Math.min(200, Math.floor(Number(req.query.limit ?? 80))));
    const marketType = req.query.marketType === 'OTC' || req.query.marketType === 'REAL' ? req.query.marketType : null;
    const resMap = new Map(state.ai_signal_results.map((r) => [r.signalId, r]));
    const ctxMap = new Map(state.ai_market_contexts.map((c) => [c.signalId, c]));
    const anlMap = new Map(state.ai_trade_analysis.map((a) => [a.signalId, a]));

    const items = state.ai_signal_snapshots
      .filter((s) => (!marketType ? true : s.marketType === marketType))
      .slice(0, limit)
      .map((snap) => ({
        snapshot: snap,
        result: resMap.get(snap.signalId) ?? null,
        context: ctxMap.get(snap.signalId) ?? null,
        analysis: anlMap.get(snap.signalId) ?? null,
      }));
    res.json({ ok: true, total: state.ai_signal_snapshots.length, items });
  });

  // Record immutable pre-publication snapshot
  app.post('/api/self-learning/snapshot', (req: Request, res: Response) => {
    if (!isSameOrigin(req)) {
      res.status(403).json({ ok: false, error: 'Cross-origin request rejected.' });
      return;
    }
    const b = req.body ?? {};
    const signalId = typeof b.signalId === 'string' ? b.signalId.trim() : '';
    const symbol = typeof b.symbol === 'string' ? b.symbol.trim() : '';
    const direction: SignalDirection | null = b.direction === 'CALL' || b.direction === 'PUT' ? b.direction : null;
    if (!signalId || !symbol || !direction) {
      res.status(400).json({ ok: false, error: 'signalId, symbol, and direction (CALL/PUT) are required.' });
      return;
    }
    const marketType: MarketKind = b.marketType === 'REAL' || !/_otc$/i.test(symbol) ? (b.marketType === 'OTC' ? 'OTC' : 'REAL') : 'OTC';
    const created = store.recordSnapshot({
      signalId,
      userId: typeof b.userId === 'string' && b.userId.trim() ? b.userId.trim() : 'user',
      symbol,
      marketName: typeof b.marketName === 'string' ? b.marketName : symbol,
      marketType,
      timeframeSec: Number.isFinite(Number(b.timeframeSec)) ? Math.max(30, Number(b.timeframeSec)) : 60,
      expirySec: Number.isFinite(Number(b.expirySec)) ? Math.max(30, Number(b.expirySec)) : 60,
      entryTimeSec: Number.isFinite(Number(b.entryTimeSec)) ? Number(b.entryTimeSec) : Math.floor(Date.now() / 1000),
      entryPrice: Number.isFinite(Number(b.entryPrice)) ? Number(b.entryPrice) : 0,
      payoutPct: Number.isFinite(Number(b.payoutPct)) && Number(b.payoutPct) > 0 ? Number(b.payoutPct) : null,
      direction,
      originalConfidence: Number.isFinite(Number(b.originalConfidence)) ? Number(b.originalConfidence) : 70,
      strategyName: typeof b.strategyName === 'string' && b.strategyName ? b.strategyName : 'AUTO_AI',
      snrZone: typeof b.snrZone === 'string' ? b.snrZone : undefined,
      hintTrend: typeof b.hintTrend === 'string' ? b.hintTrend : undefined,
      hintVolatility: typeof b.hintVolatility === 'string' ? b.hintVolatility : undefined,
      candles: Array.isArray(b.candles) ? (b.candles as CandleWindowItem[]).slice(-30) : [],
      candleComplete: typeof b.candleComplete === 'boolean' ? b.candleComplete : true,
      priceFeedFreshnessMs: Number.isFinite(Number(b.priceFeedFreshnessMs)) ? Number(b.priceFeedFreshnessMs) : null,
      dataQualityScore: Number.isFinite(Number(b.dataQualityScore)) ? Number(b.dataQualityScore) : 80,
      dataOrigin: b.dataOrigin === 'EXECUTED' || b.dataOrigin === 'SIMULATED' ? b.dataOrigin : 'SIMULATED',
    });
    res.json({ ok: true, ...created });
  });

  // Idempotent result verification + post-trade analysis
  app.post('/api/self-learning/verify-result', (req: Request, res: Response) => {
    if (!isSameOrigin(req)) {
      res.status(403).json({ ok: false, error: 'Cross-origin request rejected.' });
      return;
    }
    const b = req.body ?? {};
    const signalId = typeof b.signalId === 'string' ? b.signalId.trim() : '';
    if (!signalId) {
      res.status(400).json({ ok: false, error: 'signalId is required.' });
      return;
    }
    // Optional auto-create snapshot when synced from live client settlement
    if (typeof b.symbol === 'string' && (b.direction === 'CALL' || b.direction === 'PUT')) {
      store.recordSnapshot({
        signalId,
        userId: typeof b.userId === 'string' && b.userId.trim() ? b.userId.trim() : 'user',
        symbol: b.symbol,
        marketName: typeof b.marketName === 'string' ? b.marketName : b.symbol,
        marketType: b.marketType === 'REAL' ? 'REAL' : 'OTC',
        timeframeSec: 60,
        expirySec: 60,
        entryTimeSec: Number.isFinite(Number(b.entryTimeSec)) ? Number(b.entryTimeSec) : Math.floor(Date.now() / 1000) - 60,
        entryPrice: Number.isFinite(Number(b.entryPrice)) ? Number(b.entryPrice) : 0,
        payoutPct: Number.isFinite(Number(b.payoutPct)) && Number(b.payoutPct) > 0 ? Number(b.payoutPct) : null,
        direction: b.direction,
        originalConfidence: Number.isFinite(Number(b.originalConfidence)) ? Number(b.originalConfidence) : 70,
        strategyName: typeof b.strategyName === 'string' ? b.strategyName : 'AUTO_AI',
        snrZone: typeof b.snrZone === 'string' ? b.snrZone : undefined,
        hintTrend: typeof b.hintTrend === 'string' ? b.hintTrend : undefined,
        hintVolatility: typeof b.hintVolatility === 'string' ? b.hintVolatility : undefined,
        candles: Array.isArray(b.candles) ? (b.candles as CandleWindowItem[]).slice(-30) : [],
        dataOrigin: b.outcomeType === 'EXECUTED' ? 'EXECUTED' : 'SIMULATED',
      });
    }

    const explicitStatuses = new Set<AiResultStatus>([
      'PENDING', 'WIN', 'LOSS', 'DRAW', 'INVALID', 'UNKNOWN', 'CANCELLED', 'DATA_ERROR',
    ]);
    const explicitOutcome = explicitStatuses.has(b.status) ? (b.status as AiResultStatus) : undefined;

    const outcome = store.verifyAndAnalyzeResult({
      signalId,
      verifiedSettlementPrice:
        b.settlementPrice !== null && b.settlementPrice !== undefined && Number.isFinite(Number(b.settlementPrice))
          ? Number(b.settlementPrice)
          : null,
      settlementTimestampSec:
        b.settlementTimestampSec !== null && b.settlementTimestampSec !== undefined && Number.isFinite(Number(b.settlementTimestampSec))
          ? Number(b.settlementTimestampSec)
          : null,
      instrumentVerified: typeof b.instrumentVerified === 'boolean' ? b.instrumentVerified : true,
      marketTypeVerified: typeof b.marketTypeVerified === 'boolean' ? b.marketTypeVerified : true,
      feedFreshAtSettlement: typeof b.feedFreshAtSettlement === 'boolean' ? b.feedFreshAtSettlement : true,
      dataSource: typeof b.dataSource === 'string' ? b.dataSource : 'pyquotex_verified',
      explicitOutcome,
      rawOutcomeLabel: typeof b.rawOutcomeLabel === 'string' ? b.rawOutcomeLabel : null,
      outcomeType: b.outcomeType === 'EXECUTED' ? 'EXECUTED' : 'SIMULATED',
    });
    res.json({ ok: true, ...outcome });
  });

  // Individual trade post-analysis
  app.get('/api/self-learning/analysis/:signalId', (req: Request, res: Response) => {
    const id = String(req.params.signalId ?? '').trim();
    const state = store.getState();
    const snapshot = state.ai_signal_snapshots.find((s) => s.signalId === id) ?? null;
    const result = state.ai_signal_results.find((r) => r.signalId === id) ?? null;
    const analysis = state.ai_trade_analysis.find((a) => a.signalId === id) ?? null;
    const counterfactual = state.ai_counterfactual_results.find((c) => c.signalId === id) ?? null;
    if (!snapshot) {
      res.status(404).json({ ok: false, error: 'Signal snapshot not found.' });
      return;
    }
    res.json({ ok: true, snapshot, result, analysis, counterfactual });
  });

  app.get('/api/self-learning/analyses', (req: Request, res: Response) => {
    const outcome = typeof req.query.outcome === 'string' ? req.query.outcome.toUpperCase() : null;
    const state = store.getState();
    const items = state.ai_trade_analysis.filter((a) => (!outcome ? true : a.outcome === outcome));
    res.json({ ok: true, items: items.slice(0, 120) });
  });

  app.get('/api/self-learning/patterns', (_req: Request, res: Response) => {
    const state = store.getState();
    res.json({ ok: true, items: state.ai_pattern_statistics });
  });

  app.get('/api/self-learning/counterfactuals', (_req: Request, res: Response) => {
    const state = store.getState();
    res.json({ ok: true, items: state.ai_counterfactual_results.slice(0, 100) });
  });

  app.get('/api/self-learning/knowledge', (req: Request, res: Response) => {
    const state = store.getState();
    const status = typeof req.query.status === 'string' ? req.query.status.toUpperCase() : null;
    const items = state.ai_knowledge_base.filter((k) => (!status ? true : k.status === status));
    res.json({
      ok: true,
      items,
      versions: state.ai_knowledge_versions.slice(0, 120),
    });
  });

  app.post('/api/self-learning/knowledge/:id/transition', (req: Request, res: Response) => {
    if (!requireAdminAuth(req, res)) return;
    const id = String(req.params.id ?? '').trim();
    const toStatus = String(req.body?.toStatus ?? '').toUpperCase() as KnowledgeStatus;
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';
    if (!VALID_KNOWLEDGE_STATUSES.has(toStatus)) {
      res.status(400).json({ ok: false, error: 'Invalid target knowledge status.' });
      return;
    }
    const out = store.transitionKnowledge(id, toStatus, getActor(req), reason);
    if (!out.ok) {
      res.status(400).json(out);
      return;
    }
    res.json({ ok: true, record: out.record });
  });

  app.post('/api/self-learning/knowledge/:id/activate', (req: Request, res: Response) => {
    if (!requireAdminAuth(req, res)) return;
    const id = String(req.params.id ?? '').trim();
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : 'Reviewed & activated from AI Lab';
    const out = store.quickActivateKnowledge(id, getActor(req), reason);
    if (!out.ok) {
      res.status(400).json(out);
      return;
    }
    res.json({ ok: true, record: out.record, summary: store.getSummary(), profile: store.getAssistProfile() });
  });

  app.get('/api/self-learning/strategies', (_req: Request, res: Response) => {
    res.json({ ok: true, items: store.getState().ai_strategy_performance });
  });

  app.get('/api/self-learning/models', (_req: Request, res: Response) => {
    const state = store.getState();
    res.json({
      ok: true,
      models: state.ai_model_versions,
      metrics: state.ai_model_metrics,
      validationRuns: state.ai_validation_runs.slice(0, 40),
    });
  });

  app.get('/api/self-learning/models/compare', (_req: Request, res: Response) => {
    const state = store.getState();
    const champion = state.ai_model_versions.find((m) => m.role === 'CHAMPION' && m.deploymentStatus === 'ACTIVE') ?? null;
    const challenger = state.ai_model_versions.find((m) => m.role === 'CHALLENGER') ?? state.ai_model_versions[0] ?? null;
    res.json({ ok: true, champion, challenger });
  });

  app.post('/api/self-learning/models/train', (req: Request, res: Response) => {
    if (!requireAdminAuth(req, res)) return;
    const out = store.runTrainingJob(getActor(req));
    res.json({ ok: true, ...out, summary: store.getSummary() });
  });

  app.post('/api/self-learning/models/validate', (req: Request, res: Response) => {
    if (!requireAdminAuth(req, res)) return;
    const driftCount = store.runDriftCheck(getActor(req));
    const out = store.runTrainingJob(getActor(req));
    res.json({ ok: true, driftCount, ...out });
  });

  app.post('/api/self-learning/models/:id/promote', (req: Request, res: Response) => {
    if (!requireAdminAuth(req, res)) return;
    const out = store.promoteModel(String(req.params.id ?? '').trim(), getActor(req));
    if (!out.ok) {
      res.status(400).json(out);
      return;
    }
    res.json({ ok: true, model: out.model, summary: store.getSummary() });
  });

  app.post('/api/self-learning/models/rollback', (req: Request, res: Response) => {
    if (!requireAdminAuth(req, res)) return;
    const reason = typeof req.body?.reason === 'string' && req.body.reason.trim()
      ? req.body.reason.trim()
      : 'Manual administrator rollback requested';
    const out = store.rollbackModel(reason, getActor(req));
    if (!out.ok) {
      res.status(400).json(out);
      return;
    }
    res.json({ ...out, summary: store.getSummary() });
  });

  app.get('/api/self-learning/jobs', (_req: Request, res: Response) => {
    res.json({ ok: true, items: store.getState().ai_training_jobs.slice(0, 60) });
  });

  app.get('/api/self-learning/shadow', (_req: Request, res: Response) => {
    res.json({
      ok: true,
      items: store.getState().ai_shadow_predictions.slice(0, 120),
      metrics: store.getShadowMetrics(),
    });
  });

  app.get('/api/self-learning/shadow-metrics', (_req: Request, res: Response) => {
    res.json({ ok: true, metrics: store.getShadowMetrics() });
  });

  app.get('/api/self-learning/export', (_req: Request, res: Response) => {
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Content-Disposition', 'attachment; filename="self-learning-ai-knowledge.json"');
    res.send(JSON.stringify(store.exportKnowledgeSnapshot(), null, 2));
  });

  app.get('/api/self-learning/logs', (_req: Request, res: Response) => {
    res.json({ ok: true, items: store.getState().ai_learning_logs.slice(0, 150) });
  });

  app.get('/api/self-learning/drift', (_req: Request, res: Response) => {
    res.json({ ok: true, items: store.getState().ai_drift_events.slice(0, 80) });
  });

  app.get('/api/self-learning/audit', (_req: Request, res: Response) => {
    res.json({ ok: true, items: store.getState().ai_audit_logs.slice(0, 120) });
  });

  app.post('/api/self-learning/sync-existing', (req: Request, res: Response) => {
    if (!requireAdminAuth(req, res)) return;
    const actor = getActor(req);
    let importedSnapshots = 0;
    let enrichedSnapshots = 0;
    let importedKnowledge = 0;
    let updatedKnowledge = 0;

    // 1. Pull real settled History signals sent by client (preserves true prices & directions!)
    if (Array.isArray(req.body?.signals) && req.body.signals.length > 0) {
      const fromSignals = store.importFromSignals(req.body.signals.slice(0, 300), actor);
      importedSnapshots += fromSignals.importedSnapshots;
      enrichedSnapshots += fromSignals.enrichedSnapshots;
    }

    // 2. Also pull any missing events & updated global trap guards from legacy AI Knowledge store
    const legacy = deps?.getLegacyKnowledge?.() ?? null;
    if (legacy) {
      const fromLegacy = store.importFromLegacyKnowledge(legacy, actor);
      importedSnapshots += fromLegacy.importedSnapshots;
      importedKnowledge += fromLegacy.importedKnowledge;
      updatedKnowledge += fromLegacy.updatedKnowledge;
    }

    res.json({
      ok: true,
      importedSnapshots,
      enrichedSnapshots,
      importedKnowledge,
      updatedKnowledge,
      summary: store.getSummary(),
      profile: store.getAssistProfile(),
    });
  });

  // Live evidence-based evaluation + "Why AI Selected This Signal" explanation (never fabricates edge)
  app.post('/api/self-learning/evaluate', (req: Request, res: Response) => {
    const b = req.body ?? {};
    const symbol = typeof b.symbol === 'string' ? b.symbol.trim() : '';
    const direction: 'CALL' | 'PUT' | 'WAIT' =
      b.direction === 'CALL' || b.direction === 'PUT' ? b.direction : 'WAIT';
    const marketType: MarketKind = b.marketType === 'REAL' ? 'REAL' : /_otc$/i.test(symbol) ? 'OTC' : 'REAL';
    const state = store.getState();

    const ctx = detectMarketRegime({
      signalId: typeof b.signalId === 'string' ? b.signalId : 'eval_preview',
      symbol: symbol || 'EURUSD_otc',
      marketType,
      timeframeSec: Number.isFinite(Number(b.timeframeSec)) ? Number(b.timeframeSec) : 60,
      candles: Array.isArray(b.candles) ? (b.candles as CandleWindowItem[]) : [],
      direction: direction === 'WAIT' ? null : direction,
      snrZone: typeof b.snrZone === 'string' ? b.snrZone : 'MID_RANGE',
      hintTrend: typeof b.hintTrend === 'string' ? b.hintTrend : undefined,
      hintVolatility: typeof b.hintVolatility === 'string' ? b.hintVolatility : undefined,
      dataQualityScore: Number.isFinite(Number(b.dataQualityScore)) ? Number(b.dataQualityScore) : 80,
    });

    const evalOut = evaluateAdaptiveSignalDecision({
      state,
      symbol: symbol || 'EURUSD_otc',
      marketName: typeof b.marketName === 'string' ? b.marketName : symbol || 'Pair',
      marketType,
      timeframeSec: Number.isFinite(Number(b.timeframeSec)) ? Number(b.timeframeSec) : 60,
      expirySec: Number.isFinite(Number(b.expirySec)) ? Number(b.expirySec) : 60,
      payoutPct: Number.isFinite(Number(b.payoutPct)) && Number(b.payoutPct) > 0 ? Number(b.payoutPct) : null,
      originalDirection: direction,
      originalConfidence: Number.isFinite(Number(b.originalConfidence)) ? Number(b.originalConfidence) : 70,
      strategyName: typeof b.strategyName === 'string' ? b.strategyName : 'AUTO_AI',
      context: ctx,
      confirmations: Array.isArray(b.confirmations) ? b.confirmations.filter((x: unknown): x is string => typeof x === 'string') : [],
      dataQualityScore: Number.isFinite(Number(b.dataQualityScore)) ? Number(b.dataQualityScore) : 80,
      candleComplete: typeof b.candleComplete === 'boolean' ? b.candleComplete : true,
      priceFeedFreshnessMs: Number.isFinite(Number(b.priceFeedFreshnessMs)) ? Number(b.priceFeedFreshnessMs) : null,
      signalId: typeof b.signalId === 'string' ? b.signalId : null,
    });

    // Save shadow prediction whenever shadow testing is ON in SHADOW, ASSISTED, or VALIDATED_ADAPTIVE mode
    const mode = state.ai_settings.operatingMode;
    if (
      (mode === 'SHADOW' || mode === 'ASSISTED' || mode === 'VALIDATED_ADAPTIVE') &&
      state.ai_settings.enableShadowTesting &&
      typeof b.signalId === 'string' &&
      b.signalId &&
      !state.ai_shadow_predictions.some((p) => p.signalId === b.signalId)
    ) {
      state.ai_shadow_predictions.unshift({
        shadowId: `shd_${b.signalId}`,
        signalId: b.signalId,
        symbol,
        marketType,
        baselineDirection: direction === 'WAIT' ? null : direction,
        aiDecision: evalOut.finalDecision,
        aiDirection: evalOut.finalDecision === 'BUY' ? 'CALL' : evalOut.finalDecision === 'SELL' ? 'PUT' : null,
        calibratedProb: evalOut.calibratedProbability,
        expectedValue: evalOut.expectedValue,
        agreedWithBaseline:
          (direction === 'CALL' && evalOut.finalDecision === 'BUY') ||
          (direction === 'PUT' && evalOut.finalDecision === 'SELL') ||
          (direction === 'WAIT' && evalOut.finalDecision === 'NO_TRADE'),
        actualOutcome: 'PENDING',
        baselineWouldWin: null,
        aiWouldWin: null,
        recordedAtUtc: new Date().toISOString(),
      });
      if (state.ai_shadow_predictions.length > 500) {
        state.ai_shadow_predictions.length = 500;
      }
      store.persist();
    }

    res.json({ ok: true, ...evalOut });
  });

  return store;
}
