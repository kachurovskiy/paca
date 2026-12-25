import { expect, it, vi } from 'vitest';
import type { CandleStore, CandleWindow } from './candle-store';
import { ChartHistory } from './chart-history';
import type { Bar } from '../core/types';
import type { MarketReads } from '../broker/reads';

const NOW=Date.parse('2026-09-17T16:00:00Z');
function fixture(count=25_000){
  let now=NOW,price=100,fail=false;
  const all=Array.from({length:count},(_,i)=>({t:new Date(NOW-(count-1-i)*60_000).toISOString(),o:100,h:101,l:99,c:100,v:100}));
  const read=vi.fn<MarketReads['getBars']>().mockImplementation(async(_symbol,_timeframe,options)=>{
    if(options?.end&&fail)throw new Error('Older history unavailable');
    return all.filter(b=>Date.parse(b.t)>=Date.parse(options?.start??'1970-01-01')&&(!options?.end||Date.parse(b.t)<=Date.parse(options.end)))
      .slice(-(options?.limit??10_000)).map(b=>({...b,o:price,h:price+1,l:price-1,c:price}));
  });
  const history=new ChartHistory(read,()=>now);
  return {all,read,history,advance:()=>{now+=16*60_000;},split:()=>{price=50;},fail:(value:boolean)=>{fail=value;}};
}

it('extends beyond 10,000 bars, retains the whole window after refresh, and stops at exhaustion',async()=>{
  const {all,read,history,advance}=fixture();
  try{
    expect(await history.getBars('SPY','1Min')).toHaveLength(10_000);
    const expanded=await history.getBars('SPY','1Min',{older:true});expect(expanded).toHaveLength(20_000);
    expect(expanded[0]).toEqual(all[5000]);expect(expanded.at(-1)).toEqual(all.at(-1));
    expect(read.mock.lastCall?.[2]?.end).toBe(new Date(Date.parse(all[15000].t)-1).toISOString());
    advance();expect(await history.getBars('SPY','1Min')).toEqual(expanded);
    expect(read.mock.lastCall?.[2]).toMatchObject({start:all[5000].t,limit:1});
    expect(read.mock.calls.at(-2)?.[2]?.start).toBe(all.at(-2)!.t);
    expect(await history.getBars('SPY','1Min',{older:true})).toEqual(all);
    const calls=read.mock.calls.length;expect(await history.getBars('SPY','1Min',{older:true})).toEqual(all);expect(read).toHaveBeenCalledTimes(calls);
  }finally{history.dispose();}
});

it('revalidates split prices before extending a window and keeps cached history after a failed extension',async()=>{
  const {read,history,split,fail}=fixture();
  try{
    const original=await history.getBars('SPY','1Min');fail(true);
    await expect(history.getBars('SPY','1Min',{older:true})).rejects.toThrow('Older history unavailable');
    expect(await history.getBars('SPY','1Min')).toEqual(original);
    fail(false);split();const extended=await history.getBars('SPY','1Min',{older:true});
    expect(extended).toHaveLength(20_000);expect(extended.every(b=>b.c===50)).toBe(true);
    expect(read.mock.calls.at(-2)?.[2]?.start).toBe(original[0].t);
  }finally{history.dispose();}
});

it('shares simultaneous older reads and waits for an in-flight initial window',async()=>{
  const {read,history}=fixture();
  let release!:()=>void;const gate=new Promise<void>(resolve=>{release=resolve;});
  const initial=read.getMockImplementation()!;
  read.mockImplementationOnce(async(...args)=>{await gate;return initial(...args);});
  try{
    const current=history.getBars('SPY','1Min'),a=history.getBars('SPY','1Min',{older:true}),b=history.getBars('SPY','1Min',{older:true});
    expect(read).toHaveBeenCalledOnce();release();await current;
    const [first,second]=await Promise.all([a,b]);expect(first).toHaveLength(20_000);expect(second).toEqual(first);
    expect(read.mock.calls.filter(call=>!!call[2]?.end)).toHaveLength(1);
  }finally{history.dispose();}
});

it('six panes share an in-flight request; canceling one pane leaves the others intact',async()=>{
  let resolve!:(bars:Bar[])=>void;const read=vi.fn(()=>new Promise<Bar[]>(r=>{resolve=r;})),history=new ChartHistory(read,()=>Date.parse('2026-09-17T16:00:00Z'));
  const controllers=Array.from({length:6},()=>new AbortController()),requests=controllers.map(c=>history.getBars('SPY','5Min',{signal:c.signal}));
  const result=Promise.allSettled(requests);controllers[0].abort();
  resolve([{t:'2026-09-17T15:00:00Z',o:100,h:102,l:99,c:101,v:1000}]);
  const values=await result;expect(read).toHaveBeenCalledOnce();expect(values[0].status).toBe('rejected');expect(values.slice(1).every(v=>v.status==='fulfilled')).toBe(true);history.dispose();
});
it('a feed reset invalidates an old response before it can populate the new cache',async()=>{
  let resolve!:(bars:Bar[])=>void;const read=vi.fn(()=>new Promise<Bar[]>(r=>{resolve=r;})),history=new ChartHistory(read);
  const request=history.getBars('SPY','1Min'),rejected=expect(request).rejects.toThrow('cancelled');history.clear();resolve([]);await rejected;history.dispose();
});

function memoryStore() {
  let saved: CandleWindow | undefined;
  return {
    load: vi.fn<CandleStore['load']>(async () => saved),
    save: vi.fn<CandleStore['save']>(async (_series, window) => { saved = structuredClone(window); }),
    clear: vi.fn<CandleStore['clear']>(async () => { saved = undefined; })
  };
}

it('restores extended windows before the network completes and resumes from overlapping candles after a restart', async () => {
  const {read, all} = fixture(12_000), store = memoryStore();
  const first = new ChartHistory(read, () => NOW, store);
  await first.getBars('spy','1Min');
  await first.getBars('spy','1Min',{older:true});
  first.dispose();
  expect(read.mock.calls[1][2]?.start).toBe(all.at(-2)!.t);
  const reopened = new ChartHistory(read, () => NOW + 86_400_000, store);
  const next = {...all.at(-1)!, t:new Date(NOW + 60_000).toISOString()};
  const revised = {...all.at(-1)!, v:999};
  const notify = vi.fn();
  read.mockClear().mockImplementationOnce(async () => {
    expect(notify.mock.calls[0][0]).toHaveLength(12_000);
    return [all.at(-2)!, revised, next];
  });
  const result = await reopened.getBars('SPY','1Min',{onCached:notify});
  expect(result).toHaveLength(12_001);
  expect(result.slice(-2)).toEqual([revised, next]);
  expect(read.mock.calls[0][2]?.start).toBe(all.at(-2)!.t);
  expect(read.mock.calls[1][2]?.limit).toBe(1);
  expect(store.save.mock.lastCall?.[2]).toEqual([revised, next]);
  expect(await reopened.getBars('SPY','1Min',{older:true})).toBe(result);
  expect(read).toHaveBeenCalledTimes(2);
  reopened.dispose();
});

it('a changed older reference candle rebuilds the adjusted range even if the overlap looks unchanged', async () => {
  const {read, all, split, advance} = fixture(20);
  let now = NOW;
  const store = memoryStore(), history = new ChartHistory(read, () => now, store);
  await history.getBars('SPY','5Min');
  advance(); now += 16*60_000; split();
  read.mockResolvedValueOnce(all.slice(-2));
  expect((await history.getBars('SPY','5Min')).every(b => b.c === 50)).toBe(true);
  expect(read.mock.calls.at(-2)?.[2]?.limit).toBe(1);
  expect(read.mock.lastCall?.[2]).toMatchObject({start:all[0].t, limit:Number.MAX_SAFE_INTEGER});
  expect(store.save.mock.lastCall?.[2]).toBeUndefined();
  history.dispose();
});

it('keeps bars after network failures and skips disk writes for unchanged refreshes', async () => {
  const {read, all} = fixture(20), store = memoryStore();
  const first = new ChartHistory(read, () => NOW, store);
  await first.getBars('SPY','1Min'); first.dispose();
  const history = new ChartHistory(read, () => NOW, store), onCached = vi.fn();
  read.mockRejectedValueOnce(new Error('offline'));
  await expect(history.getBars('SPY','1Min',{onCached})).rejects.toThrow('offline');
  expect(onCached).toHaveBeenCalledWith(all);
  expect(await history.getBars('SPY','1Min')).toEqual(all);
  expect(read.mock.lastCall?.[2]?.start).toBe(all.at(-2)!.t);
  expect(store.save).toHaveBeenCalledOnce();
  history.dispose();
});

it('recovers from damaged storage and retries a failed write with the full local window', async () => {
  const {read, all} = fixture(10), store = memoryStore(), warn = vi.fn();
  store.load.mockRejectedValueOnce(new Error('corrupt'));
  store.save.mockRejectedValueOnce(new Error('full'));
  const history = new ChartHistory(read, () => NOW, store, warn);
  expect(await history.getBars('SPY','5Min')).toEqual(all);
  expect(warn).toHaveBeenCalledWith('SPY');
  expect(await history.getBars('SPY','5Min')).toEqual(all);
  expect(store.save.mock.lastCall?.[2]).toBeUndefined();
  expect((await store.load({symbol:'SPY', timeframe:'5Min', feed:'sip'}))?.bars).toEqual(all);
  history.dispose();
});

it('invalidates pending reads only for the cleared symbol and waits for deletion before repopulating', async () => {
  const {read, all} = fixture(10), store = memoryStore();
  const history = new ChartHistory(read, () => NOW, store);
  await history.getBars('SPY','5Min');
  await history.getBars('SPYB','5Min');
  let respond!: (bars: Bar[]) => void, finish!: () => void;
  read.mockImplementationOnce(() => new Promise(resolve => { respond = resolve; }));
  store.clear.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const stale = history.getBars('SPY','5Min');
  const rejected = expect(stale).rejects.toMatchObject({name:'AbortError'});
  const clearing = history.clearSymbol(' spy ');
  expect(read.mock.lastCall?.[2]?.signal?.aborted).toBe(true);
  const replacement = history.getBars('SPY','5Min');
  respond(all); await rejected;
  const reads = read.mock.calls.length;
  await history.getBars('SPYB','5Min');
  expect(read).toHaveBeenCalledTimes(reads + 1);
  expect(read.mock.lastCall?.[2]?.start).toBe(all.at(-2)!.t);
  store.load.mockResolvedValueOnce(undefined);
  finish(); await clearing; await replacement;
  expect(read.mock.lastCall?.[2]?.limit).toBe(10_000);
  expect(store.clear).toHaveBeenCalledWith('SPY');
  history.dispose();
});

it('reuses a settled full chart across subscriptions but still loads explicit older history',async()=>{
  const now=NOW, stored:CandleWindow={bars:[{t:'2026-09-16T04:00Z',o:10,h:11,l:9,c:10,v:100}],checkedAt:now,exhausted:false,
    coverageStart:Date.parse('2000-01-01'),fetchedThrough:now,refreshedAt:now};
  const store={load:vi.fn(async()=>stored),save:vi.fn(async()=>{}),clear:vi.fn(async()=>{})};
  const read=vi.fn<MarketReads['getBars']>(async()=>[]),history=new ChartHistory(read,()=>now,store,undefined,undefined,async()=>now-60_000);
  expect(await history.getBars('SPY','1Day')).toEqual(stored.bars);expect(read).not.toHaveBeenCalled();
  await history.getBars('SPY','1Day',{older:true});expect(read).toHaveBeenCalled();history.dispose();
});
