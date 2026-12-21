import React, { useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Brain,
  CheckCircle2,
  Clock,
  Download,
  RefreshCw,
  ShieldCheck,
  TrendingUp,
  Upload,
} from 'lucide-react';
import {
  getAiKnowledgeInsights,
  parseKnowledgeBackup,
  serializeKnowledgeBackup,
  type AiKnowledgeSyncStatus,
  type PersistentAiKnowledgeState,
} from '../../engine/aiKnowledgeEngine';
import { formatUtc6 } from '../../engine/pyquotex';

interface AiKnowledgePanelProps {
  knowledge: PersistentAiKnowledgeState;
  syncStatus: AiKnowledgeSyncStatus | null;
  nowMs?: number;
  onSyncNow: () => Promise<void>;
  onImportBackup: (imported: PersistentAiKnowledgeState) => Promise<void>;
}

export function AiKnowledgePanel({
  knowledge,
  syncStatus,
  nowMs,
  onSyncNow,
  onImportBackup,
}: AiKnowledgePanelProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [notice, setNotice] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  const effectiveNow = nowMs ?? Date.now();
  const insights = useMemo(() => getAiKnowledgeInsights(knowledge, effectiveNow), [knowledge, effectiveNow]);

  const handleSync = async () => {
    setSyncing(true);
    setNotice(null);
    try {
      await onSyncNow();
      setNotice({ kind: 'ok', text: 'Synced & merged across Cloud, Server backup, and Local storage.' });
    } catch {
      setNotice({ kind: 'err', text: 'Could not reach cloud right now; data stays safe locally.' });
    } finally {
      setSyncing(false);
    }
  };

  const handleExport = () => {
    try {
      const json = serializeKnowledgeBackup(knowledge);
      const blob = new Blob([json], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      const stamp = new Date().toISOString().slice(0, 10);
      a.download = `ai-knowledge-backup-${stamp}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setNotice({ kind: 'ok', text: `Exported backup (${knowledge.totalVerified} verified trades).` });
    } catch {
      setNotice({ kind: 'err', text: 'Backup export failed.' });
    }
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setNotice(null);
    try {
      const text = await file.text();
      const parsed = parseKnowledgeBackup(text);
      if (!parsed) {
        setNotice({ kind: 'err', text: 'Invalid backup JSON file. Existing knowledge was kept untouched.' });
        return;
      }
      await onImportBackup(parsed);
      setNotice({
        kind: 'ok',
        text: `Backup merged safely (${parsed.totalVerified} trades processed without erasing existing data).`,
      });
    } catch {
      setNotice({ kind: 'err', text: 'Failed to read backup file.' });
    }
  };

  const totalWinPct =
    knowledge.totalVerified > 0 ? Math.round((knowledge.wins / knowledge.totalVerified) * 100) : 0;
  const directWinPct =
    knowledge.totalVerified > 0 ? Math.round((knowledge.directWins / knowledge.totalVerified) * 100) : 0;
  const streakLabel =
    knowledge.currentStreak > 0
      ? `+${knowledge.currentStreak}W`
      : knowledge.currentStreak < 0
      ? `${knowledge.currentStreak}L`
      : '0';

  return (
    <div
      data-testid="ai-knowledge-panel"
      className="rounded-xl border border-indigo-500/25 bg-[#070D19] p-3.5 space-y-3.5 text-xs"
    >
      {/* Protection & Backup Controls */}
      <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-slate-800/80">
        <div className="flex items-center gap-2 min-w-0">
          <ShieldCheck className="w-4 h-4 text-[#16C784] shrink-0" />
          <div className="min-w-0">
            <div className="font-semibold text-white text-[11px]">
              Protected Memory: {syncStatus?.sourceLabel ?? 'Local + Server + Cloud'}
            </div>
            <div className="text-[10px] text-slate-400 font-mono">
              Independent of History (clearing History never deletes AI memory) · v{knowledge.version} ·{' '}
              {knowledge.processedSignalIds.length} unique IDs · {knowledge.recentLossLessons.length} loss lessons
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => void handleSync()}
            disabled={syncing}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-[#050912] px-2.5 py-1.5 text-[10px] font-semibold text-slate-200 hover:border-cyan-400/60 transition cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3 h-3 ${syncing ? 'animate-spin' : ''}`} />
            <span>Sync</span>
          </button>
          <button
            type="button"
            onClick={handleExport}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-[#050912] px-2.5 py-1.5 text-[10px] font-semibold text-emerald-300 hover:border-emerald-400/60 transition cursor-pointer"
          >
            <Download className="w-3 h-3" />
            <span>Export</span>
          </button>
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-[#050912] px-2.5 py-1.5 text-[10px] font-semibold text-indigo-300 hover:border-indigo-400/60 transition cursor-pointer"
          >
            <Upload className="w-3 h-3" />
            <span>Import</span>
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept=".json,application/json"
            onChange={(e) => void handleFileChange(e)}
            className="hidden"
          />
        </div>
      </div>

      {notice && (
        <div
          className={`flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-[11px] border ${
            notice.kind === 'ok'
              ? 'border-emerald-500/30 bg-emerald-950/30 text-emerald-200'
              : 'border-rose-500/30 bg-rose-950/30 text-rose-200'
          }`}
        >
          {notice.kind === 'ok' ? (
            <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
          ) : (
            <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
          )}
          <span>{notice.text}</span>
        </div>
      )}

      {/* KPI Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
        <div className="rounded-lg border border-slate-800 bg-[#050912] px-2.5 py-2">
          <div className="text-[10px] text-slate-400">Verified</div>
          <div className="font-mono text-sm font-bold text-white">{knowledge.totalVerified}</div>
          <div className="text-[10px] font-mono text-slate-500">
            {knowledge.wins}W / {knowledge.losses}L{knowledge.draws > 0 ? ` / ${knowledge.draws}D` : ''}
          </div>
        </div>
        <div className="rounded-lg border border-slate-800 bg-[#050912] px-2.5 py-2">
          <div className="text-[10px] text-slate-400">Total Win %</div>
          <div className={`font-mono text-sm font-bold ${totalWinPct >= 60 ? 'text-[#16C784]' : totalWinPct >= 50 ? 'text-amber-300' : 'text-rose-400'}`}>
            {knowledge.totalVerified > 0 ? `${totalWinPct}%` : '—'}
          </div>
          <div className="text-[10px] font-mono text-slate-500">MTG Wins: {knowledge.mtgWins}</div>
        </div>
        <div className="rounded-lg border border-slate-800 bg-[#050912] px-2.5 py-2">
          <div className="text-[10px] text-slate-400">Direct Win %</div>
          <div className={`font-mono text-sm font-bold ${directWinPct >= 60 ? 'text-cyan-300' : 'text-slate-200'}`}>
            {knowledge.totalVerified > 0 ? `${directWinPct}%` : '—'}
          </div>
          <div className="text-[10px] font-mono text-slate-500">1st Entry: {knowledge.directWins}</div>
        </div>
        <div className="rounded-lg border border-slate-800 bg-[#050912] px-2.5 py-2">
          <div className="text-[10px] text-slate-400">Streak</div>
          <div className={`font-mono text-sm font-bold ${knowledge.currentStreak > 0 ? 'text-[#16C784]' : knowledge.currentStreak < 0 ? 'text-rose-400' : 'text-slate-200'}`}>
            {streakLabel}
          </div>
          <div className="text-[10px] font-mono text-slate-500">Best: {knowledge.maxWinStreak}W</div>
        </div>
        <div className="rounded-lg border border-slate-800 bg-[#050912] px-2.5 py-2 col-span-2 sm:col-span-1">
          <div className="text-[10px] text-slate-400">Net PnL</div>
          <div className={`font-mono text-sm font-bold ${knowledge.totalNetPnl >= 0 ? 'text-[#16C784]' : 'text-rose-400'}`}>
            {knowledge.totalNetPnl >= 0 ? `+${knowledge.totalNetPnl.toFixed(2)}` : knowledge.totalNetPnl.toFixed(2)}
          </div>
          <div className="text-[10px] font-mono text-slate-500 truncate">
            {insights.topLossReason ? `Trap: ${insights.topLossReason.label}` : 'No repeat trap'}
          </div>
        </div>
      </div>

      {/* Latest Plan Note */}
      <div className="rounded-lg border border-slate-800/80 bg-[#050912] px-3 py-2 flex items-start gap-2">
        <Brain className="w-3.5 h-3.5 text-indigo-300 mt-0.5 shrink-0" />
        <div className="text-[11px] text-slate-200 leading-snug">{knowledge.latestPlanNote}</div>
      </div>

      {/* Top Edges vs Weak Traps */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
        <div className="rounded-lg border border-emerald-500/20 bg-[#050912] p-2.5 space-y-1.5">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[#16C784]">
            <TrendingUp className="w-3.5 h-3.5" />
            <span>Strong Setups & Pairs</span>
          </div>
          {insights.topSetups.length === 0 && insights.topPairs.length === 0 ? (
            <div className="text-[10px] text-slate-500">Collect more settled trades to unlock rankings.</div>
          ) : (
            <div className="space-y-1">
              {insights.topSetups.map((item) => (
                <div key={`ts-${item.key}`} className="flex items-center justify-between gap-2 text-[10px]">
                  <span className="text-slate-200 truncate">{item.label}</span>
                  <span className="font-mono text-[#16C784] shrink-0">
                    {item.winRate}% ({item.wins}W/{item.losses}L)
                  </span>
                </div>
              ))}
              {insights.topPairs.map((item) => (
                <div key={`tp-${item.key}`} className="flex items-center justify-between gap-2 text-[10px]">
                  <span className="text-cyan-200 truncate">{item.label}</span>
                  <span className="font-mono text-cyan-300 shrink-0">
                    {item.winRate}% ({item.wins}W/{item.losses}L)
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="rounded-lg border border-rose-500/20 bg-[#050912] p-2.5 space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold text-rose-400">
              <AlertTriangle className="w-3.5 h-3.5" />
              <span>Weak / Avoided Traps</span>
            </div>
            <span className="font-mono text-[9px] text-amber-300/90">15m Auto-Expiry</span>
          </div>
          {insights.weakSetups.length === 0 && insights.weakPairs.length === 0 ? (
            <div className="text-[10px] text-slate-500">
              No markets in 15m trap cooldown. All eligible pairs ready for signals.
            </div>
          ) : (
            <div className="space-y-1">
              {insights.weakSetups.map((item) => (
                <div key={`ws-${item.key}`} className="flex items-center justify-between gap-2 text-[10px]">
                  <span className="text-slate-200 truncate">{item.label}</span>
                  <span className="font-mono text-rose-400 shrink-0">
                    {item.cooldownLabel ? `${item.cooldownLabel} · ` : ''}
                    {item.winRate}% ({item.wins}W/{item.losses}L)
                  </span>
                </div>
              ))}
              {insights.weakPairs.map((item) => (
                <div key={`wp-${item.key}`} className="flex items-center justify-between gap-2 text-[10px]">
                  <span className="text-amber-200 truncate">{item.label}</span>
                  <span className="font-mono text-amber-300 shrink-0">
                    {item.cooldownLabel ?? `${item.winRate}% (${item.wins}W/${item.losses}L)`}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Confidence Calibration & UTC+6 Hours */}
      {(insights.confidenceCalibration.length > 0 ||
        insights.bestHoursUtc6.length > 0 ||
        insights.avoidHoursUtc6.length > 0) && (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          {insights.confidenceCalibration.length > 0 && (
            <div className="rounded-lg border border-slate-800 bg-[#050912] p-2.5 space-y-1.5">
              <div className="text-[11px] font-semibold text-slate-200">Confidence Calibration</div>
              {insights.confidenceCalibration.map((b) => (
                <div key={b.key} className="space-y-0.5">
                  <div className="flex justify-between text-[10px] font-mono">
                    <span className="text-slate-300">{b.label}</span>
                    <span className="text-slate-200">
                      {b.winRate}% ({b.wins}W/{b.losses}L)
                    </span>
                  </div>
                  <div className="h-1 rounded-full bg-slate-800 overflow-hidden">
                    <div
                      className={`h-full ${b.winRate >= 65 ? 'bg-[#16C784]' : b.winRate >= 50 ? 'bg-amber-400' : 'bg-rose-500'}`}
                      style={{ width: `${Math.max(4, Math.min(100, b.winRate))}%` }}
                    />
                  </div>
                </div>
              ))}
            </div>
          )}

          {(insights.bestHoursUtc6.length > 0 || insights.avoidHoursUtc6.length > 0) && (
            <div className="rounded-lg border border-slate-800 bg-[#050912] p-2.5 space-y-1.5">
              <div className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-200">
                <Clock className="w-3.5 h-3.5 text-cyan-300" />
                <span>Dhaka Hours (UTC+6)</span>
              </div>
              {insights.bestHoursUtc6.map((h) => (
                <div key={`bh-${h.key}`} className="flex justify-between text-[10px] font-mono">
                  <span className="text-emerald-300">Best · {h.label}</span>
                  <span className="text-emerald-300">
                    {h.winRate}% ({h.wins}W/{h.losses}L)
                  </span>
                </div>
              ))}
              {insights.avoidHoursUtc6.map((h) => (
                <div key={`ah-${h.key}`} className="flex justify-between text-[10px] font-mono">
                  <span className="text-rose-300">Avoid · {h.label}</span>
                  <span className="text-rose-300">
                    {h.winRate}% ({h.wins}W/{h.losses}L)
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Global All-Market Fixes (learned from any pair, enforced across ALL pairs) */}
      {insights.globalFixes.length > 0 && (
        <div
          data-testid="ai-global-fixes-card"
          className="space-y-1.5"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold text-cyan-300">
              All-Market Global Fixes ({insights.globalFixes.length})
            </span>
            <span className="font-mono text-[9px] text-emerald-300/90">Protects Every Pair</span>
          </div>
          <div className="space-y-1">
            {insights.globalFixes.map((gf) => (
              <div
                key={gf.key}
                className="rounded-lg border border-cyan-500/20 bg-[#050912] px-2.5 py-1.5 space-y-0.5 text-[10px]"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-cyan-200 truncate">{gf.label}</span>
                  <span className={`font-mono shrink-0 ${gf.cooldownActive ? 'text-amber-300' : 'text-slate-400'}`}>
                    {gf.cooldownActive && gf.cooldownLabel
                      ? `${gf.cooldownLabel} · `
                      : ''}
                    {gf.lossCount}x ({gf.affectedCount} {gf.affectedCount === 1 ? 'pair' : 'pairs'})
                  </span>
                </div>
                <div className="text-slate-300 leading-snug">{gf.fixRule}</div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Active Learned Rules */}
      {knowledge.learnedRules.length > 0 && (
        <div className="space-y-1">
          <div className="text-[11px] font-semibold text-indigo-300">Active Learned Rules</div>
          <div className="space-y-1">
            {knowledge.learnedRules.slice(0, 6).map((rule, idx) => (
              <div
                key={`${idx}-${rule}`}
                className="rounded-lg border border-slate-800/80 bg-[#050912] px-2.5 py-1.5 text-[10px] text-slate-200 leading-snug"
              >
                • {rule}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Recent Loss Diagnoses */}
      {knowledge.recentLossLessons.length > 0 && (
        <div className="space-y-1">
          <div className="text-[11px] font-semibold text-amber-300">
            Recent Loss Lessons ({knowledge.recentLossLessons.length})
          </div>
          <div className="max-h-40 overflow-y-auto space-y-1.5 pr-1">
            {knowledge.recentLossLessons.slice(0, 8).map((lesson) => (
              <div
                key={lesson.id}
                className="rounded-lg border border-rose-500/20 bg-[#050912] px-2.5 py-1.5 space-y-0.5 text-[10px]"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-rose-300 truncate">{lesson.reasonCode}</span>
                  <span className="font-mono text-slate-500 shrink-0">
                    {formatUtc6(lesson.timestampMs).slice(11, 16)} UTC+6
                  </span>
                </div>
                <div className="text-slate-300 leading-snug">Why: {lesson.diagnosis}</div>
                {lesson.whatWouldPrevent && (
                  <div className="text-cyan-300/90 leading-snug">Prevent: {lesson.whatWouldPrevent}</div>
                )}
                <div className="text-emerald-300/90 leading-snug">Fix: {lesson.correctiveAction}</div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
