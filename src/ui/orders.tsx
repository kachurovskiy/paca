import { useEffect, useMemo } from 'preact/hooks';
import type { Order } from '../core/types';
import { chartOnly } from '../core/chart-symbol';
import { isWorkingOrder } from '../core/orders';
import { mergeOrders, type OrderHistory } from '../portfolio/orders';
import { EmptyRow, Timestamp } from './controls';
import { useFeature } from './hooks';
import './orders.css';

export type OrderScope = 'all' | 'chart';
export type OrderFilter = 'working' | 'all' | 'past';
const price = (value: number | undefined) => value === undefined ? '—' : '$'+value.toLocaleString('en-US', {minimumFractionDigits:2, maximumFractionDigits:8});
const quantity = (value: number | null) => value === null ? '—' : value.toLocaleString('en-US', {maximumFractionDigits:12});

export function OrdersPanel({history,current,symbol,scope,filter,changeScope,changeFilter,locked,cancel,reconcile,choose}: {
  history: OrderHistory; current: readonly Order[]; symbol: string; scope: OrderScope; filter: OrderFilter;
  changeScope: (scope: OrderScope) => void; changeFilter: (filter: OrderFilter) => void;
  locked: boolean; cancel: (id: string) => void; reconcile: () => void; choose: (symbol: string) => void;
}) {
  const model = useFeature(history), ticker = scope === 'chart' ? symbol : undefined;
  const unsupported = scope === 'chart' && chartOnly(symbol), past = filter !== 'working';
  const matching = model.symbol === ticker;
  useEffect(() => { if (past && !unsupported) history.select(ticker); }, [history, ticker, past, unsupported]);
  const orders = useMemo(() => unsupported ? [] : mergeOrders(past && matching ? model.orders : [], current, ticker)
    .filter(order => filter === 'all' || isWorkingOrder(order.status) === (filter === 'working')),
  [model.orders, current, ticker, matching, unsupported, past, filter]);
  const working = new Set(current.filter(order => isWorkingOrder(order.status)).map(order => order.id));
  const loading = past && (!matching || model.loading || (!model.loaded && !model.error)), error = past && matching ? model.error : '';
  const older = past && matching && !!model.nextPageToken;
  const empty = unsupported ? 'Choose a stock chart to view its orders.' : loading ? 'Loading orders…'
    : error ? 'Order history unavailable. Retry with Refresh.' : filter === 'working' ? 'No working orders'
    : older ? 'No matching orders in the loaded history. Load older orders to continue.' : 'No orders found';
  return <section class="orders-panel" aria-label="Stock orders">
    <div class="order-controls">
      <label>Show<select aria-label="Order scope" value={scope} onChange={event => changeScope(event.currentTarget.value as OrderScope)}>
        <option value="all">All symbols</option><option value="chart">Chart · {symbol}</option>
      </select></label>
      <select aria-label="Order status" value={filter} onChange={event => changeFilter(event.currentTarget.value as OrderFilter)}>
        <option value="working">Working</option><option value="all">All orders</option><option value="past">Past orders</option>
      </select>
      <span class="order-count" role="status">{loading && !unsupported ? 'Loading…' : `${orders.length} shown`}</span>
      <button disabled={unsupported || loading} onClick={() => past ? void history.refresh() : reconcile()}>Refresh</button>
      {older && <button disabled={loading} onClick={() => void history.more()}>Load older</button>}
    </div>
    {error && <p class="order-error" role="alert">{error}</p>}
    <table><thead><tr><th>Submitted</th><th>Symbol</th><th>Side / type</th><th class="numeric">Filled / shares</th>
      <th class="numeric">Limit / stop</th><th class="numeric">Avg. fill</th><th>Status</th><th/></tr></thead>
      <tbody>{orders.map(order => <tr key={order.id} data-order-id={order.id}>
        <td><Timestamp value={order.submittedAt}/></td>
        <td><button class="text-button" onClick={() => choose(order.symbol)}>{order.symbol}</button></td>
        <td title={`Order ${order.id}${order.parentOrderId ? ` · Parent ${order.parentOrderId}` : ''}`}>
          {order.side.toUpperCase()} · {order.type.replaceAll('_',' ')}
          <small class="cell-detail">{order.timeInForce?.toUpperCase()}{order.parentOrderId ? ' · Attached order' : ''}</small>
        </td>
        <td class="numeric">{quantity(order.filledQty)} / {quantity(order.qty)}</td>
        <td class="numeric">{order.limitPrice !== undefined && <span>{price(order.limitPrice)} limit</span>}
          {order.stopPrice !== undefined && <span class={order.limitPrice !== undefined ? 'cell-detail' : ''}>{price(order.stopPrice)} stop</span>}
          {order.limitPrice === undefined && order.stopPrice === undefined && '—'}</td>
        <td class="numeric" title={order.filledAt ? `Filled ${new Date(order.filledAt).toLocaleString()}` : undefined}>{price(order.filledAvgPrice)}</td>
        <td class={order.status === 'filled' ? 'positive' : order.status === 'rejected' ? 'negative' : ''}>{order.status.replaceAll('_',' ')}</td>
        <td>{isWorkingOrder(order.status) && working.has(order.id) && <button disabled={locked} onClick={() => cancel(order.id)}>Cancel</button>}</td>
      </tr>)}{!orders.length && <EmptyRow columns={8}>{empty}</EmptyRow>}</tbody></table>
  </section>;
}
