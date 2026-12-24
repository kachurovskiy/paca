import { interestPaymentDate } from '../core/cash-interest';
import type { NameChangeActivity } from '../core/name-change';

export interface NameChangeEvidence {
  date: string; from: string; to: string; qty: number; activities: NameChangeActivity[];
  status: 'Pending' | 'Applied' | 'No ticker change' | 'Needs review'; reason: string;
}
/** Require both broker legs, a stated ticker mapping, and unchanged share quantity. */
export function nameChangeEvidence(activities: readonly NameChangeActivity[]): NameChangeEvidence[] {
  const groups = new Map<string, NameChangeEvidence>();
  for (const activity of activities) {
    const match = activity.description.trim().match(/^(?:Name|Symbol) Change from ([A-Z][A-Z0-9.-]*) to ([A-Z][A-Z0-9.-]*)$/i);
    const date = interestPaymentDate(activity.date)!, from = match?.[1].toUpperCase() ?? '', to = match?.[2].toUpperCase() ?? '';
    const key = JSON.stringify([date, from, to, match ? '' : activity.description]);
    let group = groups.get(key);
    if (!group) { group = { date, from, to, qty: 0, activities: [], status: 'Pending', reason: '' }; groups.set(key, group); }
    group.activities.push(activity);
  }
  const rows = [...groups.values()].sort((a, b) => a.date.localeCompare(b.date) || a.from.localeCompare(b.from) || a.to.localeCompare(b.to));
  for (const row of rows) {
    const legs = row.activities, old = legs.find(item => item.symbol === row.from), next = legs.find(item => item.symbol === row.to);
    if (!row.from || !row.to) row.reason = 'The description does not identify an unambiguous old and new ticker.';
    else if (legs.length !== 2 || new Set(legs.map(item => item.id)).size !== 2 || legs.some(item => item.status !== 'executed' || item.amountUsd !== 0)
      || legs.some(item => item.symbol !== row.from && item.symbol !== row.to)
      || legs[0].qty === 0 || legs[0].qty !== -legs[1].qty || !old || !next
      || row.from !== row.to && old === next) row.reason = 'Expected two executed, equal and opposite share entries with no cash movement.';
    else if (row.from === row.to) row.status = 'No ticker change';
    else row.qty = next.qty;
    if (row.reason) row.status = 'Needs review';
  }
  // Date-only entries cannot order multiple changes involving the same ticker.
  const uses = new Map<string, number>();
  for (const row of rows) for (const symbol of new Set([row.from, row.to].filter(Boolean))) {
    const key = JSON.stringify([row.date, symbol]); uses.set(key, (uses.get(key) ?? 0) + 1);
  }
  for (const row of rows) if (row.status === 'Pending' && [row.from, row.to].some(symbol => uses.get(JSON.stringify([row.date, symbol]))! > 1)) {
    row.status = 'Needs review'; row.reason = 'Multiple name changes involve the same ticker on the same date.';
  }
  return rows;
}
