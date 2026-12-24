import type { OrderHistoryReads } from '../broker/capabilities';
import type { Order } from '../core/types';

const updated = (order: Order) => Math.max(...[order.updatedAt, order.filledAt, order.submittedAt].map(time => Date.parse(time ?? '') || 0));

/** Current account observations update history without duplicating parents or attached legs. */
export function mergeOrders(history: readonly Order[], current: readonly Order[], symbol?: string): Order[] {
  const byId = new Map<string, Order>();
  for (const order of [...history, ...current]) {
    if (symbol !== undefined && order.symbol !== symbol) continue;
    const previous = byId.get(order.id);
    if (!previous || updated(order) >= updated(previous))
      byId.set(order.id, previous?.parentOrderId && !order.parentOrderId ? {...order,parentOrderId:previous.parentOrderId} : order);
  }
  return [...byId.values()].sort((a,b) => (Date.parse(b.submittedAt) || 0) - (Date.parse(a.submittedAt) || 0) || a.id.localeCompare(b.id));
}

interface OrderHistoryModel {
  symbol?: string;
  orders: readonly Order[];
  loaded: boolean;
  loading: boolean;
  nextPageToken: string | null;
  error: string;
}
const empty = {orders:[] as Order[], loaded:false, loading:false, nextPageToken:null, error:''};

/** Session-only browsing state, separate from the executor's complete working-order snapshot. */
export class OrderHistory {
  model: OrderHistoryModel = {...empty};
  private listeners = new Set<() => void>();
  private controller?: AbortController;
  private disposed = false;
  constructor(private readonly reads: OrderHistoryReads) {}
  subscribe(listener: () => void) { this.listeners.add(listener); return () => this.listeners.delete(listener); }
  private publish(patch: Partial<OrderHistoryModel>) {
    if (this.disposed) return;
    this.model = {...this.model, ...patch};
    for (const listener of this.listeners) listener();
  }
  select(symbol?: string) {
    if (this.disposed) return;
    if (this.model.symbol !== symbol) {
      this.controller?.abort(); this.controller = undefined;
      this.publish({...empty, symbol});
    }
    if (!this.model.loaded && !this.model.loading) void this.refresh();
  }
  refresh() { return this.load(false); }
  more() { return this.load(true); }
  private async load(older: boolean) {
    if (this.disposed || this.controller || (older && !this.model.nextPageToken)) return;
    const {symbol, nextPageToken, orders} = this.model;
    const controller = this.controller = new AbortController();
    this.publish({loading:true, error:''});
    try {
      const page = await this.reads.getOrderHistory({symbol, before:older ? nextPageToken! : undefined, signal:controller.signal});
      if (this.disposed || controller.signal.aborted) return;
      const known = new Set(orders.map(order => order.id));
      if (older && (page.nextPageToken === nextPageToken || (page.orders.length > 0 && page.orders.every(order => known.has(order.id)))))
        throw new Error('Order history did not advance. Retry to load older orders.');
      this.publish({orders:mergeOrders(older ? orders : [], page.orders), nextPageToken:page.nextPageToken, loaded:true});
    } catch (error) {
      if (!controller.signal.aborted) this.publish({error:error instanceof Error ? error.message : 'Order history unavailable.'});
    } finally {
      if (this.controller === controller) { this.controller = undefined; this.publish({loading:false}); }
    }
  }
  dispose() { this.disposed = true; this.controller?.abort(); this.listeners.clear(); }
}
