import { expect, it, vi } from 'vitest';
import type { InterestReads } from '../broker/capabilities';
import { interestPaymentDate, type InterestActivity } from '../core/cash-interest';
import { TaxInterest, interestRows } from './interest';
import { defaultInputs, germanEstimate, usEstimate } from './calculation';
import { saveTaxRecord } from './preferences';

const payment = (id = 'paid', amountUsd = 100, date = '2026-03-31'): InterestActivity => ({ id, amountUsd, date,
  type: 'INT', description: 'Cash interest', status: 'executed', netAmountUsd: amountUsd, quantity: null, symbol: '', amountSource: 'net_amount' });
function fixture() {
  let saved: unknown, now = Date.parse('2026-09-17T14:30:00Z');
  const vault = { get: vi.fn(() => saved), set: vi.fn(async (_group: string, value: unknown) => { saved = value; }) };
  const reads = { getInterestActivities: vi.fn<InterestReads['getInterestActivities']>().mockResolvedValue({ activities: [payment()], nextPageToken: null }) };
  return { vault, reads, advance: (ms: number) => { now += ms; }, create: (env = 'paper', id = 'one') => new TaxInterest(reads, vault, env, id, () => now) };
}
it('fully paginates, coalesces loads and caches complete history per account/environment', async () => {
  const f = fixture(), service = f.create();
  f.reads.getInterestActivities.mockResolvedValueOnce({ activities: Array.from({ length: 100 }, (_, i) => payment(String(i))), nextPageToken: '99' });
  await Promise.all([service.load(), service.load(), saveTaxRecord(f.vault, 'preferences', { kept: true })]);
  expect(service.model).toMatchObject({ complete: true, loading: false, error: '' });
  expect(service.model.activities).toHaveLength(101);
  expect(f.reads.getInterestActivities.mock.calls[1][0]?.pageToken).toBe('99');
  await f.create().load(); expect(f.reads.getInterestActivities).toHaveBeenCalledTimes(2);
  expect(f.create('live').model.complete).toBe(false); expect(f.create('paper', 'two').model.complete).toBe(false);
  expect(f.vault.get()).toMatchObject({ preferences: { kept: true } });
  f.advance(86400000); await service.load();
  expect(service.model.activities).toHaveLength(1); // Refresh replaces the old snapshot, never adds it twice.
  await service.load(true); expect(f.reads.getInterestActivities).toHaveBeenCalledTimes(4);
});
it('does not present a partial or failed first import as zero interest', async () => {
  const f = fixture(), service = f.create();
  f.reads.getInterestActivities.mockResolvedValueOnce({ activities: [payment('first')], nextPageToken: 'first' }).mockRejectedValueOnce(new Error('Unavailable'));
  await service.load();
  expect(service.model).toMatchObject({ complete: false, loading: false, activities: [], error: expect.stringContaining('coverage is unknown') });
  expect(f.vault.set).not.toHaveBeenCalled();
  await service.load(); expect(service.model.complete).toBe(true); expect(service.model.activities).toHaveLength(1);
  f.reads.getInterestActivities.mockRejectedValueOnce(new Error('Offline')); await service.load(true);
  expect(service.model).toMatchObject({ complete: true, error: expect.stringContaining('last complete import') });
  expect(service.model.activities).toEqual([payment()]); expect(f.create().model.activities).toEqual([payment()]);
});
it('distinguishes a completed empty import and retries storage failures', async () => {
  const f = fixture(), service = f.create(); f.reads.getInterestActivities.mockResolvedValue({ activities: [], nextPageToken: null });
  f.vault.set.mockRejectedValueOnce(new Error('Full')); await service.load();
  expect(service.model).toMatchObject({ complete: true, activities: [], error: expect.stringContaining('could not be saved') });
  await service.load(true); expect(f.create().model.complete).toBe(true); expect(service.model.error).toBe('');
});
it('rejects overlapping pages, conflicting IDs, looping cursors and corrupt caches', async () => {
  for (const page of [
    { activities: [payment(), payment('paid', 200)], nextPageToken: null },
    { activities: [], nextPageToken: 'stuck' },
    { activities: [payment('unexpected')], nextPageToken: 'wrong' },
  ]) {
    const f = fixture(), service = f.create(); f.reads.getInterestActivities.mockResolvedValueOnce(page); await service.load();
    expect(service.model.complete).toBe(false); expect(service.model.error).not.toBe(''); expect(f.vault.set).not.toHaveBeenCalled();
  }
  const f = fixture(); f.reads.getInterestActivities.mockResolvedValue({ activities: [payment()], nextPageToken: 'paid' });
  await f.create().load(); expect(f.vault.set).not.toHaveBeenCalled();
  await f.vault.set('taxes', { [JSON.stringify(['tax-interest-v1', 'paper', 'one'])]: { version: 1, checkedAt: 1, activities: [payment(), payment()] } });
  expect(f.create().model.complete).toBe(false);
});
it('cancels account lifetime without publishing or saving a late result', async () => {
  const f = fixture(), service = f.create(); let resolve!: (value: Awaited<ReturnType<InterestReads['getInterestActivities']>>) => void;
  f.reads.getInterestActivities.mockReturnValueOnce(new Promise(done => { resolve = done; }));
  const listener = vi.fn(); service.subscribe(listener);
  const task = service.load(); service.dispose(); listener.mockClear();
  expect(f.reads.getInterestActivities.mock.calls[0][0]?.signal?.aborted).toBe(true);
  resolve({ activities: [payment()], nextPageToken: null }); await task;
  expect(listener).not.toHaveBeenCalled(); expect(f.vault.set).not.toHaveBeenCalled();
});
it('uses payment years and dates without trade-date shifts and separates credits, debits and withholding', () => {
  const activities = [payment('prior', 999, '2025-12-31T23:59:59-05:00'), payment('next', 100, '2026-01-01'),
    payment('debit', -30, '2026-01-01'), { ...payment('nra', -10, '2026-01-01'), type: 'INTNRA' as const },
    { ...payment('pending', 500, '2026-01-01'), status: 'pending' }, payment('zero', 0, '2026-01-01')];
  const prior = interestRows(activities, 2025, 'us', {}); expect(prior).toHaveLength(1); expect(prior[0].paymentDate).toBe('2025-12-31');
  const rows = interestRows(activities, 2026, 'germany', { '2026-01-01': { rate: .8, source: 'ECB', date: '2025-12-31' } });
  expect(rows.find(row => row.id === 'next')).toMatchObject({ amount: 80, treatment: 'Included', paymentDate: '2026-01-01' });
  expect(rows.find(row => row.id === 'debit')).toMatchObject({ amount: -24, treatment: 'Review debit' });
  expect(rows.find(row => row.id === 'nra')?.treatment).toBe('Review withholding');
  expect(rows.find(row => row.id === 'pending')?.treatment).toBe('Review status');
  expect(rows.find(row => row.id === 'zero')?.treatment).toBe('Zero amount');
  expect(interestRows([payment()], 2026, 'germany', {})[0]).toMatchObject({ treatment: 'Missing EUR rate', amount: null });
  expect(interestPaymentDate('2026-02-29')).toBeNull();
  expect(interestPaymentDate('2024-02-29')).toBe('2024-02-29');
});
it('puts converted interest in the German general pool once, without offsetting stock losses or applying fund exemptions', () => {
  const rows = interestRows([payment('cash', 2000)], 2026, 'germany', { '2026-03-31': { rate: .8, date: '2026-03-31', source: 'manual' } });
  const income = rows.filter(row => row.treatment === 'Included').reduce((sum, row) => sum + row.amount!, 0);
  expect(germanEstimate(-5000, defaultInputs(), income)).toMatchObject({ taxable: 600, remainingLoss: 5000, allowanceApplied: 1000, tax: 158.25 });
  expect(germanEstimate(500, defaultInputs(), income)).toMatchObject({ taxable: 1100, allowanceApplied: 1000 });
  expect(germanEstimate(0, { ...defaultInputs(), otherLoss: '800' }, income)).toMatchObject({ taxable: 0, allowanceApplied: 800 });
  expect(usEstimate(-5000, 0, { ...defaultInputs(), interestRate: '20' }, 2000)).toMatchObject({ tax: 400, interestTax: 400, capitalTax: 0, deduction: 3000, remainingLoss: 2000 });
});
