import { describe,expect,it,vi } from 'vitest';
import { ScanData } from './scan-data';
import { ChartHistory } from './chart-history';
import { MarketCalendar } from './calendar';
import { completedBars, scanContext } from '../explorer/analysis';
import { EXPLORER_NOW,explorerBars } from '../../e2e/support/explorer-bars';
import type { Bar } from '../core/types';
import type { ExplorerTimeframe } from '../explorer/types';

const fixture=explorerBars(),start='2026-03-17T00:00:00.000Z';
function setup(){
  let now=EXPLORER_NOW;
  const reads={assets:vi.fn(async()=>[{symbol:'AAA',name:'Alpha'}]),snapshots:vi.fn(async()=>({})),
    calendar:vi.fn(async(first:string,last:string)=>fixture.sessions.filter(session=>session.date>=first&&session.date<=last)),
    bars:vi.fn(async(symbols:string[],timeframe:ExplorerTimeframe,from:string,end:string)=>Object.fromEntries(symbols.map(symbol=>[symbol,
      explorerBars(timeframe).bars.filter(bar=>bar.t>=from&&bar.t<=end)])))};
  const candles=new ChartHistory(vi.fn(),()=>now,undefined,undefined,reads.bars),calendar=new MarketCalendar(reads.calendar,()=>now);
  const cache=new ScanData(reads,candles,calendar,()=>now),signal=new AbortController().signal;
  return {cache,reads,signal,setNow:(at:number)=>{now=at;},history:(symbols=['AAA'],timeframe:ExplorerTimeframe='1Hour',from=start,requestSignal=signal)=>
    cache.bars(symbols,timeframe,from,new Date(now).toISOString(),requestSignal).then(values=>Object.fromEntries(Object.entries(values).map(([symbol,{bars}])=>
      [symbol,completedBars(bars,timeframe,scanContext(fixture.sessions,now),now,fixture.sessions).map(bar=>({t:new Date(bar.time*1000).toISOString(),o:bar.open,h:bar.high,l:bar.low,c:bar.close,v:bar.volume}))])))};
}
describe('Explore session cache',()=>{
  it('reuses the catalog for an hour, then reloads it and clears it on disconnect',async()=>{
    const {cache,reads,signal,setNow}=setup();
    await cache.assets(signal);setNow(EXPLORER_NOW+3599_000);await cache.assets(signal);expect(reads.assets).toHaveBeenCalledOnce();
    setNow(EXPLORER_NOW+3600_000);await cache.assets(signal);expect(reads.assets).toHaveBeenCalledTimes(2);
    cache.dispose();await expect(cache.assets(signal)).rejects.toMatchObject({name:'AbortError'});
  });
  it('reuses covered calendar windows, fetching larger or expired windows',async()=>{
    const {cache,reads,signal,setNow}=setup();
    await cache.calendar('2026-03-01','2026-09-17',signal);
    const values=await cache.calendar('2026-09-01','2026-09-17',signal);
    expect(values.every(session=>session.date>='2026-09-01')).toBe(true);expect(reads.calendar).toHaveBeenCalledOnce();
    await cache.calendar('2026-01-01','2026-09-17',signal);expect(reads.calendar).toHaveBeenCalledTimes(2);
    setNow(EXPLORER_NOW+3600_000);await cache.calendar('2026-01-01','2026-09-17',signal);expect(reads.calendar).toHaveBeenCalledTimes(3);
  });
  it('fetches only uncached symbols and keeps hourly and daily history separate',async()=>{
    const {history,reads,setNow}=setup();
    const original=await history();setNow(EXPLORER_NOW+60_000);
    expect((await history(['AAA','BBB'])).AAA).toEqual(original.AAA);
    expect(reads.bars.mock.calls.map(call=>call[0])).toEqual([['AAA'],['BBB']]);
    await history(['AAA'],'1Day');expect(reads.bars).toHaveBeenCalledTimes(3);
    await history(['AAA'],'1Hour');await history(['AAA'],'1Day');expect(reads.bars).toHaveBeenCalledTimes(3);
  });
  it('refetches at a completed-candle boundary instead of reusing an old incomplete bar',async()=>{
    const {history,reads,setNow}=setup();setNow(Date.parse('2026-09-17T19:59:00Z'));
    expect((await history()).AAA.at(-1)!.t).toBe('2026-09-17T18:00:00.000Z');
    const updated=fixture.bars.map((bar,i)=>i===fixture.bars.length-1?{...bar,o:120,c:120,h:121,l:119}:bar);
    reads.bars.mockResolvedValue({AAA:updated});setNow(EXPLORER_NOW);
    expect((await history()).AAA.at(-1)).toMatchObject({t:'2026-09-17T19:00:00.000Z',c:120});
    expect(reads.bars).toHaveBeenCalledTimes(2);
  });
  it('expires candles after ten minutes even when no new session has completed',async()=>{
    const {history,reads,setNow}=setup();await history();
    setNow(EXPLORER_NOW+599_000);await history();expect(reads.bars).toHaveBeenCalledOnce();
    setNow(EXPLORER_NOW+600_000);await history();expect(reads.bars).toHaveBeenCalledTimes(2);
  });
  it('invalidates adjusted history and the catalog at the next trading date',async()=>{
    const {cache,history,reads,signal,setNow}=setup();setNow(Date.parse('2026-09-17T23:59:00Z'));
    await history();await cache.assets(signal);setNow(Date.parse('2026-09-18T00:01:00Z'));
    await history();await cache.assets(signal);expect(reads.bars).toHaveBeenCalledTimes(3);expect(reads.assets).toHaveBeenCalledTimes(2);
    expect(Date.parse(reads.bars.mock.lastCall![3])-Date.parse(reads.bars.mock.lastCall![2])).toBe(1); // Verify the adjustment anchor too.
  });
  it('trims a reused lookback window and downloads again if a longer window is needed',async()=>{
    const {history,reads}=setup();await history();
    const from='2026-09-17T18:00:00.000Z',recent=await history(['AAA'],'1Hour',from);
    expect(recent.AAA.map(bar=>bar.t)).toEqual(['2026-09-17T18:00:00.000Z','2026-09-17T19:00:00.000Z']);
    expect(reads.bars).toHaveBeenCalledOnce();
    await history(['AAA'],'1Hour','2026-02-01T00:00:00.000Z');expect(reads.bars).toHaveBeenCalledTimes(2);
  });
  it('retries missing, lagging or failed history instead of caching an incomplete result',async()=>{
    const {history,reads,cache,signal}=setup();
    reads.bars.mockResolvedValueOnce({AAA:[]}).mockResolvedValueOnce({AAA:fixture.bars.slice(0,-1)}).mockRejectedValueOnce(new Error('offline'));
    await history();await history();
    expect((await cache.bars(['AAA'],'1Hour',start,new Date(EXPLORER_NOW).toISOString(),signal)).AAA).toEqual({bars:fixture.bars.slice(0,-1),error:'offline'});
    await history();
    expect(reads.bars).toHaveBeenCalledTimes(4);
    await history();expect(reads.bars).toHaveBeenCalledTimes(4);
  });
  it('does not cache an aborted response that arrives after a newer scan',async()=>{
    const {history,reads}=setup(),controller=new AbortController();let release!:(value:Record<string,Bar[]>)=>void;
    reads.bars.mockImplementationOnce(()=>new Promise(resolve=>{release=resolve;}));
    const pending=history(['AAA'],'1Hour',start,controller.signal);
    const rejected=expect(pending).rejects.toMatchObject({name:'AbortError'});
    await vi.waitFor(()=>expect(reads.bars).toHaveBeenCalledOnce());
    controller.abort();await history();release({AAA:[]});await rejected;
    expect((await history()).AAA.length).toBeGreaterThan(0);expect(reads.bars).toHaveBeenCalledTimes(2);
  });
});
