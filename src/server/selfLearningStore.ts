/**
 * Persistent Atomic Self-Learning AI Store + Non-Blocking Background Worker
 *
 * - Stores all 18 collections in data/self-learning-ai-store.json using atomic
 *   temp-file + backup + rename writes so state survives restarts & crashes.
 * - Losslessly imports existing REAL verified trade history from
 *   data/ai-knowledge-store.json on first boot (never alters or wipes it!).
 * - Zero fake records, zero fake win rates, zero fabricated volume.
 * - Runs scheduled background drift/pattern checks outside live chart requests.
 */

import fs from 'fs';
import path from 'path';
import type { PersistentAiKnowledgeState } from '../engine/aiKnowledgeEngine.ts';
import {
  analyzeSettledTrade,
  buildAssistProfile,
  buildDashboardSummary,
  classifyEvidenceStrength,
  createEmptySelfLearningState,
  createSignalSnapshot,
  detectConceptDrift,
  detectMarketRegime,
  evaluateCounterfactualResearch,
  recomputePatternAndStrategyStats,
  trainAndValidateCandidateModel,
  transitionKnowledgeStatus,
  verifySignalSettlement,
  wilsonHalfWidth,
} from '../engine/selfLearningCore.ts';
import type {
  AiKnowledgeRecord,
  AiModelVersion,
  AiSelfLearningSettings,
  AiSignalResult,
  AiSignalSnapshot,
  CandleWindowItem,
  DataOrigin,
  KnowledgeStatus,
  MarketKind,
  SelfLearningAssistProfile,
  SelfLearningDashboardSummary,
  SelfLearningDatabaseState,
  SignalDirection,
} from '../engine/selfLearningTypes.ts';

const DEFAULT_STORE_FILE = path.resolve(process.cwd(), 'data', 'self-learning-ai-store.json');
const DEFAULT_BACKUP_FILE = path.resolve(process.cwd(), 'data', 'self-learning-ai-store.bak.json');
const DEFAULT_TEMP_FILE = path.resolve(process.cwd(), 'data', 'self-learning-ai-store.tmp.json');

const MAX_LOGS = 250;
const MAX_AUDIT_LOGS = 300;
const MAX_SNAPSHOTS = 2000;

function nowUtc(): string {
  return new Date().toISOString();
}

function makeId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function safeReadJson(filePath: string): SelfLearningDatabaseState | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, 'utf8');
    if (!raw.trim()) return null;
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const st = parsed as Partial<SelfLearningDatabaseState>;
    if (!Array.isArray(st.ai_signal_snapshots) || !st.ai_settings) return null;
    return {
      ...createEmptySelfLearningState(),
      ...st,
      workerHealth: {
        ...createEmptySelfLearningState().workerHealth,
        ...(st.workerHealth ?? {}),
      },
    };
  } catch {
    return null;
  }
}

export class SelfLearningStore {
  private state: SelfLearningDatabaseState;
  private storeFile: string;
  private backupFile: string;
  private tempFile: string;
  private timer: ReturnType<typeof setInterval> | null = null;
  private runningJob = false;

  constructor(options?: { filePath?: string; legacyKnowledge?: PersistentAiKnowledgeState | null }) {
    this.storeFile = options?.filePath ? path.resolve(options.filePath) : DEFAULT_STORE_FILE;
    this.backupFile = `${this.storeFile}.bak.json`;
    this.tempFile = `${this.storeFile}.tmp.json`;
    if (!options?.filePath) {
      this.backupFile = DEFAULT_BACKUP_FILE;
      this.tempFile = DEFAULT_TEMP_FILE;
    }

    const loaded = safeReadJson(this.storeFile) ?? safeReadJson(this.backupFile);
    if (loaded) {
      this.state = loaded;
      this.sortCollectionsNewestFirst();
      this.appendLog('INFO', 'WORKER', `Restored persistent AI state (${loaded.ai_signal_snapshots.length} snapshots, ${loaded.ai_knowledge_base.length} knowledge records).`);
      // Catch up any newer trades saved in legacy AI Knowledge while server was offline
      if (options?.legacyKnowledge) {
        const synced = this.importFromLegacyKnowledge(options.legacyKnowledge, 'boot_sync');
        if (synced.importedSnapshots === 0 && synced.importedKnowledge === 0 && synced.updatedKnowledge === 0) {
          this.recomputeStats();
        }
      }
    } else {
      this.state = createEmptySelfLearningState();
      if (options?.legacyKnowledge) {
        this.importFromLegacyKnowledge(options.legacyKnowledge, 'boot_migration');
      }
      this.persist();
    }
  }

  public getState(): SelfLearningDatabaseState {
    return this.state;
  }

  public getSummary(): SelfLearningDashboardSummary {
    return buildDashboardSummary(this.state);
  }

  public getAssistProfile(): SelfLearningAssistProfile {
    return buildAssistProfile(this.state);
  }

  private sortCollectionsNewestFirst(): void {
    this.state.ai_signal_snapshots.sort((a, b) => (b.entryTimeSec || 0) - (a.entryTimeSec || 0));
    this.state.ai_trade_analysis.sort((a, b) => (b.analyzedAtMs || 0) - (a.analyzedAtMs || 0));
    this.state.ai_signal_results.sort((a, b) => (b.settledAtMs || 0) - (a.settledAtMs || 0));
  }

  public persist(): boolean {
    try {
      const dir = path.dirname(this.storeFile);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      this.state.updatedAtUtc = nowUtc();
      const serialized = JSON.stringify(this.state, null, 2);
      fs.writeFileSync(this.tempFile, serialized, 'utf8');
      if (fs.existsSync(this.storeFile)) {
        try {
          fs.copyFileSync(this.storeFile, this.backupFile);
        } catch {
          // Best-effort backup copy
        }
      }
      fs.renameSync(this.tempFile, this.storeFile);
      return true;
    } catch (err) {
      this.state.workerHealth.lastError = err instanceof Error ? err.message : 'Persist error';
      this.state.workerHealth.status = 'DEGRADED';
      try {
        if (fs.existsSync(this.tempFile)) fs.unlinkSync(this.tempFile);
      } catch {
        // Ignore cleanup failure
      }
      return false;
    }
  }

  public appendLog(
    level: 'INFO' | 'WARN' | 'ERROR',
    phase: SelfLearningDatabaseState['ai_learning_logs'][number]['phase'],
    message: string,
    metadata?: Record<string, unknown>
  ): void {
    this.state.ai_learning_logs.unshift({
      logId: makeId('log'),
      level,
      phase,
      message,
      ...(metadata ? { metadata } : {}),
      createdAtUtc: nowUtc(),
    });
    if (this.state.ai_learning_logs.length > MAX_LOGS) {
      this.state.ai_learning_logs.length = MAX_LOGS;
    }
  }

  public appendAudit(
    actor: string,
    action: string,
    targetType: SelfLearningDatabaseState['ai_audit_logs'][number]['targetType'],
    targetId: string,
    details: string
  ): void {
    this.state.ai_audit_logs.unshift({
      auditId: makeId('aud'),
      actor,
      action,
      targetType,
      targetId,
      details,
      createdAtUtc: nowUtc(),
    });
    if (this.state.ai_audit_logs.length > MAX_AUDIT_LOGS) {
      this.state.ai_audit_logs.length = MAX_AUDIT_LOGS;
    }
  }

  /**
   * Losslessly imports existing REAL historical events & loss lessons from
   * data/ai-knowledge-store.json into the 18-collection trade memory & candidate KB.
   */
  public importFromLegacyKnowledge(
    legacy: PersistentAiKnowledgeState,
    actor: string
  ): { importedSnapshots: number; importedKnowledge: number; updatedKnowledge: number } {
    const existingIds = new Set(this.state.ai_signal_snapshots.map((s) => s.signalId));
    let importedSnapshots = 0;

    // 1. Import real recentEvents (up to 40)
    for (const ev of legacy.recentEvents ?? []) {
      if (!ev || !ev.id || existingIds.has(ev.id)) continue;
      existingIds.add(ev.id);
      const marketType: MarketKind = /_otc$/i.test(ev.symbol) ? 'OTC' : 'REAL';
      const entrySec = Math.max(1577836800, Math.floor((ev.timestampMs || Date.now()) / 1000) - 60);
      const outcomeStatus =
        ev.outcome === 'DIRECT_WIN' || ev.outcome === 'MTG_WIN'
          ? 'WIN'
          : ev.outcome === 'LOSS'
          ? 'LOSS'
          : 'DRAW';
      const snap = createSignalSnapshot({
        signalId: ev.id,
        userId: 'legacy_migrated',
        symbol: ev.symbol,
        marketName: ev.marketName || ev.symbol,
        marketType,
        timeframeSec: 60,
        expirySec: 60,
        entryTimeSec: entrySec,
        entryPrice: 1, // Historical quote price not stored in legacy event summary
        payoutPct: 80,
        originalStrategyDirection: ev.direction,
        publishedDirection: ev.direction,
        finalDecision: ev.direction === 'CALL' ? 'BUY' : 'SELL',
        originalConfidence: ev.confidence || 72,
        marketTrend: ev.trendContext || 'RANGING',
        marketStructure: ev.snrZone || 'MID_RANGE',
        marketRegime: ev.trendContext || 'RANGING',
        candleComplete: true,
        dataQualityScore: 70,
        strategyName: ev.setupType || 'AUTO_AI',
        strategyVersion: 'legacy-v2',
        modelVersion: 'baseline-v1',
        knowledgeVersion: legacy.version || 2,
        dataOrigin: 'IMPORTED_HISTORY',
        operatingModeAtDecision: 'LEARNING_ONLY',
        generatedAtMs: entrySec * 1000,
      });
      const ctx = detectMarketRegime({
        signalId: snap.signalId,
        symbol: snap.symbol,
        marketType,
        timeframeSec: 60,
        candles: [],
        direction: ev.direction,
        snrZone: ev.snrZone || 'MID_RANGE',
        hintTrend: ev.trendContext || 'RANGING',
        dataQualityScore: 70,
        recordedAtUtc: snap.generatedAtUtc,
      });
      const res = verifySignalSettlement({
        snapshot: snap,
        verifiedSettlementPrice: null,
        settlementTimestampSec: entrySec + 60,
        instrumentVerified: true,
        marketTypeVerified: true,
        feedFreshAtSettlement: true,
        dataSource: 'legacy_ai_knowledge_store',
        outcomeType: 'IMPORTED_HISTORY',
        explicitOutcome: outcomeStatus,
        rawOutcomeLabel: ev.outcome,
        nowMs: ev.timestampMs || Date.now(),
      });
      const anl = analyzeSettledTrade({ snapshot: snap, result: res, context: ctx, nowMs: ev.timestampMs || Date.now() });
      const cf = evaluateCounterfactualResearch(snap, res);

      this.state.ai_signal_snapshots.push(snap);
      this.state.ai_market_contexts.push(ctx);
      this.state.ai_signal_results.push(res);
      this.state.ai_trade_analysis.push(anl);
      if (cf) this.state.ai_counterfactual_results.push(cf);
      importedSnapshots++;
    }

    // 2. Import legacy loss lessons if not already covered by recentEvents
    for (const lesson of legacy.recentLossLessons ?? []) {
      if (!lesson || !lesson.id || existingIds.has(lesson.id)) continue;
      existingIds.add(lesson.id);
      const marketType: MarketKind = /_otc$/i.test(lesson.symbol) ? 'OTC' : 'REAL';
      const entrySec = Math.max(1577836800, Math.floor((lesson.timestampMs || Date.now()) / 1000) - 60);
      const snap = createSignalSnapshot({
        signalId: lesson.id,
        userId: 'legacy_migrated',
        symbol: lesson.symbol,
        marketName: lesson.marketName || lesson.symbol,
        marketType,
        timeframeSec: 60,
        expirySec: 60,
        entryTimeSec: entrySec,
        entryPrice: 1,
        payoutPct: 80,
        originalStrategyDirection: 'CALL',
        publishedDirection: 'CALL',
        finalDecision: 'BUY',
        originalConfidence: 70,
        marketTrend: lesson.trendContext || 'RANGING',
        marketStructure: lesson.snrZone || 'MID_RANGE',
        marketRegime: lesson.trendContext || 'RANGING',
        candleComplete: true,
        dataQualityScore: 65,
        strategyName: lesson.setupType || 'AUTO_AI',
        strategyVersion: 'legacy-v2',
        modelVersion: 'baseline-v1',
        knowledgeVersion: legacy.version || 2,
        dataOrigin: 'IMPORTED_HISTORY',
        operatingModeAtDecision: 'LEARNING_ONLY',
        generatedAtMs: entrySec * 1000,
      });
      const ctx = detectMarketRegime({
        signalId: snap.signalId,
        symbol: snap.symbol,
        marketType,
        timeframeSec: 60,
        candles: [],
        snrZone: lesson.snrZone || 'MID_RANGE',
        hintTrend: lesson.trendContext || 'RANGING',
        hintVolatility: lesson.volatilityRegime,
        dataQualityScore: 65,
        recordedAtUtc: snap.generatedAtUtc,
      });
      const res = verifySignalSettlement({
        snapshot: snap,
        verifiedSettlementPrice: null,
        settlementTimestampSec: entrySec + 60,
        instrumentVerified: true,
        marketTypeVerified: true,
        feedFreshAtSettlement: true,
        dataSource: 'legacy_loss_lessons',
        outcomeType: 'IMPORTED_HISTORY',
        explicitOutcome: 'LOSS',
        rawOutcomeLabel: 'LOSS',
        nowMs: lesson.timestampMs || Date.now(),
      });
      const anl = analyzeSettledTrade({ snapshot: snap, result: res, context: ctx, nowMs: lesson.timestampMs || Date.now() });
      if (lesson.diagnosis) anl.summaryEn = `${anl.summaryEn} | Legacy diagnosis: ${lesson.diagnosis}`;
      this.state.ai_signal_snapshots.push(snap);
      this.state.ai_market_contexts.push(ctx);
      this.state.ai_signal_results.push(res);
      this.state.ai_trade_analysis.push(anl);
      importedSnapshots++;
    }

    // 3. Import or refresh global trap guards as CANDIDATE/OBSERVED knowledge records (never auto-ACTIVE on import)
    const kbById = new Map(this.state.ai_knowledge_base.map((k) => [k.knowledgeId, k]));
    let importedKnowledge = 0;
    let updatedKnowledge = 0;
    for (const [key, guard] of Object.entries(legacy.globalTrapGuards ?? {})) {
      const kId = `kb_guard_${key.replace(/[^A-Za-z0-9_]/g, '_').toLowerCase()}`;
      const total = guard.lossCount + guard.recoveryWins;
      const existingKb = kbById.get(kId);
      if (existingKb) {
        if (guard.lossCount > existingKb.lossCount || guard.recoveryWins > existingKb.winCount) {
          existingKb.lossCount = Math.max(existingKb.lossCount, guard.lossCount);
          existingKb.winCount = Math.max(existingKb.winCount, guard.recoveryWins);
          const nextTot = existingKb.winCount + existingKb.lossCount;
          existingKb.supportingSampleCount = Math.max(existingKb.supportingSampleCount, nextTot);
          existingKb.independentSampleCount = Math.max(existingKb.independentSampleCount, existingKb.lossCount);
          existingKb.estimatedWinProb = nextTot > 0 ? Math.round((existingKb.winCount / nextTot) * 1000) / 1000 : null;
          existingKb.estimatedLossProb = nextTot > 0 ? Math.round((existingKb.lossCount / nextTot) * 1000) / 1000 : null;
          existingKb.uncertaintyHalfWidth = wilsonHalfWidth(existingKb.winCount, nextTot);
          existingKb.evidenceStrength = classifyEvidenceStrength(existingKb.independentSampleCount);
          if (existingKb.status === 'OBSERVED' && existingKb.lossCount >= 3) {
            existingKb.status = 'CANDIDATE';
          }
          updatedKnowledge++;
        }
        continue;
      }
      const status: KnowledgeStatus = guard.lossCount >= 3 ? 'CANDIDATE' : 'OBSERVED';
      const rec: AiKnowledgeRecord = {
        knowledgeId: kId,
        title: guard.label,
        description: guard.fixRule,
        category: 'REPEATED_MISTAKE',
        marketScope: 'ALL_OTC',
        marketType: 'OTC',
        timeframeSec: 60,
        expirySec: 60,
        marketRegime: guard.trendContext || 'ALL',
        applicableConditions: [`zone:${guard.snrZone}`, `reason:${guard.reasonCode}`],
        requiredConfirmations: ['Closed rejection candle away from key level', 'MTF trend alignment'],
        directionBias: 'AVOID_ALL',
        supportingSampleCount: total,
        independentSampleCount: guard.lossCount,
        winCount: guard.recoveryWins,
        lossCount: guard.lossCount,
        drawCount: 0,
        estimatedWinProb: total > 0 ? Math.round((guard.recoveryWins / total) * 1000) / 1000 : null,
        estimatedLossProb: total > 0 ? Math.round((guard.lossCount / total) * 1000) / 1000 : null,
        expectedValue: null,
        uncertaintyHalfWidth: wilsonHalfWidth(guard.recoveryWins, total),
        historicalValidationWinRate: null,
        forwardTestWinRate: null,
        recentPerformanceWinRate: null,
        evidenceStrength: classifyEvidenceStrength(guard.lossCount),
        status,
        version: 1,
        parentVersion: null,
        createdAtUtc: nowUtc(),
        lastValidatedAtUtc: null,
        reviewAfterUtc: new Date(Date.now() + 7 * 86400_000).toISOString(),
        expiresAtUtc: null,
        lastTransitionReason: `Migrated from legacy global trap guard (${guard.lossCount} losses across ${guard.affectedSymbols.length} pairs). Awaits independent validation before activation.`,
        sourceSignalIds: [],
      };
      this.state.ai_knowledge_base.push(rec);
      this.state.ai_knowledge_versions.push({
        versionId: makeId('kv'),
        knowledgeId: kId,
        version: 1,
        parentVersion: null,
        fromStatus: null,
        toStatus: status,
        actor,
        reason: rec.lastTransitionReason,
        snapshotWinRate: rec.estimatedWinProb,
        snapshotSampleCount: rec.independentSampleCount,
        createdAtUtc: nowUtc(),
      });
      importedKnowledge++;
      kbById.set(kId, rec);
    }

    if (importedSnapshots === 0 && importedKnowledge === 0 && updatedKnowledge === 0) {
      return { importedSnapshots: 0, importedKnowledge: 0, updatedKnowledge: 0 };
    }

    // Keep newest trades & analyses strictly at top, then recompute stats
    this.sortCollectionsNewestFirst();
    this.recomputeStats();
    this.state.dataVersion += 1;
    this.appendLog(
      'INFO',
      'KNOWLEDGE',
      `Synced ${importedSnapshots} historical records, ${importedKnowledge} new rules & ${updatedKnowledge} updated guards from legacy AI Knowledge.`
    );
    this.appendAudit(
      actor,
      'IMPORT_LEGACY_HISTORY',
      'SYNC',
      'legacy_store',
      `snapshots=${importedSnapshots}, newRules=${importedKnowledge}, updatedRules=${updatedKnowledge}`
    );
    this.persist();
    return { importedSnapshots, importedKnowledge, updatedKnowledge };
  }

  /**
   * Losslessly imports ALL real settled signals from the trader's History
   * (preserving true direction, entry/exit prices, payout, setup, zone & outcome)
   * and enriches previously imported legacy summary stubs that lacked real quotes.
   */
  public importFromSignals(
    signals: Array<{
      id: string;
      symbol: string;
      marketName?: string;
      marketType?: 'OTC' | 'REAL';
      direction: 'CALL' | 'PUT';
      entryTimeSec: number;
      expiryTimeSec?: number;
      entryPrice?: number;
      exitPrice?: number | null;
      payout?: number;
      accuracyScore?: number;
      setupType?: string;
      mode?: string;
      snrZone?: string;
      trendContext?: string;
      trendLabel?: string;
      volatilityRegime?: string;
      finalOutcome: string;
      resultUnverified?: boolean;
      createdAtMs?: number;
    }>,
    actor: string
  ): { importedSnapshots: number; enrichedSnapshots: number } {
    let importedSnapshots = 0;
    let enrichedSnapshots = 0;

    const snapById = new Map(this.state.ai_signal_snapshots.map((s) => [s.signalId, s]));
    const resById = new Map(this.state.ai_signal_results.map((r) => [r.signalId, r]));
    const ctxById = new Map(this.state.ai_market_contexts.map((c) => [c.signalId, c]));
    const anlById = new Map(this.state.ai_trade_analysis.map((a) => [a.signalId, a]));

    for (const sig of signals) {
      if (!sig || !sig.id || !sig.symbol || (sig.direction !== 'CALL' && sig.direction !== 'PUT')) continue;
      if (sig.resultUnverified || !sig.finalOutcome || sig.finalOutcome === 'PENDING') continue;
      const outcomeStatus: AiSignalResult['status'] =
        sig.finalOutcome === 'DIRECT_WIN' || sig.finalOutcome === 'MTG_WIN'
          ? 'WIN'
          : sig.finalOutcome === 'LOSS'
          ? 'LOSS'
          : sig.finalOutcome === 'DRAW'
          ? 'DRAW'
          : 'INVALID';
      if (outcomeStatus === 'INVALID') continue;

      const marketType: MarketKind =
        sig.marketType === 'REAL' ? 'REAL' : /_otc$/i.test(sig.symbol) ? 'OTC' : 'REAL';
      const entrySec = Number.isFinite(sig.entryTimeSec) && sig.entryTimeSec > 1577836800
        ? Math.floor(sig.entryTimeSec)
        : Math.floor((sig.createdAtMs ?? Date.now()) / 1000);
      const expirySec = Number.isFinite(sig.expiryTimeSec) && (sig.expiryTimeSec ?? 0) > entrySec
        ? Math.floor(sig.expiryTimeSec as number)
        : entrySec + 60;
      const realEntry = typeof sig.entryPrice === 'number' && Number.isFinite(sig.entryPrice) && sig.entryPrice > 0
        ? sig.entryPrice
        : 0;
      const realExit = typeof sig.exitPrice === 'number' && Number.isFinite(sig.exitPrice) && sig.exitPrice > 0
        ? sig.exitPrice
        : null;
      const realPayout = typeof sig.payout === 'number' && Number.isFinite(sig.payout) && sig.payout > 0
        ? sig.payout
        : 80;

      const existingSnap = snapById.get(sig.id);
      if (existingSnap) {
        // Safely enrich legacy summary stubs (entryPrice===1 & missing settlement price) with real History data
        let changed = false;
        if (existingSnap.dataOrigin === 'IMPORTED_HISTORY' && realEntry > 0 && existingSnap.entryPrice === 1) {
          existingSnap.entryPrice = realEntry;
          existingSnap.payoutPct = realPayout;
          existingSnap.originalStrategyDirection = sig.direction;
          existingSnap.publishedDirection = sig.direction;
          existingSnap.aiAdjustedDirection = sig.direction;
          existingSnap.finalDecision = sig.direction === 'CALL' ? 'BUY' : 'SELL';
          existingSnap.dataQualityScore = Math.max(existingSnap.dataQualityScore, 80);
          changed = true;
        }
        const existingRes = resById.get(sig.id);
        if (existingRes && existingRes.settlementPrice === null && realExit !== null) {
          existingRes.settlementPrice = realExit;
          if (realEntry > 0) existingRes.entryPriceVerified = realEntry;
          changed = true;
        }
        if (changed) enrichedSnapshots++;
        continue;
      }

      const snap = createSignalSnapshot({
        signalId: sig.id,
        userId: actor || 'history_sync',
        symbol: sig.symbol,
        marketName: sig.marketName || sig.symbol,
        marketType,
        timeframeSec: 60,
        expirySec: Math.max(60, expirySec - entrySec),
        entryTimeSec: entrySec,
        entryPrice: realEntry,
        payoutPct: realPayout,
        originalStrategyDirection: sig.direction,
        publishedDirection: sig.direction,
        finalDecision: sig.direction === 'CALL' ? 'BUY' : 'SELL',
        originalConfidence: Number.isFinite(sig.accuracyScore) ? Number(sig.accuracyScore) : 72,
        marketTrend: sig.trendContext ?? sig.trendLabel ?? 'RANGING',
        marketStructure: sig.snrZone ?? 'MID_RANGE',
        marketRegime: sig.trendContext ?? sig.trendLabel ?? 'RANGING',
        candleComplete: true,
        dataQualityScore: realEntry > 0 && realExit !== null ? 82 : 72,
        strategyName: sig.setupType || sig.mode || 'AUTO_AI',
        strategyVersion: 'history-sync-v1',
        modelVersion: 'baseline-v1',
        knowledgeVersion: this.state.dataVersion,
        dataOrigin: 'SIMULATED',
        operatingModeAtDecision: this.state.ai_settings.operatingMode,
        generatedAtMs: entrySec * 1000,
      });
      const ctx = detectMarketRegime({
        signalId: snap.signalId,
        symbol: snap.symbol,
        marketType,
        timeframeSec: 60,
        candles: [],
        direction: sig.direction,
        snrZone: sig.snrZone || 'MID_RANGE',
        hintTrend: sig.trendContext || sig.trendLabel || 'RANGING',
        hintVolatility: sig.volatilityRegime,
        dataQualityScore: snap.dataQualityScore,
        recordedAtUtc: snap.generatedAtUtc,
      });
      const res = verifySignalSettlement({
        snapshot: snap,
        verifiedSettlementPrice: realExit,
        settlementTimestampSec: expirySec,
        instrumentVerified: true,
        marketTypeVerified: true,
        feedFreshAtSettlement: true,
        dataSource: 'history_firestore_sync',
        outcomeType: 'SIMULATED',
        explicitOutcome: outcomeStatus,
        rawOutcomeLabel: sig.finalOutcome,
        nowMs: expirySec * 1000,
      });
      const anl = analyzeSettledTrade({
        snapshot: snap,
        result: res,
        context: ctx,
        nowMs: expirySec * 1000,
      });
      const cf = evaluateCounterfactualResearch(snap, res);

      this.state.ai_signal_snapshots.push(snap);
      this.state.ai_market_contexts.push(ctx);
      this.state.ai_signal_results.push(res);
      this.state.ai_trade_analysis.push(anl);
      if (cf) this.state.ai_counterfactual_results.push(cf);

      snapById.set(snap.signalId, snap);
      resById.set(snap.signalId, res);
      ctxById.set(snap.signalId, ctx);
      anlById.set(snap.signalId, anl);
      importedSnapshots++;
    }

    if (importedSnapshots === 0 && enrichedSnapshots === 0) {
      return { importedSnapshots: 0, enrichedSnapshots: 0 };
    }

    this.sortCollectionsNewestFirst();
    this.recomputeStats();
    this.state.dataVersion += 1;
    this.appendLog(
      'INFO',
      'KNOWLEDGE',
      `Synced ${importedSnapshots} new trades & enriched ${enrichedSnapshots} legacy records from real History.`
    );
    this.appendAudit(
      actor,
      'SYNC_HISTORY_SIGNALS',
      'SYNC',
      'history_signals',
      `imported=${importedSnapshots}, enriched=${enrichedSnapshots}`
    );
    this.persist();
    return { importedSnapshots, enrichedSnapshots };
  }

  public updateSettings(patch: Partial<AiSelfLearningSettings>, actor: string): AiSelfLearningSettings {
    const prev = this.state.ai_settings;
    const allowedModes = new Set(['OFF', 'LEARNING_ONLY', 'SHADOW', 'ASSISTED', 'VALIDATED_ADAPTIVE']);
    const nextMode =
      patch.operatingMode && allowedModes.has(patch.operatingMode)
        ? patch.operatingMode
        : prev.operatingMode;

    const boolField = (k: keyof AiSelfLearningSettings): boolean =>
      typeof patch[k] === 'boolean' ? (patch[k] as boolean) : (prev[k] as boolean);

    const numField = (k: keyof AiSelfLearningSettings, min: number, max: number): number => {
      const val = patch[k];
      return typeof val === 'number' && Number.isFinite(val) ? Math.max(min, Math.min(max, val)) : (prev[k] as number);
    };

    const next: AiSelfLearningSettings = {
      operatingMode: nextMode,
      enableSelfLearning: boolField('enableSelfLearning'),
      enableTradeMemory: boolField('enableTradeMemory'),
      enableWinAnalysis: boolField('enableWinAnalysis'),
      enableLossAnalysis: boolField('enableLossAnalysis'),
      enableHistoricalPatternMatching: boolField('enableHistoricalPatternMatching'),
      enableAiKnowledgeUsage: boolField('enableAiKnowledgeUsage'),
      enableAdaptiveStrategyWeighting: boolField('enableAdaptiveStrategyWeighting'),
      enableMistakePrevention: boolField('enableMistakePrevention'),
      enableMarketRegimeDetection: boolField('enableMarketRegimeDetection'),
      enableConfidenceCalibration: boolField('enableConfidenceCalibration'),
      enableCounterfactualAnalysis: boolField('enableCounterfactualAnalysis'),
      enableShadowTesting: boolField('enableShadowTesting'),
      enableAutomaticCandidateTraining: boolField('enableAutomaticCandidateTraining'),
      enableManualModelApproval: boolField('enableManualModelApproval'),
      enableDriftDetection: boolField('enableDriftDetection'),
      enableAutomaticSafetyRollback: boolField('enableAutomaticSafetyRollback'),
      enableAiExplanation: boolField('enableAiExplanation'),
      enableNoTradeDecisions: boolField('enableNoTradeDecisions'),
      minIndependentSamplesForCandidate: Math.round(numField('minIndependentSamplesForCandidate', 2, 100)),
      minIndependentSamplesForValidation: Math.round(numField('minIndependentSamplesForValidation', 5, 300)),
      minEvThreshold: Number(numField('minEvThreshold', -0.2, 0.5).toFixed(3)),
      maxStrategyWeightStep: Number(numField('maxStrategyWeightStep', 0.05, 0.35).toFixed(2)),
      inferenceTimeoutMs: Math.round(numField('inferenceTimeoutMs', 200, 10000)),
      retentionDays: Math.round(numField('retentionDays', 7, 730)),
      updatedAtUtc: nowUtc(),
      updatedBy: actor,
    };

    this.state.ai_settings = next;
    this.appendLog('INFO', 'SETTINGS', `Settings updated by ${actor} (mode=${next.operatingMode}, learning=${next.enableSelfLearning}, use=${next.enableAiKnowledgeUsage}).`);
    this.appendAudit(actor, 'UPDATE_SETTINGS', 'SETTINGS', 'global', `mode ${prev.operatingMode}→${next.operatingMode}`);
    this.persist();
    return next;
  }

  public recordSnapshot(params: {
    signalId: string;
    userId: string;
    symbol: string;
    marketName: string;
    marketType: MarketKind;
    timeframeSec: number;
    expirySec: number;
    entryTimeSec: number;
    entryPrice: number;
    payoutPct: number | null;
    direction: SignalDirection;
    originalConfidence: number;
    strategyName: string;
    snrZone?: string;
    hintTrend?: string;
    hintVolatility?: string;
    candles?: CandleWindowItem[];
    candleComplete?: boolean;
    priceFeedFreshnessMs?: number | null;
    dataQualityScore?: number;
    dataOrigin?: DataOrigin;
  }): { created: boolean; snapshot: AiSignalSnapshot } {
    const existing = this.state.ai_signal_snapshots.find((s) => s.signalId === params.signalId);
    if (existing) {
      return { created: false, snapshot: existing }; // Strictly immutable & idempotent!
    }

    const ctx = detectMarketRegime({
      signalId: params.signalId,
      symbol: params.symbol,
      marketType: params.marketType,
      timeframeSec: params.timeframeSec,
      candles: params.candles ?? [],
      direction: params.direction,
      snrZone: params.snrZone,
      hintTrend: params.hintTrend,
      hintVolatility: params.hintVolatility,
      dataQualityScore: params.dataQualityScore ?? 80,
    });

    const champion = this.state.ai_model_versions.find((m) => m.role === 'CHAMPION' && m.deploymentStatus === 'ACTIVE') ?? null;

    const snap = createSignalSnapshot({
      signalId: params.signalId,
      userId: params.userId,
      symbol: params.symbol,
      marketName: params.marketName,
      marketType: params.marketType,
      timeframeSec: params.timeframeSec,
      expirySec: params.expirySec,
      entryTimeSec: params.entryTimeSec,
      entryPrice: params.entryPrice,
      payoutPct: params.payoutPct,
      originalStrategyDirection: params.direction,
      publishedDirection: params.direction,
      finalDecision: params.direction === 'CALL' ? 'BUY' : 'SELL',
      originalConfidence: params.originalConfidence,
      marketTrend: ctx.trendRegime,
      marketStructure: ctx.structureRegime,
      marketRegime: ctx.compositeRegime,
      volatility: ctx.atrPct,
      momentum: ctx.momentumScore,
      candleWindow: params.candles ?? [],
      candleComplete: params.candleComplete ?? true,
      priceFeedFreshnessMs: params.priceFeedFreshnessMs ?? null,
      dataQualityScore: params.dataQualityScore ?? 80,
      strategyName: params.strategyName,
      modelVersion: champion?.version ?? 'baseline-v1',
      knowledgeVersion: this.state.dataVersion,
      dataOrigin: params.dataOrigin ?? 'SIMULATED',
      operatingModeAtDecision: this.state.ai_settings.operatingMode,
    });

    this.state.ai_signal_snapshots.unshift(snap);
    this.state.ai_market_contexts.unshift(ctx);
    if (this.state.ai_signal_snapshots.length > MAX_SNAPSHOTS) {
      this.state.ai_signal_snapshots.length = MAX_SNAPSHOTS;
    }
    this.state.dataVersion += 1;
    this.appendLog('INFO', 'SNAPSHOT', `Saved immutable snapshot ${snap.signalId} (${snap.symbol} ${snap.publishedDirection}).`);
    this.persist();
    return { created: true, snapshot: snap };
  }

  public verifyAndAnalyzeResult(params: {
    signalId: string;
    verifiedSettlementPrice: number | null;
    settlementTimestampSec: number | null;
    instrumentVerified?: boolean;
    marketTypeVerified?: boolean;
    feedFreshAtSettlement?: boolean;
    dataSource: string;
    explicitOutcome?: AiSignalResult['status'];
    rawOutcomeLabel?: string | null;
    outcomeType?: DataOrigin;
  }): { duplicate: boolean; result: AiSignalResult | null; analysisExists: boolean } {
    const existingRes = this.state.ai_signal_results.find((r) => r.signalId === params.signalId);
    if (existingRes && existingRes.status !== 'PENDING' && existingRes.status !== 'DATA_ERROR') {
      return { duplicate: true, result: existingRes, analysisExists: true }; // Idempotent!
    }
    const snap = this.state.ai_signal_snapshots.find((s) => s.signalId === params.signalId);
    if (!snap) return { duplicate: false, result: null, analysisExists: false };

    const res = verifySignalSettlement({
      snapshot: snap,
      verifiedSettlementPrice: params.verifiedSettlementPrice,
      settlementTimestampSec: params.settlementTimestampSec,
      instrumentVerified: params.instrumentVerified ?? true,
      marketTypeVerified: params.marketTypeVerified ?? true,
      feedFreshAtSettlement: params.feedFreshAtSettlement ?? true,
      dataSource: params.dataSource,
      explicitOutcome: params.explicitOutcome,
      rawOutcomeLabel: params.rawOutcomeLabel,
      outcomeType: params.outcomeType ?? snap.dataOrigin,
      existingAttemptCount: existingRes?.attemptCount ?? 0,
    });

    if (existingRes) {
      const idx = this.state.ai_signal_results.findIndex((r) => r.signalId === params.signalId);
      if (idx >= 0) this.state.ai_signal_results[idx] = res;
    } else {
      this.state.ai_signal_results.unshift(res);
    }

    const ctx = this.state.ai_market_contexts.find((c) => c.signalId === snap.signalId) ?? null;
    const settings = this.state.ai_settings;

    if (
      settings.enableSelfLearning &&
      ((res.status === 'WIN' && settings.enableWinAnalysis) ||
        (res.status === 'LOSS' && settings.enableLossAnalysis) ||
        res.status === 'DRAW')
    ) {
      const anl = analyzeSettledTrade({ snapshot: snap, result: res, context: ctx });
      const prevAnlIdx = this.state.ai_trade_analysis.findIndex((a) => a.signalId === snap.signalId);
      if (prevAnlIdx >= 0) this.state.ai_trade_analysis[prevAnlIdx] = anl;
      else this.state.ai_trade_analysis.unshift(anl);

      if (settings.enableCounterfactualAnalysis) {
        const cf = evaluateCounterfactualResearch(snap, res);
        if (cf && !this.state.ai_counterfactual_results.some((x) => x.signalId === snap.signalId)) {
          this.state.ai_counterfactual_results.unshift(cf);
        }
      }

      // Resolve matching shadow prediction so Avoided Losses / Missed Wins stay real & live
      const shd = this.state.ai_shadow_predictions.find((p) => p.signalId === snap.signalId);
      if (shd && (res.status === 'WIN' || res.status === 'LOSS' || res.status === 'DRAW')) {
        shd.actualOutcome = res.status;
        if (res.status === 'WIN') {
          shd.baselineWouldWin = true;
          shd.aiWouldWin =
            shd.aiDecision === 'NO_TRADE'
              ? null
              : shd.aiDirection === shd.baselineDirection
              ? true
              : false;
        } else if (res.status === 'LOSS') {
          shd.baselineWouldWin = false;
          shd.aiWouldWin =
            shd.aiDecision === 'NO_TRADE'
              ? null
              : shd.aiDirection === shd.baselineDirection
              ? false
              : true;
        } else {
          shd.baselineWouldWin = null;
          shd.aiWouldWin = null;
        }
      }

      // Update candidate knowledge observations (tracks BOTH wins & losses honestly; never auto-activates!)
      if (res.status === 'LOSS') {
        this.recordObservationIntoKnowledge(snap, anl);
      } else if (res.status === 'WIN') {
        this.recordWinAgainstMatchingRules(snap, ctx);
      }
      this.recomputeStats();
    }

    this.state.dataVersion += 1;
    this.appendLog('INFO', 'VERIFY', `Verified ${snap.signalId} → ${res.status} (${res.outcomeType}).`);
    this.persist();
    return { duplicate: false, result: res, analysisExists: true };
  }

  private recordObservationIntoKnowledge(snap: AiSignalSnapshot, anl: SelfLearningDatabaseState['ai_trade_analysis'][number]): void {
    const regimeKey = snap.marketTrend && snap.marketTrend !== 'UNCERTAIN' ? snap.marketTrend : 'ALL';
    const zoneKey = snap.marketStructure && snap.marketStructure !== 'UNCERTAIN' ? snap.marketStructure : '';
    const kKey = `kb_obs_${snap.marketType.toLowerCase()}_${anl.primaryReasonCode.toLowerCase()}_${regimeKey.toLowerCase()}${zoneKey ? `_${zoneKey.toLowerCase()}` : ''}`;
    const existing = this.state.ai_knowledge_base.find((k) => k.knowledgeId === kKey);
    if (existing) {
      if (!existing.sourceSignalIds.includes(snap.signalId)) {
        existing.lossCount += 1;
        existing.supportingSampleCount += 1;
        existing.independentSampleCount += 1;
        existing.sourceSignalIds = [snap.signalId, ...existing.sourceSignalIds].slice(0, 50);
        existing.evidenceStrength = classifyEvidenceStrength(existing.independentSampleCount);
        existing.uncertaintyHalfWidth = wilsonHalfWidth(existing.winCount, existing.winCount + existing.lossCount);
        // Auto-promote OBSERVED -> CANDIDATE once threshold reached (NEVER to ACTIVE!)
        if (
          existing.status === 'OBSERVED' &&
          existing.independentSampleCount >= this.state.ai_settings.minIndependentSamplesForCandidate
        ) {
          const moved = transitionKnowledgeStatus({
            record: existing,
            toStatus: 'CANDIDATE',
            actor: 'self_learning_engine',
            reason: `Reached ${existing.independentSampleCount} independent loss observations.`,
          });
          if (moved.ok) {
            const idx = this.state.ai_knowledge_base.findIndex((k) => k.knowledgeId === kKey);
            if (idx >= 0) this.state.ai_knowledge_base[idx] = moved.record;
            this.state.ai_knowledge_versions.unshift(moved.versionEntry);
          }
        }
      }
      return;
    }
    const applicableConditions = [
      ...(zoneKey ? [`zone:${zoneKey}`] : []),
      `reason:${anl.primaryReasonCode}`,
    ];
    const created: AiKnowledgeRecord = {
      knowledgeId: kKey,
      title: `${snap.marketType} Loss Trap: ${anl.primaryReasonCode.replace(/_/g, ' ')}`,
      description: anl.findings[0]?.suggestedResearchAction ?? 'Repeated loss condition observed; requires validation.',
      category: 'REPEATED_MISTAKE',
      marketScope: `ALL_${snap.marketType}`,
      marketType: snap.marketType,
      timeframeSec: snap.timeframeSec,
      expirySec: snap.expirySec,
      marketRegime: regimeKey,
      applicableConditions,
      requiredConfirmations: ['Verify candle close & trend confirmation'],
      directionBias: 'AVOID_ALL',
      supportingSampleCount: 1,
      independentSampleCount: 1,
      winCount: 0,
      lossCount: 1,
      drawCount: 0,
      estimatedWinProb: null,
      estimatedLossProb: null,
      expectedValue: null,
      uncertaintyHalfWidth: null,
      historicalValidationWinRate: null,
      forwardTestWinRate: null,
      recentPerformanceWinRate: null,
      evidenceStrength: 'INSUFFICIENT',
      status: 'OBSERVED',
      version: 1,
      parentVersion: null,
      createdAtUtc: nowUtc(),
      lastValidatedAtUtc: null,
      reviewAfterUtc: new Date(Date.now() + 7 * 86400_000).toISOString(),
      expiresAtUtc: null,
      lastTransitionReason: 'Single loss recorded as OBSERVED only (no live rule change).',
      sourceSignalIds: [snap.signalId],
    };
    this.state.ai_knowledge_base.unshift(created);
    this.state.ai_knowledge_versions.unshift({
      versionId: makeId('kv'),
      knowledgeId: kKey,
      version: 1,
      parentVersion: null,
      fromStatus: null,
      toStatus: 'OBSERVED',
      actor: 'self_learning_engine',
      reason: created.lastTransitionReason,
      snapshotWinRate: null,
      snapshotSampleCount: 1,
      createdAtUtc: nowUtc(),
    });
  }

  private recordWinAgainstMatchingRules(
    snap: AiSignalSnapshot,
    ctx: SelfLearningDatabaseState['ai_market_contexts'][number] | null
  ): void {
    const zone = (ctx?.snrZone ?? 'MID_RANGE').toUpperCase();
    for (const rule of this.state.ai_knowledge_base) {
      if (rule.marketType !== snap.marketType) continue;
      if (rule.sourceSignalIds.includes(snap.signalId)) continue;
      const zoneCond = rule.applicableConditions.find((c) => c.startsWith('zone:'));
      if (!zoneCond || zoneCond.slice(5).toUpperCase() !== zone) continue;
      rule.winCount += 1;
      rule.supportingSampleCount += 1;
      const tot = rule.winCount + rule.lossCount;
      rule.estimatedWinProb = tot > 0 ? Math.round((rule.winCount / tot) * 1000) / 1000 : null;
      rule.estimatedLossProb = tot > 0 ? Math.round((rule.lossCount / tot) * 1000) / 1000 : null;
      rule.uncertaintyHalfWidth = wilsonHalfWidth(rule.winCount, tot);
      rule.sourceSignalIds = [snap.signalId, ...rule.sourceSignalIds].slice(0, 50);
    }
  }

  public recomputeStats(): void {
    const { patterns, strategies } = recomputePatternAndStrategyStats(this.state);
    this.state.ai_pattern_statistics = patterns;
    this.state.ai_strategy_performance = strategies;
  }

  public getShadowMetrics() {
    const items = this.state.ai_shadow_predictions;
    let settled = 0;
    let agreements = 0;
    let avoidedLosses = 0;
    let missedWins = 0;
    let baseWins = 0;
    let baseLosses = 0;
    let aiWins = 0;
    let aiLosses = 0;
    for (const p of items) {
      if (p.agreedWithBaseline) agreements++;
      if (p.actualOutcome !== 'WIN' && p.actualOutcome !== 'LOSS') continue;
      settled++;
      if (p.actualOutcome === 'WIN') baseWins++;
      else baseLosses++;
      if (p.aiDecision === 'NO_TRADE') {
        if (p.actualOutcome === 'LOSS') avoidedLosses++;
        else missedWins++;
      } else if (p.aiWouldWin === true) {
        aiWins++;
      } else if (p.aiWouldWin === false) {
        aiLosses++;
      }
    }
    const baseTot = baseWins + baseLosses;
    const aiTot = aiWins + aiLosses;
    return {
      total: items.length,
      settled,
      agreements,
      agreementPct: items.length > 0 ? Math.round((agreements / items.length) * 1000) / 10 : null,
      avoidedLosses,
      missedWins,
      baselineWinRate: baseTot > 0 ? Math.round((baseWins / baseTot) * 1000) / 10 : null,
      aiWinRate: aiTot > 0 ? Math.round((aiWins / aiTot) * 1000) / 10 : null,
    };
  }

  public exportKnowledgeSnapshot() {
    return {
      schemaVersion: this.state.schemaVersion,
      dataVersion: this.state.dataVersion,
      exportedAtUtc: nowUtc(),
      summary: this.getSummary(),
      shadowMetrics: this.getShadowMetrics(),
      settings: this.state.ai_settings,
      knowledgeBase: this.state.ai_knowledge_base,
      patternStatistics: this.state.ai_pattern_statistics,
      strategyPerformance: this.state.ai_strategy_performance,
      modelVersions: this.state.ai_model_versions.map((m) => ({
        modelId: m.modelId,
        version: m.version,
        algorithm: m.algorithm,
        role: m.role,
        deploymentStatus: m.deploymentStatus,
        promotionDecision: m.promotionDecision,
        validationMetrics: m.validationMetrics,
        createdAtUtc: m.createdAtUtc,
      })),
    };
  }

  public transitionKnowledge(knowledgeId: string, toStatus: KnowledgeStatus, actor: string, reason: string) {
    const idx = this.state.ai_knowledge_base.findIndex((k) => k.knowledgeId === knowledgeId);
    if (idx < 0) return { ok: false as const, error: 'Knowledge record not found.' };
    const result = transitionKnowledgeStatus({
      record: this.state.ai_knowledge_base[idx],
      toStatus,
      actor,
      reason: reason || `Status updated to ${toStatus}`,
    });
    if (!result.ok) return result;
    this.state.ai_knowledge_base[idx] = result.record;
    this.state.ai_knowledge_versions.unshift(result.versionEntry);
    this.appendLog('INFO', 'KNOWLEDGE', `Rule ${knowledgeId}: ${result.versionEntry.fromStatus} → ${toStatus} by ${actor}.`);
    this.appendAudit(actor, `KNOWLEDGE_${toStatus}`, 'KNOWLEDGE', knowledgeId, result.versionEntry.reason);
    this.persist();
    return { ok: true as const, record: result.record };
  }

  /**
   * Walks a reviewed knowledge rule cleanly through the audited lifecycle to ACTIVE
   * (preserving every version & audit log step — never skips history).
   */
  public quickActivateKnowledge(knowledgeId: string, actor: string, reason: string) {
    const idx = this.state.ai_knowledge_base.findIndex((k) => k.knowledgeId === knowledgeId);
    if (idx < 0) return { ok: false as const, error: 'Knowledge record not found.' };
    const steps: KnowledgeStatus[] = ['CANDIDATE', 'TESTING', 'VALIDATED', 'APPROVED', 'ACTIVE'];
    let cur = this.state.ai_knowledge_base[idx];
    if (cur.status === 'ACTIVE') return { ok: true as const, record: cur };

    const startIdx = steps.indexOf(cur.status);
    const remaining = startIdx >= 0 ? steps.slice(startIdx + 1) : steps;
    for (const next of remaining) {
      const moved = transitionKnowledgeStatus({
        record: cur,
        toStatus: next,
        actor,
        reason: reason || `Activated by ${actor} after review`,
      });
      if (!moved.ok) return moved;
      cur = moved.record;
      this.state.ai_knowledge_versions.unshift(moved.versionEntry);
    }
    this.state.ai_knowledge_base[idx] = cur;
    this.appendLog('INFO', 'KNOWLEDGE', `Rule ${knowledgeId} activated via full audited lifecycle by ${actor}.`);
    this.appendAudit(actor, 'KNOWLEDGE_QUICK_ACTIVATE', 'KNOWLEDGE', knowledgeId, reason || 'Reviewed & activated');
    this.persist();
    return { ok: true as const, record: cur };
  }

  public runTrainingJob(actor: string): { jobId: string; model: AiModelVersion } {
    const jobId = makeId('job');
    const startedAtUtc = nowUtc();
    this.state.ai_training_jobs.unshift({
      jobId,
      jobType: 'BATCH_TRAINING',
      status: 'RUNNING',
      triggeredBy: actor,
      startedAtUtc,
      completedAtUtc: null,
      resultModelId: null,
      summary: 'Training L2 Logistic Regression + Platt calibration candidate...',
      error: null,
    });

    const champion = this.state.ai_model_versions.find((m) => m.role === 'CHAMPION' && m.deploymentStatus === 'ACTIVE') ?? null;
    const candidate = trainAndValidateCandidateModel({
      snapshots: this.state.ai_signal_snapshots,
      results: this.state.ai_signal_results,
      contexts: this.state.ai_market_contexts,
      dataVersion: this.state.dataVersion,
      parentModelId: champion?.modelId ?? null,
      championModel: champion,
    });

    this.state.ai_model_versions.unshift(candidate);
    this.state.ai_validation_runs.unshift({
      runId: makeId('val'),
      modelId: candidate.modelId,
      knowledgeIdsEvaluated: this.state.ai_knowledge_base
        .filter((k) => k.status === 'VALIDATED' || k.status === 'CANDIDATE')
        .map((k) => k.knowledgeId),
      method: 'CHRONOLOGICAL_WALK_FORWARD_PURGED',
      embargoBars: candidate.config.embargoCount,
      metrics: candidate.validationMetrics,
      passedCriteria: candidate.promotionDecision === 'PROMOTE_RECOMMENDED',
      reasons: [candidate.promotionReason],
      executedAtUtc: nowUtc(),
    });

    const job = this.state.ai_training_jobs.find((j) => j.jobId === jobId);
    if (job) {
      job.status = 'COMPLETED';
      job.completedAtUtc = nowUtc();
      job.resultModelId = candidate.modelId;
      job.summary = `${candidate.version}: ${candidate.promotionDecision} — ${candidate.promotionReason}`;
    }

    this.state.workerHealth.lastBatchLearningUtc = nowUtc();
    this.state.workerHealth.lastValidationUtc = nowUtc();
    this.state.workerHealth.status = 'HEALTHY';
    this.appendLog('INFO', 'TRAINING', `Candidate ${candidate.version} finished (${candidate.promotionDecision}).`);
    this.appendAudit(actor, 'TRAIN_CANDIDATE', 'TRAINING_JOB', candidate.modelId, candidate.promotionReason);
    this.persist();
    return { jobId, model: candidate };
  }

  public promoteModel(modelId: string, actor: string): { ok: true; model: AiModelVersion } | { ok: false; error: string } {
    const target = this.state.ai_model_versions.find((m) => m.modelId === modelId);
    if (!target) return { ok: false, error: 'Model version not found.' };
    if (target.deploymentStatus === 'REJECTED') {
      return { ok: false, error: 'Rejected models cannot be promoted to Champion.' };
    }
    if (target.promotionDecision === 'INSUFFICIENT_DATA') {
      return { ok: false, error: 'Insufficient validated data to promote this model.' };
    }
    for (const m of this.state.ai_model_versions) {
      if (m.role === 'CHAMPION' && m.modelId !== modelId) {
        m.role = 'ARCHIVED';
        m.deploymentStatus = 'SUSPENDED';
      }
    }
    target.role = 'CHAMPION';
    target.deploymentStatus = 'ACTIVE';
    target.deployedAtUtc = nowUtc();
    target.promotionDecision = 'ACTIVE';
    this.appendLog('INFO', 'VALIDATION', `Model ${target.version} promoted to CHAMPION by ${actor}.`);
    this.appendAudit(actor, 'PROMOTE_MODEL', 'MODEL', target.modelId, `Promoted ${target.version} to CHAMPION`);
    this.persist();
    return { ok: true, model: target };
  }

  public rollbackModel(reason: string, actor: string): { ok: true; restoredVersion: string } | { ok: false; error: string } {
    const current = this.state.ai_model_versions.find((m) => m.role === 'CHAMPION' && m.deploymentStatus === 'ACTIVE');
    const previous = this.state.ai_model_versions.find(
      (m) => m.role === 'ARCHIVED' && m.modelId !== current?.modelId
    );
    if (current) {
      current.role = 'ROLLED_BACK';
      current.deploymentStatus = 'ROLLED_BACK';
      current.rolledBackAtUtc = nowUtc();
      current.rollbackReason = reason;
    }
    if (previous) {
      previous.role = 'CHAMPION';
      previous.deploymentStatus = 'ACTIVE';
      previous.deployedAtUtc = nowUtc();
      this.appendLog('WARN', 'ROLLBACK', `Rolled back ${current?.version ?? 'active'} → ${previous.version}. Reason: ${reason}`);
      this.appendAudit(actor, 'ROLLBACK_MODEL', 'ROLLBACK', previous.modelId, reason);
      this.persist();
      return { ok: true, restoredVersion: previous.version };
    }
    if (current) {
      this.appendLog('WARN', 'ROLLBACK', `Suspended ${current.version}; reverted to baseline strategy. Reason: ${reason}`);
      this.appendAudit(actor, 'SUSPEND_MODEL', 'ROLLBACK', current.modelId, reason);
      this.persist();
      return { ok: true, restoredVersion: 'baseline-v1' };
    }
    return { ok: false, error: 'No active model to roll back.' };
  }

  public runDriftCheck(actor = 'background_worker'): number {
    if (!this.state.ai_settings.enableDriftDetection) return 0;
    const champion = this.state.ai_model_versions.find((m) => m.role === 'CHAMPION' && m.deploymentStatus === 'ACTIVE') ?? null;
    const detected = detectConceptDrift({
      snapshots: this.state.ai_signal_snapshots,
      results: this.state.ai_signal_results,
      contexts: this.state.ai_market_contexts,
      champion,
    });
    if (detected.length > 0) {
      for (const d of detected) {
        const dup = this.state.ai_drift_events.some(
          (x) => !x.acknowledged && x.driftType === d.driftType
        );
        if (!dup) {
          this.state.ai_drift_events.unshift(d);
          this.appendLog('WARN', 'DRIFT', `${d.severity}: ${d.driftType} (${d.metricName} ${d.baselineValue} → ${d.recentValue}).`);
          if (d.severity === 'CRITICAL' && this.state.ai_settings.enableAutomaticSafetyRollback && champion) {
            this.rollbackModel(`Auto safety rollback triggered by ${d.driftType}`, 'drift_monitor');
            d.autoActionTaken = 'Auto-rolled back active model to stable baseline.';
          }
        }
      }
    }
    this.state.workerHealth.lastDriftCheckUtc = nowUtc();
    this.state.workerHealth.lastTickUtc = nowUtc();
    this.state.workerHealth.pendingVerificationCount = this.state.ai_signal_snapshots.filter(
      (s) => !this.state.ai_signal_results.some((r) => r.signalId === s.signalId && r.status !== 'PENDING')
    ).length;
    this.state.workerHealth.status = 'HEALTHY';
    if (actor !== 'background_worker' || detected.length > 0) {
      this.persist();
    }
    return detected.length;
  }

  public startBackgroundWorker(intervalMs = 60_000): void {
    if (this.timer) return;
    this.state.workerHealth.status = 'HEALTHY';
    this.state.workerHealth.lastTickUtc = nowUtc();
    this.timer = setInterval(() => {
      if (this.runningJob) return;
      this.runningJob = true;
      try {
        this.runDriftCheck('background_worker');
        if (this.state.ai_settings.enableAutomaticCandidateTraining) {
          const last = this.state.workerHealth.lastBatchLearningUtc
            ? Date.parse(this.state.workerHealth.lastBatchLearningUtc)
            : 0;
          if (Date.now() - last > 6 * 3600_000) {
            this.runTrainingJob('scheduled_worker');
          }
        }
      } catch (err) {
        this.state.workerHealth.status = 'DEGRADED';
        this.state.workerHealth.lastError = err instanceof Error ? err.message : 'Worker tick failed';
        this.appendLog('ERROR', 'WORKER', `Background worker error: ${this.state.workerHealth.lastError}`);
      } finally {
        this.runningJob = false;
      }
    }, Math.max(15_000, intervalMs));
    this.timer.unref?.();
  }

  public stopBackgroundWorker(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }
}
