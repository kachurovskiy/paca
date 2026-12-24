import { describe, expect, it, vi } from 'vitest';
import type { OrderHistoryPage, OrderHistoryReads } from '../broker/capabilities';
import type { Order } from '../core/types';
import { mergeOrders, OrderHistory } from './orders';

const order = (id: string, patch: Partial<Order> = {}): Order => ({id, symbol:'SPY', side:'buy', type:'limit', qty:10,
  filledQty:0, status:'new', submittedAt:'2026-09-17T14:00:00Z', ...patch});
const page = (orders: Order[], nextPageToken: string | null = null): OrderHistoryPage => ({orders, nextPageToken});
const deferred = () => { let resolve!: (value: OrderHistoryPage) => void; const promise = new Promise<OrderHistoryPage>(done => {resolve=done;}); return {promise,resolve}; };

describe('stock order history', () => {
  it('merges current statuses, preserves fresher history and old GTC orders, and filters symbols', () => {
    const historical = [order('filled',{status:'filled',filledQty:10,updatedAt:'2026-09-17T14:05:00Z'}),order('canceled'),order('other',{symbol:'QQQ'})];
    const current = [order('filled'),order('canceled',{status:'canceled',updatedAt:'2026-09-17T14:06:00Z'}),order('gtc',{submittedAt:'2025-01-01T14:00:00Z'})];
    expect(mergeOrders(historical,current,'SPY').map(o=>[o.id,o.status])).toEqual([['canceled','canceled'],['filled','filled'],['gtc','new']]);
    const attached=order('stop',{parentOrderId:'parent',type:'stop'});
    expect(mergeOrders([attached],[order('stop',{type:'stop',status:'filled',updatedAt:'2026-09-17T14:05:00Z'})])[0])
      .toMatchObject({parentOrderId:'parent',status:'filled'});
  });
  it('loads once per selection, deduplicates attached orders across pages and refreshes the first page', async () => {
    const getOrderHistory = vi.fn<OrderHistoryReads['getOrderHistory']>()
      .mockResolvedValueOnce(page([order('new'),order('leg')],'new'))
      .mockResolvedValueOnce(page([order('old'),order('leg')]))
      .mockResolvedValueOnce(page([order('new',{status:'filled'})]));
    const history = new OrderHistory({getOrderHistory});
    history.select('SPY'); await vi.waitFor(()=>expect(history.model.loaded).toBe(true));
    history.select('SPY'); expect(getOrderHistory).toHaveBeenCalledTimes(1);
    await history.more(); expect(history.model.orders).toHaveLength(3);
    expect(getOrderHistory.mock.calls[1][0]).toMatchObject({symbol:'SPY',before:'new'});
    await history.more(); expect(getOrderHistory).toHaveBeenCalledTimes(2);
    await history.refresh(); expect(history.model.orders).toEqual([order('new',{status:'filled'})]);
  });
  it('aborts prior symbols and ignores late responses, including after disposal', async () => {
    const first=deferred(),second=deferred();
    const getOrderHistory=vi.fn<OrderHistoryReads['getOrderHistory']>().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const history=new OrderHistory({getOrderHistory});
    history.select('SPY'); history.select('QQQ');
    expect(getOrderHistory.mock.calls[0][0]?.signal?.aborted).toBe(true);
    first.resolve(page([order('wrong')])); await first.promise;
    expect(history.model).toMatchObject({symbol:'QQQ',orders:[],loading:true});
    history.dispose(); second.resolve(page([order('late',{symbol:'QQQ'})])); await second.promise;
    expect(history.model.orders).toEqual([]);
    history.select('SPY'); await history.refresh(); expect(getOrderHistory).toHaveBeenCalledTimes(2);
  });
  it('keeps loaded rows and the cursor on errors, and supports retry without duplicate requests', async () => {
    const getOrderHistory=vi.fn<OrderHistoryReads['getOrderHistory']>().mockResolvedValueOnce(page([order('a')],'a'))
      .mockRejectedValueOnce(new Error('Offline')).mockResolvedValueOnce(page([order('b')]));
    const history=new OrderHistory({getOrderHistory});
    history.select('SPY'); await vi.waitFor(()=>expect(history.model.loaded).toBe(true));
    await Promise.all([history.more(),history.more()]);
    expect(history.model).toMatchObject({orders:[order('a')],nextPageToken:'a',error:'Offline',loading:false});
    await history.more(); expect(history.model.orders).toHaveLength(2); expect(history.model.error).toBe('');
  });
  it('rejects repeated pages instead of silently exhausting history', async () => {
    const getOrderHistory=vi.fn<OrderHistoryReads['getOrderHistory']>().mockResolvedValue(page([order('a')],'a'));
    const history=new OrderHistory({getOrderHistory}); history.select('SPY');
    await vi.waitFor(()=>expect(history.model.loaded).toBe(true)); await history.more();
    expect(history.model.error).toContain('did not advance'); expect(history.model.nextPageToken).toBe('a');
  });
});
