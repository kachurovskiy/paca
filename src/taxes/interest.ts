import type { InterestReads } from '../broker/capabilities';
import { interestPaymentDate, isInterestActivity, type InterestActivity } from '../core/cash-interest';
import type { Vault } from '../core/vault';
import type { FxRate, FxRates, TaxApproach } from './ledger';
import { saveTaxRecord } from './preferences';

interface InterestModel { activities: InterestActivity[]; complete: boolean; loading: boolean; checkedAt?: number; error: string }
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

/** Small, fully paginated payment history, encrypted and isolated by account/environment. */
export class TaxInterest {
  model: InterestModel = { activities: [], complete: false, loading: false, error: '' };
  private readonly key: string;
  private readonly lifetime = new AbortController();
  private request?: Promise<void>;
  private listeners = new Set<() => void>();
  constructor(private readonly reads: InterestReads, private readonly vault: Pick<Vault, 'get' | 'set'>,
    environment: string, accountId: string, private readonly now = Date.now) {
    this.key = JSON.stringify(['tax-interest-v1', environment, accountId]);
    const all = vault.get('taxes'), saved = object(all) ? all[this.key] : undefined;
    if (object(saved) && saved.version === 1 && Array.isArray(saved.activities) && saved.activities.every(isInterestActivity)
      && new Set(saved.activities.map(item => item.id)).size === saved.activities.length
      && typeof saved.checkedAt === 'number' && Number.isFinite(saved.checkedAt) && saved.checkedAt > 0 && saved.checkedAt <= this.now()) {
      this.model = { ...this.model, activities: saved.activities, checkedAt: saved.checkedAt, complete: true };
    }
  }
  subscribe(listener: () => void): () => void { this.listeners.add(listener); return () => this.listeners.delete(listener); }
  private publish(patch: Partial<InterestModel>) {
    if (this.lifetime.signal.aborted) return;
    this.model = { ...this.model, ...patch }; for (const listener of this.listeners) listener();
  }
  load(refresh = false): Promise<void> {
    if (this.request) return this.request;
    if (this.lifetime.signal.aborted || (!refresh && !this.model.error && this.model.checkedAt
      && this.now() >= this.model.checkedAt && this.now() - this.model.checkedAt < 86400000)) return Promise.resolve();
    this.request = this.import().finally(() => { this.request = undefined; });
    return this.request;
  }
  private async import(): Promise<void> {
    this.publish({ loading: true, error: '' });
    try {
      const activities: InterestActivity[] = [], ids = new Set<string>(), cursors = new Set<string>();
      let pageToken: string | undefined;
      do {
        const page = await this.reads.getInterestActivities({ pageToken, signal: this.lifetime.signal });
        this.lifetime.signal.throwIfAborted();
        for (const item of page.activities) {
          if (!isInterestActivity(item) || ids.has(item.id)) throw new Error('Interest history contains invalid or repeated entries. Retry the import.');
          ids.add(item.id); activities.push(item);
        }
        const next = page.nextPageToken;
        if (next !== null && (!page.activities.length || next !== page.activities.at(-1)!.id || cursors.has(next))) {
          throw new Error('Interest history pagination did not advance. Retry the import.');
        }
        if (next) cursors.add(next);
        pageToken = next ?? undefined;
      } while (pageToken);
      const checkedAt = this.now();
      this.publish({ activities, checkedAt, complete: true });
      try { await saveTaxRecord(this.vault, this.key, { version: 1, activities, checkedAt }); }
      catch { this.publish({ error: 'Interest is included but could not be saved on this device. Refresh interest to retry.' }); }
    } catch (error) {
      this.publish({ error: `${error instanceof Error ? error.message : 'Interest import failed.'}${this.model.complete ? ' Showing the last complete import.' : ' Interest coverage is unknown.'}` });
    } finally { this.publish({ loading: false }); }
  }
  dispose(): void { this.lifetime.abort(); this.listeners.clear(); }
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
