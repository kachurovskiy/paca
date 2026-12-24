import type { CashActivity } from '../core/cash-activity';
import { interestPaymentDate } from '../core/cash-interest';
import { isTimestamp } from '../core/time';
import type { TradeActivity } from '../core/types';
import { taxDate } from './ledger';

export interface FeeAllocation { fillId: string; symbol: string; side: 'buy' | 'sell'; amountUsd: number }
export interface FeeEvidence extends CashActivity {
  tradeDate: string; category: 'Trading fee' | 'Transfer fee' | 'Other fee'; method: string; allocations: FeeAllocation[];
}
/** Daily charges are apportioned across all matching fills, including open/excluded positions. */
export function allocateTradeFees(activities: readonly CashActivity[], fills: readonly TradeActivity[]) {
  const byFill: Record<string, number> = Object.create(null), rows: FeeEvidence[] = [];
  const unique = [...new Map(fills.map(fill => [fill.id, fill])).values()].filter(fill => isTimestamp(fill.transactionTime)
    && Number.isFinite(fill.qty) && fill.qty > 0 && Number.isFinite(fill.price) && fill.price > 0);
  const byDate = new Map<string, TradeActivity[]>();
  for (const fill of unique) {
    const date = taxDate(fill.transactionTime, 'us'), day = byDate.get(date) ?? [];
    day.push(fill); byDate.set(date, day);
  }
  for (const activity of activities.filter(item => item.type === 'FEE' || item.type === 'DIVFEE')) {
    const description = activity.description, subtype = activity.subtype.toUpperCase()
      || description.match(/^\s*(REG|TAF|CAT|COM|NRC)\b/i)?.[1]?.toUpperCase() || (/\bcommission\b/i.test(description) ? 'COM' : '');
    const transfer = /funding wallet|\b(wire|ach|transfer|withdrawal|deposit|conversion)\b/i.test(description)
      || ['ACATSOUT', 'DTCCOUT', 'BSWP'].includes(subtype);
    const trading = activity.type === 'FEE' && !transfer && ['REG', 'TAF', 'CAT', 'COM', 'NRC'].includes(subtype);
    const describedDate = description.match(/\bon (\d{4}-\d{2}-\d{2})\b/i)?.[1];
    const tradeDate = interestPaymentDate(describedDate) ?? interestPaymentDate(activity.date)!;
    const row: FeeEvidence = { ...activity, tradeDate, category: transfer ? 'Transfer fee' : trading ? 'Trading fee' : 'Other fee',
      method: 'Cash expense; no automatic tax deduction.', allocations: [] };
    rows.push(row);
    if (activity.status !== 'executed') { row.method = 'Unposted fee; review.'; continue; }
    if (!trading || activity.amountUsd === 0) continue;
    const side = subtype === 'REG' || subtype === 'TAF' || /\b(sell|sale)\b/i.test(description) ? 'sell'
      : /\b(buy|purchase)\b/i.test(description) ? 'buy' : undefined;
    const candidates = (byDate.get(tradeDate) ?? []).filter(fill => (!side || fill.side === side) && (!activity.orderId || fill.orderId === activity.orderId)
      && (!activity.symbol || fill.symbol === activity.symbol)
      && !fill.symbol.includes('/') && (!/\bshares\b/i.test(description) || !/\d{6}[CP]\d{8}$/.test(fill.symbol)));
    if (!candidates.length) { row.method = 'No matching fills; fee retained for review, not deducted.'; continue; }
    const weights = candidates.map(fill => subtype === 'TAF' ? fill.qty : subtype === 'CAT'
      ? fill.qty * (/\d{6}[CP]\d{8}$/.test(fill.symbol) ? 100 : 1)
      : fill.qty * fill.price * (/\d{6}[CP]\d{8}$/.test(fill.symbol) ? 100 : 1));
    const total = weights.reduce((sum, weight) => sum + weight, 0);
    if (!Number.isFinite(total) || total <= 0) { row.method = 'Invalid allocation weights; review.'; continue; }
    let remaining = -activity.amountUsd;
    row.allocations = candidates.map((fill, index) => {
      const amountUsd = index === candidates.length - 1 ? remaining : -activity.amountUsd * weights[index] / total;
      remaining -= amountUsd; byFill[fill.id] = (byFill[fill.id] ?? 0) + amountUsd;
      return { fillId: fill.id, symbol: fill.symbol, side: fill.side, amountUsd };
    });
    row.method = `${subtype}: estimated allocation by ${subtype === 'TAF' ? 'share quantity' : subtype === 'CAT' ? 'executed equivalent shares (buys and sells)' : 'trade notional'} on broker trade date ${tradeDate}. Buy costs enter basis; sell costs reduce proceeds. Open/unmatched quantities retain their portion.`;
  }
  return { byFill, rows };
}
