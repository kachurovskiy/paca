import type { AiStorage } from './store';
import type { OpinionStorage } from './opinion-store';
import type { PositionResearchStorage } from './position-store';
import type { SavedAiActivity } from './activity';
import { unknownUsage, type AiActivityEntry, type AiAction } from './activity-types';

/** Recover known costs from retained findings; this is explicitly not a complete billing history. */
export async function savedAiActivity(alerts: AiStorage, trades: OpinionStorage, positions: PositionResearchStorage): Promise<SavedAiActivity> {
  const [a, t, p] = await Promise.allSettled([alerts.load(), trades.load(), positions.load()]);
  const entries: AiActivityEntry[] = [];
  const add = (action: AiAction, f: {model: string; fingerprint: string; createdAt: number; cost: number | null}, symbol: string, summary: string, detail: string) => {
    const symbolId = [...symbol].map(c => c.charCodeAt(0).toString(16)).join('');
    entries.push({...unknownUsage(), id: `saved-${action}-${symbolId}-${f.fingerprint}`, action, symbol, model: f.model, fingerprint: f.fingerprint, detail, summary,
      startedAt: f.createdAt, finishedAt: f.createdAt, status: 'succeeded', source: 'saved', cost: f.cost});
  };
  if (a.status === 'fulfilled') for (const f of a.value?.findings ?? []) add('alerts', f, f.symbol, f.idea.summary, 'Daily chart alert levels');
  if (t.status === 'fulfilled') for (const f of t.value) add('trade', f, f.trade.symbol, f.opinion.summary, `${f.trade.side} ${f.trade.purpose} · ${f.trade.type}`);
  if (p.status === 'fulfilled') for (const f of p.value) add('position', f, f.position.symbol, f.opinion.summary, `${f.position.side} holding`);
  return {entries, incomplete: [a, t, p].some(result => result.status === 'rejected')};
}
