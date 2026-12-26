import { accountKey, type AccountScope } from '../core/account';
import type { Database } from '../core/database';
import { evaluationRecord, type EvaluationRecord } from './evaluation-types';

export interface EvaluationStorage {load(): Promise<EvaluationRecord[]>; save(record: EvaluationRecord): Promise<void>}
/** Individual encrypted rows survive opinion-cache eviction and remain isolated by account. */
export class EvaluationStore implements EvaluationStorage {
  private readonly scope: string;
  constructor(private readonly db: Pick<Database, 'getAllFromIndex' | 'update'>, account: AccountScope) {
    this.scope = JSON.stringify(['ai-entry-evaluation-v1', accountKey(account)]);
  }
  async load() {
    return (await this.db.getAllFromIndex('research', 'scope', this.scope)).map(value => {
      const row = value as {key: string; scope: string; record: unknown}, record = evaluationRecord(row.record);
      if (row.scope !== this.scope || row.key !== JSON.stringify([this.scope, record.id])) throw new Error('Invalid evaluation scope.');
      return record;
    });
  }
  async save(record: EvaluationRecord) {
    evaluationRecord(record);
    const key = JSON.stringify([this.scope, record.id]);
    await this.db.update('research', key, prior => {
      if (prior) {
        const old = evaluationRecord((prior as {record: unknown}).record);
        const input = (r: EvaluationRecord) => JSON.stringify([r.sequence, r.fingerprint, r.model, r.promptVersion, r.prompt, r.image, r.responseSchema, r.trade, r.bars, r.asOf, r.startedAt, r.rulesVersion]);
        if (input(old) !== input(record)) throw new Error('Evaluation inputs are immutable.');
        if (old.state !== 'pending' && JSON.stringify([old.state, old.completedAt, old.opinion, old.cost]) !== JSON.stringify([record.state, record.completedAt, record.opinion, record.cost]))
          throw new Error('Evaluation reviews are immutable.');
        record = {...record, outcomes: {...record.outcomes, ...old.outcomes}};
      }
      return {key, scope: this.scope, record};
    });
  }
}
