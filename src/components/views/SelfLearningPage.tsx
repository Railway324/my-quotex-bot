import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Database,
  Download,
  Play,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
} from 'lucide-react';
import type {
  AiAuditLogEntry,
  AiCounterfactualResult,
  AiDriftEvent,
  AiKnowledgeRecord,
  AiKnowledgeVersionEntry,
  AiLearningLogEntry,
  AiModelVersion,
  AiOperatingMode,
  AiPatternStatistic,
  AiSelfLearningSettings,
  AiShadowPrediction,
  AiSignalResult,
  AiSignalSnapshot,
  AiStrategyPerformance,
  AiTradeAnalysis,
  AiTrainingJob,
  AiValidationRun,
  KnowledgeStatus,
  SelfLearningDashboardSummary,
} from '../../engine/selfLearningTypes';
import type { PersistentAiKnowledgeState } from '../../engine/aiKnowledgeEngine';
import type { AppLanguage, SavedOtcSignal } from '../../services/firebaseClient';
import { SelfLearningCharts } from './SelfLearningCharts';

type DashboardTab =
  | 'overview'
  | 'memory'
  | 'win'
  | 'loss'
  | 'knowledge'
  | 'patterns'
  | 'mistakes'
  | 'strategies'
  | 'models'
  | 'backtesting'
  | 'shadow'
  | 'logs'
  | 'settings'
  | 'versions'
  | 'rollback';

const TABS: Array<{ id: DashboardTab; label: string }> = [
  { id: 'overview', label: 'Overview' },
  { id: 'memory', label: 'Trade Memory' },
  { id: 'win', label: 'WIN Analysis' },
  { id: 'loss', label: 'LOSS Analysis' },
  { id: 'knowledge', label: 'AI Knowledge Library' },
  { id: 'patterns', label: 'Learned Patterns' },
  { id: 'mistakes', label: 'Repeated Mistakes' },
  { id: 'strategies', label: 'Strategy Performance' },
  { id: 'models', label: 'Model Performance' },
  { id: 'backtesting', label: 'Backtesting' },
  { id: 'shadow', label: 'Shadow Testing' },
  { id: 'logs', label: 'Learning Logs' },
  { id: 'settings', label: 'AI Settings' },
  { id: 'versions', label: 'Model Versions' },
  { id: 'rollback', label: 'Rollback History' },
];

const OPERATING_MODES: Array<{ id: AiOperatingMode; label: string; desc: string }> = [
  { id: 'OFF', label: 'MODE 0: OFF', desc: 'Preserve existing signal behavior. Do not apply AI knowledge.' },
  { id: 'LEARNING_ONLY', label: 'MODE 1: LEARNING ONLY', desc: 'Collect data, analyze wins/losses, build candidate rules. Never alters signals.' },
  { id: 'SHADOW', label: 'MODE 2: SHADOW MODE', desc: 'Generate separate AI shadow decisions for comparison only.' },
  { id: 'ASSISTED', label: 'MODE 3: ASSISTED MODE', desc: 'Show AI recommendations and warnings while preserving original decisions.' },
  { id: 'VALIDATED_ADAPTIVE', label: 'MODE 4: VALIDATED ADAPTIVE', desc: 'Apply only ACTIVE approved knowledge & validated probability checks.' },
];

const SETTING_TOGGLES: Array<{ key: keyof AiSelfLearningSettings; label: string }> = [
  { key: 'enableSelfLearning', label: '1. Enable Self Learning' },
  { key: 'enableTradeMemory', label: '2. Enable Trade Memory' },
  { key: 'enableWinAnalysis', label: '3. Enable WIN Analysis' },
  { key: 'enableLossAnalysis', label: '4. Enable LOSS Analysis' },
  { key: 'enableHistoricalPatternMatching', label: '5. Enable Historical Pattern Matching' },
  { key: 'enableAiKnowledgeUsage', label: '6. Enable AI Knowledge Usage' },
  { key: 'enableAdaptiveStrategyWeighting', label: '7. Enable Adaptive Strategy Weighting' },
  { key: 'enableMistakePrevention', label: '8. Enable Mistake Prevention' },
  { key: 'enableMarketRegimeDetection', label: '9. Enable Market Regime Detection' },
  { key: 'enableConfidenceCalibration', label: '10. Enable Confidence Calibration' },
  { key: 'enableCounterfactualAnalysis', label: '11. Enable Counterfactual Analysis' },
  { key: 'enableShadowTesting', label: '12. Enable Shadow Testing' },
  { key: 'enableAutomaticCandidateTraining', label: '13. Enable Automatic Candidate Training' },
  { key: 'enableManualModelApproval', label: '14. Enable Manual Model Approval' },
  { key: 'enableDriftDetection', label: '15. Enable Drift Detection' },
  { key: 'enableAutomaticSafetyRollback', label: '16. Enable Automatic Safety Rollback' },
  { key: 'enableAiExplanation', label: '17. Enable AI Explanation' },
  { key: 'enableNoTradeDecisions', label: '18. Enable NO TRADE Decisions' },
];

interface SelfLearningPageProps {
  language: AppLanguage;
  userEmail?: string | null;
  signals?: SavedOtcSignal[];
  aiKnowledge?: PersistentAiKnowledgeState | null;
  onAssistChanged?: () => void;
}

export function SelfLearningPage({
  language,
  userEmail,
  signals = [],
  aiKnowledge = null,
  onAssistChanged,
}: SelfLearningPageProps) {
  const [tab, setTab] = useState<DashboardTab>('overview');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [searchQuery, setSearchQuery] = useState('');

  const [summary, setSummary] = useState<SelfLearningDashboardSummary | null>(null);
  const [settings, setSettings] = useState<AiSelfLearningSettings | null>(null);
  const [memoryItems, setMemoryItems] = useState<
    Array<{ snapshot: AiSignalSnapshot; result: AiSignalResult | null; analysis: AiTradeAnalysis | null }>
  >([]);
  const [analyses, setAnalyses] = useState<AiTradeAnalysis[]>([]);
  const [patterns, setPatterns] = useState<AiPatternStatistic[]>([]);
  const [knowledge, setKnowledge] = useState<AiKnowledgeRecord[]>([]);
  const [knowledgeVersions, setKnowledgeVersions] = useState<AiKnowledgeVersionEntry[]>([]);
  const [strategies, setStrategies] = useState<AiStrategyPerformance[]>([]);
  const [models, setModels] = useState<AiModelVersion[]>([]);
  const [validationRuns, setValidationRuns] = useState<AiValidationRun[]>([]);
  const [jobs, setJobs] = useState<AiTrainingJob[]>([]);
  const [shadowItems, setShadowItems] = useState<AiShadowPrediction[]>([]);
  const [shadowMetrics, setShadowMetrics] = useState<{
    total: number;
    settled: number;
    agreements: number;
    agreementPct: number | null;
    avoidedLosses: number;
    missedWins: number;
    baselineWinRate: number | null;
    aiWinRate: number | null;
  } | null>(null);
  const [counterfactuals, setCounterfactuals] = useState<AiCounterfactualResult[]>([]);
  const [logs, setLogs] = useState<AiLearningLogEntry[]>([]);
  const [drifts, setDrifts] = useState<AiDriftEvent[]>([]);
  const [audits, setAudits] = useState<AiAuditLogEntry[]>([]);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const fetchJson = async (url: string) => {
        const res = await fetch(url, { cache: 'no-store' });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json();
      };
      const urls = [
        '/api/self-learning/summary',
        '/api/self-learning/memory?limit=200',
        '/api/self-learning/analyses',
        '/api/self-learning/patterns',
        '/api/self-learning/knowledge',
        '/api/self-learning/strategies',
        '/api/self-learning/models',
        '/api/self-learning/jobs',
        '/api/self-learning/shadow',
        '/api/self-learning/counterfactuals',
        '/api/self-learning/logs',
        '/api/self-learning/drift',
        '/api/self-learning/audit',
      ];
      const settled = await Promise.allSettled(urls.map((u) => fetchJson(u)));
      const pick = (i: number) => (settled[i]?.status === 'fulfilled' ? settled[i].value : null);

      const sumRes = pick(0);
      const memRes = pick(1);
      const anlRes = pick(2);
      const patRes = pick(3);
      const kbRes = pick(4);
      const strRes = pick(5);
      const mdlRes = pick(6);
      const jobRes = pick(7);
      const shdRes = pick(8);
      const cfRes = pick(9);
      const logRes = pick(10);
      const drfRes = pick(11);
      const audRes = pick(12);

      const okCount = settled.filter((s) => s.status === 'fulfilled').length;
      if (okCount === 0) {
        setNotice({ kind: 'err', text: 'Failed to reach Self-Learning AI backend API.' });
      }
      if (sumRes?.ok) {
        setSummary(sumRes.summary);
        setSettings(sumRes.settings);
      }
      if (memRes?.ok) setMemoryItems(memRes.items ?? []);
      if (anlRes?.ok) setAnalyses(anlRes.items ?? []);
      if (patRes?.ok) setPatterns(patRes.items ?? []);
      if (kbRes?.ok) {
        setKnowledge(kbRes.items ?? []);
        setKnowledgeVersions(kbRes.versions ?? []);
      }
      if (strRes?.ok) setStrategies(strRes.items ?? []);
      if (mdlRes?.ok) {
        setModels(mdlRes.models ?? []);
        setValidationRuns(mdlRes.validationRuns ?? []);
      }
      if (jobRes?.ok) setJobs(jobRes.items ?? []);
      if (shdRes?.ok) {
        setShadowItems(shdRes.items ?? []);
        if (shdRes.metrics) setShadowMetrics(shdRes.metrics);
      }
      if (cfRes?.ok) setCounterfactuals(cfRes.items ?? []);
      if (logRes?.ok) setLogs(logRes.items ?? []);
      if (drfRes?.ok) setDrifts(drfRes.items ?? []);
      if (audRes?.ok) setAudits(audRes.items ?? []);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const actor = userEmail ?? 'trader';

  const updateSetting = async (patch: Partial<AiSelfLearningSettings>) => {
    setBusy(true);
    setNotice(null);
    try {
      const res = await fetch('/api/self-learning/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ settings: patch, actor }),
      });
      const json = await res.json();
      if (!json.ok) {
        setNotice({ kind: 'err', text: json.error ?? 'Failed to save settings.' });
      } else {
        setSettings(json.settings);
        if (json.summary) setSummary(json.summary);
        onAssistChanged?.();
        setNotice({ kind: 'ok', text: `Saved settings (mode: ${json.settings.operatingMode}).` });
      }
    } catch {
      setNotice({ kind: 'err', text: 'Could not update AI settings.' });
    } finally {
      setBusy(false);
    }
  };

  const runTraining = async () => {
    setBusy(true);
    setNotice(null);
    try {
      const res = await fetch('/api/self-learning/models/validate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ actor }),
      });
      const json = await res.json();
      if (!json.ok) {
        setNotice({ kind: 'err', text: json.error ?? 'Training failed.' });
      } else {
        setNotice({
          kind: 'ok',
          text: `Trained ${json.model.version}: ${json.model.promotionDecision}`,
        });
        await loadAll();
      }
    } catch {
      setNotice({ kind: 'err', text: 'Training request failed.' });
    } finally {
      setBusy(false);
    }
  };

  const transitionKnowledge = async (id: string, toStatus: KnowledgeStatus, reason: string) => {
    setBusy(true);
    setNotice(null);
    try {
      const res = await fetch(`/api/self-learning/knowledge/${encodeURIComponent(id)}/transition`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ toStatus, reason, actor }),
      });
      const json = await res.json();
      if (!json.ok) {
        setNotice({ kind: 'err', text: json.error ?? 'Transition blocked.' });
      } else {
        setNotice({ kind: 'ok', text: `Updated rule to ${toStatus}.` });
        onAssistChanged?.();
        await loadAll();
      }
    } catch {
      setNotice({ kind: 'err', text: 'Knowledge update failed.' });
    } finally {
      setBusy(false);
    }
  };

  const activateRule = async (id: string) => {
    setBusy(true);
    setNotice(null);
    try {
      const res = await fetch(`/api/self-learning/knowledge/${encodeURIComponent(id)}/activate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ actor, reason: 'Reviewed & activated from AI Lab' }),
      });
      const json = await res.json();
      if (!json.ok) {
        setNotice({ kind: 'err', text: json.error ?? 'Could not activate rule.' });
      } else {
        setNotice({ kind: 'ok', text: 'Rule activated and now assisting live signal scoring.' });
        onAssistChanged?.();
        await loadAll();
      }
    } catch {
      setNotice({ kind: 'err', text: 'Activation request failed.' });
    } finally {
      setBusy(false);
    }
  };

  const promoteModel = async (modelId: string) => {
    setBusy(true);
    setNotice(null);
    try {
      const res = await fetch(`/api/self-learning/models/${encodeURIComponent(modelId)}/promote`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ actor }),
      });
      const json = await res.json();
      if (!json.ok) setNotice({ kind: 'err', text: json.error ?? 'Promotion blocked.' });
      else {
        setNotice({ kind: 'ok', text: `Promoted ${json.model.version} to Champion.` });
        await loadAll();
      }
    } catch {
      setNotice({ kind: 'err', text: 'Promote request failed.' });
    } finally {
      setBusy(false);
    }
  };

  const triggerRollback = async () => {
    setBusy(true);
    setNotice(null);
    try {
      const res = await fetch('/api/self-learning/models/rollback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ actor, reason: 'Manual rollback from AI Knowledge dashboard' }),
      });
      const json = await res.json();
      if (!json.ok) setNotice({ kind: 'err', text: json.error ?? 'No active model to roll back.' });
      else {
        setNotice({ kind: 'ok', text: `Rolled back to ${json.restoredVersion}.` });
        await loadAll();
      }
    } catch {
      setNotice({ kind: 'err', text: 'Rollback failed.' });
    } finally {
      setBusy(false);
    }
  };

  const syncLegacy = async () => {
    setBusy(true);
    setNotice(null);
    try {
      const settledSignals = signals.filter(
        (s) => s.finalOutcome !== 'PENDING' && !s.resultUnverified
      );
      const res = await fetch('/api/self-learning/sync-existing', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ actor, signals: settledSignals.slice(0, 200) }),
      });
      const json = await res.json();
      if (json.ok) {
        onAssistChanged?.();
        setNotice({
          kind: 'ok',
          text: `Synced ${json.importedSnapshots ?? 0} new trades, ${json.enrichedSnapshots ?? 0} enriched, ${json.importedKnowledge ?? 0} new rules & ${json.updatedKnowledge ?? 0} updated guards.`,
        });
        await loadAll();
      } else {
        setNotice({ kind: 'err', text: json.error ?? 'Sync failed.' });
      }
    } catch {
      setNotice({ kind: 'err', text: 'Sync failed.' });
    } finally {
      setBusy(false);
    }
  };

  const enableAssistedMode = () =>
    void updateSetting({
      operatingMode: 'ASSISTED',
      enableAiKnowledgeUsage: true,
      enableAdaptiveStrategyWeighting: true,
      enableMistakePrevention: true,
    });

  const champion = models.find((m) => m.role === 'CHAMPION' && m.deploymentStatus === 'ACTIVE') ?? null;
  const challenger = models.find((m) => m.role === 'CHALLENGER') ?? models[0] ?? null;

  const pct = (v: number | null | undefined) =>
    typeof v === 'number' && Number.isFinite(v) ? `${(v * 100).toFixed(1)}%` : '—';

  const snapshots = memoryItems.map((m) => m.snapshot);
  const results = memoryItems.map((m) => m.result).filter((r): r is AiSignalResult => Boolean(r));
  const winAnalysisCount = analyses.filter((a) => a.outcome === 'WIN').length;
  const lossAnalysisCount = analyses.filter((a) => a.outcome === 'LOSS').length;
  const settledHistoryCount = signals.filter((s) => s.finalOutcome !== 'PENDING' && !s.resultUnverified).length;
  const q = searchQuery.trim().toLowerCase();

  return (
    <div className="space-y-4 pt-3" data-testid="self-learning-page">
      {/* Header */}
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800/80 pb-3">
        <div>
          <h1 className="font-display text-lg sm:text-xl font-bold text-white">
            AI Knowledge & Self Learning
          </h1>
          <p className="text-xs text-slate-400">
            {language === 'bn'
              ? 'প্রমাণ-ভিত্তিক মেমোরি, ক্যালিব্রেশন, ব্যাকটেস্টিং ও সুরক্ষিত লাইফসাইকেল · কোনো ফেক ডেটা নেই'
              : 'Evidence-based trade memory, calibration, walk-forward validation, and protected lifecycle'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void syncLegacy()}
            disabled={busy}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-[#0B1220] px-3 py-2 text-xs font-semibold text-slate-200 hover:border-cyan-400/60 transition cursor-pointer whitespace-nowrap disabled:opacity-50"
          >
            <Database className="w-3.5 h-3.5" />
            <span>Sync History</span>
          </button>
          <a
            href="/api/self-learning/export"
            download="self-learning-ai-knowledge.json"
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-[#0B1220] px-3 py-2 text-xs font-semibold text-slate-200 hover:border-emerald-400/60 transition whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Export JSON</span>
          </a>
          <button
            type="button"
            onClick={() => void runTraining()}
            disabled={busy}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#16C784] text-slate-950 px-3.5 py-2 text-xs font-bold hover:brightness-110 transition cursor-pointer whitespace-nowrap disabled:opacity-50"
          >
            <Play className="w-3.5 h-3.5 fill-current" />
            <span>Train & Validate</span>
          </button>
          <button
            type="button"
            onClick={() => void loadAll()}
            disabled={loading || busy}
            aria-label="Refresh Self Learning Dashboard"
            className="inline-flex items-center justify-center rounded-lg border border-slate-700 bg-[#0B1220] p-2 text-slate-200 hover:border-emerald-400/60 transition cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </header>

      {notice && (
        <div
          className={`flex items-center gap-2 rounded-lg border px-3 py-2 text-xs ${
            notice.kind === 'ok'
              ? 'border-emerald-500/35 bg-emerald-950/25 text-emerald-200'
              : 'border-rose-500/35 bg-rose-950/25 text-rose-200'
          }`}
        >
          {notice.kind === 'ok' ? (
            <CheckCircle2 className="w-4 h-4 shrink-0" />
          ) : (
            <AlertTriangle className="w-4 h-4 shrink-0" />
          )}
          <span>{notice.text}</span>
        </div>
      )}

      {summary && (
        <div
          data-testid="sl-purpose-banner"
          className={`rounded-xl border px-3.5 py-3 flex flex-wrap items-center justify-between gap-3 text-xs ${
            summary.operatingMode === 'LEARNING_ONLY' || summary.operatingMode === 'OFF'
              ? 'border-amber-500/35 bg-amber-950/20 text-amber-100'
              : 'border-emerald-500/30 bg-emerald-950/20 text-emerald-100'
          }`}
        >
          <div className="space-y-1 max-w-2xl">
            <div className="font-semibold text-white">
              {language === 'bn'
                ? summary.operatingMode === 'LEARNING_ONLY' || summary.operatingMode === 'OFF'
                  ? 'এখন এটি শুধু ডেটা জমাচ্ছে — লাইভ সিগন্যালে যুক্ত নেই'
                  : `এখন লাইভ সিগন্যালে সক্রিয়ভাবে সহায়তা করছে (${summary.operatingMode.replace(/_/g, ' ')})`
                : summary.operatingMode === 'LEARNING_ONLY' || summary.operatingMode === 'OFF'
                ? 'Currently learning only — not assisting live signal selection yet'
                : `Actively assisting live signal selection (${summary.operatingMode.replace(/_/g, ' ')})`}
            </div>
            <p className="text-[11px] text-slate-300 leading-relaxed">
              {language === 'bn'
                ? 'এটির কাজ: প্রতিটি সিগন্যালের Win/Loss রেকর্ড রাখা, বারবার ভুল হওয়া ট্র্যাপ ও শক্তিশালী সেটআপ আলাদা করা এবং সক্রিয় মোডে থাকলে Auto AI-এর সিগন্যাল বাছাইয়ে সাহায্য করা।'
                : 'Purpose: logs every signal WIN/LOSS, detects repeating loss traps and strong setups, and guides live Auto AI selection when ASSISTED or VALIDATED ADAPTIVE mode is active.'}
            </p>
            <div className="text-[10px] font-mono text-slate-400 tabular-nums">
              Trade Memory: {summary.wins}W / {summary.losses}L / {summary.draws}D ({summary.totalVerifiedOutcomes})
              {aiKnowledge ? ` · AI Knowledge Total: ${aiKnowledge.wins}W / ${aiKnowledge.losses}L (${aiKnowledge.totalVerified})` : ''}
              {settledHistoryCount > 0 ? ` · History Loaded: ${settledHistoryCount}` : ''}
            </div>
          </div>

          {(summary.operatingMode === 'LEARNING_ONLY' || summary.operatingMode === 'OFF') && (
            <button
              type="button"
              data-testid="sl-enable-assisted"
              onClick={enableAssistedMode}
              disabled={busy}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#16C784] text-slate-950 px-3.5 py-2 text-xs font-bold hover:brightness-110 transition cursor-pointer whitespace-nowrap disabled:opacity-50"
            >
              <ShieldCheck className="w-4 h-4" />
              <span>{language === 'bn' ? 'ASSISTED মোড চালু করুন' : 'Enable ASSISTED Mode'}</span>
            </button>
          )}
        </div>
      )}

      {/* 15 Scrollable Tabs */}
      <nav aria-label="AI Dashboard Sections" className="overflow-x-auto pb-1">
        <div className="flex items-center gap-1.5 min-w-max">
          {TABS.map((t) => {
            const label =
              t.id === 'win'
                ? `${t.label} (${winAnalysisCount})`
                : t.id === 'loss'
                ? `${t.label} (${lossAnalysisCount})`
                : t.id === 'memory'
                ? `${t.label} (${memoryItems.length})`
                : t.id === 'knowledge'
                ? `${t.label} (${knowledge.length})`
                : t.label;
            return (
              <button
                key={t.id}
                type="button"
                data-testid={`sl-tab-${t.id}`}
                onClick={() => setTab(t.id)}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer whitespace-nowrap ${
                  tab === t.id
                    ? 'bg-[#16C784] text-slate-950'
                    : 'bg-[#0B1220] text-slate-300 border border-slate-800 hover:border-slate-600 hover:text-white'
                }`}
              >
                {label}
              </button>
            );
          })}
        </div>
      </nav>

      {/* Primary KPI Strip */}
      {summary && (
        <section className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
          <KpiCell
            label="Operating Mode"
            value={summary.operatingMode.replace(/_/g, ' ')}
            sub={`Learn: ${summary.learningEnabled ? 'ON' : 'OFF'} · Use: ${summary.knowledgeUsageEnabled ? 'ON' : 'OFF'}`}
          />
          <KpiCell
            label="Trade Memory"
            value={String(summary.totalRecordedSignals)}
            sub={`${summary.totalVerifiedOutcomes} verified · ${summary.skippedSignals} skipped`}
          />
          <KpiCell
            label="Outcomes"
            value={`${summary.wins}W / ${summary.losses}L`}
            sub={`${summary.draws}D · ${summary.invalidCount} invalid`}
          />
          <KpiCell
            label="Win Rate / Recent"
            value={pct(summary.historicalWinRate)}
            sub={`Recent: ${pct(summary.recentWinRate)}`}
          />
          <KpiCell
            label="Expected Value"
            value={summary.expectedValue !== null ? `${summary.expectedValue}u` : '—'}
            sub={`Break-even: ${pct(summary.breakEvenWinRate)}`}
          />
          <KpiCell
            label="Knowledge & Drift"
            value={`${summary.activeKnowledgeCount} active`}
            sub={`${summary.candidateKnowledgeCount} cand · Drift: ${summary.currentDriftStatus}`}
          />
        </section>
      )}

      {/* Search Bar for table views */}
      {['memory', 'win', 'loss', 'knowledge', 'patterns', 'mistakes'].includes(tab) && (
        <div>
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Filter by pair, reason, setup, or status..."
            className="w-full sm:w-80 rounded-lg border border-slate-800 bg-[#0B1220] px-3 py-2 text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-cyan-400"
          />
        </div>
      )}

      {/* TAB: OVERVIEW */}
      {tab === 'overview' && (
        <div className="space-y-4">
          {summary && (
            <div className="rounded-xl border border-slate-800/90 bg-[#0B1220] p-4 flex flex-wrap items-center justify-between gap-3 text-xs">
              <div className="space-y-1">
                <div className="font-semibold text-white flex items-center gap-2">
                  <ShieldCheck className="w-4 h-4 text-[#16C784]" />
                  <span>Provenance & Integrity Breakdown</span>
                </div>
                <div className="text-slate-400 font-mono tabular-nums">
                  Simulated: {summary.simulatedCount} · Imported History: {summary.importedHistoryCount} · Executed:{' '}
                  {summary.executedCount} · Shadow: {summary.shadowCount} · Data Quality: {summary.dataQualityStatus}
                </div>
              </div>
              <div className="text-right font-mono tabular-nums text-[11px] text-slate-400">
                <div>Model: {summary.currentModelVersion ?? 'Baseline (no promoted model)'}</div>
                <div>Health: {summary.aiHealthStatus} · Open Drift: {summary.openDriftEvents}</div>
              </div>
            </div>
          )}

          <SelfLearningCharts
            snapshots={snapshots}
            results={results}
            analyses={analyses}
            champion={champion}
            challenger={challenger}
          />
        </div>
      )}

      {/* TAB: TRADE MEMORY */}
      {tab === 'memory' && (
        <div className="rounded-xl border border-slate-800/90 bg-[#0B1220] overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-800 text-[11px] text-slate-400">
              <tr>
                <th className="px-3 py-2.5">Signal / Time</th>
                <th className="px-3 py-2.5">Market</th>
                <th className="px-3 py-2.5">Dir / Setup</th>
                <th className="px-3 py-2.5">Regime</th>
                <th className="px-3 py-2.5 text-right">Raw Conf</th>
                <th className="px-3 py-2.5">Outcome</th>
                <th className="px-3 py-2.5">Origin</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/60 font-mono tabular-nums">
              {memoryItems
                .filter((m) =>
                  !q
                    ? true
                    : `${m.snapshot.symbol} ${m.snapshot.marketName} ${m.snapshot.strategyName} ${m.result?.status ?? ''}`
                        .toLowerCase()
                        .includes(q)
                )
                .map(({ snapshot, result }) => (
                  <tr key={snapshot.signalId} className="hover:bg-slate-800/30">
                    <td className="px-3 py-2 text-slate-300">
                      <div className="truncate max-w-[140px]">{snapshot.signalId}</div>
                      <div className="text-[10px] text-slate-500">{snapshot.entryTimestampUtc.slice(0, 16).replace('T', ' ')}</div>
                    </td>
                    <td className="px-3 py-2 text-white">
                      {snapshot.marketName}
                      <span className="text-slate-500 ml-1 text-[10px]">{snapshot.marketType}</span>
                    </td>
                    <td className="px-3 py-2 text-slate-200">
                      {snapshot.finalDecision} · {snapshot.strategyName}
                    </td>
                    <td className="px-3 py-2 text-slate-400 text-[11px]">{snapshot.marketTrend}</td>
                    <td className="px-3 py-2 text-right text-slate-200">{snapshot.originalConfidence}%</td>
                    <td className="px-3 py-2">
                      <span
                        className={
                          result?.status === 'WIN'
                            ? 'text-[#16C784]'
                            : result?.status === 'LOSS'
                            ? 'text-rose-400'
                            : 'text-slate-400'
                        }
                      >
                        {result?.status ?? 'PENDING'}
                      </span>
                    </td>
                    <td className="px-3 py-2 text-[10px] text-slate-400">{snapshot.dataOrigin}</td>
                  </tr>
                ))}
              {memoryItems.length === 0 && (
                <tr>
                  <td colSpan={7} className="px-4 py-8 text-center text-slate-500">
                    No immutable signal snapshots recorded yet.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      {/* TAB: WIN ANALYSIS & LOSS ANALYSIS */}
      {(tab === 'win' || tab === 'loss') && (
        <div className="space-y-2.5">
          {analyses
            .filter((a) => (tab === 'win' ? a.outcome === 'WIN' : a.outcome === 'LOSS'))
            .filter((a) =>
              !q ? true : `${a.symbol} ${a.primaryReasonCode} ${a.summaryEn}`.toLowerCase().includes(q)
            )
            .slice(0, 120)
            .map((a) => (
              <div key={a.analysisId} className="rounded-xl border border-slate-800/90 bg-[#0B1220] p-3.5 space-y-1.5 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="font-semibold text-white">
                    {a.symbol} · {a.direction ?? '—'} ·{' '}
                    <span className={a.outcome === 'WIN' ? 'text-[#16C784]' : 'text-rose-400'}>
                      {a.primaryReasonCode.replace(/_/g, ' ')}
                    </span>
                  </div>
                  <div className="font-mono text-[10px] text-slate-400">
                    {a.marketType} · {a.analyzedAtUtc.slice(0, 16).replace('T', ' ')}
                    {a.wasPotentiallyAccidentalWin ? ' · Potentially Accidental WIN' : ''}
                  </div>
                </div>
                <p className="text-slate-300">{language === 'bn' ? a.summaryBn : a.summaryEn}</p>
                {a.findings[0] && (
                  <div className="text-[11px] text-slate-400">
                    Fact: {a.findings[0].observedFact} · Action: {a.findings[0].suggestedResearchAction}
                  </div>
                )}
              </div>
            ))}
          {analyses.filter((a) => (tab === 'win' ? a.outcome === 'WIN' : a.outcome === 'LOSS')).length === 0 && (
            <div className="rounded-xl border border-dashed border-slate-800 p-8 text-center text-xs text-slate-500">
              No {tab.toUpperCase()} analyses recorded yet.
            </div>
          )}
        </div>
      )}

      {/* TAB: AI KNOWLEDGE LIBRARY & REPEATED MISTAKES */}
      {(tab === 'knowledge' || tab === 'mistakes') && (
        <div className="space-y-2.5">
          {knowledge
            .filter((k) => (tab === 'mistakes' ? k.category === 'REPEATED_MISTAKE' : true))
            .filter((k) => (!q ? true : `${k.title} ${k.status} ${k.marketScope}`.toLowerCase().includes(q)))
            .map((k) => (
              <div key={k.knowledgeId} className="rounded-xl border border-slate-800/90 bg-[#0B1220] p-4 space-y-2 text-xs">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <div className="font-semibold text-white">{k.title}</div>
                    <div className="text-[11px] font-mono text-slate-400">
                      Status: <span className={k.status === 'ACTIVE' ? 'text-[#16C784]' : 'text-cyan-300'}>{k.status}</span> · v{k.version} · {k.marketType} ({k.marketScope}) ·{' '}
                      {k.winCount}W / {k.lossCount}L · {k.independentSampleCount} indep · {k.evidenceStrength}
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {k.status !== 'ACTIVE' && k.status !== 'REJECTED' && (
                      <ActionBtn label="Activate Rule" onClick={() => void activateRule(k.knowledgeId)} accent />
                    )}
                    {k.status === 'OBSERVED' && (
                      <ActionBtn label="Promote Candidate" onClick={() => void transitionKnowledge(k.knowledgeId, 'CANDIDATE', 'Reviewed for testing')} />
                    )}
                    {k.status === 'CANDIDATE' && (
                      <ActionBtn label="Start Testing" onClick={() => void transitionKnowledge(k.knowledgeId, 'TESTING', 'Queued for validation')} />
                    )}
                    {k.status === 'TESTING' && (
                      <ActionBtn label="Mark Validated" onClick={() => void transitionKnowledge(k.knowledgeId, 'VALIDATED', 'Passed validation review')} />
                    )}
                    {k.status === 'VALIDATED' && (
                      <ActionBtn label="Approve" onClick={() => void transitionKnowledge(k.knowledgeId, 'APPROVED', 'Approved by admin')} />
                    )}
                    {k.status === 'APPROVED' && (
                      <ActionBtn label="Activate" onClick={() => void transitionKnowledge(k.knowledgeId, 'ACTIVE', 'Activated in production')} accent />
                    )}
                    {k.status !== 'SUSPENDED' && k.status !== 'REJECTED' && (
                      <ActionBtn label="Suspend" onClick={() => void transitionKnowledge(k.knowledgeId, 'SUSPENDED', 'Temporarily suspended')} />
                    )}
                    {k.status !== 'REJECTED' && (
                      <ActionBtn label="Reject" onClick={() => void transitionKnowledge(k.knowledgeId, 'REJECTED', 'Rejected by admin')} danger />
                    )}
                  </div>
                </div>
                <p className="text-slate-300 leading-relaxed">{k.description}</p>
                <div className="text-[11px] font-mono text-slate-500">
                  Last reason: {k.lastTransitionReason}
                </div>
              </div>
            ))}
          {knowledge.length === 0 && (
            <div className="rounded-xl border border-dashed border-slate-800 p-8 text-center text-xs text-slate-500">
              No knowledge rules stored yet. Sync history or accumulate verified signals.
            </div>
          )}
        </div>
      )}

      {/* TAB: LEARNED PATTERNS */}
      {tab === 'patterns' && (
        <div className="rounded-xl border border-slate-800/90 bg-[#0B1220] overflow-x-auto">
          <table className="w-full text-left text-xs font-mono tabular-nums">
            <thead className="border-b border-slate-800 text-[11px] text-slate-400">
              <tr>
                <th className="px-3 py-2.5">Market / Regime</th>
                <th className="px-3 py-2.5">Setup · Zone</th>
                <th className="px-3 py-2.5 text-right">Indep N</th>
                <th className="px-3 py-2.5 text-right">BUY WR</th>
                <th className="px-3 py-2.5 text-right">SELL WR</th>
                <th className="px-3 py-2.5 text-right">EV</th>
                <th className="px-3 py-2.5 text-right">Stability</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/60">
              {patterns.filter((p) => (!q ? true : p.patternKey.toLowerCase().includes(q))).map((p) => (
                <tr key={p.patternKey} className="hover:bg-slate-800/30">
                  <td className="px-3 py-2 text-white">{p.marketType} · {p.regime}</td>
                  <td className="px-3 py-2 text-slate-300">{p.setupType} · {p.snrZone}</td>
                  <td className="px-3 py-2 text-right text-slate-200">{p.independentSampleCount} ({p.sampleCount})</td>
                  <td className="px-3 py-2 text-right text-[#16C784]">{pct(p.buyWinRate)}</td>
                  <td className="px-3 py-2 text-right text-rose-400">{pct(p.sellWinRate)}</td>
                  <td className="px-3 py-2 text-right text-slate-200">{p.expectedValue !== null ? `${p.expectedValue}u` : '—'}</td>
                  <td className="px-3 py-2 text-right text-cyan-300">{p.patternStability.toFixed(2)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* TAB: STRATEGY PERFORMANCE */}
      {tab === 'strategies' && (
        <div className="rounded-xl border border-slate-800/90 bg-[#0B1220] overflow-x-auto">
          <table className="w-full text-left text-xs font-mono tabular-nums">
            <thead className="border-b border-slate-800 text-[11px] text-slate-400">
              <tr>
                <th className="px-3 py-2.5">Strategy</th>
                <th className="px-3 py-2.5">Scope</th>
                <th className="px-3 py-2.5 text-right">W / L / D</th>
                <th className="px-3 py-2.5 text-right">Win Rate</th>
                <th className="px-3 py-2.5 text-right">EV</th>
                <th className="px-3 py-2.5 text-right">Weight (Base 1.00)</th>
                <th className="px-3 py-2.5">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/60">
              {strategies.map((s) => (
                <tr key={s.strategyKey} className="hover:bg-slate-800/30">
                  <td className="px-3 py-2 text-white">{s.strategyName}</td>
                  <td className="px-3 py-2 text-slate-400">{s.marketType} · {s.regime}</td>
                  <td className="px-3 py-2 text-right text-slate-300">{s.wins}/{s.losses}/{s.draws}</td>
                  <td className="px-3 py-2 text-right text-slate-200">{pct(s.winRate)}</td>
                  <td className="px-3 py-2 text-right text-slate-200">{s.expectedValue !== null ? `${s.expectedValue}u` : '—'}</td>
                  <td className="px-3 py-2 text-right text-cyan-300">{s.adaptiveWeight.toFixed(2)}</td>
                  <td className="px-3 py-2 text-slate-300">{s.status}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* TAB: MODEL PERFORMANCE / BACKTESTING / VERSIONS */}
      {(tab === 'models' || tab === 'backtesting' || tab === 'versions') && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="rounded-xl border border-slate-800/90 bg-[#0B1220] p-4 space-y-2 text-xs">
              <div className="font-semibold text-white">Champion Model</div>
              {champion ? (
                <ModelSummary model={champion} />
              ) : (
                <div className="text-slate-400 font-mono">No promoted Champion yet — baseline rules active.</div>
              )}
            </div>
            <div className="rounded-xl border border-slate-800/90 bg-[#0B1220] p-4 space-y-2 text-xs">
              <div className="flex items-center justify-between gap-2">
                <div className="font-semibold text-white">Latest Challenger / Candidate</div>
                {challenger && challenger.deploymentStatus === 'VALIDATED' && (
                  <ActionBtn label="Promote to Champion" onClick={() => void promoteModel(challenger.modelId)} accent />
                )}
              </div>
              {challenger ? (
                <ModelSummary model={challenger} />
              ) : (
                <div className="text-slate-400 font-mono">Click "Train & Validate" to run chronological walk-forward check.</div>
              )}
            </div>
          </div>

          {tab === 'backtesting' && (
            <div className="rounded-xl border border-slate-800/90 bg-[#0B1220] p-4 space-y-2 text-xs">
              <div className="font-semibold text-white">Walk-Forward Validation Runs ({validationRuns.length})</div>
              {validationRuns.slice(0, 10).map((run) => (
                <div key={run.runId} className="border-t border-slate-800/70 pt-2 font-mono text-[11px] flex flex-wrap justify-between gap-2">
                  <span className="text-slate-200">{run.method} · embargo {run.embargoBars}</span>
                  <span className={run.passedCriteria ? 'text-[#16C784]' : 'text-amber-300'}>
                    {run.passedCriteria ? 'PASSED' : 'HOLD / REJECT'} · test n={run.metrics.testCount} · Brier {run.metrics.brierScore ?? '—'}
                  </span>
                </div>
              ))}
              {counterfactuals.length > 0 && (
                <div className="border-t border-slate-800/70 pt-2 space-y-1">
                  <div className="text-slate-300 font-semibold">Counterfactual Research ({counterfactuals.length} hypothetical records)</div>
                  <div className="text-[11px] text-slate-500">Research-only opposite-direction outcomes; never auto-reversed.</div>
                </div>
              )}
            </div>
          )}

          {tab === 'versions' && (
            <div className="rounded-xl border border-slate-800/90 bg-[#0B1220] p-4 space-y-2 text-xs font-mono">
              <div className="font-semibold text-white font-sans">All Model Versions ({models.length})</div>
              {models.map((m) => (
                <div key={m.modelId} className="border-t border-slate-800/70 pt-2 flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <span className="text-white">{m.version}</span> · {m.role} · {m.deploymentStatus}
                    <div className="text-[10px] text-slate-500">{m.promotionReason}</div>
                  </div>
                  <div className="text-[11px] text-slate-400">Brier {m.validationMetrics.brierScore ?? '—'} · Cov {m.validationMetrics.signalCoveragePct ?? '—'}%</div>
                </div>
              ))}
              {jobs.length > 0 && (
                <div className="border-t border-slate-800/70 pt-2 space-y-1">
                  <div className="text-slate-300 font-semibold font-sans">Recent Training Jobs</div>
                  {jobs.slice(0, 6).map((j) => (
                    <div key={j.jobId} className="text-[11px] text-slate-400">
                      {j.startedAtUtc.slice(0, 16).replace('T', ' ')} · {j.status} · {j.summary}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* TAB: SHADOW TESTING */}
      {tab === 'shadow' && (
        <div className="rounded-xl border border-slate-800/90 bg-[#0B1220] p-4 space-y-3 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="font-semibold text-white">Shadow Predictions ({shadowItems.length})</div>
              <p className="text-slate-400 text-[11px]">
                Every evaluated signal records its baseline vs AI comparison automatically. Blind auto-reversal is OFF (evidence-gated only).
              </p>
            </div>
            {shadowMetrics && (
              <div className="flex flex-wrap gap-2 font-mono tabular-nums text-[11px]">
                <span className="rounded border border-slate-700 bg-[#050912] px-2 py-1 text-slate-200">
                  Agreed: {shadowMetrics.agreementPct !== null ? `${shadowMetrics.agreementPct}%` : '—'}
                </span>
                <span className="rounded border border-emerald-500/30 bg-emerald-950/25 px-2 py-1 text-[#16C784]">
                  Avoided L: {shadowMetrics.avoidedLosses}
                </span>
                <span className="rounded border border-amber-500/30 bg-amber-950/25 px-2 py-1 text-amber-300">
                  Missed W: {shadowMetrics.missedWins}
                </span>
                <span className="rounded border border-slate-700 bg-[#050912] px-2 py-1 text-cyan-300">
                  Base {shadowMetrics.baselineWinRate ?? '—'}% vs AI {shadowMetrics.aiWinRate ?? '—'}%
                </span>
              </div>
            )}
          </div>
          {shadowItems.length === 0 ? (
            <div className="text-slate-500 font-mono py-6 text-center">No shadow predictions recorded yet — new live signals log automatically.</div>
          ) : (
            <div className="space-y-1.5 font-mono text-[11px]">
              {shadowItems.slice(0, 40).map((s) => (
                <div key={s.shadowId} className="border-t border-slate-800/70 pt-1.5 flex justify-between gap-2">
                  <span className="text-white">{s.symbol} · Base {s.baselineDirection ?? '—'} vs AI {s.aiDecision}</span>
                  <span className="text-slate-400">{s.actualOutcome} · {s.recordedAtUtc.slice(0, 16)}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* TAB: LEARNING LOGS & DRIFT */}
      {tab === 'logs' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="rounded-xl border border-slate-800/90 bg-[#0B1220] p-4 space-y-2 text-xs">
            <div className="font-semibold text-white flex items-center gap-1.5">
              <Activity className="w-4 h-4 text-cyan-300" />
              <span>Learning Logs ({logs.length})</span>
            </div>
            <div className="max-h-96 overflow-y-auto space-y-1.5 font-mono text-[11px]">
              {logs.map((l) => (
                <div key={l.logId} className="border-t border-slate-800/60 pt-1.5">
                  <span className="text-slate-500">{l.createdAtUtc.slice(11, 19)}</span> ·{' '}
                  <span className={l.level === 'ERROR' ? 'text-rose-400' : l.level === 'WARN' ? 'text-amber-300' : 'text-cyan-300'}>
                    {l.phase}
                  </span>{' '}
                  <span className="text-slate-200">{l.message}</span>
                </div>
              ))}
            </div>
          </div>

          <div className="rounded-xl border border-slate-800/90 bg-[#0B1220] p-4 space-y-2 text-xs">
            <div className="font-semibold text-white flex items-center gap-1.5">
              <AlertTriangle className="w-4 h-4 text-amber-300" />
              <span>Concept Drift Events ({drifts.length})</span>
            </div>
            {drifts.length === 0 ? (
              <div className="text-slate-500 font-mono py-8 text-center">No concept drift detected.</div>
            ) : (
              <div className="space-y-2 text-[11px]">
                {drifts.map((d) => (
                  <div key={d.driftId} className="border-t border-slate-800/60 pt-2 space-y-0.5">
                    <div className="font-semibold text-amber-300">{d.severity} · {d.driftType}</div>
                    <div className="font-mono text-slate-300">{d.metricName}: {d.baselineValue} → {d.recentValue}</div>
                    <div className="text-slate-400">{d.recommendedAction}</div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB: AI SETTINGS (5 Operating Modes + 18 Independent Toggles) */}
      {tab === 'settings' && settings && (
        <div className="space-y-4">
          <div className="rounded-xl border border-slate-800/90 bg-[#0B1220] p-4 space-y-3">
            <div>
              <h2 className="text-sm font-semibold text-white">Operating Mode</h2>
              <p className="text-[11px] text-slate-400">
                Learning and Knowledge Usage stay strictly independent. Default mode is LEARNING ONLY.
              </p>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2">
              {OPERATING_MODES.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  data-testid={`sl-mode-${m.id}`}
                  disabled={busy}
                  onClick={() => void updateSetting({ operatingMode: m.id })}
                  className={`rounded-lg border p-3 text-left transition cursor-pointer ${
                    settings.operatingMode === m.id
                      ? 'border-[#16C784] bg-emerald-950/25'
                      : 'border-slate-800 bg-[#050912] hover:border-slate-600'
                  }`}
                >
                  <div className="text-xs font-bold text-white">{m.label}</div>
                  <div className="text-[10px] text-slate-400 mt-1 leading-snug">{m.desc}</div>
                </button>
              ))}
            </div>
          </div>

          <div className="rounded-xl border border-slate-800/90 bg-[#0B1220] p-4 space-y-3">
            <h2 className="text-sm font-semibold text-white">Independent Subsystem Controls (18)</h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
              {SETTING_TOGGLES.map((t) => {
                const checked = Boolean(settings[t.key]);
                return (
                  <label
                    key={String(t.key)}
                    className="flex items-center justify-between gap-2 rounded-lg border border-slate-800/80 bg-[#050912] px-3 py-2.5 text-xs cursor-pointer hover:border-slate-600"
                  >
                    <span className="text-slate-200">{t.label}</span>
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={busy}
                      onChange={(e) => void updateSetting({ [t.key]: e.target.checked })}
                      className="accent-[#16C784] w-4 h-4 cursor-pointer"
                    />
                  </label>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* TAB: ROLLBACK HISTORY & AUDIT */}
      {tab === 'rollback' && (
        <div className="space-y-4">
          <div className="rounded-xl border border-slate-800/90 bg-[#0B1220] p-4 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold text-white">Emergency Rollback Control</h2>
              <p className="text-xs text-slate-400">
                Suspends the current Champion model and restores the previous validated version or baseline immediately.
              </p>
            </div>
            <button
              type="button"
              onClick={() => void triggerRollback()}
              disabled={busy}
              className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/50 bg-rose-950/30 px-3.5 py-2 text-xs font-semibold text-rose-200 hover:bg-rose-950/60 transition cursor-pointer disabled:opacity-50"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Rollback Active Model</span>
            </button>
          </div>

          <div className="rounded-xl border border-slate-800/90 bg-[#0B1220] p-4 space-y-2 text-xs font-mono">
            <div className="font-semibold text-white font-sans">Audit & Knowledge Transition History</div>
            {audits.slice(0, 30).map((a) => (
              <div key={a.auditId} className="border-t border-slate-800/60 pt-1.5 text-[11px]">
                <span className="text-slate-500">{a.createdAtUtc.slice(0, 16).replace('T', ' ')}</span> ·{' '}
                <span className="text-cyan-300">{a.action}</span> · {a.targetType}:{a.targetId} —{' '}
                <span className="text-slate-300">{a.details}</span>
              </div>
            ))}
            {knowledgeVersions.length > 0 && (
              <div className="border-t border-slate-800/70 pt-2 text-[11px] text-slate-400">
                Knowledge version entries recorded: {knowledgeVersions.length}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function KpiCell({ label, value, sub }: { label: string; value: string; sub: string }) {
  return (
    <div className="rounded-xl border border-slate-800/90 bg-[#0B1220] p-3 space-y-0.5">
      <div className="text-[11px] text-slate-400">{label}</div>
      <div className="font-mono tabular-nums text-sm font-bold text-white truncate">{value}</div>
      <div className="text-[10px] font-mono tabular-nums text-slate-500 truncate">{sub}</div>
    </div>
  );
}

function ActionBtn({
  label,
  onClick,
  accent,
  danger,
}: {
  label: string;
  onClick: () => void;
  accent?: boolean;
  danger?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`rounded-md px-2.5 py-1 text-[10px] font-semibold transition cursor-pointer whitespace-nowrap border ${
        accent
          ? 'bg-[#16C784] text-slate-950 border-[#16C784]'
          : danger
          ? 'bg-rose-950/30 text-rose-300 border-rose-500/40 hover:bg-rose-950/60'
          : 'bg-[#050912] text-slate-200 border-slate-700 hover:border-cyan-400/60'
      }`}
    >
      {label}
    </button>
  );
}

function ModelSummary({ model }: { model: AiModelVersion }) {
  const m = model.validationMetrics;
  return (
    <div className="space-y-1.5 font-mono tabular-nums text-[11px] text-slate-300">
      <div className="text-white font-semibold">
        {model.version} · {model.algorithm}
      </div>
      <div>Status: {model.deploymentStatus} · Decision: {model.promotionDecision}</div>
      <div>
        Train {m.trainCount} / Cal {m.calibrationCount} / Test {m.testCount} (Total {m.sampleCount})
      </div>
      <div>
        Brier {m.brierScore ?? '—'} · LogLoss {m.logLoss ?? '—'} · ECE {m.calibrationError ?? '—'} · Cov{' '}
        {m.signalCoveragePct !== null ? `${m.signalCoveragePct}%` : '—'}
      </div>
      <div>
        EV {m.expectedValue ?? '—'} vs Baseline {m.baselineExpectedValue ?? '—'} · Max DD {m.maxDrawdownUnits ?? '—'}u
      </div>
      <div className="text-slate-400 font-sans text-[11px]">{model.promotionReason}</div>
    </div>
  );
}
