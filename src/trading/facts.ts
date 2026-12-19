import { compareTimes } from '../core/time';
import { isWorkingOrder } from '../core/orders';
import type { Order } from '../core/types';
/** A repeated or older observation cannot undo a confirmed fill or terminal state. */
export function observeOrder(orders: readonly Order[], next: Order): Order[] {
  if (next.filledQty === null || !Number.isFinite(next.filledQty) || next.filledQty < 0 ||
      next.qty === null || !Number.isFinite(next.qty) || next.qty <= 0 || next.filledQty > next.qty || !Number.isFinite(Date.parse(next.submittedAt))) {
    throw new Error('Order quantities or timestamps are unavailable. Reconciliation is required.');
  }
  const previous = orders.find(order => order.id === next.id);
  if (previous) {
    if (previous.symbol !== next.symbol || previous.side !== next.side || previous.clientOrderId !== next.clientOrderId || previous.qty !== next.qty
      || previous.parentOrderId && next.parentOrderId && previous.parentOrderId !== next.parentOrderId) {
      throw new Error('Broker order identity changed.');
    }
    const timeOrder = next.updatedAt && previous.updatedAt ? compareTimes(next.updatedAt, previous.updatedAt) : 0;
    if (next.filledQty < (previous.filledQty ?? 0) || !isWorkingOrder(previous.status) && isWorkingOrder(next.status)) {
      if (timeOrder > 0) throw new Error('Newer broker facts regress confirmed order state.');
      return [...orders];
    }
    if (timeOrder < 0 && next.filledQty === previous.filledQty) return [...orders];
  }
  return [...orders.filter(order => order.id !== next.id), { ...next, ...(previous?.parentOrderId ? { parentOrderId: previous.parentOrderId } : {}) }];
}
