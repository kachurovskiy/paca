import { afterEach, expect, it, vi } from 'vitest';
import { AlpacaApi } from './alpaca';

const api = () => new AlpacaApi({ keyId: 'synthetic-key', secretKey: 'synthetic-secret', environment: 'paper' });
const response = (data: unknown) => new Response(JSON.stringify(data));
const leg = { id: 'out', activity_type: 'NC', date: '2026-02-03', net_amount: '0', qty: '-903', symbol: 'NINE', description: 'Name Change from NINE to NINEQ' };
afterEach(() => vi.unstubAllGlobals());

it('imports all NC/SC history with quantities and pagination independently of fills and cash', async () => {
  const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(response(Array.from({ length: 100 }, (_, i) => ({ ...leg, id: `nc-${i}` }))))
    .mockResolvedValueOnce(response([{ ...leg, id: 'in', activity_type: 'SC', symbol: 'NINEQ', qty: '903' }]));
  vi.stubGlobal('fetch', fetcher); const reads = api();
  const first = await reads.getNameChangeActivities(), last = await reads.getNameChangeActivities({ pageToken: first.nextPageToken! });
  expect(first.nextPageToken).toBe('nc-99'); expect(last.nextPageToken).toBeNull();
  expect(first.activities[0]).toMatchObject({ symbol: 'NINE', qty: -903, amountUsd: 0, status: 'executed' });
  expect(last.activities[0]).toMatchObject({ symbol: 'NINEQ', qty: 903, type: 'SC' });
  const urls = fetcher.mock.calls.map(args => new URL(String(args[0])));
  expect(Object.fromEntries(urls[0].searchParams)).toEqual({ activity_types: 'NC,SC', page_size: '100', direction: 'asc' });
  expect(urls[1].searchParams.get('page_token')).toBe('nc-99');
});

it('accepts broker settle-date fields without shifting their calendar date', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response([{ ...leg, activity_type: undefined, entry_type: 'NC', date: undefined, settle_date: '2026-02-03T00:00:00Z' }])));
  expect((await api().getNameChangeActivities()).activities[0]).toMatchObject({ type: 'NC', date: '2026-02-03T00:00:00Z' });
});

it.each([{ activity_type: 'SPLIT' }, { qty: null }, { qty: true }, { net_amount: null }, { date: '2026-02-30' }, { id: '' }, { currency: 'EUR' }])('rejects invalid name-change data: %j', async patch => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response([{ ...leg, ...patch }])));
  await expect(api().getNameChangeActivities()).rejects.toThrow('invalid name change activity');
});

it('rejects duplicate cursors, invalid pages and cancelled reads', async () => {
  const fetcher = vi.fn().mockResolvedValueOnce(response([leg, leg])).mockResolvedValueOnce(response({ activities: [] })).mockResolvedValueOnce(response([leg]));
  vi.stubGlobal('fetch', fetcher); const reads = api();
  await expect(reads.getNameChangeActivities()).rejects.toThrow('repeated name change cursor');
  await expect(reads.getNameChangeActivities()).rejects.toThrow('invalid name change page');
  await expect(reads.getNameChangeActivities({ pageToken: leg.id })).rejects.toThrow('repeated name change cursor');
  await expect(reads.getNameChangeActivities({ signal: AbortSignal.abort() })).rejects.toMatchObject({ name: 'AbortError' });
});
