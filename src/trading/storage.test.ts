import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { openDatabase } from '../core/database';
import { testCipher } from '../core/vault-test-fixtures';
import { EXECUTION_CONTRACT, recordKey, type ManualCommand } from './records';
import { ExecutionStore } from './storage';

describe('reviewed missing submissions', () => {
  const command = (): ManualCommand => ({ id: 'lost', key: recordKey('account', 'lost'), scope: 'account', contract: EXECUTION_CONTRACT,
    createdAt: '2026-09-17T15:00:00Z', status: 'reviewed_absent', brokerOrderId: null, order: null, error: null, commitmentCents: 10000,
    action: { kind: 'submit', request: { symbol: 'SPY', qty: 1, side: 'buy', type: 'market', timeInForce: 'day', clientOrderId: 'paca-lost' } },
    absenceReview: { at: '2026-09-17T15:01:00Z', clientOrderId: 'paca-lost', basis: 'confirmed_with_broker' } });
  it('round trips the review in encrypted storage and still accepts legacy pending records', async () => {
    const db = await openDatabase(await testCipher(), `review-${crypto.randomUUID()}`), store = new ExecutionStore(db);
    try {
      const value = command(); await store.saveManualIntent(value);
      expect(await store.getManualCommands('account')).toEqual([value]);
      const legacy = { ...value, status: 'pending' as const, absenceReview: undefined };
      await store.saveManualIntent(legacy); expect((await store.getManualCommands('account'))[0].status).toBe('pending');
    } finally { db.close(); }
  });
  it.each(['missing review', 'wrong identity', 'earlier date', 'known order', 'cancel command'])('rejects an invalid recovery record: %s', async scenario => {
    const db = await openDatabase(await testCipher(), `invalid-review-${crypto.randomUUID()}`), store = new ExecutionStore(db);
    try {
      const value = command();
      if (scenario === 'missing review') delete value.absenceReview;
      if (scenario === 'wrong identity') value.absenceReview!.clientOrderId = 'another-order';
      if (scenario === 'earlier date') value.absenceReview!.at = '2026-09-17T14:59:00Z';
      if (scenario === 'known order') value.brokerOrderId = 'broker-order';
      if (scenario === 'cancel command') value.action = { kind: 'cancel', orderId: 'broker-order', symbol: 'SPY' };
      await expect(store.saveManualIntent(value)).rejects.toThrow('corrupt or incompatible');
      expect(await store.getManualCommands('account')).toEqual([]);
    } finally { db.close(); }
  });
});
