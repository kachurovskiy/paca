import { expect, it, vi } from 'vitest';
import type { AccountReads, TradeActivityQuery } from '../broker/capabilities';
import type { TradeActivitiesPage, TradeActivity } from '../core/types';
import { HistoryStore } from './history-store';
import { Portfolio } from './service';

function page(start: number, size = 100): TradeActivitiesPage {
  const activities = Array.from({ length: size }, (_, i): TradeActivity => ({
    id: String(start + i), orderId: 'order-' + (start + i), symbol: 'SPY', side: i % 2 ? 'sell' : 'buy',
    qty: 1, price: 100, type: 'fill', transactionTime: new Date(1700000000000 + start + i).toISOString(),
  }));
  return { activities, nextPageToken: size === 100 ? activities[99].id : null };
}

function portfolio(getTradeActivities: AccountReads['getTradeActivities'], put: (store: string, value: unknown) => Promise<void> = async () => {}, saved: unknown[] = []) {
  const store = new HistoryStore({ getAllFromIndex: async () => saved, countScopeKeys: async () => saved.length, put },
    { broker: 'alpaca', accountId: 'sample', environment: 'paper' });
  return new Portfolio({ getTradeActivities }, { getSnapshots: vi.fn(), getBars: vi.fn(), getTradingDates: vi.fn(), getPortfolioHistory: vi.fn() },
    { model: { observation: null, reconciliationError: null }, subscribe: () => () => {}, reconcile: vi.fn() }, store);
}

it('opens saved fills locally and shares the same read with an overlapping refresh', async () => {
  const put = vi.fn(async (_table: string, _record: unknown) => {});
  await portfolio(async () => page(0, 4), put).history();
  const saved = [put.mock.calls[0][1]];
  const read = vi.fn(async () => page(4, 2));
  const restored = portfolio(read, undefined, saved);
  await restored.restoreHistory();
  const review = restored.entryReview();
  expect(review?.all.count).toBe(2);
  expect(restored.model.activitiesCheckedAt).toBeDefined();
  restored.projection('UTC');
  expect(restored.entryReview()).toBe(review);
  expect(read).not.toHaveBeenCalled();

  const service = portfolio(read, undefined, saved);
  await Promise.all([service.restoreHistory(), service.history()]);
  expect(read).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ pageToken: '3' }));
  expect(service.model.activities).toHaveLength(6);
  expect(service.entryReview()?.all.count).toBe(3);
});

it('does not use a partial import as ticket history', async () => {
  const put = vi.fn(async (_table: string, _record: unknown) => {});
  const read = vi.fn().mockResolvedValueOnce(page(0)).mockRejectedValueOnce(new Error('offline'));
  await portfolio(read, put).history();
  const restored = portfolio(read, undefined, [put.mock.calls[0][1]]);
  await restored.restoreHistory();
  expect(restored.model.activities).toHaveLength(100);
  expect(restored.entryReview()).toBeUndefined();
  expect(read).toHaveBeenCalledTimes(2);
});

it('imports past 100 pages without overlapping requests or rebuilding the preview after every page', async () => {
  const read = vi.fn(async ({ pageToken }: TradeActivityQuery = {}) => {
    const start = pageToken ? Number(pageToken) + 1 : 0;
    return page(start, start < 10000 ? 100 : 2);
  });
  const service = portfolio(read);
  const snapshots = new Set<readonly TradeActivity[]>();
  service.subscribe(() => snapshots.add(service.model.activities));
  await Promise.all([service.history(), service.history()]);
  expect(read).toHaveBeenCalledTimes(101);
  expect(read).toHaveBeenLastCalledWith(expect.objectContaining({ pageToken: '9999', direction: 'asc' }));
  expect(service.model.historyProgress).toMatchObject({ phase: 'complete', saved: 10002, added: 10002, pages: 101 });
  expect(service.model.activities).toHaveLength(10002);
  expect(snapshots.size).toBeLessThan(12);
});

it('advances the cursor only after a successful save, including when paused during the write', async () => {
  const read = vi.fn(async ({ pageToken }: TradeActivityQuery = {}) => page(pageToken ? 100 : 0));
  const put = vi.fn(async () => {});
  const service = portfolio(read, put);
  put.mockImplementationOnce(async () => {
    expect(service.model.historyProgress?.saved).toBe(0);
    service.pauseHistory();
  });
  await service.history();
  expect(service.model.historyProgress).toMatchObject({ phase: 'paused', saved: 100 });
  expect(read).toHaveBeenCalledTimes(1);

  put.mockRejectedValueOnce(new Error('Storage full'));
  await service.history();
  expect(service.model.historyProgress).toMatchObject({ phase: 'failed', saved: 100, added: 0, error: 'Storage full' });
  expect(service.model.activities).toHaveLength(100);
  read.mockResolvedValueOnce(page(100, 2));
  await service.history();
  expect(read.mock.calls.map(([query]) => query?.pageToken)).toEqual([undefined, '99', '99']);
  expect(service.model.historyProgress).toMatchObject({ phase: 'complete', saved: 102, added: 2 });
});

it('ignores a late page after the account disconnects', async () => {
  const put = vi.fn(async () => {});
  let signal: AbortSignal | undefined;
  const service = portfolio(async (query) => {
    signal = query?.signal;
    service.dispose();
    return page(0);
  }, put);
  await service.history();
  expect(signal?.aborted).toBe(true);
  expect(put).not.toHaveBeenCalled();
  expect(service.model.activities).toEqual([]);
});
