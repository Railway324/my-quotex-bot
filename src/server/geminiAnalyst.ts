import { GoogleGenAI } from '@google/genai';
import {
  buildKnowledgeTransferContext,
  diagnoseLossCauseDetailed,
  type PersistentAiKnowledgeState,
} from '../engine/aiKnowledgeEngine.ts';
import type { BankrollConfig } from '../engine/bankrollManager.ts';
import { isTrapFreeCandidate } from '../engine/strategies.ts';
import type { MarketAnalysisCard, SignalRecord } from '../engine/types.ts';
import type { SavedOtcSignal } from '../services/firebaseClient.ts';

export const ACTIVE_GEMINI_MODEL_ID = 'gemini-helium';
export const ACTIVE_GEMINI_MODEL_LABEL = 'Gemini 4 Flash';

export class GeminiOtcAnalyst {
  private client: GoogleGenAI | null = null;
  private lastError: string | null = null;
  private status: 'READY' | 'ACTIVE' | 'UNCONFIGURED' | 'ERROR' = 'UNCONFIGURED';
  private knowledgeProvider: ((uid?: string) => PersistentAiKnowledgeState | null) | null = null;

  constructor(knowledgeProvider?: (uid?: string) => PersistentAiKnowledgeState | null) {
    this.knowledgeProvider = knowledgeProvider ?? null;
    const key = process.env.GEMINI_API_KEY?.trim();
    if (key && key !== 'MY_GEMINI_API_KEY') {
      this.client = new GoogleGenAI({
        apiKey: key,
        httpOptions: {
          headers: {
            'User-Agent': 'aistudio-build',
          },
        },
      });
      this.status = 'READY';
    }
  }

  public setKnowledgeProvider(provider: (uid?: string) => PersistentAiKnowledgeState | null): void {
    this.knowledgeProvider = provider;
  }

  private resolveTransferredKnowledge(
    explicitKnowledge?: PersistentAiKnowledgeState | null,
    symbol?: string,
    uid?: string
  ) {
    const state = explicitKnowledge ?? this.knowledgeProvider?.(uid) ?? null;
    return buildKnowledgeTransferContext(state, symbol);
  }

  public getStatus() {
    const transferred = this.resolveTransferredKnowledge(null);
    return {
      geminiConfigured: Boolean(this.client),
      geminiStatus: this.status,
      geminiLastError: this.lastError,
      modelId: ACTIVE_GEMINI_MODEL_ID,
      modelLabel: ACTIVE_GEMINI_MODEL_LABEL,
      knowledgeTransferred: transferred.hasKnowledge,
      transferredVerifiedCount: transferred.totalVerified,
    };
  }

  public async evaluateCandidateLock(
    candidate: MarketAnalysisCard,
    explicitKnowledge?: PersistentAiKnowledgeState | null
  ): Promise<{
    approved: boolean;
    rationale: string;
  }> {
    const topConditions = candidate.strategies
      .filter((s) => s.direction === candidate.bias && s.confidence >= 60)
      .sort((a, b) => b.confidence * b.weight - a.confidence * a.weight)
      .slice(0, 3)
      .flatMap((s) => s.conditions)
      .slice(0, 3);

    const patternName = candidate.indicators.candlePattern?.name ?? 'Price Action';
    const setupTag = candidate.setupType ?? 'CONTINUATION';
    const psychNote = candidate.indicators.candlePattern?.psychology ?? '';
    const ruleSummary = `[${setupTag} · ${patternName}] ${candidate.strategyConfirmation}${
      topConditions.length > 0 ? ` — ${topConditions.join('; ')}` : ''
    }${psychNote ? ` | Psychology: ${psychNote}` : ''} (${candidate.fvgCondition ?? 'Clean Flow'}, ${
      candidate.marketRegime ?? 'CLEAN'
    } Q${candidate.marketQualityScore ?? 70}, 1m ${candidate.trends.m1}, 5m ${
      candidate.trends.m5
    }, RSI ${candidate.indicators.rsi9.toFixed(1)}, Buyer ${
      candidate.indicators.anatomy.buyerPowerPct
    }% / Seller ${candidate.indicators.anatomy.sellerPowerPct}%).`;

    const trapCleared = candidate.validForSignal || isTrapFreeCandidate(candidate);
    const transfer = this.resolveTransferredKnowledge(explicitKnowledge, candidate.symbol);

    if (!this.client) {
      return {
        approved: trapCleared,
        rationale: ruleSummary,
      };
    }

    try {
      this.status = 'ACTIVE';
      const prompt = JSON.stringify({
        symbol: candidate.name,
        bias: candidate.bias,
        setupType: setupTag,
        candlePattern: candidate.indicators.candlePattern ?? null,
        confidenceScore: candidate.confidenceScore,
        marketQualityScore: candidate.marketQualityScore ?? null,
        marketRegime: candidate.marketRegime ?? null,
        fvgCondition: candidate.fvgCondition ?? null,
        fvgState: candidate.indicators.fvgState,
        payout: candidate.payout,
        candleStrength: candidate.candleStrength,
        trends: candidate.trends,
        supportResistance: candidate.supportResistanceCondition,
        supplyDemand: candidate.supplyDemandCondition,
        breakoutConfirmation: candidate.liquidityReaction,
        breakoutState: candidate.indicators.breakoutState,
        repeatedLevelState: candidate.indicators.repeatedLevelState,
        levelTestsLast6m: candidate.indicators.levelTestsLast6m,
        dojiCount10: candidate.indicators.dojiCount10,
        colorFlips10: candidate.indicators.colorFlips10,
        efficiencyRatio12: candidate.indicators.efficiencyRatio12,
        continuationRate25: candidate.indicators.continuationRate25,
        atrRatio: Number(candidate.indicators.atrRatio.toFixed(2)),
        upperWickRatio: Number(candidate.indicators.anatomy.upperWickRatio.toFixed(2)),
        lowerWickRatio: Number(candidate.indicators.anatomy.lowerWickRatio.toFixed(2)),
        confirmingStrategies: candidate.confirmingStrategies,
        keyConditions: topConditions,
        contradictions: candidate.contradictions,
        rsi9: Number(candidate.indicators.rsi9.toFixed(2)),
        macdHistogram: Number(candidate.indicators.macdHistogram.toFixed(6)),
        buyerPowerPct: candidate.indicators.anatomy.buyerPowerPct,
        sellerPowerPct: candidate.indicators.anatomy.sellerPowerPct,
      });

      const apiCall = this.client.interactions.create({
        model: ACTIVE_GEMINI_MODEL_ID,
        system_instruction:
          'You are an institutional Quotex OTC market analysis & auto-scan signal evaluation engine powered by Gemini 4 Flash. Only approve strong CALL or PUT setups; silently skip weak or uncertain markets (approved: false). Prioritize capital preservation over signal frequency. Never force a signal, never fabricate missing data or volume, never claim hidden institutional orders or market-maker intent from OHLC, never recommend Martingale or stake doubling, and incorporate all transferred global AI Knowledge rules strictly. Return concise JSON only.',
        input: `Evaluate this Quotex OTC candidate strictly using: (1) Market & Data validation, (2) M1/M5/M15 alignment, (3) Market structure (HH/HL/LH/LL/BOS/CHoCH), (4) Price action & S/R obstruction (avoid CALL below strong resistance, avoid PUT above strong support), (5) Grouped non-double-counted indicators, (6) Volatility & trap filters (skip chop, doji ping-pong, spikes, fake breakouts), and (7) Global Transferred Historical Knowledge below. Reject uncertain or contradictory setups.\n\n${transfer.summaryPrompt}\n\nSnapshot: ${prompt}`,
        generation_config: {
          thinking_level: 'minimal',
        },
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: {
            type: 'object',
            properties: {
              approved: { type: 'boolean' },
              rationale: { type: 'string' },
            },
            required: ['approved', 'rationale'],
          },
        },
        store: false,
      });

      const interaction = await Promise.race([
        apiCall,
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('Gemini confirmation timeout')), 1400)
        ),
      ]);

      const raw = (interaction.output_text ?? '').trim();
      const parsed = JSON.parse(raw || '{}') as { approved?: boolean; rationale?: string };
      this.status = 'READY';
      this.lastError = null;

      return {
        approved: typeof parsed.approved === 'boolean' ? parsed.approved : trapCleared,
        rationale:
          parsed.rationale && parsed.rationale.trim()
            ? `${parsed.rationale.trim()} | [${setupTag} · ${patternName}] ${candidate.strategyConfirmation}`
            : ruleSummary,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Gemini evaluation error';
      this.status = 'ERROR';
      this.lastError = msg;
      return {
        approved: trapCleared,
        rationale: ruleSummary,
      };
    }
  }

  public async diagnoseCompletedSignal(
    signal: SignalRecord,
    explicitKnowledge?: PersistentAiKnowledgeState | null
  ): Promise<{
    diagnosis: string | null;
    winningPattern: string | null;
  }> {
    const isWin = signal.finalOutcome === 'DIRECT_WIN' || signal.finalOutcome === 'MTG_WIN';
    const isLoss = signal.finalOutcome === 'LOSS';
    if (!isWin && !isLoss) return { diagnosis: null, winningPattern: null };

    const transfer = this.resolveTransferredKnowledge(explicitKnowledge, signal.symbol);

    if (!this.client) {
      if (isWin) {
        return {
          diagnosis: null,
          winningPattern: `${signal.marketName} ${signal.direction} (${signal.setupType ?? 'SETUP'} · ${
            signal.candlePatternName ?? 'Price Action'
          }) ${signal.finalOutcome === 'DIRECT_WIN' ? 'Direct Win' : 'MTG Win'} via ${signal.strategies.join(' + ')}`,
        };
      }
      return {
        diagnosis: `${signal.marketName} ${signal.direction} (${signal.candlePatternName ?? 'Setup'}) lost at ${signal.confidence}/100 (${signal.candleStructure}, RSI ${signal.indicatorSummary.rsi9.toFixed(1)}).`,
        winningPattern: null,
      };
    }

    try {
      this.status = 'ACTIVE';
      const apiCall = this.client.interactions.create({
        model: ACTIVE_GEMINI_MODEL_ID,
        system_instruction:
          'Return concise JSON with one empirical OTC candle psychology & trap-prevention lesson that builds upon transferred historical AI knowledge.',
        input: `Analyze this completed 1-minute OTC trade against our transferred historical knowledge and give a concise ${
          isWin ? 'winning candle psychology & pattern lesson' : 'trap/failure diagnosis & improvement rule'
        } under 26 words. Do not claim model weight retraining.\n\n${transfer.summaryPrompt}\n\nRecord: ${JSON.stringify({
          market: signal.marketName,
          direction: signal.direction,
          setupType: signal.setupType ?? null,
          candlePatternName: signal.candlePatternName ?? null,
          candlePsychology: signal.candlePsychology ?? null,
          confidence: signal.confidence,
          strategies: signal.strategies,
          candleStructure: signal.candleStructure,
          trendContext: signal.trendContext,
          indicators: signal.indicatorSummary,
          directOutcome: signal.directOutcome,
          mtgOutcome: signal.mtgOutcome,
          finalOutcome: signal.finalOutcome,
        })}`,
        generation_config: {
          thinking_level: 'minimal',
        },
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: {
            type: 'object',
            properties: {
              note: { type: 'string' },
            },
            required: ['note'],
          },
        },
        store: false,
      });

      const interaction = await Promise.race([
        apiCall,
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('Gemini diagnosis timeout')), 2500)
        ),
      ]);

      const parsed = JSON.parse((interaction.output_text ?? '{}').trim() || '{}') as { note?: string };
      this.status = 'READY';
      this.lastError = null;
      const note = parsed.note?.trim() || null;
      return isWin
        ? { diagnosis: null, winningPattern: note }
        : { diagnosis: note, winningPattern: null };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Gemini diagnosis error';
      this.status = 'ERROR';
      this.lastError = msg;
      return isWin
        ? {
            diagnosis: null,
            winningPattern: `${signal.marketName} ${signal.direction} won (${
              signal.candlePatternName ?? signal.strategies.join(' + ')
            })`,
          }
        : {
            diagnosis: `${signal.marketName} ${signal.direction} failed (${signal.candleStructure}; RSI ${signal.indicatorSummary.rsi9.toFixed(1)}).`,
            winningPattern: null,
          };
    }
  }

  public async diagnoseSavedSignal(
    signal: SavedOtcSignal,
    explicitKnowledge?: PersistentAiKnowledgeState | null,
    uid?: string,
    bankroll?: Partial<BankrollConfig> | null
  ): Promise<{
    note: string | null;
    whyLost: string | null;
    whatWouldPrevent: string | null;
    whatToFix: string | null;
    modelId: string;
    modelLabel: string;
    knowledgeTransferredCount: number;
  }> {
    const isWin = signal.finalOutcome === 'DIRECT_WIN' || signal.finalOutcome === 'MTG_WIN';
    const isLoss = signal.finalOutcome === 'LOSS';
    const transfer = this.resolveTransferredKnowledge(explicitKnowledge, signal.symbol, uid);
    if (!isWin && !isLoss) {
      return {
        note: null,
        whyLost: null,
        whatWouldPrevent: null,
        whatToFix: null,
        modelId: ACTIVE_GEMINI_MODEL_ID,
        modelLabel: ACTIVE_GEMINI_MODEL_LABEL,
        knowledgeTransferredCount: transfer.totalVerified,
      };
    }

    const detLoss = isLoss ? diagnoseLossCauseDetailed(signal) : null;
    const fallbackNote = isWin
      ? `${signal.finalOutcome === 'DIRECT_WIN' ? 'Direct Win' : 'MTG Win'} reinforced on ${signal.marketName}: ${signal.setupType ?? 'SETUP'} @ ${String(signal.snrZone ?? 'MID_RANGE').replace(/_/g, ' ')} (${signal.trendContext ?? signal.trendLabel}).`
      : detLoss!.correctiveAction;

    if (!this.client) {
      return {
        note: fallbackNote,
        whyLost: detLoss ? detLoss.diagnosis : null,
        whatWouldPrevent: detLoss ? detLoss.whatWouldPrevent : null,
        whatToFix: detLoss ? detLoss.correctiveAction : null,
        modelId: ACTIVE_GEMINI_MODEL_ID,
        modelLabel: ACTIVE_GEMINI_MODEL_LABEL,
        knowledgeTransferredCount: transfer.totalVerified,
      };
    }

    try {
      this.status = 'ACTIVE';
      const apiCall = this.client.interactions.create({
        model: ACTIVE_GEMINI_MODEL_ID,
        system_instruction: isLoss
          ? 'You are Gemini 4 Flash OTC trading analyst. Using transferred historical Self-Learning AI Knowledge and this lost trade, diagnose in JSON: note (<22 words summary), whyLost (<20 words exact cause), whatWouldPrevent (<20 words prevention filter), whatToFix (<20 words rule & stake sizing adjustment).'
          : 'You are Gemini 4 Flash OTC trading analyst. Using the transferred historical Self-Learning AI Knowledge and this winning trade, return 1 sharp empirical observation + steady account compounding note (<24 words) as JSON.',
        input: `${transfer.summaryPrompt}\n\nSettled Trade: ${JSON.stringify({
          marketName: signal.marketName,
          direction: signal.direction,
          mode: signal.mode,
          setupType: signal.setupType ?? null,
          snrZone: signal.snrZone ?? null,
          trendContext: signal.trendContext ?? signal.trendLabel,
          candlePattern: signal.candlePattern ?? null,
          volatilityRegime: signal.volatilityRegime ?? null,
          confidence: signal.confidence,
          accuracyScore: signal.accuracyScore,
          finalOutcome: signal.finalOutcome,
          directOutcome: signal.directOutcome,
          mtgOutcome: signal.mtgOutcome,
          stakeAmount: signal.stakeAmount ?? 1,
          mtgStakeAmount: signal.mtgStakeAmount ?? null,
          netPnl: signal.netPnl,
          bankroll: bankroll
            ? {
                balance: bankroll.balance,
                targetProfit: bankroll.targetProfit,
                stopLoss: bankroll.stopLoss,
                sessionPnl: bankroll.sessionPnl,
              }
            : null,
          confirmations: signal.confirmations,
          reason: signal.reason,
        })}`,
        generation_config: {
          thinking_level: 'minimal',
        },
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: isLoss
            ? {
                type: 'object',
                properties: {
                  note: { type: 'string' },
                  whyLost: { type: 'string' },
                  whatWouldPrevent: { type: 'string' },
                  whatToFix: { type: 'string' },
                },
                required: ['note', 'whyLost', 'whatWouldPrevent', 'whatToFix'],
              }
            : {
                type: 'object',
                properties: {
                  note: { type: 'string' },
                },
                required: ['note'],
              },
        },
        store: false,
      });

      const interaction = await Promise.race([
        apiCall,
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('Gemini saved signal diagnosis timeout')), 2400)
        ),
      ]);

      const parsed = JSON.parse((interaction.output_text ?? '{}').trim() || '{}') as {
        note?: string;
        whyLost?: string;
        whatWouldPrevent?: string;
        whatToFix?: string;
      };
      this.status = 'READY';
      this.lastError = null;
      return {
        note: parsed.note?.trim() || fallbackNote,
        whyLost: isLoss ? parsed.whyLost?.trim() || detLoss?.diagnosis || null : null,
        whatWouldPrevent: isLoss ? parsed.whatWouldPrevent?.trim() || detLoss?.whatWouldPrevent || null : null,
        whatToFix: isLoss ? parsed.whatToFix?.trim() || detLoss?.correctiveAction || null : null,
        modelId: ACTIVE_GEMINI_MODEL_ID,
        modelLabel: ACTIVE_GEMINI_MODEL_LABEL,
        knowledgeTransferredCount: transfer.totalVerified,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Gemini diagnosis error';
      this.status = 'ERROR';
      this.lastError = msg;
      return {
        note: fallbackNote,
        whyLost: detLoss ? detLoss.diagnosis : null,
        whatWouldPrevent: detLoss ? detLoss.whatWouldPrevent : null,
        whatToFix: detLoss ? detLoss.correctiveAction : null,
        modelId: ACTIVE_GEMINI_MODEL_ID,
        modelLabel: ACTIVE_GEMINI_MODEL_LABEL,
        knowledgeTransferredCount: transfer.totalVerified,
      };
    }
  }
}
