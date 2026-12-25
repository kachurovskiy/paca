import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { CandleSubscriptions } from './candle-subscriptions';
import type { Bar } from '../core/types';

const bar = (day: number): Bar => ({t: `2026-09-${String(day).padStart(2, '0')}T14:00:00Z`, o: 10, h: 12, l: 9, c: 11, v: 100});
const source = (symbol: string, timeframe: string) => `${symbol}/${timeframe}/sip/0`;
const stores: CandleSubscriptions[] = [];
const create = (read: ConstructorParameters<typeof CandleSubscriptions>[0], key = source) => {
  const store = new CandleSubscriptions(read, key); stores.push(store); return store;
};
const settle = () => vi.advanceTimersByTimeAsync(0);
beforeEach(() => vi.useFakeTimers());
afterEach(() => { stores.splice(0).forEach(store => store.dispose()); vi.useRealTimers(); });

it('shares results and one poll schedule, even when another consumer joins later', async () => {
  const read = vi.fn<ConstructorParameters<typeof CandleSubscriptions>[0]>(async () => [bar(17)]), store = create(read), a = vi.fn(), b = vi.fn();
  const first = store.subscribe('spy', '1Hour', a);
  await settle(); await vi.advanceTimersByTimeAsync(10_000);
  const second = store.subscribe('SPY', '1Hour', b);
  expect(read).toHaveBeenCalledOnce(); expect(second.model).toBe(first.model);
  expect(b).toHaveBeenLastCalledWith(first.model);
  await vi.advanceTimersByTimeAsync(20_000);
  expect(read).toHaveBeenCalledTimes(2);
  expect(store.diagnostics()).toEqual({series: 1, subscribers: 2, joins: 1, reads: {initial: 1, poll: 1, older: 0}});
  first.stop(); await vi.advanceTimersByTimeAsync(30_000);
  expect(read).toHaveBeenCalledTimes(3);
  second.stop(); expect(read.mock.calls[0][2].aborted).toBe(true);
  await vi.advanceTimersByTimeAsync(60_000); expect(read).toHaveBeenCalledTimes(3);
  expect(store.diagnostics().series).toBe(0);
});

it('only aborts a shared pending request after its final subscriber leaves', async () => {
  let resolve!: (bars: Bar[]) => void;
  const read = vi.fn<ConstructorParameters<typeof CandleSubscriptions>[0]>(() => new Promise<Bar[]>(done => { resolve = done; }));
  const store = create(read), first = store.subscribe('SPY', '1Day', vi.fn()), notify = vi.fn();
  const second = store.subscribe('SPY', '1Day', notify);
  await settle(); first.stop(); expect(read.mock.calls[0][2].aborted).toBe(false);
  second.stop(); expect(read.mock.calls[0][2].aborted).toBe(true);
  const calls = notify.mock.calls.length; resolve([bar(17)]); await settle();
  expect(notify).toHaveBeenCalledTimes(calls);
});

it('shares an extension queued behind a refresh and publishes exhaustion to all consumers', async () => {
  let resolve!: (bars: Bar[]) => void;
  const read = vi.fn<ConstructorParameters<typeof CandleSubscriptions>[0]>().mockImplementationOnce(() => new Promise(done => { resolve = done; }))
    .mockResolvedValueOnce([bar(16), bar(17)]).mockResolvedValueOnce([bar(16), bar(17)]);
  const store = create(read), first = store.subscribe('SPY', '1Hour', vi.fn()), second = store.subscribe('SPY', '1Hour', vi.fn());
  await settle(); const a = first.loadOlder(), b = second.loadOlder();
  expect(a).toBe(b); expect(first.model.loadingOlder).toBe(true);
  resolve([bar(17)]); await a;
  expect(read).toHaveBeenCalledTimes(2); expect(second.model.bars).toHaveLength(2); expect(second.model.moreHistory).toBe(true);
  await first.loadOlder(); expect(second.model.moreHistory).toBe(false); expect(second.model.loadingOlder).toBe(false);
  await second.loadOlder(); expect(read).toHaveBeenCalledTimes(3);
});

it('resets all subscribers on source changes and ignores old responses and cached callbacks', async () => {
  let version = 0, resolve!: (bars: Bar[]) => void;
  const read = vi.fn<ConstructorParameters<typeof CandleSubscriptions>[0]>()
    .mockImplementationOnce(() => new Promise(done => { resolve = done; })).mockResolvedValue([bar(18)]);
  const store = create(read, (s, t) => `${source(s, t)}/${version}`), selected = store.subscribe('SPY', '1Hour', vi.fn());
  await settle(); version++; store.sync(); await settle();
  expect(read.mock.calls[0][2].aborted).toBe(true); expect(selected.model.source).toContain('/1');
  read.mock.calls[0][4]?.([bar(16)]); resolve([bar(17)]); await settle();
  expect(selected.model.bars).toEqual([bar(18)]); expect(selected.model.loading).toBe(false);
});

it('keeps restored candles visible after a failed read and recovers on the next poll', async () => {
  const read = vi.fn<ConstructorParameters<typeof CandleSubscriptions>[0]>().mockImplementationOnce(async (_s, _t, _signal, _older, cached) => {
    cached?.([bar(16)]); throw new Error('Offline');
  }).mockResolvedValue([bar(17)]);
  const selected = create(read).subscribe('SPY', '1Hour', vi.fn());
  await settle(); expect(selected.model.bars).toEqual([bar(16)]);
  expect(selected.model.error).toBe('Showing cached candles. Offline');
  await vi.advanceTimersByTimeAsync(30_000);
  expect(selected.model.bars).toEqual([bar(17)]); expect(selected.model.error).toBe('');
});

it('uses a slower observation schedule and prevents reads after disposal', async () => {
  const read = vi.fn(async () => [bar(17)]), store = create(read), selected = store.subscribe('M2', '1Month', vi.fn());
  await settle(); await selected.loadOlder(); await vi.advanceTimersByTimeAsync(3599_000);
  expect(read).toHaveBeenCalledOnce(); expect(selected.model.moreHistory).toBe(false);
  await vi.advanceTimersByTimeAsync(1000); expect(read).toHaveBeenCalledTimes(2);
  store.dispose(); await selected.loadOlder(); await vi.advanceTimersByTimeAsync(3600_000);
  expect(read).toHaveBeenCalledTimes(2); expect(() => store.subscribe('SPY', '1Day', vi.fn())).toThrow('closed');
});
