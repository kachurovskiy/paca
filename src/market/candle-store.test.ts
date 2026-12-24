import 'fake-indexeddb/auto';
import { openDB } from 'idb';
import { expect, it } from 'vitest';
import { openDatabase } from '../core/database';
import { testCipher } from '../core/vault-test-fixtures';
import { CandleStore, type Series } from './candle-store';

const account = {broker:'alpaca', accountId:'private-id', environment:'paper'} as const;
const series: Series = {symbol:'PRIVATE', feed:'sip', timeframe:'1Min'};
const bar = (i: number) => ({t:new Date(i * 60_000).toISOString(), o:3, h:4, l:2, c:3, v:123});
const window = {bars:[bar(1), bar(2), bar(1100)], checkedAt:100, exhausted:false,
  coverageStart:0, fetchedThrough:1100*60_000, refreshedAt:1100*60_000};
const signal = new AbortController().signal;

it('upgrades a version-one vault without losing records and keeps candle indexes and prices encrypted', async () => {
  const name = crypto.randomUUID(), cipher = await testCipher();
  const old = await openDB(name, 1, {upgrade(db) {
    for (const key of ['runs','manualCommands','research','reviews']) {
      const store = db.createObjectStore(key, {keyPath:'key'});
      store.createIndex('scope','scope'); store.createIndex('active','active');
    }
  }});
  await old.put('research', {key:'existing', ciphertext:'unchanged'});
  old.close();
  let db = await openDatabase(cipher, name);
  await new CandleStore(db, account).save(series, window, undefined, signal);
  db.close();
  db = await openDatabase(cipher, name);
  const raw = await openDB(name);
  try {
    expect((await raw.get('research','existing')).ciphertext).toBe('unchanged');
    const before = await raw.getAll('candles');
    expect(before).toHaveLength(3);
    for (const secret of [series.symbol, account.accountId, bar(1).t]) expect(JSON.stringify(before)).not.toContain(secret);
    const store = new CandleStore(db, account);
    expect(await store.load(series)).toEqual(window);
    const appended = {...window, bars:[...window.bars, bar(1101)], exhausted:true};
    await store.save(series, appended, [bar(1101)], signal);
    const after = await raw.getAll('candles');
    expect(before.filter(row => after.some(other => other.ciphertext === row.ciphertext))).toHaveLength(1);
    expect(await store.load(series)).toEqual(appended);
    await raw.delete('candles', after[0].key);
    await expect(store.load(series)).rejects.toThrow('damaged');
    await store.save(series, window, undefined, signal);
    expect(await store.load(series)).toEqual(window);
  } finally { db.close(); raw.close(); }
});

it('replaces separated dirty pages without losing unchanged neighbors at page boundaries', async () => {
  const db = await openDatabase(await testCipher(), crypto.randomUUID());
  try {
    const store = new CandleStore(db, account);
    const original = {...window, bars:[1023,1024,1025,4096,4097].map(bar)};
    await store.save(series, original, undefined, signal);
    const corrected = {...bar(4096), v:456};
    const updated = {...window, bars:[bar(1000), ...original.bars.slice(0,3), corrected, bar(4097)]};
    await store.save(series, updated, [corrected, bar(1000)], signal);
    expect(await store.load(series)).toEqual(updated);
    await store.save(series, {...updated, exhausted:true}, [], signal);
    expect(await store.load(series)).toEqual({...updated, exhausted:true});
  } finally { db.close(); }
});

it('clears only that symbol across feeds and timeframes in the active account', async () => {
  const db = await openDatabase(await testCipher(), crypto.randomUUID());
  try {
    const store = new CandleStore(db, account), other = new CandleStore(db, {...account, environment:'live'});
    const daily: Series = {...series, timeframe:'1Day'}, night: Series = {...series, feed:'boats'};
    const unrelated = {...series, symbol:'SPY'};
    await store.save(series, window, undefined, signal);
    expect(await store.load(night)).toBeUndefined();
    expect(await store.load(daily)).toBeUndefined();
    expect(await other.load(series)).toBeUndefined();
    for (const key of [daily, night, unrelated]) await store.save(key, window, undefined, signal);
    await other.save(series, window, undefined, signal);
    await store.clear(series.symbol);
    for (const key of [series, daily, night]) expect(await store.load(key)).toBeUndefined();
    expect(await other.load(series)).toEqual(window);
    expect(await store.load(unrelated)).toEqual(window);
    const controller = new AbortController();
    const pending = store.save(series, window, undefined, controller.signal);
    controller.abort();
    await expect(pending).rejects.toMatchObject({name:'AbortError'});
    expect(await store.load(series)).toBeUndefined();
  } finally { db.close(); }
});
