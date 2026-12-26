import { accountKey, type AccountScope } from '../core/account';
import type { Database } from '../core/database';
import { activityEntry, type AiActivityEntry } from './activity-types';

export interface AiActivityStorage {load(): Promise<AiActivityEntry[]>; save(entry: AiActivityEntry): Promise<void>}
/** Individual encrypted rows; retaining research results is independent of retaining billing history. */
export class AiActivityStore implements AiActivityStorage {
  private readonly scope: string;
  constructor(private readonly db: Pick<Database, 'getAllFromIndex' | 'put'>, account: AccountScope) {
    this.scope = JSON.stringify(['ai-activity-v1', accountKey(account)]);
  }
  async load() {
    return (await this.db.getAllFromIndex('research', 'scope', this.scope)).map(value => {
      const row = value as {key: string; scope: string; entry: unknown}, entry = activityEntry(row.entry);
      if (row.scope !== this.scope || row.key !== JSON.stringify([this.scope, entry.id])) throw new Error('Invalid AI activity scope.');
      return entry;
    });
  }
  async save(value: AiActivityEntry) {
    const entry = activityEntry(value);
    await this.db.put('research', {key: JSON.stringify([this.scope, entry.id]), scope: this.scope, entry});
  }
}
