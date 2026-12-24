import type { NameChangeReads } from '../broker/capabilities';
import { isNameChangeActivity, type NameChangeActivity } from '../core/name-change';
import type { Vault } from '../core/vault';
import { TaxActivityImport } from './activity-import';

export class TaxNameChanges extends TaxActivityImport<NameChangeActivity> {
  constructor(reads: NameChangeReads, vault: Pick<Vault, 'get' | 'set'>, environment: string, accountId: string, now = Date.now) {
    super(options => reads.getNameChangeActivities(options), vault, JSON.stringify(['tax-name-changes-v1', environment, accountId]), 'Name changes', isNameChangeActivity, now);
  }
}
