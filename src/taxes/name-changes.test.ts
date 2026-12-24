import { expect, it, vi } from 'vitest';
import type { NameChangeActivity } from '../core/name-change';
import type { TradeActivity } from '../core/types';
import type { NameChangeReads } from '../broker/capabilities';
import { nameChangeEvidence } from './name-changes';
import { TaxNameChanges } from './name-change-import';
import { taxLedger, taxRows } from './ledger';

const change = (from = 'NINE', to = 'NINEQ', qty = 903, date = '2026-02-03'): NameChangeActivity[] => [
  { id: `${date}-${from}-out`, type: 'NC', date, symbol: from, qty: -qty, amountUsd: 0, description: `Name Change from ${from} to ${to}`, status: 'executed' },
  { id: `${date}-${from}-in`, type: 'NC', date, symbol: to, qty, amountUsd: 0, description: `Name Change from ${from} to ${to}`, status: 'executed' },
];
const fill = (id: string, side: 'buy' | 'sell', qty: number, price: number, date: string, symbol = 'NINE'): TradeActivity =>
  ({ id, orderId: id, side, qty, price, transactionTime: date.includes('T') ? date : date + 'T15:00:00Z', symbol, type: 'fill' });

it('matches the 803 + 100 NINE purchases to a 903 NINEQ sale with original cost, dates, fees and FX', () => {
  const fills = [fill('sale', 'sell', 903, .5, '2026-02-03', 'NINEQ'),
    fill('a', 'buy', 803, 497.86 / 803, '2026-01-30'), fill('b', 'buy', 100, .6194, '2026-01-30')];
  const ledger = taxLedger(fills, { a: .8, b: .1, sale: .9 }, change().reverse());
  expect(ledger.unmatchedSales).toEqual([]); expect(ledger.lots).toHaveLength(2);
  expect(ledger.lots.map(row => [row.entryId, row.qty, row.symbol, row.entrySymbol, row.exitSymbol])).toEqual([
    ['a', 803, 'NINEQ', 'NINE', 'NINEQ'], ['b', 100, 'NINEQ', 'NINE', 'NINEQ'],
  ]);
  expect(ledger.lots.reduce((sum, lot) => sum + lot.costUsd, 0)).toBeCloseTo(559.8);
  expect(ledger.lots.reduce((sum, lot) => sum + lot.buyFeeUsd! + lot.sellFeeUsd!, 0)).toBeCloseTo(1.8);
  const rows = taxRows(ledger, 2026, 'germany', { NINEQ: 'stock' }, {
    '2026-01-30': { rate: .9, date: '2026-01-30', source: 'ECB' }, '2026-02-03': { rate: .8, date: '2026-02-03', source: 'ECB' },
  });
  expect(rows.every(row => row.acquired === '2026-01-30' && row.direction === 'long' && row.status === 'Included')).toBe(true);
  expect(rows.reduce((sum, row) => sum + row.cost!, 0)).toBeCloseTo((559.8 + .9) * .9);
  expect(rows.reduce((sum, row) => sum + row.proceeds!, 0)).toBeCloseTo((451.5 - .9) * .8);
  expect(ledger.nameChanges[0]).toMatchObject({ status: 'Applied', qty: 903 });
  expect(fills[1].symbol).toBe('NINE');
});

it('preserves partial-sale FIFO through successive renames and keeps later old-ticker purchases separate', () => {
  const ledger = taxLedger([fill('a', 'buy', 4, 10, '2025-01-01'), fill('b', 'buy', 6, 20, '2026-01-01'),
    fill('c', 'sell', 2, 30, '2026-02-02'), fill('d', 'sell', 3, 40, '2026-02-03', 'NINEQ'),
    fill('e', 'sell', 5, 50, '2026-03-01', 'NEW'), fill('f', 'buy', 1, 100, '2026-04-01'),
    fill('g', 'sell', 1, 110, '2026-04-02', 'NEW'), fill('h', 'sell', 1, 120, '2026-04-03')], { a: 4, b: 6 },
    [...change('NINEQ', 'NEW', 5, '2026-03-01'), ...change('NINE', 'NINEQ', 8)]);
  expect(ledger.lots.map(row => [row.entryId, row.exitId, row.qty, row.costUsd, row.buyFeeUsd])).toEqual([
    ['a', 'c', 2, 20, 2], ['a', 'd', 2, 20, 2], ['b', 'd', 1, 20, 1], ['b', 'e', 5, 100, 5], ['f', 'h', 1, 100, 0],
  ]);
  expect(ledger.unmatchedSales.map(row => [row.fill.id, row.qty])).toEqual([['g', 1]]);
  expect(ledger.nameChanges.map(row => row.status)).toEqual(['Applied', 'Applied']);
});

it('carries short entries across a rename without inventing a long acquisition', () => {
  const ledger = taxLedger([fill('s', 'sell', 10, 10, '2026-01-30'), fill('b', 'buy', 6, 8, '2026-02-03', 'NINEQ')],
    { s: 1, b: .6 }, change('NINE', 'NINEQ', -10));
  expect(ledger.lots[0]).toMatchObject({ direction: 'short', qty: 6, costUsd: 48, proceedsUsd: 60, buyFeeUsd: .6, sellFeeUsd: .6 });
  expect(ledger.unmatchedSales.map(row => row.qty)).toEqual([4]);
});

it('merges destination inventory in acquisition order and honors broker overnight trade dates', () => {
  const ledger = taxLedger([fill('oldest', 'buy', 1, 5, '2025-01-01', 'NINEQ'), fill('old', 'buy', 1, 10, '2026-01-30'),
    fill('sale', 'sell', 2, 20, '2026-02-03T01:30:00Z', 'NINEQ')], {}, change('NINE', 'NINEQ', 1));
  expect(ledger.lots.map(row => row.entryId)).toEqual(['oldest', 'old']);
  expect(ledger.nameChanges[0].status).toBe('Applied');
});

it.each([
  ['missing leg', (rows: NameChangeActivity[]) => rows.slice(0, 1)],
  ['unequal quantity', (rows: NameChangeActivity[]) => [rows[0], { ...rows[1], qty: 900 }]],
  ['cash movement', (rows: NameChangeActivity[]) => [rows[0], { ...rows[1], amountUsd: 1 }]],
  ['unposted leg', (rows: NameChangeActivity[]) => [rows[0], { ...rows[1], status: 'pending' }]],
  ['unknown description', (rows: NameChangeActivity[]) => rows.map(row => ({ ...row, description: 'Unclear corporate action' }))],
  ['duplicate pair', (rows: NameChangeActivity[]) => [...rows, ...rows.map(row => ({ ...row, id: row.id + '-duplicate' }))]],
  ['wrong symbol', (rows: NameChangeActivity[]) => [rows[0], { ...rows[1], symbol: 'OTHER' }]],
] as const)('leaves %s for review without making a ticker alias', (_label, modify) => {
  const ledger = taxLedger([fill('a', 'buy', 903, 1, '2026-01-30'), fill('s', 'sell', 903, 2, '2026-02-03', 'NINEQ')], {}, modify(change()));
  expect(ledger.lots).toEqual([]); expect(ledger.unmatchedSales[0].qty).toBe(903);
  expect(ledger.nameChanges.every(row => row.status === 'Needs review')).toBe(true);
});

it.each([
  ['quantity mismatch', [fill('a', 'buy', 900, 1, '2026-01-30')]],
  ['old ticker on change date', [fill('a', 'buy', 903, 1, '2026-02-03')]],
  ['opposing destination', [fill('a', 'buy', 903, 1, '2026-01-30'), fill('s', 'sell', 1, 2, '2026-01-30', 'NINEQ')]],
] as const)('does not apply an event with %s', (_label, fills) => {
  const ledger = taxLedger(fills, {}, change());
  expect(ledger.nameChanges[0].status).toBe('Needs review'); expect(ledger.lots).toEqual([]);
});

it('does not retroactively match a new-ticker sale before the change date', () => {
  const ledger = taxLedger([fill('a', 'buy', 903, 1, '2026-01-30'), fill('s', 'sell', 903, 2, '2026-02-02', 'NINEQ')], {}, change());
  expect(ledger.lots).toEqual([]); expect(ledger.nameChanges[0].status).toBe('Needs review');
});

it('recognizes unchanged tickers and refuses ambiguous same-day chains', () => {
  expect(nameChangeEvidence(change('NINE', 'NINE'))[0].status).toBe('No ticker change');
  const rows = nameChangeEvidence([...change(), ...change('NINEQ', 'NEW')]);
  expect(rows.every(row => row.status === 'Needs review')).toBe(true);
  expect(nameChangeEvidence(change().map(row => ({ ...row, type: 'SC', description: 'Symbol Change from NINE to NINEQ' })))[0]).toMatchObject({ from: 'NINE', to: 'NINEQ', status: 'Pending' });
});

it('imports both legs across pages, caches by account and retains a complete snapshot when refresh fails', async () => {
  const oldKey = JSON.stringify(['tax-cash-v1', 'paper', 'one']);
  let saved: unknown = { [oldKey]: { version: 1, checkedAt: 1, activities: [] } };
  const vault = { get: () => saved, set: async (_group: string, value: unknown) => { saved = value; } };
  const [out, incoming] = change();
  const reads = { getNameChangeActivities: vi.fn<NameChangeReads['getNameChangeActivities']>()
    .mockResolvedValueOnce({ activities: [incoming], nextPageToken: incoming.id }).mockResolvedValueOnce({ activities: [out], nextPageToken: null }) };
  const create = (environment = 'paper', account = 'one') => new TaxNameChanges(reads, vault, environment, account, () => 1000);
  const service = create(); expect(service.model.complete).toBe(false); await service.load();
  expect(reads.getNameChangeActivities.mock.calls[1][0]?.pageToken).toBe(incoming.id);
  expect(service.model.activities).toHaveLength(2); expect(create().model.complete).toBe(true);
  expect(create('live').model.complete).toBe(false); expect(create('paper', 'two').model.complete).toBe(false);
  expect(saved).toMatchObject({ [oldKey]: { activities: [] } });
  reads.getNameChangeActivities.mockRejectedValueOnce(new Error('Offline')); await service.load(true);
  expect(service.model.activities).toHaveLength(2); expect(service.model.error).toContain('last complete import');
});

it('never publishes half an imported name change after a later page fails', async () => {
  const [out] = change(), reads = { getNameChangeActivities: vi.fn<NameChangeReads['getNameChangeActivities']>()
    .mockResolvedValueOnce({ activities: [out], nextPageToken: out.id }).mockRejectedValueOnce(new Error('Offline')) };
  const service = new TaxNameChanges(reads, { get: () => ({}), set: vi.fn() }, 'paper', 'one');
  await service.load(); expect(service.model).toMatchObject({ complete: false, activities: [], error: expect.stringContaining('coverage is unknown') });
});
