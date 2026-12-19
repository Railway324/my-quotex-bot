import { GoogleGenAI, Type } from '@google/genai';
import { isTrapFreeCandidate } from '../engine/strategies.ts';
import type { MarketAnalysisCard, SignalRecord } from '../engine/types.ts';

export class GeminiOtcAnalyst {
  private client: GoogleGenAI | null = null;
  private lastError: string | null = null;
  private status: 'READY' | 'ACTIVE' | 'UNCONFIGURED' | 'ERROR' = 'UNCONFIGURED';

  constructor() {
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

  public getStatus() {
    return {
      geminiConfigured: Boolean(this.client),
      geminiStatus: this.status,
      geminiLastError: this.lastError,
    };
  }

  public async evaluateCandidateLock(candidate: MarketAnalysisCard): Promise<{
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

      const apiCall = this.client.models.generateContent({
        model: 'gemini-2.5-flash',
        contents: `Evaluate this Quotex OTC 1-minute binary candidate using Candlestick Pattern, Buyer/Seller Psychology, OTC Trend, Reversal vs Continuation context, and OTC Trap Filters. Reject any unconfirmed fresh breakout/breakdown, <6m repeated-level trap, chop/doji ping-pong, or opposing-wick climax trap. If trap filters passed and OHLC psychology supports the trade, approve and explain in 1 crisp sentence how the candle psychology + pattern wins.\n\nSnapshot: ${prompt}`,
        config: {
          systemInstruction:
            'You are an institutional Quotex OTC quantitative price-action & candle-psychology analyst. Approve clean trap-cleared Reversal or Continuation setups and return JSON.',
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              approved: { type: Type.BOOLEAN },
              rationale: { type: Type.STRING },
            },
            required: ['approved', 'rationale'],
          },
        },
      });

      const response = await Promise.race([
        apiCall,
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('Gemini confirmation timeout')), 1300)
        ),
      ]);

      const raw = (response.text ?? '').trim();
      const parsed = JSON.parse(raw) as { approved?: boolean; rationale?: string };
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

  public async diagnoseCompletedSignal(signal: SignalRecord): Promise<{
    diagnosis: string | null;
    winningPattern: string | null;
  }> {
    const isWin = signal.finalOutcome === 'DIRECT_WIN' || signal.finalOutcome === 'MTG_WIN';
    const isLoss = signal.finalOutcome === 'LOSS';
    if (!isWin && !isLoss) return { diagnosis: null, winningPattern: null };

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
      const apiCall = this.client.models.generateContent({
        model: 'gemini-2.5-flash',
        contents: `Analyze this completed 1-minute OTC trade and give a concise ${isWin ? 'winning candle psychology & pattern lesson' : 'trap/failure diagnosis & improvement rule'} under 26 words. Do not claim model retraining.\n\nRecord: ${JSON.stringify({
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
        config: {
          systemInstruction: 'Return JSON with concise empirical OTC candle psychology observation only.',
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              note: { type: Type.STRING },
            },
            required: ['note'],
          },
        },
      });

      const response = await Promise.race([
        apiCall,
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('Gemini diagnosis timeout')), 2500)
        ),
      ]);

      const parsed = JSON.parse((response.text ?? '{}').trim()) as { note?: string };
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
}
