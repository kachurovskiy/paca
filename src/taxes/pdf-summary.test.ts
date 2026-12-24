import { expect, it } from 'vitest';
import { sampleTaxReport } from './report-test-fixtures';
import { pdfSummary } from './pdf-summary';
import { cashActivity, tradingFill } from './cash-test-fixtures';
import { cashTaxRows, cashIncome } from './cash-income';
import { allocateTradeFees } from './fees';

it('sums all lots without merging US tax terms, short positions or excluded amounts, and leaves JSON evidence intact', () => {
  const report = sampleTaxReport('us', 5);
  report.lots[2].term = 'short'; report.lots[3].direction = 'short'; report.lots[3].term = 'short';
  report.lots[4] = { ...report.lots[4], status: 'Excluded manually', cost: null, proceeds: null, gain: null, taxableGain: null };
  const original = JSON.stringify(report), summary = pdfSummary(report), included = summary.trades.filter(row => row.status === 'Included');
  expect(summary.trades).toHaveLength(4);
  expect(included.find(row => row.direction === 'long' && row.term === 'long')).toMatchObject({ count: 2, cost: 1000, proceeds: 1400, gain: 400 });
  expect(included.reduce((sum, row) => sum + row.gain!, 0)).toBe(800);
  expect(summary.trades.find(row => row.status === 'Excluded manually')).toMatchObject({ count: 1, qty: 5, gain: null });
  expect(JSON.stringify(report)).toBe(original); expect(original).toContain('entry-0005');
});

it('sums German per-transaction converted amounts, preserves fund treatment and never fabricates missing amounts', () => {
  const report = sampleTaxReport('germany', 4);
  report.lots[1] = { ...report.lots[1], cost: 400, proceeds: 630, gain: 230, taxableGain: 230, term: 'short' };
  report.lots[2] = { ...report.lots[2], instrument: 'equity-fund', taxableGain: 77 };
  report.lots[3] = { ...report.lots[3], status: 'Missing EUR rate', cost: null, proceeds: null, gain: null, taxableGain: null };
  const rows = pdfSummary(report).trades;
  expect(rows.find(row => row.instrument === 'stock' && row.status === 'Included')).toMatchObject({ count: 2, cost: 850, proceeds: 1190, gain: 340 });
  expect(rows.find(row => row.instrument === 'equity-fund')).toMatchObject({ gain: 110, taxableGain: 77 });
  expect(rows.find(row => row.status === 'Missing EUR rate')?.gain).toBeNull();
});

it('groups cash payments and refunds without hiding incomplete conversion, unposted fees or unallocated charges', () => {
  const report = sampleTaxReport('germany');
  const activities = [cashActivity('dividend', 'DIV', 10, { symbol: 'EXM' }),
    cashActivity('tax-1', 'DIVNRA', -1.5), cashActivity('tax-2', 'DIVNRA', -.5, { date: '2026-03-30' }),
    cashActivity('fee', 'FEE', -40, { description: 'Outgoing wire fee' }), cashActivity('refund', 'FEE', 5, { description: 'Outgoing wire fee refund' }),
    cashActivity('pending', 'FEE', -5, { description: 'Outgoing wire fee', status: 'pending' }),
    cashActivity('unmatched', 'FEE', -1, { subtype: 'REG' }), cashActivity('old-buy', 'FEE', -2, { date: '2025-03-31', subtype: 'CAT' })];
  report.cashActivities.rows = cashTaxRows(activities, 2026, 'germany', {}, { '2026-03-31': { date: '2026-03-31', rate: .8, source: 'ECB' } });
  cashIncome(report.cashActivities.rows, 'germany');
  report.cashActivities.fees = allocateTradeFees(activities, []).rows;
  const summary = pdfSummary(report);
  expect(summary.dividends[0]).toMatchObject({ count: 1, amount: 8, taxable: 8 });
  expect(summary.withholding[0]).toMatchObject({ count: 2, usd: 2, amount: null, candidate: null, review: 1 });
  expect(summary.fees.find(row => row.category === 'Transfer fee' && row.status === 'executed')).toMatchObject({ count: 2, usd: 35, amount: 28 });
  expect(summary.fees.find(row => row.status === 'pending')).toMatchObject({ count: 1, usd: 5 });
  expect(summary.fees.find(row => row.category === 'Trading fee')).toMatchObject({ count: 1, treatment: 'Unallocated; review' });
  expect(summary.fees.every(row => row.month.startsWith('2026'))).toBe(true);
});

it('keeps unresolved quantities separate from realized gains and sums remaining rather than original sale quantities', () => {
  const report = sampleTaxReport();
  const fill = tradingFill('unsupported-source-id', 'sell', 10, 100);
  report.unsupportedFills = [fill, { ...fill, id: 'another-source-id' }];
  report.salesWithoutPriorBuy = [{ fill, qty: 2 }, { fill: { ...fill, id: 'partial' }, qty: 3 }];
  const summary = pdfSummary(report);
  expect(summary.unsupported).toEqual([{ symbol: 'EXM', side: 'sell', count: 2, qty: 20 }]);
  expect(summary.unmatched).toEqual([{ symbol: 'EXM', count: 2, qty: 5 }]);
  expect(summary.trades[0].gain).toBe(200);
});
