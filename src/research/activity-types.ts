import { validSymbol } from '../core/stock';
import type { AiUsage } from './types';

export type AiAction = 'alerts' | 'trade' | 'position';
export const AI_ACTIONS: Record<AiAction, string> = {alerts: 'Alert suggestions', trade: 'Trade review', position: 'Position analysis'};
export type AiActivityStatus = 'running' | 'succeeded' | 'failed' | 'cancelled' | 'interrupted';
export interface AiActivityContext {action: AiAction; symbol: string; model: string; detail: string; fingerprint?: string}
export interface AiActivityEntry extends AiActivityContext, AiUsage {
  id: string; startedAt: number; finishedAt: number | null; status: AiActivityStatus; source: 'request' | 'saved'; summary: string;
}
export const unknownUsage = (): AiUsage => ({cost: null, inputTokens: null, outputTokens: null, generationId: null});
export function aiUsage(value: unknown): AiUsage {
  const v = value as Partial<AiUsage> | undefined;
  const count = (n: unknown) => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 ? n : null;
  return {cost: typeof v?.cost === 'number' && Number.isFinite(v.cost) && v.cost >= 0 ? v.cost : null,
    inputTokens: count(v?.inputTokens), outputTokens: count(v?.outputTokens),
    generationId: typeof v?.generationId === 'string' && /^[\w-]{1,200}$/.test(v.generationId) ? v.generationId : null};
}
/** Explicit allowlist: no credentials, provider diagnostics, prompts, account or broker identifiers. */
export function activityEntry(value: unknown): AiActivityEntry {
  const v = value as AiActivityEntry;
  if (!v || typeof v.id !== 'string' || !/^[\w-]{1,200}$/.test(v.id) || !['alerts', 'trade', 'position'].includes(v.action)
    || !validSymbol(v.symbol) || typeof v.model !== 'string' || !v.model || v.model.length > 200
    || typeof v.detail !== 'string' || v.detail.length > 200 || typeof v.summary !== 'string' || v.summary.length > 1600
    || !Number.isFinite(v.startedAt) || !Number.isFinite(new Date(v.startedAt).getTime()) || v.startedAt <= 0
    || !(v.finishedAt === null || Number.isFinite(v.finishedAt) && Number.isFinite(new Date(v.finishedAt).getTime()) && v.finishedAt >= v.startedAt)
    || !['running', 'succeeded', 'failed', 'cancelled', 'interrupted'].includes(v.status) || !['request', 'saved'].includes(v.source)
    || v.fingerprint !== undefined && !/^[a-f0-9]{64}$/.test(v.fingerprint)) throw new Error('Invalid AI activity log.');
  const {id, action, symbol, model, detail, startedAt, finishedAt, status, source, summary, fingerprint} = v;
  return {id, action, symbol, model, detail, startedAt, finishedAt, status, source, summary, ...aiUsage(v), ...(fingerprint ? {fingerprint} : {})};
}
