import type { InterestReads } from '../broker/capabilities';
import { interestPaymentDate, isInterestActivity, type InterestActivity } from '../core/cash-interest';
import type { Vault } from '../core/vault';
import type { FxRate, FxRates, TaxApproach } from './ledger';
import { TaxActivityImport } from './activity-import';

/** Paid cash interest is cached separately from dividends and expenses. */
export class TaxInterest extends TaxActivityImport<InterestActivity> {
  constructor(reads: InterestReads, vault: Pick<Vault, 'get' | 'set'>, environment: string, accountId: string, now = Date.now) {
    super(options => reads.getInterestActivities(options), vault, JSON.stringify(['tax-interest-v1', environment, accountId]), 'Interest', isInterestActivity, now);
  }
}

export interface InterestRow extends InterestActivity {
  paymentDate: string; amount: number | null; fx?: FxRate;
  treatment: 'Included' | 'Missing EUR rate' | 'Review debit' | 'Review withholding' | 'Review status' | 'Zero amount';
}
export function interestRows(activities: readonly InterestActivity[], year: number, approach: TaxApproach, rates: FxRates): InterestRow[] {
  return activities.filter(item => Number(interestPaymentDate(item.date)?.slice(0, 4)) === year).map(item => {
    const paymentDate = interestPaymentDate(item.date)!, fx = approach === 'germany' ? rates[paymentDate] : undefined;
    const validFx = !!fx && Number.isFinite(fx.rate) && fx.rate > 0;
    let treatment: InterestRow['treatment'] = item.status !== 'executed' ? 'Review status' : item.type !== 'INT' ? 'Review withholding'
      : item.amountUsd < 0 ? 'Review debit' : item.amountUsd === 0 ? 'Zero amount' : 'Included';
    if (treatment === 'Included' && approach === 'germany' && !validFx) treatment = 'Missing EUR rate';
    return { ...item, paymentDate, treatment, fx, amount: approach === 'us' ? item.amountUsd : validFx ? item.amountUsd * fx!.rate : null };
  }).sort((a, b) => a.paymentDate.localeCompare(b.paymentDate) || a.id.localeCompare(b.id));
}
