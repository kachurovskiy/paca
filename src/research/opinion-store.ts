import { accountKey, type AccountScope } from '../core/account';
import type { Database } from '../core/database';
import { parseOpinion, tradeTerms, type OpinionFinding } from './opinion-types';

export interface OpinionStorage {load(): Promise<OpinionFinding[]>; save(findings: OpinionFinding[]): Promise<void>}
export class OpinionStore implements OpinionStorage {
  private readonly key: string;
  constructor(private readonly db: Pick<Database, 'get' | 'put'>, account: AccountScope) {
    this.key = JSON.stringify(['ai-trade-opinions-v1', accountKey(account)]);
  }
  async load(): Promise<OpinionFinding[]> {
    const saved = await this.db.get('research', this.key) as {key: string; findings: OpinionFinding[]} | undefined;
    if (!saved) return [];
    if (saved.key !== this.key || !Array.isArray(saved.findings) || saved.findings.length > 200) throw new Error('Invalid opinion archive.');
    return saved.findings.map(f => {
      if (!f || !/^[a-f0-9]{64}$/.test(f.fingerprint) || !/^\d{4}-\d{2}-\d{2}$/.test(f.asOf)
        || typeof f.model !== 'string' || f.model.length > 200 || !Number.isFinite(f.createdAt)
        || !(f.cost === null || typeof f.cost === 'number' && Number.isFinite(f.cost) && f.cost >= 0)) throw new Error('Invalid saved opinion.');
      return {...f, trade: tradeTerms(f.trade), opinion: parseOpinion(f.opinion)};
    });
  }
  async save(findings: OpinionFinding[]) {await this.db.put('research', {key: this.key, findings});}
}
