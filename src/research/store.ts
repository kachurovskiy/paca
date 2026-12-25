import { accountKey, type AccountScope } from '../core/account';
import type { Database } from '../core/database';
import { validSymbol } from '../core/stock';
import { parseIdea, type AiFinding } from './types';

export interface AiArchive { findings: AiFinding[]; symbols: string[]; volumeDate: string; model: string }
export interface AiStorage { load(): Promise<AiArchive | undefined>; save(archive: AiArchive): Promise<void> }
const validFinding = (finding: AiFinding): boolean => {
  try {
    return !!finding && validSymbol(finding.symbol) && typeof finding.model === 'string' && finding.model.length <= 200
      && /^[a-f0-9]{64}$/.test(finding.fingerprint) && /^\d{4}-\d{2}-\d{2}$/.test(finding.asOf)
      && Number.isFinite(finding.createdAt) && (finding.cost === null || Number.isFinite(finding.cost) && finding.cost >= 0)
      && !!parseIdea(finding.idea);
  } catch { return false; }
};

/** One bounded, encrypted archive per broker account. The API key lives in the vault separately. */
export class AiScanStore implements AiStorage {
  private readonly scope: string;
  private readonly key: string;
  constructor(private readonly db: Pick<Database, 'get' | 'put'>, account: AccountScope) {
    this.scope = JSON.stringify(['ai-daily-scan-v1', accountKey(account)]);
    this.key = JSON.stringify([this.scope, 'latest']);
  }
  async load(): Promise<AiArchive | undefined> {
    const value = await this.db.get('research', this.key) as AiArchive & {key: string; scope: string} | undefined;
    if (!value || value.key !== this.key || value.scope !== this.scope || !Array.isArray(value.findings) || value.findings.length > 200
      || !value.findings.every(validFinding) || !Array.isArray(value.symbols) || value.symbols.length > 100 || !value.symbols.every(validSymbol)
      || typeof value.model !== 'string' || typeof value.volumeDate !== 'string') return;
    return value;
  }
  async save(archive: AiArchive) { await this.db.put('research', {...archive, scope: this.scope, key: this.key}); }
}
