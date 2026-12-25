import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { CandleSubscriptions } from './candle-subscriptions';
import { SessionCalendar } from '../core/session-calendar';
import { candles } from '../core/candles';
import type { Bar, Quote } from '../core/types';

const bar = (day: number): Bar => ({t: `2026-09-${String(day).padStart(2, '0')}T14:00:00Z`, o: 10, h: 12, l: 9, c: 11, v: 100});
const source = (symbol: string, timeframe: string) => `${symbol}/${timeframe}/sip/0`;
const stores: CandleSubscriptions[] = [];
const create = (read: ConstructorParameters<typeof CandleSubscriptions>[0], key = source,
  quote?: (symbol: string) => Quote | undefined) => {
  const store = new CandleSubscriptions(read, key, quote); stores.push(store); return store;
};
const quote = (price: number, timestamp = '2026-09-17T14:05:00Z'): Quote => ({symbol: 'SPY', price, timestamp,
  previousClose: 11, change: price - 11, changePercent: null, bid: price, ask: price, volume: 100, high: null, low: null});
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
  expect(selected.model.bars).toEqual(candles([bar(18)])); expect(selected.model.loading).toBe(false);
});

it('keeps restored candles visible after a failed read and recovers on the next poll', async () => {
  const read = vi.fn<ConstructorParameters<typeof CandleSubscriptions>[0]>().mockImplementationOnce(async (_s, _t, _signal, _older, cached) => {
    cached?.([bar(16)]); throw new Error('Offline');
  }).mockResolvedValue([bar(17)]);
  const selected = create(read).subscribe('SPY', '1Hour', vi.fn());
  await settle(); expect(selected.model.bars).toEqual(candles([bar(16)]));
  expect(selected.model.error).toBe('Showing cached candles. Offline');
  await vi.advanceTimersByTimeAsync(30_000);
  expect(selected.model.bars).toEqual(candles([bar(17)])); expect(selected.model.error).toBe('');
});

it('gives late subscribers the same live highs, lows and new candles without altering broker history', async () => {
  const history = [bar(17)], read = vi.fn(async () => history), quotes: Record<string, Quote> = {SPY: quote(11)};
  const store = create(read, source, symbol => quotes[symbol]), first = store.subscribe('SPY', '1Hour', vi.fn());
  await settle();
  const original = first.model.bars;
  quotes.SPY = quote(16); store.sync();
  quotes.SPY = quote(8, '2026-09-17T14:06:00Z'); store.sync();
  const second = store.subscribe('SPY', '1Hour', vi.fn());
  expect(second.model.bars).toBe(first.model.bars);
  expect(second.model.bars.at(-1)).toMatchObject({open: 10, high: 16, low: 8, close: 8, volume: 100});
  expect(original).toEqual(candles(history)); expect(history).toEqual([bar(17)]);
  expect(read).toHaveBeenCalledOnce();
  first.stop(); quotes.SPY = quote(10, '2026-09-17T14:07:00Z'); store.sync();
  expect(second.model.bars.at(-1)).toMatchObject({high: 16, low: 8, close: 10});
  quotes.SPY = quote(10, '2026-09-17T16:01:00Z'); store.sync();
  expect(second.model.bars).toHaveLength(2); // No invented 15:00 candle or traded volume.
  expect(second.model.bars.at(-1)).toEqual({time: Date.parse('2026-09-17T16:00:00Z') / 1000, open: 10, high: 10, low: 10, close: 10, volume: 0});
});

it('does not publish live series changes for other tickers or bid/ask-only updates', async () => {
  let latest = quote(11);
  const store = create(async () => [bar(17)], source, symbol => symbol === 'SPY' ? latest : undefined);
  const spy = vi.fn(), qqq = vi.fn();
  const selected = store.subscribe('SPY', '1Hour', spy); store.subscribe('QQQ', '1Hour', qqq);
  await settle(); spy.mockClear(); qqq.mockClear(); const before = selected.model;
  latest = {...latest, bid: 10.9, ask: 11.1}; store.sync();
  expect(selected.model).toBe(before); expect(spy).not.toHaveBeenCalled(); expect(qqq).not.toHaveBeenCalled();
  latest = quote(13); store.sync();
  expect(spy).toHaveBeenCalledOnce(); expect(qqq).not.toHaveBeenCalled();
});

it('retains live extrema when history is reused, honors corrections and resets on feed changes', async () => {
  let latest = quote(11), version = 0;
  const original = [bar(17)], corrected = [{...bar(17), h: 13, v: 150}];
  const read = vi.fn(async () => original), store = create(read, (s, tf) => `${source(s, tf)}/${version}`, () => latest);
  const selected = store.subscribe('SPY', '1Hour', vi.fn());
  await settle(); latest = quote(16); store.sync(); latest = quote(10); store.sync();
  const live = selected.model.bars;
  await vi.advanceTimersByTimeAsync(30_000);
  expect(selected.model.bars).toBe(live); expect(selected.model.bars.at(-1)?.high).toBe(16);
  read.mockResolvedValue(corrected); await vi.advanceTimersByTimeAsync(30_000);
  expect(selected.model.bars.at(-1)).toMatchObject({high: 13, close: 10, volume: 150});
  latest = quote(18); store.sync(); latest = quote(10); store.sync();
  version++; store.sync(); expect(selected.model.bars).toEqual([]);
  await settle(); expect(selected.model.bars.at(-1)).toMatchObject({high: 13, close: 10});
});

it('uses a slower observation schedule and prevents reads after disposal', async () => {
  const read = vi.fn(async () => [bar(17)]), store = create(read), selected = store.subscribe('M2', '1Month', vi.fn());
  await settle(); await selected.loadOlder(); await vi.advanceTimersByTimeAsync(3599_000);
  expect(read).toHaveBeenCalledOnce(); expect(selected.model.moreHistory).toBe(false);
  await vi.advanceTimersByTimeAsync(1000); expect(read).toHaveBeenCalledTimes(2);
  store.dispose(); await selected.loadOlder(); await vi.advanceTimersByTimeAsync(3600_000);
  expect(read).toHaveBeenCalledTimes(2); expect(() => store.subscribe('SPY', '1Day', vi.fn())).toThrow('closed');
});

it('keeps restored candles and their session calendar when the network refresh fails',async()=>{
  const calendar=new SessionCalendar([{date:'2026-09-17',open:Date.parse('2026-09-17T13:30Z'),close:Date.parse('2026-09-17T20:00Z')}]);
  const store=new CandleSubscriptions(async(_symbol,_tf,_signal,_older,cached)=>{
    cached?.([bar(17)]); throw new Error('Offline');
  },source,undefined,async()=>calendar); stores.push(store);
  const subscription=store.subscribe('SPY','1Hour',vi.fn()); await settle();
  expect(subscription.model.bars).toHaveLength(1);
  expect(subscription.model.calendar).toBe(calendar);
  expect(subscription.model.calendar?.regularCandle(subscription.model.bars[0])).toBe(true);
  expect(subscription.model.error).toContain('Showing cached candles');
});
it('retains downloaded candles if their calendar is temporarily unavailable',async()=>{
  const store=new CandleSubscriptions(async()=>[bar(17)],source,undefined,async()=>{throw new Error('Calendar offline');}); stores.push(store);
  const subscription=store.subscribe('SPY','1Hour',vi.fn()); await settle();
  expect(subscription.model.bars).toHaveLength(1);
  expect(subscription.model.error).toBe('');expect(subscription.model.loading).toBe(false);
  expect(subscription.model.calendarError).toContain('Calendar offline');
});

it('renders restored regular candles and retries only calendar metadata while candles are settled',async()=>{
  vi.setSystemTime(Date.parse('2026-09-19T12:00Z'));
  const calendar=new SessionCalendar(['2026-09-17','2026-09-18','2026-09-21'].map(date=>({date,open:Date.parse(date+'T13:30Z'),close:Date.parse(date+'T20:00Z')})));
  const metadata=vi.fn<NonNullable<ConstructorParameters<typeof CandleSubscriptions>[3]>>()
    .mockImplementationOnce(async(_s,_bars,_signal,cached)=>{cached?.(calendar);throw new Error('Calendar offline');}).mockResolvedValue(calendar);
  const read=vi.fn(async()=>[bar(17)]),store=new CandleSubscriptions(read,source,undefined,metadata);stores.push(store);
  const selected=store.subscribe('SPY','1Hour',vi.fn());await settle();
  expect(selected.model.bars.filter(selected.model.calendar!.regularCandle)).toHaveLength(1);
  expect(selected.model.error).toBe('');expect(selected.model.calendarError).toBe('Calendar offline');
  await vi.advanceTimersByTimeAsync(30_000);
  expect(metadata).toHaveBeenCalledTimes(2);expect(read).toHaveBeenCalledOnce();expect(selected.model.calendarError).toBe('');
  await vi.advanceTimersByTimeAsync(60_000);expect(metadata).toHaveBeenCalledTimes(2);expect(read).toHaveBeenCalledOnce();
});

it('stops closed-session polls, resumes at the next open, and gives a joined chart priority over an alert',async()=>{
  const date='2026-09-17',next='2026-09-18';
  const calendar=new SessionCalendar([date,next].map(date=>({date,open:Date.parse(date+'T13:30Z'),close:Date.parse(date+'T20:00Z'),extendedOpen:Date.parse(date+'T08:00Z'),extendedClose:Date.parse(date+'T23:59Z')})));
  vi.setSystemTime(Date.parse('2026-09-18T00:05Z'));
  const read=vi.fn(async()=>[bar(17)]),store=new CandleSubscriptions(read,source,undefined,async()=>calendar);stores.push(store);
  const alert=store.subscribe('SPY','1Hour',vi.fn(),'alert');await settle();
  const chart=store.subscribe('SPY','1Hour',vi.fn());expect(store.priority('SPY','1Hour')).toBe('visible');
  chart.stop();expect(store.priority('SPY','1Hour')).toBe('alert');
  await vi.advanceTimersByTimeAsync(60_000);expect(read).toHaveBeenCalledOnce();
  vi.setSystemTime(Date.parse('2026-09-18T08:00Z'));await vi.advanceTimersByTimeAsync(30_000);expect(read).toHaveBeenCalledTimes(2);
  alert.stop();
});
