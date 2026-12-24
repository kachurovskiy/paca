export interface TaxInputs {
  shortRate: string; longRate: string; interestRate: string; shortLoss: string; longLoss: string;
  shortAdjustment: string; longAdjustment: string; separate: boolean;
  joint: boolean; allowanceUsed: string; stockLoss: string; otherLoss: string;
  germanyAdjustment: string; germanyOtherAdjustment: string; church: '0' | '8' | '9';
}
export const defaultInputs = (): TaxInputs => ({ shortRate: '24', longRate: '15', interestRate: '24', shortLoss: '0', longLoss: '0',
  shortAdjustment: '0', longAdjustment: '0', separate: false,
  joint: false, allowanceUsed: '0', stockLoss: '0', otherLoss: '0', germanyAdjustment: '0', germanyOtherAdjustment: '0', church: '0' });
export function amount(value: string, min = 0, max = 1e12): number | null {
  if (!/^-?(?:\d+(?:\.\d*)?|\.\d+)$/.test(value.trim())) return null;
  const result = Number(value);
  return Number.isFinite(result) && result >= min && result <= max ? result : null;
}
export const cents = (value: number): number => Math.round((value + Number.EPSILON) * 100) / 100;
export function usEstimate(shortGain: number, longGain: number, inputs: TaxInputs, interestIncome = 0) {
  if (!Number.isFinite(shortGain) || !Number.isFinite(longGain) || !Number.isFinite(interestIncome) || interestIncome < 0) return null;
  const ir = amount(inputs.interestRate, 0, 100);
  const sr = amount(inputs.shortRate, 0, 100), lr = amount(inputs.longRate, 0, 100);
  const sl = amount(inputs.shortLoss), ll = amount(inputs.longLoss);
  const sa = amount(inputs.shortAdjustment, -1e12), la = amount(inputs.longAdjustment, -1e12);
  if (sr === null || lr === null || ir === null || sl === null || ll === null || sa === null || la === null) return null;
  let shortNet = shortGain + sa - sl, longNet = longGain + la - ll;
  if (shortNet < 0 && longNet > 0) { const offset = Math.min(-shortNet, longNet); shortNet += offset; longNet -= offset; }
  if (longNet < 0 && shortNet > 0) { const offset = Math.min(-longNet, shortNet); shortNet -= offset; longNet += offset; }
  const loss = Math.max(0, -shortNet - longNet), deduction = Math.min(loss, inputs.separate ? 1500 : 3000);
  const interestTax = cents(interestIncome * ir / 100), capitalTax = cents(Math.max(0, shortNet) * sr / 100 + Math.max(0, longNet) * lr / 100);
  return { shortNet, longNet, interestIncome, interestTax, capitalTax, taxable: Math.max(0, shortNet) + Math.max(0, longNet) + interestIncome,
    tax: cents(capitalTax + interestTax),
    deduction, remainingLoss: Math.max(0, loss - deduction) };
}
export function germanEstimate(stockGain: number, inputs: TaxInputs, otherGain = 0) {
  if (!Number.isFinite(stockGain) || !Number.isFinite(otherGain)) return null;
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
  const capital = taxable / (4 + Number(inputs.church) / 100);
  const solidarity = capital * .055, church = capital * Number(inputs.church) / 100;
  return { net, stockNet, otherNet, taxable, allowanceApplied, remainingLoss: Math.max(0, -stockNet), remainingOtherLoss: Math.max(0, -net),
    capital: cents(capital), solidarity: cents(solidarity), church: cents(church),
    tax: cents(cents(capital) + cents(solidarity) + cents(church)) };
}
