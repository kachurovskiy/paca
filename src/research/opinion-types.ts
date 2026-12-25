import type { Order, Position } from '../core/types';
import { isWorkingOrder } from '../core/orders';
import { chartOnly } from '../core/chart-symbol';
import { validSymbol } from '../core/stock';

/** Explicit outbound allowlist: never serialize an account, broker order or ticket object. */
export interface PendingTrade {
  symbol: string; side: 'buy' | 'sell'; purpose: 'entry' | 'exit' | 'protection' | 'mixed';
  type: string; quantity: number; limitPrice: number | null; stopPrice: number | null;
  attachedStop: number | null; takeProfit: number | null; timeInForce: string; extendedHours: boolean;
}
export interface TradeOpinion {
  verdict: 'supports' | 'caution' | 'opposes' | 'insufficient_data';
  summary: string; entry: string; protection: string; timing: string; invalidation: string;
  strengths: string[]; concerns: string[];
}
export interface OpinionFinding {
  trade: PendingTrade; opinion: TradeOpinion; fingerprint: string; model: string;
  asOf: string; createdAt: number; cost: number | null;
}
export function tradeTerms(value: PendingTrade): PendingTrade {
  const {symbol, side, purpose, type, quantity, limitPrice, stopPrice, attachedStop, takeProfit, timeInForce, extendedHours} = value;
  if (!validSymbol(symbol) || chartOnly(symbol) || !['buy', 'sell'].includes(side) || !['entry', 'exit', 'protection', 'mixed'].includes(purpose)
    || !['market', 'limit', 'stop', 'stop_limit'].includes(type) || !Number.isFinite(quantity) || quantity <= 0
    || !['day', 'gtc', 'opg', 'cls', 'ioc', 'fok'].includes(timeInForce) || typeof extendedHours !== 'boolean'
    || ![limitPrice, stopPrice, attachedStop, takeProfit].every(p => p === null || typeof p === 'number' && Number.isFinite(p) && p > 0)
    || type.includes('limit') && limitPrice === null || type.startsWith('stop') && stopPrice === null)
    throw new Error('Review requires valid stock order terms, including any limit or stop price.');
  return {symbol, side, purpose, type, quantity, limitPrice, stopPrice, attachedStop, takeProfit, timeInForce, extendedHours};
}
export function parseOpinion(value: unknown): TradeOpinion {
  const v = value as TradeOpinion;
  const invalid = () => {throw new Error('The model returned an invalid trade opinion. Try a different model.');};
  if (!v || !['supports', 'caution', 'opposes', 'insufficient_data'].includes(v.verdict)) return invalid();
  for (const key of ['summary', 'entry', 'protection', 'timing', 'invalidation'] as const)
    if (typeof v[key] !== 'string' || !v[key].trim() || v[key].length > 1600) return invalid();
  for (const key of ['strengths', 'concerns'] as const)
    if (!Array.isArray(v[key]) || v[key].length > 6 || !v[key].every(s => typeof s === 'string' && !!s.trim() && s.length <= 800)) return invalid();
  return {verdict: v.verdict, summary: v.summary, entry: v.entry, protection: v.protection, timing: v.timing,
    invalidation: v.invalidation, strengths: [...v.strengths], concerns: [...v.concerns]};
}
/** Prefer current flat records over nested legs. Held legs are assessed with their parent. */
export function pendingTrades(orders: readonly Order[], positions: readonly Position[]): Map<string, PendingTrade> {
  const all = new Map<string, Order>();
  const visit = (order: Order) => {if (!all.has(order.id)) all.set(order.id, order); order.legs?.forEach(visit);};
  orders.forEach(o => all.set(o.id, o)); orders.forEach(visit);
  const result = new Map<string, PendingTrade>();
  for (const order of all.values()) {
    if (!isWorkingOrder(order.status) || ['pending_cancel', 'pending_replace', 'held'].includes(order.status) || order.qty === null || order.filledQty === null) continue;
    const position = positions.find(p => p.symbol === order.symbol);
    const exits = !!position && (position.side === 'long' ? order.side === 'sell' : order.side === 'buy');
    const quantity = order.qty - order.filledQty;
    const purpose = exits ? quantity > Math.abs(position.qty) ? 'mixed' : order.type.startsWith('stop') ? 'protection' : 'exit' : 'entry';
    const legs = [...all.values()].filter(o => o.parentOrderId === order.id || order.legs?.some(l => l.id === o.id)).filter(o => isWorkingOrder(o.status));
    try {result.set(order.id, tradeTerms({symbol: order.symbol, side: order.side, purpose, type: order.type, quantity,
      limitPrice: order.limitPrice ?? null, stopPrice: order.stopPrice ?? null, timeInForce: order.timeInForce ?? 'day', extendedHours: order.extendedHours ?? false,
      attachedStop: legs.find(o => o.side !== order.side && o.type.startsWith('stop'))?.stopPrice ?? null,
      takeProfit: legs.find(o => o.side !== order.side && o.type === 'limit')?.limitPrice ?? null}));} catch { /* Unsupported or incomplete order terms. */ }
  }
  return result;
}
