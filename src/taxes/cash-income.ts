import { dividendSymbol, dividendTypes, withholdingTypes, type CashActivity } from '../core/cash-activity';
import { interestPaymentDate, type InterestActivity } from '../core/cash-interest';
import type { FxRate, FxRates, Instrument, TaxApproach } from './ledger';
import type { FeeEvidence } from './fees';

export interface CashTaxRow {
  id: string; type: string; date: string; paymentDate: string; amountUsd: number; description: string; symbol: string;
  subtype: string; status: string; amount: number | null; fx?: FxRate; instrument: Instrument;
  treatment: string; taxableDividend: number | null; exemption: number;
  matchedDividendId?: string; creditCandidate: number; creditReason: string;
}
export function cashTaxRows(activities: readonly (CashActivity | InterestActivity)[], year: number, approach: TaxApproach,
  instruments: Record<string, Instrument>, rates: FxRates): CashTaxRow[] {
  return activities.filter(item => Number(interestPaymentDate(item.date)?.slice(0, 4)) === year && item.type !== 'INT').map(item => {
    const paymentDate = interestPaymentDate(item.date)!, fx = approach === 'germany' ? rates[paymentDate] : undefined;
    const symbol = 'subtype' in item ? dividendSymbol(item) : item.symbol;
    const instrument = instruments[symbol] ?? 'other';
    const exemption = approach === 'germany' ? instrument === 'equity-fund' ? .3 : instrument === 'mixed-fund' ? .15 : 0 : 0;
    const amount = approach === 'us' ? item.amountUsd : fx && Number.isFinite(fx.rate) && fx.rate > 0 ? item.amountUsd * fx.rate : item.amountUsd === 0 ? 0 : null;
    const dividend = dividendTypes.has(item.type);
    const treatment = item.status !== 'executed' ? 'Review unposted activity' : dividend
      ? instrument === 'exclude' ? 'Excluded manually' : approach === 'us' && item.type === 'DIVTXEX' ? 'US tax-exempt distribution'
        : amount === null ? 'Missing EUR rate' : 'Included dividend'
      : withholdingTypes.has(item.type) ? 'Tax withheld / refunded'
        : item.type === 'DIVROC' ? 'Return of capital; review cost basis' : 'Cash fee';
    return { ...item, subtype: 'subtype' in item ? item.subtype : '', symbol, paymentDate, fx, amount, instrument, treatment, exemption,
      taxableDividend: treatment === 'Included dividend' ? amount! * (1 - exemption) : null, creditCandidate: 0, creditReason: '' };
  }).sort((a, b) => a.paymentDate.localeCompare(b.paymentDate) || a.id.localeCompare(b.id));
}

/** Keep gross income intact. Withholding reduces tax, never dividend income. */
export function cashIncome(rows: CashTaxRow[], approach: TaxApproach) {
  let ordinaryDividends = 0, capitalDistributions = 0, grossDividends = 0, taxableDividends = 0, withholding = 0, federalWithholding = 0;
  const dividends = rows.filter(row => row.treatment === 'Included dividend');
  grossDividends = rows.filter(row => ['Included dividend', 'US tax-exempt distribution'].includes(row.treatment))
    .reduce((sum, row) => sum + row.amount!, 0);
  for (const row of dividends) {
    taxableDividends += row.taxableDividend!;
    if (row.type === 'DIVCGL' || row.type === 'CGD') capitalDistributions += row.amount!; else ordinaryDividends += row.amount!;
  }
  const withholdings = rows.filter(row => row.status === 'executed' && withholdingTypes.has(row.type));
  const matches = new Map<string, CashTaxRow[]>();
  for (const row of withholdings) {
    row.matchedDividendId = undefined; row.creditCandidate = 0;
    if (row.amount === null) { row.creditReason = 'Missing conversion rate; tax already paid is incomplete.'; continue; }
    withholding -= row.amount;
    const federal = ['DIVNRA', 'DIVTW', 'DIVWH', 'INTNRA', 'INTTW'].includes(row.type)
      || row.type === 'WH' && (row.subtype.toUpperCase() === 'FWH' || /\bfederal\b/i.test(row.description));
    if (federal) federalWithholding -= row.amount;
    row.creditReason = approach === 'us' && federal ? 'US withholding payment; reconcile with Form 1099/1042-S. Excess is shown separately, not claimed as a refund.'
      : 'Review source-country tax, treaty eligibility or refund entitlement; no automatic credit.';
    if (approach !== 'germany' || row.type !== 'DIVNRA') continue;
    // Tax-country fields describe the recipient, not the dividend issuer. Use
    // the US NRA dividend code and disclose the ordinary 15% treaty assumption.
    const statedGross = row.description.match(/\bon\s+\$([\d,]+(?:\.\d+)?)\b/i)?.[1];
    const gross = statedGross ? Number(statedGross.replaceAll(',', '')) : null;
    const candidates = dividends.filter(dividend => dividend.paymentDate === row.paymentDate
      && dividend.amountUsd > 0 && (!row.symbol || dividend.symbol === row.symbol)
      && (gross === null || Math.abs(dividend.amountUsd - gross) < .005));
    if (candidates.length !== 1) { row.creditReason = 'Dividend withholding could not be matched uniquely; review before claiming a credit.'; continue; }
    row.matchedDividendId = candidates[0].id;
    const list = matches.get(candidates[0].id) ?? []; list.push(row); matches.set(candidates[0].id, list);
  }
  let foreignCredit = 0;
  for (const dividend of dividends) {
    const matched = matches.get(dividend.id); if (!matched) continue;
    const paid = Math.max(0, matched.reduce((sum, row) => sum - row.amount!, 0));
    const eligible = Math.min(paid, dividend.amount! * .15) * (1 - dividend.exemption);
    foreignCredit += eligible;
    const charges = matched.filter(row => row.amount! < 0), charged = charges.reduce((sum, row) => sum - row.amount!, 0);
    for (const row of matched) {
      row.creditCandidate = row.amount! < 0 && charged ? eligible * -row.amount! / charged : 0;
      row.creditReason = 'Matched US dividend: 15% treaty ceiling assumed; fund exemption reduces eligible withholding. Refunds are netted; the annual German tax ceiling is applied afterwards.';
    }
  }
  // An unlinked refund must not leave the estimated credit overstated.
  const unmatchedRefunds = withholdings.filter(row => row.type === 'DIVNRA' && !row.matchedDividendId && (row.amount ?? 0) > 0)
    .reduce((sum, row) => sum + row.amount!, 0);
  foreignCredit = Math.max(0, foreignCredit - unmatchedRefunds);
  return { ordinaryDividends, capitalDistributions, grossDividends, taxableDividends, withholding,
    federalWithholding: Math.max(0, federalWithholding), foreignCredit,
    missingDates: [...new Set(rows.filter(row => row.amount === null && row.status === 'executed'
      && (row.treatment === 'Missing EUR rate' || withholdingTypes.has(row.type))).map(row => row.paymentDate))] };
}

export function cashFeeTotals(rows: CashTaxRow[], fees: readonly FeeEvidence[]) {
  const categories = new Map(fees.map(fee => [fee.id, fee.category]));
  const total = (category: FeeEvidence['category']) => {
    const selected = rows.filter(row => row.status === 'executed' && categories.get(row.id) === category);
    return selected.some(row => row.amount === null) ? null : selected.reduce((sum, row) => sum - row.amount!, 0);
  };
  return { trading: total('Trading fee'), transfer: total('Transfer fee'), other: total('Other fee') };
}
