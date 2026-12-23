import { afterEach, expect, it, vi } from 'vitest';
import { dailyRates, fetchTaxRates, missingRateDates } from './fx';
const row = (date: string, rate: number) => ({ date, rate, base: 'USD', quote: 'EUR' });
afterEach(() => vi.unstubAllGlobals());

it('identifies every unresolved date without treating invalid rates as coverage', () => {
  expect(missingRateDates(['2026-01-02', '2026-01-03', '2026-01-04', '2026-01-05'], {
    '2026-01-02': { rate: .9, date: '2026-01-02', source: 'manual' },
    '2026-01-03': { rate: 0, date: '2026-01-03', source: 'ECB' },
    '2026-01-04': { rate: Infinity, date: '2026-01-04', source: 'ECB' },
  })).toEqual(['2026-01-03', '2026-01-04', '2026-01-05']);
});

it('retains a partial provider response so successful dates can be saved and missing dates reviewed', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify([row('2026-01-02', .9)]))));
  const dates = ['2026-01-02', '2026-03-02'];
  const rates = await fetchTaxRates(dates, new AbortController().signal);
  expect(rates['2026-01-02']).toEqual({ date: '2026-01-02', rate: .9, source: 'ECB' });
  expect(missingRateDates(dates, rates)).toEqual(['2026-03-02']);
});

it('uses earlier fixings for nonpublication dates, but never future or stale fixings', () => {
  expect(dailyRates([row('2026-01-02', .9), row('2026-01-05', .8)], ['2026-01-01', '2026-01-04', '2026-01-05', '2026-01-13']))
    .toEqual({ '2026-01-04': { rate: .9, date: '2026-01-02', source: 'ECB' }, '2026-01-05': { rate: .8, date: '2026-01-05', source: 'ECB' } });
});
it('rejects malformed, zero, inverse and conflicting rates', () => {
  expect(dailyRates([row('2026-02-30', 1), row('2026-01-02', 0), { ...row('2026-01-02', 2), base: 'EUR' }], ['2026-01-02'])).toEqual({});
  expect(() => dailyRates({}, ['2026-01-02'])).toThrow('invalid response');
  expect(() => dailyRates([row('2026-01-02', .9), row('2026-01-02', .8)], ['2026-01-02'])).toThrow('Conflicting');
});
it('requests only public dates and USD/EUR rates, without credentials or referrers', async () => {
  const fetcher = vi.fn().mockResolvedValue(new Response(JSON.stringify([row('2025-01-02', .9), row('2026-01-02', .8)])));
  vi.stubGlobal('fetch', fetcher);
  expect(Object.keys(await fetchTaxRates(['2026-01-02', '2025-01-02'], new AbortController().signal))).toHaveLength(2);
  const [url, options] = fetcher.mock.calls[0];
  expect(url).toBe('https://api.frankfurter.dev/v2/providers/ecb/rates?base=USD&quotes=EUR&from=2024-12-26&to=2026-01-02');
  expect(options).toMatchObject({ credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error' });
  expect(options.headers).toBeUndefined();
});
it('propagates provider failures and returns no invented default rate', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('', { status: 503 })));
  await expect(fetchTaxRates(['2026-01-02'], new AbortController().signal)).rejects.toThrow('503');
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('[]')));
  await expect(fetchTaxRates(['2026-01-02'], new AbortController().signal)).rejects.toThrow('No matching');
  expect(await fetchTaxRates([], new AbortController().signal)).toEqual({});
});
