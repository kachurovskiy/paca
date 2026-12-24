export interface TaxInputs {
  shortRate: string; longRate: string; interestRate: string; dividendRate: string; qualifiedDividends: string; shortLoss: string; longLoss: string;
  shortAdjustment: string; longAdjustment: string; separate: boolean;
  joint: boolean; allowanceUsed: string; stockLoss: string; otherLoss: string;
  germanyAdjustment: string; germanyOtherAdjustment: string; church: '0' | '8' | '9';
}
export const defaultInputs = (): TaxInputs => ({ shortRate: '24', longRate: '15', interestRate: '24', dividendRate: '24', qualifiedDividends: '0', shortLoss: '0', longLoss: '0',
  shortAdjustment: '0', longAdjustment: '0', separate: false,
  joint: false, allowanceUsed: '0', stockLoss: '0', otherLoss: '0', germanyAdjustment: '0', germanyOtherAdjustment: '0', church: '0' });
export function amount(value: string, min = 0, max = 1e12): number | null {
  if (!/^-?(?:\d+(?:\.\d*)?|\.\d+)$/.test(value.trim())) return null;
  const result = Number(value);
  return Number.isFinite(result) && result >= min && result <= max ? result : null;
}
export const cents = (value: number): number => Math.round((value + Number.EPSILON) * 100) / 100;
export function usEstimate(shortGain: number, longGain: number, inputs: TaxInputs, interestIncome = 0, dividends = 0, withholding = 0) {
  if (![shortGain, longGain, interestIncome, dividends, withholding].every(Number.isFinite) || interestIncome < 0 || withholding < 0) return null;
  const dr = amount(inputs.dividendRate, 0, 100), qualified = amount(inputs.qualifiedDividends, 0, Math.max(0, dividends));
  const ir = amount(inputs.interestRate, 0, 100);
  const sr = amount(inputs.shortRate, 0, 100), lr = amount(inputs.longRate, 0, 100);
  const sl = amount(inputs.shortLoss), ll = amount(inputs.longLoss);
  const sa = amount(inputs.shortAdjustment, -1e12), la = amount(inputs.longAdjustment, -1e12);
  if (sr === null || lr === null || ir === null || dr === null || qualified === null || sl === null || ll === null || sa === null || la === null) return null;
  let shortNet = shortGain + sa - sl, longNet = longGain + la - ll;
  if (shortNet < 0 && longNet > 0) { const offset = Math.min(-shortNet, longNet); shortNet += offset; longNet -= offset; }
  if (longNet < 0 && shortNet > 0) { const offset = Math.min(-longNet, shortNet); shortNet -= offset; longNet += offset; }
  const loss = Math.max(0, -shortNet - longNet), deduction = Math.min(loss, inputs.separate ? 1500 : 3000);
  const interestTax = cents(interestIncome * ir / 100), capitalTax = cents(Math.max(0, shortNet) * sr / 100 + Math.max(0, longNet) * lr / 100);
  const dividendTax = cents((Math.max(0, dividends) - qualified) * dr / 100 + qualified * lr / 100);
  const tax = cents(capitalTax + interestTax + dividendTax), withholdingApplied = Math.min(tax, cents(withholding));
  return { shortNet, longNet, interestIncome, interestTax, capitalTax, dividendTax, dividends, taxable: Math.max(0, shortNet) + Math.max(0, longNet) + interestIncome + Math.max(0, dividends),
    tax, withholdingApplied, remainingTax: cents(tax - withholdingApplied), excessWithholding: cents(Math.max(0, withholding - tax)),
    deduction, remainingLoss: Math.max(0, loss - deduction) };
}
export function germanEstimate(stockGain: number, inputs: TaxInputs, otherGain = 0, foreignTaxCredit = 0) {
  if (![stockGain, otherGain, foreignTaxCredit].every(Number.isFinite) || foreignTaxCredit < 0) return null;
  const allowance = inputs.joint ? 2000 : 1000;
  const used = amount(inputs.allowanceUsed, 0, allowance), carried = amount(inputs.stockLoss);
  const adjustment = amount(inputs.germanyAdjustment, -1e12);
  const generalLoss = amount(inputs.otherLoss), otherAdjustment = amount(inputs.germanyOtherAdjustment, -1e12);
  if (used === null || carried === null || adjustment === null || generalLoss === null || otherAdjustment === null || !['0', '8', '9'].includes(inputs.church)) return null;
  const stockNet = stockGain + adjustment - carried, otherNet = otherGain + otherAdjustment - generalLoss;
  // Share losses stay in their own pool. General investment losses may offset
  // remaining positive share gains; apply the allowance once to the result.
  const net = Math.max(0, stockNet) + otherNet, available = allowance - used;
  const allowanceApplied = Math.min(Math.max(0, net), available), taxable = Math.max(0, net - available);
  // EStG 32d(1): church tax deductibility reduces the capital-income tax base.
  const creditApplied = Math.min(foreignTaxCredit, taxable / 4);
  const before = taxable / (4 + Number(inputs.church) / 100);
  const capital = (taxable - 4 * creditApplied) / (4 + Number(inputs.church) / 100);
  const solidarity = capital * .055, church = capital * Number(inputs.church) / 100;
  return { net, stockNet, otherNet, taxable, allowanceApplied, remainingLoss: Math.max(0, -stockNet), remainingOtherLoss: Math.max(0, -net),
    foreignTaxCredit: cents(creditApplied), unusedForeignTax: cents(foreignTaxCredit - creditApplied),
    taxBeforeCredit: cents(cents(before) + cents(before * .055) + cents(before * Number(inputs.church) / 100)),
    capital: cents(capital), solidarity: cents(solidarity), church: cents(church),
    tax: cents(cents(capital) + cents(solidarity) + cents(church)) };
}
