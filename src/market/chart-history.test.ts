import { expect, it, vi } from 'vitest';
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
    expect(read.mock.lastCall?.[2]?.start).toBe(all[5000].t);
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
