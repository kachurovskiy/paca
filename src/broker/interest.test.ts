import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AlpacaApi } from './alpaca';

const payment = { id: 'interest-1', activity_type: 'INT', date: '2025-12-31', net_amount: '34.42', description: 'Cash interest' };
const response = (data: unknown) => new Response(JSON.stringify(data), { headers: { 'Content-Type': 'application/json' } });
const fetchMock = vi.fn<typeof fetch>();
const api = () => new AlpacaApi({ keyId: 'synthetic-key', secretKey: 'synthetic-secret', environment: 'paper' });
beforeEach(() => { fetchMock.mockReset(); vi.stubGlobal('fetch', fetchMock); });
afterEach(() => vi.unstubAllGlobals());

it('requests only interest and its withholding across all years, using broker cursors', async () => {
  const rows = Array.from({ length: 100 }, (_, i) => ({ ...payment, id: `interest-${i}` }));
  fetchMock.mockResolvedValueOnce(response(rows)).mockResolvedValueOnce(response([{ ...payment, id: 'last', activity_type: 'INTNRA', net_amount: '-3.44' }]));
  const reads = api(), first = await reads.getInterestActivities();
  expect(first.nextPageToken).toBe('interest-99');
  const second = await reads.getInterestActivities({ pageToken: first.nextPageToken! });
  expect(second).toMatchObject({ nextPageToken: null, activities: [{ id: 'last', type: 'INTNRA', amountUsd: -3.44 }] });
  const urls = fetchMock.mock.calls.map(([url]) => new URL(String(url)));
  expect(urls[0].pathname).toBe('/v2/account/activities');
  expect(Object.fromEntries(urls[0].searchParams)).toEqual({ activity_types: 'INT,INTNRA,INTTW', page_size: '100', direction: 'asc' });
  expect(urls[1].searchParams.get('page_token')).toBe('interest-99');
  expect(first.activities[0]).toMatchObject({ date: '2025-12-31', amountUsd: 34.42, amountSource: 'net_amount', status: 'executed' });
});
it('counts zero-net-cash sweep credits from quantity once, preserving the original evidence', async () => {
  fetchMock.mockResolvedValueOnce(response([
    { ...payment, net_amount: '0', qty: '34.42', symbol: 'SWEEPFDIC', status: 'executed' },
    { ...payment, id: 'nonzero-cash', qty: '34.42', symbol: 'SWEEPFDIC' },
    { ...payment, id: 'zero', net_amount: '0', qty: '100', symbol: 'OTHER' },
    { id: 'documented-sweep', entry_type: 'INT', net_amount: 0, qty: 34.42, symbol: 'SWEEPFDIC', settle_date: '2025-12-31', status: 'executed' },
  ]));
  const { activities } = await api().getInterestActivities();
  expect(activities[0]).toMatchObject({ amountUsd: 34.42, netAmountUsd: 0, quantity: 34.42, amountSource: 'sweep_qty' });
  expect(activities[1]).toMatchObject({ amountUsd: 34.42, amountSource: 'net_amount' });
  expect(activities[2]).toMatchObject({ amountUsd: 0, amountSource: 'net_amount' });
  expect(activities[3]).toMatchObject({ amountUsd: 34.42, date: '2025-12-31', amountSource: 'sweep_qty' });
});
it.each([
  { net_amount: '' }, { net_amount: null }, { net_amount: true }, { net_amount: 'NaN' }, { net_amount: '1e100' },
  { date: '2025-02-29' }, { date: '2025-02-30T00:00:00Z' }, { date: 'bad' }, { id: '' }, { id: 'line\nbreak' },
  { activity_type: 'DIV' }, { activity_type: 'JNLC' }, { currency: 'EUR' }, { net_amount: 0, qty: null, symbol: 'SWEEPFDIC' },
])('rejects invalid or unrelated activity rather than guessing income: %j', async patch => {
  fetchMock.mockResolvedValueOnce(response([{ ...payment, ...patch }]));
  await expect(api().getInterestActivities()).rejects.toThrow('invalid interest activity');
});
it('rejects malformed, oversized and repeated pages and supports cancellation', async () => {
  const reads = api();
  await expect(reads.getInterestActivities({ pageToken: '' })).rejects.toThrow('page token');
  await expect(reads.getInterestActivities({ signal: AbortSignal.abort() })).rejects.toMatchObject({ name: 'AbortError' });
  expect(fetchMock).not.toHaveBeenCalled();
  for (const data of [{ activities: [] }, Array.from({ length: 101 }, () => payment)]) {
    fetchMock.mockResolvedValueOnce(response(data)); await expect(reads.getInterestActivities()).rejects.toThrow('invalid interest history page');
  }
  fetchMock.mockResolvedValueOnce(response([payment, payment])).mockResolvedValueOnce(response([payment]));
  await expect(reads.getInterestActivities()).rejects.toThrow('repeated interest cursor');
  await expect(reads.getInterestActivities({ pageToken: payment.id })).rejects.toThrow('repeated interest cursor');
});
