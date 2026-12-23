import { describe, expect, it } from 'vitest';
import type { TradeActivity } from '../core/types';
import { longTerm, taxDate, taxLedger, taxRows } from './ledger';

const fill = (id: string, side: 'buy' | 'sell', qty: number, price: number, date: string, symbol = 'AAPL'): TradeActivity =>
  ({ id, orderId: 'same-order', side, qty, price, transactionTime: date.includes('T') ? date : date + 'T15:00:00Z', symbol, type: 'fill' });

describe('tax acquisition lots', () => {
  it('retains individual acquisition dates and matches partial sales across years, regardless of input order', () => {
    const bought = fill('a', 'buy', 2, 100, '2024-01-03');
    const ledger = taxLedger([fill('c', 'sell', 2.5, 200, '2026-01-04'), fill('b', 'buy', 1, 150, '2025-12-01'), bought, bought,
      fill('d', 'sell', .5, 140, '2026-02-01')]);
    expect(ledger.lots.map(row => [row.qty, row.costUsd, row.proceedsUsd, row.entryId])).toEqual([[2, 200, 400, 'a'], [.5, 75, 100, 'b'], [.5, 75, 70, 'b']]);
    expect(taxRows(ledger, 2026, 'us', { AAPL: 'stock' }, {}).map(row => [row.term, row.gain])).toEqual([['long', 200], ['short', 25], ['short', -5]]);
    expect(taxRows(ledger, 2025, 'us', { AAPL: 'stock' }, {})).toEqual([]);
  });
  it('keeps short covers and reversal portions from becoming fictitious long basis', () => {
    const ledger = taxLedger([fill('a', 'sell', 2, 100, '2026-01-01'), fill('b', 'buy', 3, 80, '2026-01-02'), fill('c', 'sell', 1, 90, '2026-01-03')]);
    expect(ledger.lots.map(row => [row.direction, row.qty, row.costUsd, row.proceedsUsd])).toEqual([['short', 2, 160, 200], ['long', 1, 80, 90]]);
    const rows = taxRows(ledger, 2026, 'us', { AAPL: 'stock' }, {});
    expect(rows[0]).toMatchObject({ gain: 40, status: 'Included', term: 'short' }); expect(rows[1].gain).toBe(10);
    expect(ledger.unmatchedSales).toEqual([]);
  });
  it('keeps unmatched sales visible even when they are never covered', () => {
    const ledger = taxLedger([fill('a', 'sell', 5, 100, '2026-01-01')]);
    expect(ledger.lots).toEqual([]); expect(ledger.unmatchedSales).toHaveLength(1);
  });
  it('rounds fractional quantities without inventing dust lots', () => {
    const ledger = taxLedger([fill('a', 'buy', .3, 100, '2026-01-01'), fill('b', 'sell', .1, 110, '2026-01-02'),
      fill('c', 'sell', .2, 120, '2026-01-03'), fill('d', 'buy', 1, 90, '2026-01-04')]);
    expect(ledger.lots).toHaveLength(2); expect(ledger.unmatchedSales).toEqual([]);
    expect(ledger.lots.reduce((sum, lot) => sum + lot.proceedsUsd - lot.costUsd, 0)).toBeCloseTo(5);
  });
  it('sorts sub-millisecond trades before using IDs to break exact ties', () => {
    const ledger = taxLedger([fill('a', 'sell', 1, 110, '2026-01-01T15:00:00.000000002Z'), fill('z', 'buy', 1, 100, '2026-01-01T15:00:00.000000001Z')]);
    expect(ledger.lots[0].direction).toBe('long');
  });
  it('does not price options and crypto as shares and detects conflicting duplicates or invalid input', () => {
    const good = fill('a', 'buy', 1, 100, '2026-01-01');
    const ledger = taxLedger([good, { ...good, price: 99 }, fill('b', 'buy', 1, 2, '2026-01-01', 'AAPL1 260116C00150000'),
      fill('c', 'buy', 1, 2, '2026-01-01', 'ETH/USD'), fill('d', 'buy', NaN, 2, '2026-01-01'), fill('e', 'buy', 1, 2, 'bad')]);
    expect(ledger.invalid).toBe(3); expect(ledger.unsupported).toHaveLength(2); expect(ledger.lots).toEqual([]);
  });
  it('includes unknown instruments and discloses old-basis assumptions while honoring explicit exclusions', () => {
    const ledger = taxLedger([fill('a', 'buy', 1, 10, '2008-01-01'), fill('b', 'sell', 1, 100, '2026-01-01')]);
    expect(taxRows(ledger, 2026, 'us', {}, {})[0]).toMatchObject({ status: 'Included', instrument: 'other', gain: 90 });
    expect(taxRows(ledger, 2026, 'us', { AAPL: 'exclude' }, {})[0].gain).toBeNull();
    expect(taxRows(ledger, 2026, 'germany', { AAPL: 'stock' }, {})[0].assumptions.join(' ')).toContain('Pre-2009');
  });
  it('converts purchase basis and proceeds separately; missing either rate never turns into zero', () => {
    const ledger = taxLedger([fill('a', 'buy', 10, 100, '2025-01-03'), fill('b', 'sell', 10, 110, '2026-01-05')]);
    const rates = { '2025-01-03': { rate: .95, date: '2025-01-03', source: 'manual' as const }, '2026-01-05': { rate: .8, date: '2026-01-05', source: 'ECB' as const } };
    const [row] = taxRows(ledger, 2026, 'germany', { AAPL: 'stock' }, rates);
    expect(row.cost).toBe(950); expect(row.proceeds).toBe(880); expect(row.gain).toBe(-70);
    expect(taxRows(ledger, 2026, 'germany', { AAPL: 'stock' }, { '2025-01-03': rates['2025-01-03'] })[0]).toMatchObject({ gain: null, cost: null, status: 'Missing EUR rate' });
  });
  it('realizes a cross-year short on the cover date and converts its sale and purchase on the correct dates', () => {
    const ledger = taxLedger([fill('sell', 'sell', 5, 100, '2025-12-30'), fill('cover', 'buy', 2, 80, '2026-01-05')]);
    expect(ledger.unmatchedSales.map(row => row.qty)).toEqual([3]);
    expect(taxRows(ledger, 2025, 'us', {}, {})).toEqual([]);
    const [row] = taxRows(ledger, 2026, 'germany', { AAPL: 'stock' }, {
      '2025-12-30': { date: '2025-12-30', rate: .9, source: 'ECB' }, '2026-01-05': { date: '2026-01-05', rate: .8, source: 'ECB' },
    });
    expect(row).toMatchObject({ acquired: '2026-01-05', disposed: '2025-12-30', realized: '2026-01-05', cost: 128, proceeds: 180, gain: 52, taxableGain: 52, term: 'short' });
    const longShort = taxLedger([fill('sell', 'sell', 1, 100, '2024-01-01'), fill('cover', 'buy', 1, 80, '2026-01-05')]);
    expect(taxRows(longShort, 2026, 'us', {}, {})[0].term).toBe('short');
  });
  it('includes funds by default and applies selected German exemptions symmetrically to gains and losses', () => {
    const ledger = taxLedger([fill('buy', 'buy', 1, 100, '2026-01-02'), fill('sell', 'sell', 1, 200, '2026-01-05')]);
    const rates = { '2026-01-02': { date: '2026-01-02', rate: 1, source: 'ECB' as const }, '2026-01-05': { date: '2026-01-05', rate: 1, source: 'ECB' as const } };
    expect(taxRows(ledger, 2026, 'germany', { AAPL: 'fund' }, rates)[0]).toMatchObject({ gain: 100, taxableGain: 100, exemption: 0 });
    expect(taxRows(ledger, 2026, 'germany', { AAPL: 'equity-fund' }, rates)[0]).toMatchObject({ gain: 100, taxableGain: 70, exemption: .3 });
    expect(taxRows(ledger, 2026, 'germany', { AAPL: 'mixed-fund' }, rates)[0].taxableGain).toBe(85);
    expect(taxRows(ledger, 2026, 'us', { AAPL: 'equity-fund' }, {})[0]).toMatchObject({ gain: 100, taxableGain: 100, exemption: 0 });
    ledger.lots[0].proceedsUsd = 50;
    expect(taxRows(ledger, 2026, 'germany', { AAPL: 'equity-fund' }, rates)[0].taxableGain).toBe(-35);
    ledger.lots[0].direction = 'short';
    expect(taxRows(ledger, 2026, 'germany', { AAPL: 'equity-fund' }, rates)[0].exemption).toBe(0);
  });
});

describe('tax calendar dates', () => {
  it('uses the next Alpaca trade date after 8 PM New York, including holding-period boundaries', () => {
    expect(taxDate('2026-01-01T01:00:00Z', 'us')).toBe('2026-01-01');
    expect(taxDate('2025-07-01T00:30:00Z', 'us')).toBe('2025-07-01');
    const ledger = taxLedger([fill('a', 'buy', 1, 100, '2025-07-01T00:30:00Z'), fill('b', 'sell', 1, 110, '2026-07-01T14:00:00Z')]);
    expect(taxRows(ledger, 2026, 'us', { AAPL: 'stock' }, {})[0]).toMatchObject({ acquired: '2025-07-01', term: 'short' });
  });
  it('uses the selected jurisdiction, independent of the browser zone', () => {
    expect(taxDate('2026-01-01T00:30:00Z', 'us')).toBe('2025-12-31');
    expect(taxDate('2026-01-01T00:30:00Z', 'germany')).toBe('2026-01-01');
    expect(taxDate('2025-12-31T23:30:00Z', 'germany')).toBe('2026-01-01');
  });
  it('requires more than a calendar year, including leap years', () => {
    expect(longTerm('2024-01-01', '2025-01-01')).toBe(false);
    expect(longTerm('2024-01-01', '2025-01-02')).toBe(true);
    expect(longTerm('2024-02-29', '2025-02-28')).toBe(false);
    expect(longTerm('2024-02-29', '2025-03-01')).toBe(true);
    expect(longTerm('2023-03-01', '2024-02-29')).toBe(false);
  });
});
