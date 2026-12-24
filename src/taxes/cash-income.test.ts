import { expect, it } from 'vitest';
import { cashActivity as activity } from './cash-test-fixtures';
import { cashIncome, cashTaxRows } from './cash-income';
import { defaultInputs, germanEstimate, usEstimate } from './calculation';

const dividend = () => activity('dividend', 'DIV', 10.64, { description: 'Dividend from EXM' });
const withheld = (amount = -1.59) => activity('withholding', 'DIVNRA', amount, { description: 'DIV tax withholding on $10.64 at 15% for tax country DEU; w8w9: w8' });
const rates = { '2026-03-31': { rate: .8, date: '2026-03-31', source: 'ECB' as const } };
it('counts gross dividends and applies the supplied withholding example as a tax credit, never as an income deduction', () => {
  const rows = cashTaxRows([dividend(), withheld()], 2026, 'germany', {}, rates), income = cashIncome(rows, 'germany');
  expect(rows[0].symbol).toBe('EXM'); expect(income.grossDividends).toBeCloseTo(8.512); expect(income.taxableDividends).toBeCloseTo(8.512);
  expect(income.withholding).toBeCloseTo(1.272); expect(income.foreignCredit).toBeCloseTo(1.272);
  expect(rows[1].matchedDividendId).toBe('dividend'); expect(rows[1].creditCandidate).toBeCloseTo(1.272);
  const estimate = germanEstimate(-100, { ...defaultInputs(), allowanceUsed: '1000' }, income.taxableDividends, income.foreignCredit)!;
  expect(estimate).toMatchObject({ capital: .86, solidarity: .05, tax: .91, foreignTaxCredit: 1.27, remainingLoss: 100 });
  expect(estimate.taxBeforeCredit).toBe(2.25);
});
it('caps credits at the treaty amount, selected fund exemption and available tax', () => {
  const income = cashIncome(cashTaxRows([dividend(), withheld(-3.192)], 2026, 'germany', { EXM: 'equity-fund' }, rates), 'germany');
  expect(income.taxableDividends).toBeCloseTo(8.512 * .7); expect(income.foreignCredit).toBeCloseTo(8.512 * .15 * .7);
  expect(germanEstimate(0, defaultInputs(), income.taxableDividends, income.foreignCredit)).toMatchObject({ tax: 0, foreignTaxCredit: 0, unusedForeignTax: .89 });
  const church = germanEstimate(0, { ...defaultInputs(), allowanceUsed: '1000', church: '9' }, 100, 15)!;
  expect(church.capital).toBeCloseTo(40 / 4.09, 2); expect(church.tax).toBeCloseTo(church.capital + church.church + church.solidarity, 2);
  expect(germanEstimate(0, { ...defaultInputs(), allowanceUsed: '1000' }, 100, 100)).toMatchObject({ foreignTaxCredit: 25, unusedForeignTax: 75, tax: 0 });
});
it('nets refunds and caps multiple withholding entries for one dividend without double credit', () => {
  const rows = cashTaxRows([dividend(), withheld(), { ...withheld(-1.59), id: 'additional' }], 2026, 'germany', {}, rates);
  expect(cashIncome(rows, 'germany').foreignCredit).toBeCloseTo(8.512 * .15);
  const refund = { ...withheld(.59), id: 'refund' };
  expect(cashIncome(cashTaxRows([dividend(), withheld(), refund], 2026, 'germany', {}, rates), 'germany').foreignCredit).toBeCloseTo(.8);
  expect(cashIncome(cashTaxRows([dividend(), withheld(), { ...refund, date: '2026-04-01' }], 2026, 'germany', {}, {
    ...rates, '2026-04-01': { rate: .8, date: '2026-04-01', source: 'manual' },
  }), 'germany').foreignCredit).toBeCloseTo(.8);
});
it('does not claim ambiguous, unposted, excluded or missing-rate dividend credits', () => {
  const duplicate = { ...dividend(), id: 'other-dividend', symbol: 'OTHER' };
  const rows = cashTaxRows([dividend(), duplicate, withheld()], 2026, 'germany', {}, rates);
  expect(cashIncome(rows, 'germany').foreignCredit).toBe(0); expect(rows.find(row => row.id === 'withholding')?.creditReason).toContain('uniquely');
  expect(cashIncome(cashTaxRows([dividend(), withheld()], 2026, 'germany', { EXM: 'exclude' }, rates), 'germany')).toMatchObject({ grossDividends: 0, foreignCredit: 0 });
  expect(cashIncome(cashTaxRows([dividend(), { ...withheld(), status: 'pending' }], 2026, 'germany', {}, rates), 'germany').withholding).toBe(0);
  expect(cashIncome(cashTaxRows([dividend(), withheld()], 2026, 'germany', {}, {}), 'germany').missingDates).toEqual(['2026-03-31']);
});
it('separates US ordinary/qualified dividends, capital distributions and tax payments', () => {
  const rows = cashTaxRows([activity('ordinary', 'DIV', 100), activity('long', 'DIVCGL', 50), activity('short-distribution', 'DIVCGS', 20),
    activity('tax-free', 'DIVTXEX', 30), activity('return-capital', 'DIVROC', 40), activity('federal', 'WH', -10, { subtype: 'FWH' }),
    activity('state', 'WH', -5, { subtype: 'SWH' }), activity('foreign', 'DIVFT', -3)], 2026, 'us', {}, {});
  const income = cashIncome(rows, 'us');
  expect(income).toMatchObject({ ordinaryDividends: 120, capitalDistributions: 50, grossDividends: 200, withholding: 18, federalWithholding: 10 });
  const estimate = usEstimate(-1000, income.capitalDistributions, { ...defaultInputs(), qualifiedDividends: '100' }, 0, income.ordinaryDividends, income.federalWithholding)!;
  expect(estimate).toMatchObject({ capitalTax: 0, dividendTax: 19.8, tax: 19.8, withholdingApplied: 10, remainingTax: 9.8, deduction: 950 });
  expect(usEstimate(0, 0, defaultInputs(), 0, 10, 20)).toMatchObject({ tax: 2.4, remainingTax: 0, excessWithholding: 17.6 });
  expect(usEstimate(0, 0, { ...defaultInputs(), qualifiedDividends: '101' }, 0, 100)).toBeNull();
  expect(cashIncome(cashTaxRows([activity('de-taxable', 'DIVTXEX', 30)], 2026, 'germany', {}, rates), 'germany').taxableDividends).toBe(24);
});
