import { expect, it, vi } from 'vitest';
import { TaxCashActivities } from './cash-activities';
import { cashActivity } from './cash-test-fixtures';
import type { TaxCashReads } from '../broker/capabilities';

it('imports all cash pages independently of an existing interest cache, preserving account scopes and old records', async () => {
  const interestKey = JSON.stringify(['tax-interest-v1', 'paper', 'one']);
  let saved: unknown = { [interestKey]: { version: 1, checkedAt: 1, activities: [] } };
  const vault = { get: () => saved, set: async (_group: string, value: unknown) => { saved = value; } };
  const reads = { getTaxCashActivities: vi.fn<TaxCashReads['getTaxCashActivities']>()
    .mockResolvedValueOnce({ activities: [cashActivity('first', 'DIV', 10)], nextPageToken: 'first' })
    .mockResolvedValueOnce({ activities: [cashActivity('last', 'FEE', -1)], nextPageToken: null }) };
  const create = (environment = 'paper', account = 'one') => new TaxCashActivities(reads, vault, environment, account, () => 1000);
  const service = create(); expect(service.model.complete).toBe(false); await service.load();
  expect(service.model.activities).toHaveLength(2); expect(create().model.complete).toBe(true);
  expect(create('live').model.complete).toBe(false); expect(create('paper', 'another').model.complete).toBe(false);
  expect(saved).toMatchObject({ [interestKey]: { activities: [] } });
  reads.getTaxCashActivities.mockRejectedValueOnce(new Error('Offline')); await service.load(true);
  expect(service.model.activities).toHaveLength(2); expect(service.model.error).toContain('last complete import');
});
