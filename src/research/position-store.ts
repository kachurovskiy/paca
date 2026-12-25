import { accountKey, type AccountScope } from '../core/account';
import type { Database } from '../core/database';
import { parsePositionOpinion, positionTerms, type PositionFinding } from './position-types';
import { AI_SCAN_BARS } from './types';

export interface PositionResearchStorage {load(): Promise<PositionFinding[]>; save(findings: PositionFinding[]): Promise<void>}
export class PositionResearchStore implements PositionResearchStorage {
  private readonly key: string;
  constructor(private readonly db: Pick<Database, 'get' | 'put'>, account: AccountScope) {
    this.key = JSON.stringify(['ai-position-opinions-v1', accountKey(account)]);
  }
  async load(): Promise<PositionFinding[]> {
    const saved = await this.db.get('research', this.key) as {key: string; findings: PositionFinding[]} | undefined;
    if (!saved) return [];
    if (saved.key !== this.key || !Array.isArray(saved.findings) || saved.findings.length > 200) throw new Error('Invalid position opinion archive.');
    return saved.findings.map(f => {
      if (!f || !/^[a-f0-9]{64}$/.test(f.fingerprint) || !/^\d{4}-\d{2}-\d{2}$/.test(f.asOf)
        || typeof f.model !== 'string' || f.model.length > 200 || !Number.isFinite(f.createdAt)
        || !(f.cost === null || typeof f.cost === 'number' && Number.isFinite(f.cost) && f.cost >= 0)) throw new Error('Invalid saved position opinion.');
      if (f.bars !== undefined && (!Array.isArray(f.bars) || f.bars.length < 60 || f.bars.length > AI_SCAN_BARS
        || f.bars.some((b, i) => !b || ![b.time, b.open, b.high, b.low, b.close, b.volume].every(Number.isFinite)
          || b.time <= 0 || b.low <= 0 || b.low > Math.min(b.open, b.close) || b.high < Math.max(b.open, b.close) || b.volume < 0
          || i > 0 && b.time <= f.bars![i - 1].time)
        || new Date(f.bars.at(-1)!.time * 1000).toISOString().slice(0, 10) !== f.asOf)) throw new Error('Invalid saved position candles.');
      return {...f, position: positionTerms(f.position), opinion: parsePositionOpinion(f.opinion)};
    });
  }
  async save(findings: PositionFinding[]) {await this.db.put('research', {key: this.key, findings});}
}
