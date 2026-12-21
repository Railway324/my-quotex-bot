import React, { useCallback, useEffect, useState } from 'react';
import { ChevronDown, RefreshCw, Sparkles } from 'lucide-react';
import type { WhyAiSelectedExplanation } from '../../engine/selfLearningTypes';
import type { AppLanguage } from '../../services/firebaseClient';

interface WhyAiSelectedCardProps {
  symbol: string;
  marketName?: string;
  direction: 'CALL' | 'PUT' | 'WAIT';
  confidence: number;
  payout: number | null;
  periodSec: number;
  strategyName?: string;
  confirmations?: string[];
  signalId?: string | null;
  language: AppLanguage;
}

export function WhyAiSelectedCard({
  symbol,
  marketName,
  direction,
  confidence,
  payout,
  periodSec,
  strategyName = 'AUTO_AI',
  confirmations = [],
  signalId = null,
  language,
}: WhyAiSelectedCardProps) {
  const [expanded, setExpanded] = useState(false);
  const [loading, setLoading] = useState(false);
  const [explanation, setExplanation] = useState<WhyAiSelectedExplanation | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadExplanation = useCallback(async () => {
    if (!symbol) return;
    setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/self-learning/evaluate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          signalId,
          symbol,
          marketName: marketName ?? symbol,
          marketType: /_otc$/i.test(symbol) ? 'OTC' : 'REAL',
          timeframeSec: periodSec || 60,
          expirySec: periodSec || 60,
          payoutPct: payout,
          direction,
          originalConfidence: confidence,
          strategyName,
          confirmations,
        }),
      });
      const json = (await res.json()) as { ok?: boolean; explanation?: WhyAiSelectedExplanation; error?: string };
      if (!json.ok || !json.explanation) {
        setError(json.error ?? 'Could not load AI explanation.');
      } else {
        setExplanation(json.explanation);
      }
    } catch {
      setError('Self-learning explanation endpoint unavailable.');
    } finally {
      setLoading(false);
    }
  }, [symbol, marketName, direction, confidence, payout, periodSec, strategyName, confirmations, signalId]);

  useEffect(() => {
    if (!symbol) return;
    const id = setTimeout(() => {
      void loadExplanation();
    }, 150);
    return () => clearTimeout(id);
  }, [symbol, signalId, direction, loadExplanation]);

  const handleToggle = () => {
    const next = !expanded;
    setExpanded(next);
    if (next && !explanation) {
      void loadExplanation();
    }
  };

  return (
    <div className="space-y-2" data-testid="why-ai-selected-section">
      <button
        type="button"
        data-testid="why-ai-selected-toggle"
        onClick={handleToggle}
        aria-expanded={expanded}
        className="w-full flex items-center justify-between gap-2 rounded-xl border border-slate-800/80 hover:border-emerald-500/40 bg-[#050912] px-3 py-2 text-[11px] transition cursor-pointer text-left"
      >
        <span className="inline-flex items-center gap-1.5 font-semibold text-emerald-300">
          <Sparkles className="w-3.5 h-3.5 shrink-0" />
          <span>{language === 'bn' ? 'Why AI Selected This Signal (AI কেন নির্বাচন করেছে)' : 'Why AI Selected This Signal'}</span>
        </span>
        <span className="inline-flex items-center gap-2 font-mono text-[10px] text-slate-400">
          <span>
            {explanation
              ? `${explanation.operatingMode.replace(/_/g, ' ')} · ${explanation.finalAiDecision}${
                  explanation.independentSampleSize > 0
                    ? ` · ${explanation.independentSampleSize} matches`
                    : ''
                }`
              : loading
              ? 'Checking memory...'
              : 'Evidence-Based Audit'}
          </span>
          <ChevronDown
            className={`w-3.5 h-3.5 text-emerald-300 transition-transform ${expanded ? 'rotate-180' : ''}`}
          />
        </span>
      </button>

      {expanded && (
        <div
          data-testid="why-ai-selected-panel"
          className="rounded-xl border border-slate-800/90 bg-[#0B1220] p-3.5 space-y-2.5 text-xs"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/80 pb-2">
            <div className="text-[11px] text-slate-300 font-mono tabular-nums">
              Original: {explanation?.originalStrategySignal ?? direction} · AI:{' '}
              <span className="text-white font-semibold">{explanation?.finalAiDecision ?? '—'}</span> · Mode:{' '}
              {explanation?.operatingMode ?? 'LEARNING_ONLY'}
            </div>
            <button
              type="button"
              onClick={() => void loadExplanation()}
              disabled={loading}
              className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-[#050912] px-2.5 py-1 text-[10px] font-semibold text-slate-200 hover:border-emerald-400/60 transition cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3 h-3 ${loading ? 'animate-spin' : ''}`} />
              <span>Refresh</span>
            </button>
          </div>

          {error && <div className="text-[11px] text-rose-300">{error}</div>}
          {!explanation && loading && (
            <div className="text-[11px] font-mono text-slate-400">Searching historical trade memory...</div>
          )}

          {explanation && (
            <div className="space-y-2">
              <p className="text-[12px] text-slate-100 leading-relaxed">
                {language === 'bn' ? explanation.summaryBn : explanation.summaryEn}
              </p>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px] font-mono tabular-nums border-t border-slate-800/70 pt-2">
                <div>
                  <div className="text-[10px] text-slate-400">Regime</div>
                  <div className="text-slate-200 truncate">{explanation.marketRegime.split('|')[0]}</div>
                </div>
                <div>
                  <div className="text-[10px] text-slate-400">Independent Matches</div>
                  <div className="text-slate-200">
                    {explanation.independentSampleSize} ({explanation.relevantPatternCount} raw)
                  </div>
                </div>
                <div>
                  <div className="text-[10px] text-slate-400">Calibrated Prob</div>
                  <div className="text-slate-200">
                    {explanation.calibratedProbability !== null
                      ? `${Math.round(explanation.calibratedProbability * 100)}%`
                      : 'Insufficient validated data'}
                  </div>
                </div>
                <div>
                  <div className="text-[10px] text-slate-400">Expected Value</div>
                  <div className="text-slate-200">
                    {explanation.expectedValue !== null ? `${explanation.expectedValue}u` : 'Unknown'}
                    {explanation.breakEvenWinRate !== null
                      ? ` · BE ${(explanation.breakEvenWinRate * 100).toFixed(1)}%`
                      : ''}
                  </div>
                </div>
              </div>

              {(explanation.changeOrRejectReasons.length > 0 || explanation.riskWarnings.length > 0) && (
                <div className="border-t border-slate-800/70 pt-2 space-y-1 text-[11px]">
                  {explanation.changeOrRejectReasons.map((r, i) => (
                    <div key={`cr-${i}`} className="text-amber-300">
                      • {r}
                    </div>
                  ))}
                  {explanation.riskWarnings.map((w, i) => (
                    <div key={`rw-${i}`} className="text-slate-300">
                      • {w}
                    </div>
                  ))}
                </div>
              )}

              {explanation.previousSimilarMistakes.length > 0 && (
                <div className="text-[11px] text-rose-300 border-t border-slate-800/70 pt-2">
                  Past similar failure traps: {explanation.previousSimilarMistakes.join(' · ')}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
