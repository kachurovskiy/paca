import { afterEach, expect, it, vi } from 'vitest';
import { AlpacaApi } from './alpaca';
import { TAX_CASH_TYPES } from '../core/cash-activity';
const api = () => new AlpacaApi({ keyId: 'synthetic-key', secretKey: 'synthetic-secret', environment: 'paper' });
const response = (data: unknown) => new Response(JSON.stringify(data));
const dividend = { id: 'dividend', activity_type: 'DIV', date: '2026-03-31', net_amount: '10.64', symbol: 'EXM', description: 'Dividend from EXM' };
afterEach(() => vi.unstubAllGlobals());
it('imports separate dividend, fee and withholding records with their evidence and pagination', async () => {
  const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(response(Array.from({ length: 100 }, (_, i) => ({ ...dividend, id: `div-${i}` }))))
    .mockResolvedValueOnce(response([{ ...dividend, id: 'fee', activity_type: 'FEE', net_amount: '-2.17', activity_subtype: 'TAF', order_id: 'order' },
      { ...dividend, id: 'withheld', activity_type: 'DIVNRA', net_amount: '-1.59' }]));
  vi.stubGlobal('fetch', fetcher); const reads = api();
  const first = await reads.getTaxCashActivities(), last = await reads.getTaxCashActivities({ pageToken: first.nextPageToken! });
  expect(first.nextPageToken).toBe('div-99'); expect(last.nextPageToken).toBeNull();
  expect(last.activities[0]).toMatchObject({ amountUsd: -2.17, subtype: 'TAF', orderId: 'order', status: 'executed' });
  expect(last.activities[1]).toMatchObject({ type: 'DIVNRA', amountUsd: -1.59 });
  const url = new URL(String(fetcher.mock.calls[0][0])); expect(url.searchParams.get('activity_types')).toBe(TAX_CASH_TYPES.join(','));
  expect(url.searchParams.has('after')).toBe(false); expect(url.searchParams.has('until')).toBe(false);
});
it.each([{ activity_type: 'CSD' }, { activity_type: 'CSW' }, { activity_type: 'INT' }, { net_amount: null }, { net_amount: true },
  { date: '2026-02-30' }, { currency: 'EUR' }, { id: '' }])('rejects invalid or unrelated cash data: %j', async patch => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response([{ ...dividend, ...patch }])));
  await expect(api().getTaxCashActivities()).rejects.toThrow('invalid cash activity');
});
it('rejects repeated IDs, malformed pages and cancelled reads', async () => {
  const fetcher = vi.fn().mockResolvedValueOnce(response([dividend, dividend])).mockResolvedValueOnce(response({ activities: [] }));
  vi.stubGlobal('fetch', fetcher); const reads = api();
  await expect(reads.getTaxCashActivities()).rejects.toThrow('repeated cash activity cursor');
  await expect(reads.getTaxCashActivities()).rejects.toThrow('invalid cash activity page');
  await expect(reads.getTaxCashActivities({ signal: AbortSignal.abort() })).rejects.toMatchObject({ name: 'AbortError' });
});
