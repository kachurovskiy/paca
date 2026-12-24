import type { Vault } from '../core/vault';
import { saveTaxRecord } from './preferences';

interface ActivityModel<T> { activities: T[]; complete: boolean; loading: boolean; checkedAt?: number; error: string }
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
export type ActivityPageRead<T> = (options?: { pageToken?: string; signal?: AbortSignal }) => Promise<{ activities: T[]; nextPageToken: string | null }>;

/** Publish/cache only complete imports; retain the last complete snapshot on refresh failure. */
export class TaxActivityImport<T extends { id: string }> {
  model: ActivityModel<T> = { activities: [], complete: false, loading: false, error: '' };
  private readonly lifetime = new AbortController();
  private request?: Promise<void>;
  private listeners = new Set<() => void>();
  constructor(private readonly read: ActivityPageRead<T>, private readonly vault: Pick<Vault, 'get' | 'set'>,
    private readonly key: string, private readonly label: string, private readonly valid: (value: unknown) => value is T,
    private readonly now = Date.now) {
    const all = vault.get('taxes'), saved = object(all) ? all[key] : undefined;
    if (object(saved) && saved.version === 1 && Array.isArray(saved.activities) && saved.activities.every(valid)
      && new Set(saved.activities.map(item => item.id)).size === saved.activities.length
      && typeof saved.checkedAt === 'number' && Number.isFinite(saved.checkedAt) && saved.checkedAt > 0 && saved.checkedAt <= now()) {
      this.model = { ...this.model, activities: saved.activities, checkedAt: saved.checkedAt, complete: true };
    }
  }
  subscribe(listener: () => void): () => void { this.listeners.add(listener); return () => this.listeners.delete(listener); }
  private publish(patch: Partial<ActivityModel<T>>) {
    if (this.lifetime.signal.aborted) return;
    this.model = { ...this.model, ...patch }; for (const listener of this.listeners) listener();
  }
  load(refresh = false): Promise<void> {
    if (this.request) return this.request;
    if (this.lifetime.signal.aborted || (!refresh && !this.model.error && this.model.checkedAt
      && this.now() >= this.model.checkedAt && this.now() - this.model.checkedAt < 86400000)) return Promise.resolve();
    this.request = this.import().finally(() => { this.request = undefined; }); return this.request;
  }
  private async import(): Promise<void> {
    this.publish({ loading: true, error: '' });
    try {
      const activities: T[] = [], ids = new Set<string>(), cursors = new Set<string>(); let pageToken: string | undefined;
      do {
        const page = await this.read({ pageToken, signal: this.lifetime.signal }); this.lifetime.signal.throwIfAborted();
        for (const item of page.activities) {
          if (!this.valid(item) || ids.has(item.id)) throw new Error(`${this.label} history contains invalid or repeated entries. Retry the import.`);
          ids.add(item.id); activities.push(item);
        }
        const next = page.nextPageToken;
        if (next !== null && (!page.activities.length || next !== page.activities.at(-1)!.id || cursors.has(next))) throw new Error(`${this.label} history pagination did not advance. Retry the import.`);
        if (next) cursors.add(next); pageToken = next ?? undefined;
      } while (pageToken);
      const checkedAt = this.now(); this.publish({ activities, checkedAt, complete: true });
      try { await saveTaxRecord(this.vault, this.key, { version: 1, activities, checkedAt }); }
      catch { this.publish({ error: `${this.label} is included but could not be saved on this device. Refresh to retry.` }); }
    } catch (error) {
      this.publish({ error: `${error instanceof Error ? error.message : `${this.label} import failed.`}${this.model.complete ? ' Showing the last complete import.' : ` ${this.label} coverage is unknown.`}` });
    } finally { this.publish({ loading: false }); }
  }
  dispose(): void { this.lifetime.abort(); this.listeners.clear(); }
}
