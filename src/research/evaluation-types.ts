import type { Candle } from '../core/types';
import { parseOpinion, tradeTerms, type PendingTrade, type TradeOpinion } from './opinion-types';

/** Changing these rules starts a new cohort; never tune them against recorded outcomes. */
export const EVALUATION_RULES = {version: 1, horizons: [1, 5, 20], primary: 5, roundTripBps: 20,
  momentumSessions: 20, benchmark: 'SPY'} as const;
export type EvaluationHorizon = 1 | 5 | 20;
export interface PaperOutcome {
  state: 'filled' | 'unfilled' | 'ambiguous' | 'unsupported';
  reason: string; netReturn?: number; entry?: number; exit?: number;
}
export interface EvaluationOutcome {
  horizon: EvaluationHorizon; entryDate: string; exitDate: string; measuredAt: number;
  entry: number; exit: number; netReturn: number; adverse: number; benchmarkReturn: number;
  bars: Candle[]; benchmark: Candle[]; paper: PaperOutcome;
}
export interface EvaluationRecord {
  id: string; sequence: number; rulesVersion: number; fingerprint: string; model: string; promptVersion: string; prompt: string; image: string; responseSchema: string;
  trade: PendingTrade; bars: Candle[]; asOf: string; startedAt: number;
  state: 'pending' | 'reviewed' | 'failed' | 'cancelled'; completedAt?: number; opinion?: TradeOpinion;
  cost?: number | null; outcomes: Partial<Record<EvaluationHorizon, EvaluationOutcome>>;
}
export const candleDate = (bar: Candle) => new Date(bar.time * 1000).toISOString().slice(0, 10);
export const evaluationCohort = (r: EvaluationRecord) => JSON.stringify([r.model, r.promptVersion, r.rulesVersion]);
export const opportunityKey = (r: EvaluationRecord) => JSON.stringify([evaluationCohort(r), r.trade.symbol, r.trade.side, r.asOf]);
export function validCandles(bars: Candle[], minimum = 1): boolean {
  return Array.isArray(bars) && bars.length >= minimum && bars.every((b, i) => b &&
    [b.time, b.open, b.high, b.low, b.close, b.volume].every(Number.isFinite) && b.time > 0 && b.time < 1e11 && b.low > 0 && b.volume >= 0
    && b.low <= Math.min(b.open, b.close) && b.high >= Math.max(b.open, b.close) && (i === 0 || b.time > bars[i - 1].time));
}
export function evaluationRecord(value: unknown): EvaluationRecord {
  const r = value as EvaluationRecord;
  if (!r || typeof r.id !== 'string' || !/^[\w-]{1,100}$/.test(r.id) || r.rulesVersion !== 1
    || !Number.isSafeInteger(r.sequence) || r.sequence < 1
    || !/^[a-f0-9]{64}$/.test(r.fingerprint) || typeof r.model !== 'string' || !r.model || r.model.length > 200
    || typeof r.promptVersion !== 'string' || !r.promptVersion || typeof r.prompt !== 'string' || !r.prompt || r.prompt.length > 20000
    || typeof r.image !== 'string' || !r.image.startsWith('data:image/png;base64,') || typeof r.responseSchema !== 'string' || !r.responseSchema
    || !Number.isFinite(r.startedAt) || r.startedAt <= 0 || !validCandles(r.bars, 60) || r.bars.length > 120
    || candleDate(r.bars.at(-1)!) !== r.asOf || !['pending', 'reviewed', 'failed', 'cancelled'].includes(r.state)
    || !r.outcomes || typeof r.outcomes !== 'object') throw new Error('Invalid evaluation journal.');
  const trade = tradeTerms(r.trade);
  if (trade.purpose !== 'entry') throw new Error('Evaluation requires a new entry.');
  if (r.state === 'reviewed' && (!r.opinion || !Number.isFinite(r.completedAt) || r.completedAt! < r.startedAt
    || !(r.cost === null || typeof r.cost === 'number' && Number.isFinite(r.cost) && r.cost >= 0))) throw new Error('Invalid evaluation result.');
  if (r.state !== 'reviewed' && (r.opinion || Object.keys(r.outcomes).length)) throw new Error('Incomplete reviews cannot have scored outcomes.');
  for (const [key, o] of Object.entries(r.outcomes)) {
    if (!o || ![1, 5, 20].includes(Number(key)) || o.horizon !== Number(key) || !validCandles(o.bars) || !validCandles(o.benchmark)
      || o.bars.length !== o.horizon || o.benchmark.length !== o.horizon || o.entryDate !== candleDate(o.bars[0])
      || o.exitDate !== candleDate(o.bars.at(-1)!) || o.benchmark.some((b, i) => candleDate(b) !== candleDate(o.bars[i]))
      || ![o.entry, o.exit, o.netReturn, o.adverse, o.benchmarkReturn, o.measuredAt].every(Number.isFinite)
      || o.entry <= 0 || o.exit <= 0 || !['filled', 'unfilled', 'ambiguous', 'unsupported'].includes(o.paper?.state)
      || typeof o.paper.reason !== 'string' || o.paper.state === 'filled' && ![o.paper.netReturn, o.paper.entry, o.paper.exit].every(v => typeof v === 'number' && Number.isFinite(v)))
      throw new Error('Invalid evaluation outcomes.');
  }
  return {...r, trade, ...(r.opinion ? {opinion: parseOpinion(r.opinion)} : {})};
}
