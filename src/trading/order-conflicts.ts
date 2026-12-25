import { isWorkingOrder } from '../core/orders';
import { quantityUnits } from '../core/precision';
import type { Order, Position } from '../core/types';
import type { ManualOrder } from './manual-order';

/** Verified OTO stops, plus simple standalone stops for a full close only. */
function attachedStops(symbol: string, position: Position | undefined, orders: readonly Order[], closing: boolean,
  price?: number | null): Order[] | null {
  // Account responses may contain nested parents, flat children, or both.
  const rows = orders.flatMap(order => [order, ...(order.legs ?? [])]);
  const working = rows.filter(order => order.symbol === symbol && isWorkingOrder(order.status));
  if (!working.length) return [];
  if (!position || position.symbol !== symbol || !Number.isFinite(position.qty) || !Math.abs(position.qty)
    || !closing && (price == null || !Number.isFinite(price) || price <= 0)) return null;
  const entrySide = position.side === 'long' ? 'buy' : 'sell';

  const stops = new Map<string, Order>();
  if (closing) for (const order of rows) {
    if (order.symbol === symbol && order.side !== entrySide && ['stop','stop_limit'].includes(order.type) && !order.parentOrderId
      && !order.legs?.length && (!order.orderClass || order.orderClass === 'simple') && ['day', 'gtc'].includes(order.timeInForce ?? '')) stops.set(order.id, order);
  }
  for (const parent of rows) {
    const child = parent.legs?.[0];
    if (parent.symbol !== symbol || parent.side !== entrySide || parent.orderClass !== 'oto' || parent.status !== 'filled'
      || !['market', 'limit'].includes(parent.type) || parent.qty == null || !Number.isFinite(parent.qty) || parent.qty <= 0
      || parent.filledQty !== parent.qty || parent.extendedHours || parent.legs?.length !== 1 || !child || child.id === parent.id
      || child.parentOrderId !== parent.id || child.symbol !== parent.symbol || child.side === parent.side
      || child.qty !== parent.qty || child.type !== 'stop' || child.legs?.length || child.extendedHours
      || child.timeInForce !== parent.timeInForce) continue;
    stops.set(child.id, child);
  }
  const ids = new Set<string>();
  const workingIds = new Set(working.map(order => order.id));
  const states = closing ? ['new', 'accepted', 'held', 'partially_filled'] : ['new', 'accepted'];
  for (const order of rows) {
    if (!workingIds.has(order.id)) continue;
    const stop = stops.get(order.id);
    // Never exempt pending entries, profit exits, changing/triggered stops or unknown states.
    // Conflicting terminal/working duplicates must not be mistaken for active protection.
    if (!stop || order.symbol !== symbol || order.type !== stop.type || order.side !== stop.side || (order.parentOrderId && order.parentOrderId !== stop.parentOrderId)
      || order.qty !== stop.qty || order.stopPrice !== stop.stopPrice || order.limitPrice !== stop.limitPrice || order.timeInForce !== stop.timeInForce
      || order.type === 'stop_limit' && (order.limitPrice == null || !Number.isFinite(order.limitPrice) || order.limitPrice <= 0)
      || order.extendedHours || order.legs?.length || !states.includes(order.status) || !states.includes(stop.status)
      || order.filledQty == null || !Number.isFinite(order.filledQty) || order.filledQty < 0 || order.filledQty >= order.qty!
      || order.filledQty !== stop.filledQty || !closing && order.filledQty !== 0
      || order.stopPrice == null || !Number.isFinite(order.stopPrice) || order.stopPrice <= 0
      || !closing && (position.side === 'long' ? price! <= order.stopPrice : price! >= order.stopPrice)) return null;
    ids.add(order.id);
  }
  // Duplicate flat/nested observations count once; distinct stops must fit the confirmed holding.
  try {
    const selected = [...ids].map(id => stops.get(id)!);
    const reserved = selected.reduce((total, stop) => total + quantityUnits(stop.qty!) - quantityUnits(stop.filledQty!), 0n);
    return reserved > quantityUnits(Math.abs(position.qty)) ? null : selected;
  } catch { return null; }
}

export function stopsForFullClose(symbol: string, position: Position | undefined, orders: readonly Order[]): Order[] | null {
  return attachedStops(symbol, position, orders, true);
}

/** A filled entry's attached stop can coexist with another entry in the same direction. */
export function hasOrderConflict(draft: Pick<ManualOrder, 'symbol' | 'side' | 'intent' | 'type'>,
  position: Position | undefined, orders: readonly Order[], price: number | null | undefined): boolean {
  const intent = draft.intent ?? (draft.side === 'buy' ? 'open_long' : 'close');
  const adding = position?.symbol === draft.symbol && (position.side === 'long'
    ? intent === 'open_long' && draft.side === 'buy' : intent === 'open_short' && draft.side === 'sell');
  if (!adding || !['market', 'limit'].includes(draft.type)) {
    return orders.some(order => [order, ...(order.legs ?? [])].some(o => o.symbol === draft.symbol && isWorkingOrder(o.status)));
  }
  return attachedStops(draft.symbol, position, orders, false, price) === null;
}
