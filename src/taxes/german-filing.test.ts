import { describe, expect, it } from 'vitest';
import { germanFilingGuide, germanFormLines } from './german-filing';
import { sampleTaxReport } from './report-test-fixtures';
import { cashIncome, cashTaxRows } from './cash-income';
import { cashActivity } from './cash-test-fixtures';
import { germanEstimate } from './calculation';
import { resolveInstrument } from './classification';

describe('German form-entry amounts', () => {
  it.each([2023, 2024, 2025, 2026])('maps the assessment year %i, not the export year', year => {
    const report = sampleTaxReport('germany'); report.year = year;
    const guide = germanFilingGuide(report);
    expect(guide.rows.find(row => row.id === 'income')?.field).toBe(`Anlage KAP\nZeile ${year === 2026 ? 16 : 19}`);
    expect(guide.rows.find(row => row.id === 'credit')?.field).toBe(`Anlage KAP\nZeile ${year === 2026 ? 43 : 41}`);
    expect(guide.rows.find(row => row.id === 'stock-gains')?.field).toBe(`Anlage KAP\nZeile ${year === 2026 ? 17 : 20}`);
    expect(guide.rows.find(row => row.id === 'other-losses')?.field).toBe(`Anlage KAP\nZeile ${year === 2026 ? 18 : 22}`);
    expect(guide.rows.find(row => row.id === 'stock-losses')?.field).toBe(`Anlage KAP\nZeile ${year === 2026 ? 19 : 23}`);
    expect(guide.source?.url).toContain(`_${year}`);
  });
  it('does not invent field numbers for unknown form years', () => {
    expect(germanFormLines(2027)).toBeNull();
    const report = sampleTaxReport('germany'); report.year = 2027;
    expect(germanFilingGuide(report).rows.every(row => row.field === 'Formular prüfen')).toBe(true);
  });
  it('separates positive and negative lots before carryforwards, adjustments and exemptions', () => {
    const report = sampleTaxReport('germany', 5);
    report.lots = report.lots.map((lot, i) => ({ ...lot, gain: [150, -100, 40, -20, 200][i],
      taxableGain: [150, -100, 40, -20, 140][i], instrument: i < 2 ? 'stock' : i < 4 ? 'other' : 'equity-fund' }));
    report.cashInterest.total = 25;
    report.inputs.stockLoss = '1000'; report.inputs.otherLoss = '250'; report.inputs.germanyAdjustment = '-50';
    report.estimate = germanEstimate(50, report.inputs, 185);
    const guide = germanFilingGuide(report), values = Object.fromEntries(guide.rows.map(row => [row.id, row.amount]));
    expect(values).toMatchObject({ income: 95, 'stock-gains': 150, 'stock-losses': 100, 'other-losses': 20, 'equity-fund-sales': 200, advance: null });
    expect(guide.notes.join(' ')).toContain('Manuelle Nettoanpassungen');
  });
  it('keeps negative net income and does not net stock gains against stock losses in the detail fields', () => {
    const report = sampleTaxReport('germany', 2);
    report.lots[0].gain = 100; report.lots[1].gain = -500;
    const values = Object.fromEntries(germanFilingGuide(report).rows.map(row => [row.id, row.amount]));
    expect(values).toMatchObject({ income: -400, 'stock-gains': 100, 'stock-losses': 500 });
  });
  it('includes gross distributions in the right fund fields and credits before the annual cap', () => {
    const report = sampleTaxReport('germany', 0);
    report.cashActivities.rows = cashTaxRows([
      cashActivity('stock', 'DIV', 10, { symbol: 'S' }), cashActivity('equity', 'DIV', 100, { symbol: 'E' }),
      cashActivity('mixed', 'DIV', 50, { symbol: 'M' }), cashActivity('other', 'DIV', 20, { symbol: 'F' }),
      cashActivity('tax', 'DIVNRA', -20, { symbol: 'E' }), cashActivity('refund', 'DIVNRA', 10, { symbol: 'E' }),
    ], 2026, 'germany', { S: 'stock', E: 'equity-fund', M: 'mixed-fund', F: 'fund' }, { '2026-03-31': { date: '2026-03-31', rate: .8, source: 'ECB' } });
    const income = cashIncome(report.cashActivities.rows, 'germany');
    report.cashActivities.totals = { ...income, feesPaid: { trading: 0, transfer: 0, other: 0 } };
    report.inputs.allowanceUsed = '0'; report.estimate = germanEstimate(0, report.inputs, income.taxableDividends, income.foreignCredit);
    expect(report.estimate?.foreignTaxCredit).toBe(0);
    const guide = germanFilingGuide(report), values = Object.fromEntries(guide.rows.map(row => [row.id, row.amount]));
    expect(values).toMatchObject({ income: 8, 'equity-fund-dividends': 80, 'mixed-fund-dividends': 40, 'fund-dividends': 16 });
    expect(values.credit).toBeCloseTo(5.6); // Net withholding 8 EUR, reduced by 30%, not by the annual cap.
    expect(guide.rows.find(row => row.id === 'fund-dividends')?.field).toBe('Anlage KAP-INV\nZeile 8');
    expect(guide.notes.join(' ')).toContain('vorläufig als sonstige');
  });
  it('automatically assigns fund shorts to KAP and long fund sales to KAP-INV exactly once', () => {
    const report = sampleTaxReport('germany', 2);
    report.lots[0].instrument = 'fund'; report.lots[0].direction = 'short';
    report.lots[1].instrument = 'fund';
    const guide = germanFilingGuide(report);
    expect(guide.rows.find(row => row.id === 'income')).toMatchObject({ amount: 110, field: 'Anlage KAP\nZeile 16' });
    expect(guide.rows.find(row => row.id === 'fund-sales')).toMatchObject({ field: 'Anlage KAP-INV\nZeile 26', amount: 110 });
    expect(guide.rows.some(row => row.id === 'fund-shorts')).toBe(false);
    expect(guide.notes.join(' ')).toContain('Automatische Berechnungsannahmen');
  });
  it('includes trust products and fund shorts in KAP without changing the estimate or requiring classification review', () => {
    const report = sampleTaxReport('germany', 3);
    report.lots = report.lots.map((lot, i) => ({ ...lot, symbol: ['IBIT', 'SPY', 'NORMAL'][i], instrument: i === 1 ? 'fund' : 'other', direction: 'short' }));
    report.classifications = { IBIT: resolveInstrument(undefined, undefined, { symbol: 'IBIT', year: 2026 }) };
    // Older exported reports may still carry review metadata; it must not omit income.
    Object.assign(report.classifications.IBIT, { filingReview: 'Legacy product review flag' });
    const estimate = report.estimate;
    const guide = germanFilingGuide(report);
    expect(guide.rows.find(row => row.id === 'income')?.amount).toBe(330);
    expect(guide.rows.every(row => row.field.startsWith('Anlage '))).toBe(true);
    expect(guide.rows.some(row => /fund-shorts|product-review/.test(row.id))).toBe(false);
    expect(report.estimate).toBe(estimate);
    report.completeHistory = false;
    expect(germanFilingGuide(report).rows.every(row => row.amount === null)).toBe(true);
  });
  it('includes automatically classified product distributions and matched withholding in their form fields', () => {
    const report = sampleTaxReport('germany', 0);
    report.classifications = { IBIT: resolveInstrument(undefined, undefined, { symbol: 'IBIT', year: 2026 }) };
    report.cashActivities.rows = cashTaxRows([
      cashActivity('div', 'DIV', 100, { symbol: 'IBIT' }), cashActivity('tax', 'DIVNRA', -15),
    ], 2026, 'germany', { IBIT: 'other' }, { '2026-03-31': { date: '2026-03-31', rate: .8, source: 'ECB' } });
    report.cashActivities.totals = { ...cashIncome(report.cashActivities.rows, 'germany'), feesPaid: { trading: 0, transfer: 0, other: 0 } };
    const values = Object.fromEntries(germanFilingGuide(report).rows.map(row => [row.id, row.amount]));
    expect(values).toMatchObject({ income: 80, credit: 12 });
  });
  it('keeps fund-short losses in the other-loss detail even for equity and mixed fund classifications', () => {
    const report = sampleTaxReport('germany', 4);
    report.lots = report.lots.map((lot, i) => ({ ...lot, instrument: i % 2 ? 'mixed-fund' : 'equity-fund',
      direction: i < 3 ? 'short' : 'long', gain: [150, -100, -.17, 200][i] }));
    const values = Object.fromEntries(germanFilingGuide(report).rows.map(row => [row.id, row.amount]));
    expect(values.income).toBeCloseTo(49.83);
    expect(values['other-losses']).toBeCloseTo(100.17);
    expect(values['stock-gains']).toBe(0); expect(values['stock-losses']).toBe(0);
    expect(values['mixed-fund-sales']).toBe(200);
    expect(values['equity-fund-sales']).toBeUndefined();
    expect(values.income! + values['mixed-fund-sales']!).toBeCloseTo(report.lots.reduce((total, lot) => total + lot.gain!, 0));
  });
  it('flags uncalculated advance income even for held funds with no sale or distribution', () => {
    const report = sampleTaxReport('germany', 0); report.instruments = { HELD: 'equity-fund' };
    expect(germanFilingGuide(report).rows.find(row => row.id === 'advance')).toMatchObject({ amount: null, field: 'Anlage KAP-INV\nZeile 9–13' });
  });
  it('does not present a partial withholding credit when cash conversion dates are missing', () => {
    const report = sampleTaxReport('germany'); report.cashActivities.totals!.missingDates = ['2026-03-31'];
    expect(germanFilingGuide(report).rows.find(row => row.id === 'credit')?.amount).toBeNull();
  });
  it.each(['history', 'interest', 'cash', 'fx'] as const)('leaves unavailable %s coverage unknown', source => {
    const report = sampleTaxReport('germany');
    if (source === 'history') report.completeHistory = false;
    if (source === 'interest') report.cashInterest.complete = false;
    if (source === 'cash') report.cashActivities.complete = false;
    if (source === 'fx') report.lots[0].gain = null;
    const guide = germanFilingGuide(report);
    expect(guide.ready).toBe(false); expect(guide.rows.every(row => row.amount === null)).toBe(true);
  });
  it('marks year-to-date and stale imports as interim, even after a later export', () => {
    const report = sampleTaxReport('germany');
    expect(germanFilingGuide(report)).toMatchObject({ interim: true, asOf: '17.9.2026' });
    report.generatedAt = '2027-02-01T10:00:00Z';
    expect(germanFilingGuide(report).interim).toBe(true);
    report.historyCheckedAt = report.cashActivities.checkedAt = report.cashInterest.checkedAt = Date.parse(report.generatedAt);
    expect(germanFilingGuide(report)).toMatchObject({ interim: false, asOf: '1.2.2027' });
  });
});
