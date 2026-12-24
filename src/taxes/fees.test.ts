import { expect, it } from 'vitest';
import { cashActivity as activity, tradingFill as fill } from './cash-test-fixtures';
import { allocateTradeFees } from './fees';
import { taxLedger, taxRows } from './ledger';
import { cashTaxRows, cashFeeTotals } from './cash-income';

it('allocates REG by sell notional, TAF by sell quantity, and CAT by shares on buys and sells', () => {
  const fills = [fill('buy', 'buy', 8, 10), fill('sell-a', 'sell', 1, 100), fill('sell-b', 'sell', 3, 200)];
  const reg = allocateTradeFees([activity('reg', 'FEE', -.7, { description: 'REG fee for proceed on 2026-03-31' })], fills);
  expect(reg.byFill).toEqual({ 'sell-a': .1, 'sell-b': .6 });
  const taf = allocateTradeFees([activity('taf', 'FEE', -.4, { subtype: 'TAF' })], fills);
  expect(taf.byFill['sell-a']).toBeCloseTo(.1); expect(taf.byFill['sell-b']).toBeCloseTo(.3); expect(taf.byFill.buy).toBeUndefined();
  const cat = allocateTradeFees([activity('cat', 'FEE', -.12, { description: 'CAT fee for proceed of 3 trades on 2026-03-31' })], fills);
  expect(cat.byFill.buy).toBeCloseTo(.08); expect(cat.byFill['sell-a']).toBeCloseTo(.01); expect(cat.byFill['sell-b']).toBeCloseTo(.03);
  expect(cat.rows[0].allocations.reduce((sum, item) => sum + item.amountUsd, 0)).toBeCloseTo(.12, 12);
});
it('carries buy fees across years and partial sales, leaving open quantities their share', () => {
  const fills = [fill('b', 'buy', 10, 100, '2025-12-30'), fill('s', 'sell', 4, 120)];
  const fees = allocateTradeFees([activity('commission', 'FEE', -10, { date: '2025-12-31', description: 'Buy commission on 2025-12-30', orderId: 'b' }),
    activity('reg', 'FEE', -2, { subtype: 'REG' })], fills);
  expect(fees.byFill).toEqual({ b: 10, s: 2 });
  const rows = taxRows(taxLedger(fills, fees.byFill), 2026, 'us', {}, {});
  expect(rows[0]).toMatchObject({ buyFeeUsd: 4, sellFeeUsd: 2, costUsd: 400, proceedsUsd: 480, cost: 404, proceeds: 478, gain: 74 });
  expect(fees.byFill.b - rows[0].buyFeeUsd!).toBe(6);
});
it('handles short covers and reversal portions and converts each side on its own date', () => {
  const fills = [fill('short', 'sell', 2, 100, '2026-03-30'), fill('cover', 'buy', 3, 80)];
  const fees = allocateTradeFees([activity('sale', 'FEE', -2, { description: 'REG on 2026-03-30' }), activity('buy', 'FEE', -3, { subtype: 'COM' })], fills);
  const row = taxRows(taxLedger(fills, fees.byFill), 2026, 'germany', {}, {
    '2026-03-30': { rate: .8, source: 'manual', date: '2026-03-30' }, '2026-03-31': { rate: .9, source: 'manual', date: '2026-03-31' },
  })[0];
  expect(row).toMatchObject({ direction: 'short', buyFeeUsd: 2, sellFeeUsd: 2 });
  expect(row.cost).toBeCloseTo(145.8); expect(row.proceeds).toBeCloseTo(158.4); expect(row.gain).toBeCloseTo(12.6);
});
it('uses the described broker trade date even when the fee was posted the next year', () => {
  const fees = allocateTradeFees([activity('posted-next-year', 'FEE', -.2, { date: '2027-01-02', description: 'TAF fee for proceed of 10 shares on 2026-12-31' })],
    [fill('sale', 'sell', 10, 100, '2026-12-31')]);
  expect(fees.byFill.sale).toBe(.2); expect(fees.rows[0].tradeDate).toBe('2026-12-31');
});
it('does not reassign the fee portions of excluded instruments, unsupported trades or duplicate fills', () => {
  const a = fill('a', 'sell', 1, 100), b = fill('b', 'sell', 1, 100, '2026-03-31', 'OTHER');
  const fees = allocateTradeFees([activity('reg', 'FEE', -1, { subtype: 'REG' })], [a, a, b]);
  expect(fees.byFill).toEqual({ a: .5, b: .5 });
  const cat = allocateTradeFees([activity('cat', 'FEE', -1.01, { subtype: 'CAT' })], [a, fill('option', 'buy', 1, 2, '2026-03-31', 'EXM260417C00100000')]);
  expect(cat.byFill.a).toBeCloseTo(.01); expect(cat.byFill.option).toBeCloseTo(1);
  const taf = allocateTradeFees([activity('taf', 'FEE', -.2, { description: 'TAF fee for proceed of 1 shares on 2026-03-31' })],
    [a, fill('option', 'sell', 1, 2, '2026-03-31', 'EXM260417C00100000')]);
  expect(taf.byFill).toEqual({ a: .2 });
});
it('treats broker IDs as opaque identifiers, including object property names', () => {
  const fills = [fill('constructor', 'buy', 1, 100), fill('__proto__', 'sell', 1, 120)];
  expect(taxRows(taxLedger(fills), 2026, 'us', {}, {})[0].gain).toBe(20);
  const fees = allocateTradeFees([activity('fee', 'FEE', -1, { subtype: 'REG' })], fills);
  expect(taxRows(taxLedger(fills, fees.byFill), 2026, 'us', {}, {})[0].gain).toBe(19);
});
it('retains transfers, unknown fees and unmatched fees without inventing deductions; supports refunds', () => {
  const activities = [activity('transfer', 'FEE', -40, { description: 'Funding Wallet outgoing alpaca conversion fee' }),
    activity('inbound', 'FEE', -5, { description: 'Incoming wire transfer fee' }), activity('unknown', 'FEE', -3),
    activity('missing', 'FEE', -2, { subtype: 'REG', symbol: 'MISSING' }), activity('refund', 'FEE', .2, { subtype: 'REG' })];
  const fees = allocateTradeFees(activities, [fill('s', 'sell', 1, 100)]);
  expect(fees.byFill).toEqual({ s: -.2 }); expect(fees.rows.find(row => row.id === 'missing')?.method).toContain('No matching fills');
  const rows = cashTaxRows(activities, 2026, 'germany', {}, { '2026-03-31': { rate: .8, date: '2026-03-31', source: 'ECB' } });
  expect(cashFeeTotals(rows, fees.rows).transfer).toBe(36); expect(cashFeeTotals(rows, fees.rows).other).toBeCloseTo(2.4);
  expect(cashFeeTotals(cashTaxRows(activities, 2026, 'germany', {}, {}), fees.rows).transfer).toBeNull();
});
