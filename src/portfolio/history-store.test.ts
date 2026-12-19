import 'fake-indexeddb/auto';
import { openDB } from 'idb';
import { describe, expect, it, vi } from 'vitest';
import { openDatabase } from '../core/database';
import { testCipher } from '../core/vault-test-fixtures';
import type { TradeActivity } from '../core/types';
import { HistoryStore } from './history-store';

const account = { broker: 'alpaca', accountId: 'private-account', environment: 'paper' } as const;
const fill = (i: number): TradeActivity => ({
  id: 'private-fill-' + i, orderId: 'order-' + i, symbol: 'SYNTHETIC', type: 'fill',
  side: 'buy', qty: 1, price: 100, transactionTime: '2026-03-02T15:00:00.123456Z',
});
const page = (start: number) => ({
  activities: Array.from({ length: 100 }, (_, i) => fill(start + i)), nextPageToken: fill(start + 99).id,
});

describe('durable trade history', () => {
  it('restores a partial import and advances after the last fill even at identical timestamps', async () => {
    const name = crypto.randomUUID(), cipher = await testCipher();
    let db = await openDatabase(cipher, name);
    try {
      const first = new HistoryStore(db, account);
      await first.load();
      await first.append(page(0), 10);
      await first.append(page(100), 20);
      db.close();
      db = await openDatabase(cipher, name);
      const resumed = new HistoryStore(db, account);
      await resumed.load();
      expect(resumed).toMatchObject({ count: 200, complete: false, cursor: fill(199).id, savedAt: 20 });
      const snapshot = resumed.snapshot();
      await resumed.append({ activities: [fill(198), fill(200)], nextPageToken: null }, 30);
      await resumed.append({ activities: [fill(201)], nextPageToken: null }, 40);
      await resumed.append({ activities: [], nextPageToken: null }, 50);
      expect(snapshot).toHaveLength(200);
      const restored = new HistoryStore(db, account);
      await restored.load();
      expect(restored).toMatchObject({ count: 202, complete: true, cursor: fill(201).id });
      expect(restored.snapshot()).toEqual(Array.from({ length: 202 }, (_, i) => fill(i)));
      const raw = await openDB(name);
      const rows = await raw.getAll('research');
      raw.close();
      expect(rows).toHaveLength(3);
      for (const secret of [account.accountId, fill(0).symbol, 'private-fill-', 'order-']) expect(JSON.stringify(rows)).not.toContain(secret);
      for (const other of [{ ...account, accountId: 'different' }, { ...account, environment: 'live' as const }]) {
        const isolated = new HistoryStore(db, other);
        await isolated.load();
        expect(isolated.count).toBe(0);
        expect(isolated.cursor).toBeUndefined();
      }
    } finally { db.close(); }
  });

  it('marks a full final page complete on an empty response and rejects cycles and failed commits', async () => {
    const db = await openDatabase(await testCipher(), crypto.randomUUID());
    try {
      const store = new HistoryStore(db, account);
      await store.load();
      await store.append(page(0), 10);
      await store.append({ activities: [], nextPageToken: null }, 20);
      await expect(store.append(page(0), 30)).rejects.toThrow('cursor');
      await expect(store.append({ activities: [], nextPageToken: 'invalid' }, 30)).rejects.toThrow('cursor');
      vi.spyOn(db, 'put').mockRejectedValueOnce(new Error('Quota exceeded'));
      await expect(store.append(page(100), 40)).rejects.toThrow('Quota');
      expect(store).toMatchObject({ count: 100, complete: true, cursor: fill(99).id });
      const restored = new HistoryStore(db, account);
      await restored.load();
      expect(restored).toMatchObject({ count: 100, complete: true, cursor: fill(99).id });
    } finally { db.close(); }
  });

  it('does not continue past a missing saved page', async () => {
    const name = crypto.randomUUID(), db = await openDatabase(await testCipher(), name);
    try {
      const store = new HistoryStore(db, account);
      await store.load();
      await store.append(page(0), 10);
      const raw = await openDB(name);
      const [first] = await raw.getAllKeys('research');
      await store.append(page(100), 20);
      await raw.delete('research', first);
      raw.close();
      const damaged = new HistoryStore(db, account);
      await expect(damaged.load()).rejects.toThrow('damaged');
      expect(damaged.count).toBe(0);
    } finally { db.close(); }
  });
});
