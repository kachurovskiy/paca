import type { AssetReads } from '../broker/capabilities';
import type { AssetReference } from '../core/types';
import type { Vault } from '../core/vault';
import { CLASSIFICATION_VERSION, classifyInstruments, type InstrumentClassification } from './classification';
import { saveTaxRecord } from './preferences';
import { isInstrument } from './instrument';

const DAY = 86400000;
interface InstrumentModel { records: Record<string, InstrumentClassification>; loading: boolean; error: string }
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

/** One bulk catalog request per session/day; persist only the symbols used by this account. */
export class TaxInstruments {
  model: InstrumentModel = { records: {}, loading: false, error: '' };
  private readonly key: string;
  private readonly lifetime = new AbortController();
  private catalog?: { assets: AssetReference[]; at: number };
  private request?: Promise<AssetReference[]>;
  private activeLoads = 0;
  private listeners = new Set<() => void>();
  constructor(private readonly reads: AssetReads, private readonly vault: Pick<Vault, 'get' | 'set'>,
    environment: string, accountId: string, private readonly now = Date.now) {
    this.key = JSON.stringify(['tax-instruments-v1', environment, accountId]);
    const all = vault.get('taxes'), saved = object(all) ? all[this.key] : undefined;
    if (object(saved) && saved.version === CLASSIFICATION_VERSION && object(saved.records)) {
      for (const [symbol, record] of Object.entries(saved.records)) {
        if (/^[A-Z][A-Z0-9.-]*$/.test(symbol) && object(record) && (record.treatment === null || isInstrument(record.treatment))
          && typeof record.name === 'string' && typeof record.reason === 'string' && typeof record.checkedAt === 'number'
          && Number.isFinite(record.checkedAt) && record.checkedAt >= 0 && record.checkedAt <= 8640000000000000
          && typeof record.referenceBlocked === 'boolean') {
          this.model.records[symbol] = { treatment: record.treatment as InstrumentClassification['treatment'], name: record.name,
            reason: record.reason, checkedAt: record.checkedAt, referenceBlocked: record.referenceBlocked };
        }
      }
    }
  }
  subscribe(listener: () => void): () => void { this.listeners.add(listener); return () => this.listeners.delete(listener); }
  private publish(patch: Partial<InstrumentModel>) {
    if (this.lifetime.signal.aborted) return;
    this.model = { ...this.model, ...patch }; for (const listener of this.listeners) listener();
  }
  async load(symbols: readonly string[], refresh = false): Promise<void> {
    if (this.lifetime.signal.aborted) return;
    const now = this.now(), fresh = (at: number) => now >= at && now - at < DAY;
    const missing = [...new Set(symbols)].filter(symbol => /^[A-Z][A-Z0-9.-]*$/.test(symbol)
      && (refresh || !this.model.records[symbol] || !fresh(this.model.records[symbol].checkedAt)));
    if (!missing.length) return;
    this.activeLoads++; this.publish({ loading: true, error: '' });
    try {
      let assets: AssetReference[];
      if (!refresh && this.catalog && fresh(this.catalog.at)) assets = this.catalog.assets;
      else {
        this.request ??= this.reads.getAssetCatalog(this.lifetime.signal).then(assets => {
          this.catalog = { assets, at: this.now() }; return assets;
        }).finally(() => { this.request = undefined; });
        assets = await this.request;
      }
      if (this.lifetime.signal.aborted) return;
      const records = { ...this.model.records, ...classifyInstruments(assets, missing, this.catalog!.at) };
      this.publish({ records });
      try { await saveTaxRecord(this.vault, this.key, { version: CLASSIFICATION_VERSION, records }); }
      catch { this.publish({ error: 'Classifications are active but could not be saved. Refresh classifications to retry.' }); }
    } catch (error) {
      this.publish({ error: error instanceof Error ? error.message : 'Instrument lookup failed. Retry or use the bulk review controls.' });
    } finally { this.activeLoads--; this.publish({ loading: this.activeLoads > 0 }); }
  }
  dispose(): void { this.lifetime.abort(); this.listeners.clear(); }
}
