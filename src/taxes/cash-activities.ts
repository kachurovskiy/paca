import type { TaxCashReads } from '../broker/capabilities';
import { isCashActivity, type CashActivity } from '../core/cash-activity';
import type { Vault } from '../core/vault';
import { TaxActivityImport } from './activity-import';

export class TaxCashActivities extends TaxActivityImport<CashActivity> {
  constructor(reads: TaxCashReads, vault: Pick<Vault, 'get' | 'set'>, environment: string, accountId: string, now = Date.now) {
    super(options => reads.getTaxCashActivities(options), vault, JSON.stringify(['tax-cash-v1', environment, accountId]), 'Dividends, fees and withholding', isCashActivity, now);
  }
}
