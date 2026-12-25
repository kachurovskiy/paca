import type { Candle } from '../core/types';
import type { PendingTrade, TradeOpinion } from './opinion-types';
import type { HeldPosition, PositionOpinion } from './position-types';
import { parseAlertSuggestions, type AlertSuggestion } from './alert-suggestions';

export const AI_SCAN_VERSION = 2;
export const AI_SCAN_BARS = 120;
export interface AiSettings { apiKey: string; model: string; count: number; scanEnabled: boolean; opinionsEnabled: boolean }
export interface AiModel { id: string; name: string; inputPrice: number | null; outputPrice: number | null }
export interface TradeIdea {
  direction: 'long' | 'short' | 'none'; pattern: string; summary: string; trigger: string; invalidation: string;
  entry: number | null; stop: number | null; target: number | null;
  /** Absent in older saved scans. New scans include suggestions or an empty list. */
  alerts?: AlertSuggestion[];
}
export interface AiFinding {
  symbol: string; model: string; fingerprint: string; asOf: string; createdAt: number;
  idea: TradeIdea; cost: number | null;
}
export interface AiScanRow { symbol: string; rank: number; state: 'pending' | 'loading' | 'done' | 'error'; finding?: AiFinding; reused?: boolean; error?: string }
export interface AiScanState {
  loading: boolean;
  phase: 'idle' | 'running' | 'done' | 'stopped' | 'error'; rows: AiScanRow[]; volumeDate: string; error: string;
}
export interface AiProvider {
  models(signal: AbortSignal): Promise<AiModel[]>;
  review(apiKey: string, model: string, trade: PendingTrade, bars: readonly Candle[], image: string, signal: AbortSignal): Promise<{opinion: TradeOpinion; cost: number | null}>;
  analyze(apiKey: string, model: string, symbol: string, bars: readonly Candle[], image: string, signal: AbortSignal): Promise<{idea: TradeIdea; cost: number | null}>;
  reviewPosition(apiKey: string, model: string, position: HeldPosition, bars: readonly Candle[], image: string, signal: AbortSignal): Promise<{opinion: PositionOpinion; cost: number | null}>;
}
export const rewardRisk = (idea: TradeIdea): number | null => idea.direction === 'none' || idea.entry === null || idea.stop === null || idea.target === null
  ? null : Math.abs((idea.target - idea.entry) / (idea.entry - idea.stop));

/** Treat model output as untrusted, even when the provider promises a JSON schema. */
export function parseIdea(value: unknown): TradeIdea {
  const idea = value as TradeIdea;
  const invalid = () => { throw new Error('The model returned an invalid trade setup. Try a different model.'); };
  if (!idea || !['long', 'short', 'none'].includes(idea.direction)) return invalid();
  for (const key of ['pattern', 'summary', 'trigger', 'invalidation'] as const)
    if (typeof idea[key] !== 'string' || !idea[key].trim() || idea[key].length > 1600) return invalid();
  const {entry, stop, target} = idea;
  if (idea.direction === 'none') { if (entry !== null || stop !== null || target !== null) return invalid(); }
  else {
    if (![entry, stop, target].every(price => typeof price === 'number' && Number.isFinite(price) && price > 0 && price < 1e7)) return invalid();
    if (idea.direction === 'long' ? !(stop! < entry! && entry! < target!) : !(target! < entry! && entry! < stop!)) return invalid();
  }
  return {direction: idea.direction, pattern: idea.pattern, summary: idea.summary, trigger: idea.trigger, invalidation: idea.invalidation, entry, stop, target,
    ...(idea.alerts === undefined ? {} : {alerts: parseAlertSuggestions(idea.alerts)})};
}
