import { expect, it, vi } from 'vitest';
import type { AssetReference } from '../core/types';
import { TaxInstruments } from './instruments';
import { CLASSIFICATION_VERSION, resolveInstrument } from './classification';
import { readTaxSettings, saveTaxSettings, taxSettingsKey } from './preferences';

const assets: AssetReference[] = ['ONE', 'TWO'].map(symbol => ({ symbol, name: `${symbol} Common Stock`, assetClass: 'us_equity', status: 'active', attributes: [] }));
function fixture() {
  let saved: unknown, now = 100000000;
  const vault = { get: () => saved, set: vi.fn(async (_key: string, value: unknown) => { await Promise.resolve(); saved = value; }) };
  const reads = { getAssetCatalog: vi.fn(async (_signal?: AbortSignal) => assets) };
  return { vault, reads, advance: (ms: number) => { now += ms; }, create: (env = 'paper', id = 'one') => new TaxInstruments(reads, vault, env, id, () => now) };
}
it('fetches once for concurrent and later symbols, persists only requested symbols, and caches across reloads', async () => {
  const f = fixture(), service = f.create();
  await Promise.all([service.load(['ONE']), service.load(['MISSING'])]);
  await service.load(['TWO']);
  expect(f.reads.getAssetCatalog).toHaveBeenCalledTimes(1);
  expect(service.model.records.ONE.treatment).toBe('stock'); expect(service.model.records.MISSING.treatment).toBeNull();
  expect(service.model.loading).toBe(false); expect(service.model.error).toBe('');
  const restored = f.create(); await restored.load(['ONE', 'MISSING', 'TWO']);
  expect(restored.model.records).toEqual(service.model.records); expect(f.reads.getAssetCatalog).toHaveBeenCalledTimes(1);
  f.advance(86400000); await restored.load(['ONE']);
  expect(f.reads.getAssetCatalog).toHaveBeenCalledTimes(2);
  await restored.load(['ONE'], true); expect(f.reads.getAssetCatalog).toHaveBeenCalledTimes(3);
  const another = fixture(); await another.create().load(['ONE']);
  expect(Object.keys(another.create().model.records)).toEqual(['ONE']);
});
it('isolates accounts/environments and serializes cached metadata alongside manual settings', async () => {
  const f = fixture(), service = f.create(), key = taxSettingsKey('paper', 'one');
  const settings = { ...readTaxSettings(f.vault, key, 2026), instruments: { ONE: 'exclude' as const } };
  await Promise.all([service.load(['ONE']), saveTaxSettings(f.vault, key, settings)]);
  expect(readTaxSettings(f.vault, key, 2026).instruments.ONE).toBe('exclude');
  expect(f.create().model.records.ONE.treatment).toBe('stock');
  expect(f.create('live').model.records).toEqual({}); expect(f.create('paper', 'two').model.records).toEqual({});
});
it('keeps previous classifications on lookup failure and allows a retry', async () => {
  const f = fixture(), service = f.create(); await service.load(['ONE']);
  f.reads.getAssetCatalog.mockRejectedValueOnce(new Error('Unavailable'));
  await service.load(['ONE', 'TWO'], true);
  expect(service.model.records.ONE.treatment).toBe('stock'); expect(service.model.records.TWO).toBeUndefined();
  expect(service.model).toMatchObject({ loading: false, error: 'Unavailable' });
  await service.load(['ONE', 'TWO'], true);
  expect(service.model.error).toBe(''); expect(service.model.records.TWO.treatment).toBe('stock');
});
it('reports storage failure without discarding the active result and can retry saving', async () => {
  const f = fixture(), service = f.create(); f.vault.set.mockRejectedValueOnce(new Error('Storage unavailable'));
  await service.load(['ONE']);
  expect(service.model.records.ONE.treatment).toBe('stock'); expect(service.model.error).toContain('could not be saved');
  await service.load(['ONE'], true); expect(service.model.error).toBe('');
  expect(f.create().model.records.ONE.treatment).toBe('stock');
});
it('ignores malformed and obsolete cache entries and refreshes future timestamps', async () => {
  const f = fixture(), key = JSON.stringify(['tax-instruments-v1', 'paper', 'one']);
  const record = { treatment: 'stock', name: 'Example Common Stock', reason: 'Example', checkedAt: 100000000, referenceBlocked: false };
  await f.vault.set('taxes', { [key]: { version: CLASSIFICATION_VERSION, records: { ONE: record, TWO: { ...record, checkedAt: 200000000 },
    BAD: { ...record, treatment: 'invalid' }, BROKEN: { ...record, checkedAt: NaN }, FAR: { ...record, checkedAt: 1e100 }, '../PATH': record } } });
  const service = f.create(); expect(Object.keys(service.model.records)).toEqual(['ONE', 'TWO']);
  await service.load(['ONE', 'TWO']); expect(f.reads.getAssetCatalog).toHaveBeenCalledTimes(1);
  await f.vault.set('taxes', { [key]: { version: CLASSIFICATION_VERSION - 1, records: { ONE: { ...record, treatment: 'exclude' } } } });
  expect(f.create().model.records).toEqual({});
});
it('preserves reference identity blockers across cached reloads', async () => {
  const f = fixture();
  f.reads.getAssetCatalog.mockResolvedValue([{ symbol: 'QQQ', name: 'Invesco QQQ Trust', assetClass: 'crypto', status: 'active', attributes: [] }]);
  await f.create().load(['QQQ']);
  const restored = f.create();
  expect(restored.model.records.QQQ.referenceBlocked).toBe(true);
  expect(resolveInstrument(undefined, restored.model.records.QQQ, { symbol: 'QQQ', year: 2026 }).source).toBe('Alpaca asset catalog');
});
it('aborts on disconnect and never publishes or persists a late response', async () => {
  const f = fixture(), service = f.create(); let resolve!: (value: AssetReference[]) => void;
  f.reads.getAssetCatalog.mockImplementationOnce(() => new Promise(done => { resolve = done; }));
  const listener = vi.fn(); service.subscribe(listener);
  const pending = service.load(['ONE']); const signal = f.reads.getAssetCatalog.mock.calls[0][0];
  service.dispose(); expect(signal?.aborted).toBe(true); listener.mockClear();
  resolve(assets); await pending; await service.load(['TWO']);
  expect(listener).not.toHaveBeenCalled(); expect(f.vault.set).not.toHaveBeenCalled();
  expect(service.model.records).toEqual({}); expect(f.reads.getAssetCatalog).toHaveBeenCalledTimes(1);
});
