import { describe, expect, it } from 'vitest';
import { defaultInputs, germanEstimate, usEstimate } from './calculation';

describe('US planning estimate', () => {
  it('does not turn nonfinite imported totals into a tax estimate', () => {
    expect(usEstimate(Infinity, 0, defaultInputs())).toBeNull();
    expect(usEstimate(0, NaN, defaultInputs())).toBeNull();
    expect(germanEstimate(Infinity, defaultInputs())).toBeNull();
  });
  it('applies separate scenario rates to positive categories', () => {
    expect(usEstimate(1000, 2000, defaultInputs())).toMatchObject({ tax: 540, taxable: 3000, deduction: 0 });
  });
  it('nets opposite categories after carryforwards and signed adjustments', () => {
    expect(usEstimate(1000, 2000, { ...defaultInputs(), shortLoss: '2500', longAdjustment: '500' }))
      .toMatchObject({ shortNet: 0, longNet: 1000, tax: 150 });
    expect(usEstimate(2000, -1000, defaultInputs())).toMatchObject({ shortNet: 1000, longNet: 0, tax: 240 });
  });
  it('caps potential deductions, without claiming a negative tax bill', () => {
    expect(usEstimate(-2000, -3000, defaultInputs())).toMatchObject({ tax: 0, taxable: 0, deduction: 3000, remainingLoss: 2000 });
    expect(usEstimate(-2000, -3000, { ...defaultInputs(), separate: true })).toMatchObject({ deduction: 1500, remainingLoss: 3500 });
    expect(usEstimate(-200, 0, defaultInputs())).toMatchObject({ deduction: 200, remainingLoss: 0 });
  });
  it.each([{ shortRate: '' }, { longRate: '101' }, { shortLoss: '-1' }, { shortAdjustment: 'Infinity' }, { longLoss: '1e100' }])('refuses invalid draft inputs: %j', patch => {
    expect(usEstimate(100, 100, { ...defaultInputs(), ...patch })).toBeNull();
  });
});
describe('German private stock estimate', () => {
  it('applies remaining allowance after stock losses and includes solidarity', () => {
    expect(germanEstimate(5000, { ...defaultInputs(), stockLoss: '1000', allowanceUsed: '250' }))
      .toEqual({ net: 4000, taxable: 3250, allowanceApplied: 750, remainingLoss: 0, capital: 812.5, solidarity: 44.69, church: 0, tax: 857.19 });
  });
  it('handles joint allowance and retains stock losses without spending the allowance', () => {
    expect(germanEstimate(2500, { ...defaultInputs(), joint: true })).toMatchObject({ taxable: 500, tax: 131.88, allowanceApplied: 2000 });
    expect(germanEstimate(1000, { ...defaultInputs(), stockLoss: '2000' })).toMatchObject({ tax: 0, allowanceApplied: 0, remainingLoss: 1000 });
    expect(germanEstimate(-500, defaultInputs())).toMatchObject({ tax: 0, remainingLoss: 500 });
  });
  it.each(['8', '9'] as const)('deducts church tax in the capital-income formula (%s%%)', church => {
    const result = germanEstimate(11000, { ...defaultInputs(), church })!;
    const capital = 10000 / (4 + Number(church) / 100);
    expect(result.capital).toBeCloseTo(capital, 2); expect(result.church).toBeCloseTo(capital * Number(church) / 100, 2);
    expect(result.solidarity).toBeCloseTo(capital * .055, 2);
    expect(result.tax).toBeCloseTo(result.capital + result.church + result.solidarity, 2);
  });
  it('accepts verified signed gain adjustments and rejects invalid allowance/carryforward inputs', () => {
    expect(germanEstimate(1000, { ...defaultInputs(), germanyAdjustment: '500' })).toMatchObject({ taxable: 500 });
    for (const patch of [{ allowanceUsed: '1001' }, { allowanceUsed: '' }, { stockLoss: '-1' }, { germanyAdjustment: 'NaN' }])
      expect(germanEstimate(10000, { ...defaultInputs(), ...patch })).toBeNull();
  });
});
