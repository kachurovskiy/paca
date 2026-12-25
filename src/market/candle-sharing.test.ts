import { expect, it, vi } from 'vitest';
import { ChartHistory } from './chart-history';
import type { CandleStore, CandleWindow, Series } from './candle-store';
import type { MarketReads } from '../broker/reads';
import type { ExplorerReads } from '../explorer/types';

const end = Date.parse('2026-09-17T19:50:00Z'), start = end-180*86400_000;
const bar = (at: number, price=100) => ({t:new Date(at).toISOString(),o:price,h:price+1,l:price-1,c:price,v:10});
const all = [bar(start+3600_000),bar(end-7200_000),bar(end-3600_000),bar(end)];
const key = (series: Series) => [series.symbol,series.timeframe,series.feed].join(':');
function fixture() {
  let now = end;
  let values = all;
  const rows = new Map<string,CandleWindow>();
  const store: Pick<CandleStore,'load'|'save'|'clear'> = {
    load:vi.fn(async series=>structuredClone(rows.get(key(series)))),
    save:vi.fn(async(series,window)=>{rows.set(key(series),structuredClone(window));}),
    clear:vi.fn(async symbol=>{for(const entry of rows.keys())if(entry.startsWith(symbol+':'))rows.delete(entry);})
  };
  const batch = vi.fn<ExplorerReads['bars']>(async(symbols,_timeframe,from,to)=>Object.fromEntries(symbols.map(symbol=>[symbol,
    values.filter(b=>Date.parse(b.t)>=Date.parse(from)&&Date.parse(b.t)<=Date.parse(to))])));
  const single = vi.fn<MarketReads['getBars']>(async(_symbol,_timeframe,options)=>values
    .filter(b=>Date.parse(b.t)>=Date.parse(options!.start!)&&Date.parse(b.t)<=Date.parse(options?.end??new Date(now).toISOString()))
    .slice(-options!.limit!));
  const create = () => new ChartHistory(single,()=>now,store,undefined,batch);
  const history = create();
  const scan = (candles=history,signal=new AbortController().signal,symbols=['AAA'],from=start) =>
    candles.range(symbols,'1Hour',new Date(from).toISOString(),new Date(now).toISOString(),end-3600_000,
      bars=>bars.some(b=>b.t===all.at(-2)!.t),signal);
  return {history,create,scan,batch,single,store,rows,setNow:(at:number)=>{now=at;},setBars:(bars:typeof all)=>{values=bars;}};
}

it('shares raw candles in both directions and fetches only a chart’s missing prefix and tail', async()=>{
  const {history,scan,single,batch}=fixture();
  await scan(); expect(batch).toHaveBeenCalledOnce();
  const cached=vi.fn();
  expect(await history.getBars('AAA','1Hour',{onCached:cached})).toEqual(all);
  expect(cached).toHaveBeenCalledWith(all);
  expect(single.mock.calls[0][2]?.start).toBe(all.at(-2)!.t);
  expect(single.mock.calls[1][2]?.end).toBe(new Date(Date.parse(all[0].t)-1).toISOString());
  await history.getBars('BBB','1Hour');
  await scan(history,undefined,['AAA','BBB']);
  expect(batch).toHaveBeenCalledOnce();
  history.dispose();
});

it('restores scan candles after reconnect and fetches only the overlap after expiry',async()=>{
  const {history,create,scan,batch,setNow}=fixture();
  await scan(); history.dispose();
  const reopened=create();
  await scan(reopened);expect(batch).toHaveBeenCalledOnce();
  setNow(end+600_000);await scan(reopened);
  expect(batch).toHaveBeenCalledTimes(2);
  expect(batch.mock.lastCall?.[2]).toBe(all.at(-2)!.t);
  reopened.dispose();
});

it('keeps scan refreshes batched even when disk reads finish at different times',async()=>{
  const {history,create,scan,batch,setNow,store,rows}=fixture();
  const symbols=['AAA','BBB','CCC','DDD'];
  await scan(history,undefined,symbols);history.dispose();setNow(end+600_000);
  vi.mocked(store.load).mockImplementation(async series=>{
    await new Promise(resolve=>setTimeout(resolve,symbols.indexOf(series.symbol)*5));
    return structuredClone(rows.get(key(series)));
  });
  const reopened=create();await scan(reopened,undefined,symbols);
  expect(batch.mock.calls.map(call=>call[0])).toEqual([symbols,symbols]);reopened.dispose();
});

it('fills only missing older coverage and keeps it when switching back to a full chart',async()=>{
  const {history,scan,batch,single}=fixture();
  await scan(history,undefined,['AAA'],end-10*86400_000);
  await scan();
  expect(batch).toHaveBeenCalledTimes(2);
  expect(batch.mock.lastCall?.slice(2,4)).toEqual([new Date(start).toISOString(),new Date(Date.parse(all[1].t)-1).toISOString()]);
  expect(await history.getBars('AAA','1Hour')).toEqual(all);
  expect(single.mock.calls[0][2]?.start).toBe(all.at(-2)!.t);
  history.dispose();
});

it('shares an in-flight scan with a terminal pane even if the scan is stopped',async()=>{
  const {history,scan,batch,single}=fixture();
  let release!:(values:Record<string,typeof all>)=>void;
  batch.mockImplementationOnce(()=>new Promise(resolve=>{release=resolve;}));
  const controller=new AbortController(),pending=scan(history,controller.signal);
  const rejected=expect(pending).rejects.toMatchObject({name:'AbortError'});
  await vi.waitFor(()=>expect(batch).toHaveBeenCalledOnce());
  const chart=history.getBars('AAA','1Hour');controller.abort();await rejected;
  expect(batch.mock.lastCall?.[4].aborted).toBe(false);
  release({AAA:all});expect(await chart).toEqual(all);
  expect(single.mock.calls[0][2]?.start).toBe(all.at(-2)!.t);
  history.dispose();
});

it('clears scan and chart coverage together and separates SIP from overnight histories',async()=>{
  const {history,scan,batch,single,rows}=fixture();
  await scan();await history.getBars('AAA','1Hour',{feed:'boats'});
  expect(single.mock.lastCall?.[2]).toMatchObject({feed:'boats'});
  expect(rows.size).toBe(2);
  await history.clearSymbol('AAA');expect(rows.size).toBe(0);
  await scan();expect(batch).toHaveBeenCalledTimes(2);
  expect(batch.mock.lastCall?.[2]).toBe(new Date(start).toISOString());
  history.dispose();
});

it('reuses daily SIP candles when the terminal is on the overnight quote feed',async()=>{
  const {history,batch,single,rows}=fixture();
  await history.getBars('AAA','1Day',{feed:'boats'});
  expect(single.mock.lastCall?.[2]?.feed).toBe('sip');
  await history.range(['AAA'],'1Day',new Date(start).toISOString(),new Date(end).toISOString(),end,()=>true,new AbortController().signal);
  expect(batch).not.toHaveBeenCalled();expect([...rows.keys()]).toEqual(['AAA:1Day:sip']);history.dispose();
});

it('waits for a pending cache deletion before restoring a new scan',async()=>{
  const {history,scan,batch,store,rows}=fixture();
  await scan();
  let release!:()=>void;
  vi.mocked(store.clear).mockImplementationOnce(async()=>{
    await new Promise<void>(resolve=>{release=resolve;});rows.clear();
  });
  const clearing=history.clearSymbol('AAA'),pending=scan();
  release();await clearing;await pending;
  expect(batch).toHaveBeenCalledTimes(2);
  expect(batch.mock.lastCall?.[2]).toBe(new Date(start).toISOString());history.dispose();
});

it('revalidates split-adjusted prices across the shared historical window',async()=>{
  const {history,scan,batch,setBars,setNow}=fixture();
  await scan();setNow(end+600_000);setBars(all.map(b=>bar(Date.parse(b.t),50)));
  const result=await scan();expect(result.AAA.bars.every(b=>b.o===50)).toBe(true);
  expect(batch).toHaveBeenCalledTimes(3);
  expect(batch.mock.lastCall?.[2]).toBe(all[0].t);
  expect((await history.getBars('AAA','1Hour')).every(b=>b.o===50)).toBe(true);
  history.dispose();
});

it('does not reuse a candle fetched before it finished, even when the cached bar has the expected timestamp',async()=>{
  const {history,scan,batch,setBars,setNow}=fixture();
  await scan();setNow(end+60_000);setBars(all.map((b,i)=>i===all.length-1?bar(Date.parse(b.t),110):b));
  const result=await history.range(['AAA'],'1Hour',new Date(start).toISOString(),new Date(end+60_000).toISOString(),end+30_000,
    bars=>bars.some(b=>b.t===all.at(-1)!.t),new AbortController().signal);
  expect(result.AAA.bars.at(-1)?.c).toBe(110);expect(batch).toHaveBeenCalledTimes(2);
  history.dispose();
});

it('keeps restored candles visible during a failed refresh and isolates symbols with different refresh windows',async()=>{
  const {history,create,scan,batch,setNow,rows}=fixture();
  await scan(history,undefined,['AAA','BBB']);history.dispose();setNow(end+3*3600_000);
  const saved=structuredClone(rows.get('AAA:1Hour:sip')!);
  // BBB needs a different overlap request; a failure in AAA must not discard BBB.
  rows.set('BBB:1Hour:sip',{...saved,bars:all.slice(0,-1)});
  batch.mockImplementation(async(symbols,_timeframe,from,to)=>{
    if(symbols.includes('AAA'))throw new Error('Cannot reach Alpaca.');
    return Object.fromEntries(symbols.map(symbol=>[symbol,all.filter(b=>Date.parse(b.t)>=Date.parse(from)&&Date.parse(b.t)<=Date.parse(to))]));
  });
  const reopened=create(),cached=vi.fn();
  const result=await reopened.range(['AAA','BBB'],'1Hour',new Date(start).toISOString(),new Date(end+3*3600_000).toISOString(),end,()=>true,new AbortController().signal,cached);
  expect(result.AAA).toEqual({bars:all,error:'Cannot reach Alpaca.'});expect(result.BBB).toEqual({bars:all});
  expect(cached).toHaveBeenCalledWith('AAA',all);
  expect(rows.get('AAA:1Hour:sip')).toEqual(saved); // No failed refresh advances persisted freshness.
  batch.mockImplementation(async symbols=>Object.fromEntries(symbols.map(symbol=>[symbol,all])));
  expect((await scan(reopened)).AAA).toEqual({bars:all});reopened.dispose();
});

it('reports an uncached failure per symbol and retries it without caching an empty success',async()=>{
  const {history,scan,batch,rows}=fixture();
  batch.mockRejectedValueOnce(new Error('offline'));
  expect((await scan()).AAA).toEqual({bars:[],error:'offline'});expect(rows.size).toBe(0);
  expect((await scan()).AAA).toEqual({bars:all});expect(batch).toHaveBeenCalledTimes(2);history.dispose();
});

it('does not revive cached candles when a symbol is cleared during a range refresh',async()=>{
  const {history,scan,batch,setNow}=fixture();await scan();setNow(end+600_000);
  let release!:(values:Record<string,typeof all>)=>void;
  batch.mockImplementationOnce(()=>new Promise(resolve=>{release=resolve;}));
  const pending=scan(),rejected=expect(pending).rejects.toMatchObject({name:'AbortError'});
  await vi.waitFor(()=>expect(release).toBeTypeOf('function'));
  await history.clearSymbol('AAA');release({AAA:all});await rejected;history.dispose();
});
