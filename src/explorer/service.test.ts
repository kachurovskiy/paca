import { describe,expect,it,vi } from 'vitest';
import { VolumeExplorer } from './service';
import { DEFAULT_EXPLORER,type ExplorerData,type ExplorerReads,type ExplorerSnapshot } from './types';
import { EXPLORER_NOW,explorerBars } from '../../e2e/support/explorer-bars';
import { ChartHistory } from '../market/chart-history';
import { MarketCalendar } from '../market/calendar';
import { ScanData } from '../market/scan-data';
import { VolumeRankings } from '../market/volume-ranking';

const fixture=explorerBars(),flat=explorerBars('1Hour',true).bars;
function data(reads:ExplorerReads,now:()=>number):ExplorerData{const rankings=new VolumeRankings(reads,now);return {...reads,ranking:rankings.get.bind(rankings),
  bars:async(symbols,timeframe,start,end,signal)=>Object.fromEntries(Object.entries(await reads.bars(symbols,timeframe,start,end,signal)).map(([symbol,bars])=>[symbol,{bars}]))};}
function setup(count=250){
  let now=EXPLORER_NOW;
  const assets=Array.from({length:count},(_,i)=>({symbol:'S'+i,name:'Instrument '+i}));
  const snapshots:Record<string,ExplorerSnapshot>=Object.fromEntries(assets.map((a,i)=>[a.symbol,{...fixture.snapshot,previous:{...fixture.snapshot.previous!,v:count-i}}]));
  const reads={assets:vi.fn(async()=>assets),calendar:vi.fn(async()=>fixture.sessions),
    snapshots:vi.fn(async(symbols:string[])=>Object.fromEntries(symbols.map(s=>[s,snapshots[s]]))),
    bars:vi.fn(async(symbols:string[])=>Object.fromEntries(symbols.map(s=>[s,s==='S104'?fixture.bars:flat])))};
  const history=new ChartHistory(vi.fn(),()=>now,undefined,undefined,reads.bars);
  const explorer=new VolumeExplorer(new ScanData(reads,history,new MarketCalendar(reads.calendar,()=>now),()=>now),()=>now);
  return {explorer,reads,snapshots,setNow:(at:number)=>{now=at;}};
}
describe('volume scan lifecycle',()=>{
  it('ranks the whole universe beyond the top 100, then only downloads the requested top N',async()=>{
    const {explorer,reads}=setup();
    await explorer.scan({...DEFAULT_EXPLORER,count:200});
    expect(explorer.model).toMatchObject({phase:'done',universe:250,covered:250,total:200,progress:200,volumeDate:'2026-09-16'});
    expect(reads.snapshots.mock.calls.map(c=>c[0].length)).toEqual([200,50]);
    expect(reads.bars.mock.calls.flatMap(c=>c[0])).toEqual(Array.from({length:200},(_,i)=>'S'+i));
    expect(explorer.model.rows[104]).toMatchObject({symbol:'S104',rank:105,analysis:{qualifies:true}});
    expect(explorer.model.rows.filter(r=>r.analysis?.qualifies)).toHaveLength(1);
  });
  it('selects and downloads the top N by USD turnover instead of number of shares',async()=>{
    const {explorer,reads,snapshots}=setup(110);
    snapshots.S0.previous={...snapshots.S0.previous!,o:1,h:1,l:1,c:1,vw:1};
    snapshots.S109.previous={...snapshots.S109.previous!,o:1000,h:1000,l:1000,c:1000,v:50,vw:1000};
    await explorer.scan({...DEFAULT_EXPLORER,count:100});
    expect(reads.bars.mock.calls.flatMap(call=>call[0])).toEqual(['S109',...Array.from({length:99},(_,i)=>'S'+(i+1))]);
    expect(explorer.model.rows[0]).toMatchObject({symbol:'S109',rank:1,dollarVolume:50000});
  });
  it('leaves failed history batches visible and stops on a failed volume ranking batch',async()=>{
    const {explorer,reads}=setup(110);
    reads.bars.mockRejectedValueOnce(new Error('History unavailable'));
    await explorer.scan(DEFAULT_EXPLORER);
    expect(explorer.model.phase).toBe('done');expect(explorer.model.rows.filter(r=>r.state==='error')).toHaveLength(4);
    expect(explorer.model.rows[0].analysis).toBeUndefined();
    reads.snapshots.mockRejectedValueOnce(new Error('Rate limited'));
    await explorer.scan(DEFAULT_EXPLORER,true);
    expect(explorer.model).toMatchObject({phase:'error',error:'Rate limited',rows:[]});
  });
  it('retains cached charts on network failure and retries only failed cards without reranking',async()=>{
    const {explorer,reads,setNow}=setup(8);
    await explorer.scan(DEFAULT_EXPLORER);setNow(EXPLORER_NOW+3*3600_000);
    const original=explorer.model.rows[0].bars;
    reads.bars.mockRejectedValueOnce(new Error('Cannot reach Alpaca.'));
    await explorer.scan(DEFAULT_EXPLORER);
    expect(explorer.model.rows.filter(row=>row.state==='error')).toHaveLength(4);
    expect(explorer.model.rows[0]).toMatchObject({state:'error',bars:original,error:'Cannot reach Alpaca.'});
    expect(explorer.model.rows[0].analysis).toBeUndefined();
    const successful=explorer.model.rows.slice(4),snapshotReads=reads.snapshots.mock.calls.length;
    const rankedAt=explorer.model.rankedAt;
    reads.bars.mockClear();
    await explorer.retry('S0');
    expect(explorer.model.rows[0]).toMatchObject({state:'ready',error:undefined});
    expect(reads.bars.mock.calls.flatMap(call=>call[0]).every(symbol=>symbol==='S0')).toBe(true);
    reads.bars.mockClear();await explorer.retry();
    expect(explorer.model.rows.every(row=>row.state==='ready')).toBe(true);
    expect(new Set(reads.bars.mock.calls.flatMap(call=>call[0]))).toEqual(new Set(['S1','S2','S3']));
    for(let i=0;i<successful.length;i++)expect(explorer.model.rows[i+4]).toBe(successful[i]);
    expect(explorer.model.rankedAt).toBe(rankedAt);expect(reads.assets).toHaveBeenCalledOnce();
    expect(reads.snapshots).toHaveBeenCalledTimes(snapshotReads);
  });
  it('preserves freshly downloaded candles when a price snapshot refresh fails',async()=>{
    const at=Date.parse('2026-09-17T19:50:00Z');
    const reads:ExplorerReads={assets:async()=>[{symbol:'AAA',name:'Alpha'}],calendar:async()=>fixture.sessions,
      snapshots:vi.fn().mockResolvedValueOnce({AAA:{...fixture.snapshot,priceAt:at-90_000}}).mockRejectedValueOnce(new Error('Snapshot offline')),
      bars:async()=>({AAA:fixture.bars})};
    const explorer=new VolumeExplorer(data(reads,()=>at),()=>at);await explorer.scan(DEFAULT_EXPLORER);
    expect(explorer.model.rows[0]).toMatchObject({state:'error',error:'Snapshot offline',analysis:undefined});
    expect(explorer.model.rows[0].bars!.length).toBeGreaterThan(0);
  });
  it('publishes cached candles before refresh finishes, and ignores a stopped retry',async()=>{
    const {explorer,reads,setNow}=setup(4);await explorer.scan(DEFAULT_EXPLORER);setNow(EXPLORER_NOW+600_000);
    reads.bars.mockRejectedValueOnce(new Error('offline'));await explorer.scan(DEFAULT_EXPLORER);
    let release!:(value:Record<string,typeof flat>)=>void;
    reads.bars.mockImplementationOnce(()=>new Promise(resolve=>{release=resolve;}));
    const pending=explorer.retry();await vi.waitFor(()=>expect(release).toBeTypeOf('function'));
    expect(explorer.model.rows.every(row=>row.state==='pending'&&row.bars?.length)).toBe(true);
    const calls=reads.bars.mock.calls.length;await explorer.retry();expect(reads.bars).toHaveBeenCalledTimes(calls);
    explorer.stop();const stopped=explorer.model;release({S0:flat});await pending;expect(explorer.model).toBe(stopped);
  });
  it('fills top N from eligible prices and shares the downloaded candles with chart cards',async()=>{
    const {explorer,reads,snapshots}=setup(110);
    snapshots.S0.price=.5;snapshots.S1.price=1001;snapshots.S2.price=null;
    await explorer.scan({...DEFAULT_EXPLORER,count:100});
    expect(explorer.model).toMatchObject({covered:107,total:100,progress:100});
    expect(reads.bars.mock.calls.flatMap(call=>call[0])).toEqual(Array.from({length:100},(_,i)=>'S'+(i+3)));
    expect(explorer.model.rows[0]).toMatchObject({symbol:'S3',rank:1});
    const raw=flat[0];
    expect(explorer.model.rows[0].bars![0]).toEqual({time:Date.parse(raw.t)/1000,open:raw.o,high:raw.h,low:raw.l,close:raw.c,volume:raw.v});
    expect(explorer.model.rows[0].bars).toHaveLength(flat.length);
  });
  it.each(['1Hour','1Day'] as const)('keeps incomplete %s candles out of the card data',async timeframe=>{
    const at=Date.parse('2026-09-17T19:50:00Z'),history=explorerBars(timeframe).bars;
    const reads:ExplorerReads={assets:async()=>[{symbol:'AAA',name:'Alpha'}],calendar:async()=>fixture.sessions,
      snapshots:async()=>({AAA:{...fixture.snapshot,priceAt:at}}),bars:async()=>({AAA:history})};
    const explorer=new VolumeExplorer(data(reads,()=>at),()=>at);await explorer.scan({...DEFAULT_EXPLORER,timeframe});
    const last=explorer.model.rows[0].bars!.at(-1)!;
    expect(last.time).toBe(Date.parse(timeframe==='1Hour'?'2026-09-17T18:00:00Z':'2026-09-16T04:00:00Z')/1000);
  });
  it('removes stocks that leave the price range on refreshed quotes without leaving rank gaps',async()=>{
    const at=Date.parse('2026-09-17T19:50:00Z'),snapshot={...fixture.snapshot,priceAt:at-90_000};
    const reads:ExplorerReads={assets:async()=>[{symbol:'AAA',name:'Alpha'},{symbol:'BBB',name:'Beta'}],calendar:async()=>fixture.sessions,
      snapshots:vi.fn().mockResolvedValueOnce({AAA:snapshot,BBB:snapshot}).mockResolvedValue({AAA:{...snapshot,price:.99},BBB:{...snapshot,price:100}}),
      bars:async()=>({AAA:fixture.bars,BBB:fixture.bars})};
    const explorer=new VolumeExplorer(data(reads,()=>at),()=>at);await explorer.scan(DEFAULT_EXPLORER);
    expect(explorer.model).toMatchObject({phase:'done',progress:2,total:2});
    expect(explorer.model.rows).toHaveLength(1);expect(explorer.model.rows[0]).toMatchObject({symbol:'BBB',rank:1});
  });
  it('does not let stopped or superseded responses overwrite a new scan',async()=>{
    const {explorer,reads}=setup(110);
    let release!:(value:Record<string,ExplorerSnapshot>)=>void;
    reads.snapshots.mockImplementationOnce(()=>new Promise(resolve=>{release=resolve;}));
    const old=explorer.scan(DEFAULT_EXPLORER);
    await vi.waitFor(()=>expect(release).toBeTypeOf('function'));
    explorer.stop();expect(explorer.model.phase).toBe('stopped');
    await explorer.scan({...DEFAULT_EXPLORER,count:100});
    const completed=explorer.model;release({});await old;
    expect(explorer.model).toBe(completed);expect(completed.rows).toHaveLength(100);
    explorer.dispose();await explorer.scan(DEFAULT_EXPLORER);expect(explorer.model).toBe(completed);
  });
  it('limits concurrent history work and preserves unscanned rows when stopped',async()=>{
    const {explorer,reads}=setup(110),releases:Array<()=>void>=[];
    reads.bars.mockImplementation(()=>new Promise(resolve=>releases.push(()=>resolve({}))));
    const pending=explorer.scan(DEFAULT_EXPLORER);
    await vi.waitFor(()=>expect(releases).toHaveLength(2));
    expect(explorer.model.rows.every(r=>r.state==='pending')).toBe(true);
    explorer.stop();releases.forEach(release=>release());await pending;
    expect(reads.bars).toHaveBeenCalledTimes(2);expect(explorer.model.phase).toBe('stopped');
    expect(explorer.model.rows.every(r=>!r.analysis)).toBe(true);
  });
  it('cancels outstanding scan work on disconnect and ignores responses that arrive afterward',async()=>{
    const {explorer,reads}=setup(110),releases:Array<()=>void>=[];
    reads.bars.mockImplementation(()=>new Promise(resolve=>releases.push(()=>resolve({}))));
    const pending=explorer.scan(DEFAULT_EXPLORER);
    await vi.waitFor(()=>expect(releases).toHaveLength(2));
    explorer.dispose();const stopped=explorer.model;
    releases.forEach(release=>release());await pending;
    expect(explorer.model).toBe(stopped);expect(reads.bars).toHaveBeenCalledTimes(2);
    await explorer.scan(DEFAULT_EXPLORER);expect(explorer.model).toBe(stopped);
  });
  it('validates controls before starting any request and exposes missing volume coverage',async()=>{
    const {explorer,reads,snapshots}=setup(110);
    await expect(explorer.scan({...DEFAULT_EXPLORER,count:150})).rejects.toThrow('100');expect(reads.assets).not.toHaveBeenCalled();
    delete snapshots.S0;delete snapshots.S1;
    await explorer.scan(DEFAULT_EXPLORER);
    expect(explorer.model).toMatchObject({covered:108,universe:110,total:108});
  });
  it('refreshes aging snapshots during an open session before estimating levels',async()=>{
    const at=Date.parse('2026-09-17T19:50:00Z'),reads:ExplorerReads={assets:async()=>[{symbol:'AAA',name:'Alpha'}],calendar:async()=>fixture.sessions,
      snapshots:vi.fn(async()=>({AAA:{...fixture.snapshot,priceAt:at-90_000}})),bars:async()=>({AAA:fixture.bars})};
    await new VolumeExplorer(data(reads,()=>at),()=>at).scan(DEFAULT_EXPLORER);
    expect(reads.snapshots).toHaveBeenCalledTimes(2);
  });
  it('requests six calendar months of hourly history and the calendar covering that whole period',async()=>{
    const reads:ExplorerReads={assets:async()=>[{symbol:'AAA',name:'Alpha'}],calendar:vi.fn(async()=>fixture.sessions),
      snapshots:async()=>({AAA:fixture.snapshot}),bars:vi.fn(async()=>({AAA:flat}))};
    await new VolumeExplorer(data(reads,()=>EXPLORER_NOW),()=>EXPLORER_NOW).scan(DEFAULT_EXPLORER);
    expect(reads.bars).toHaveBeenCalledWith(['AAA'],'1Hour','2026-03-17T20:01:00.000Z','2026-09-17T20:01:00.000Z',expect.any(AbortSignal));
    expect(reads.calendar).toHaveBeenCalledWith('2026-03-03','2026-09-17',expect.any(AbortSignal));
  });
  it('refreshes USD rankings and analysis while reusing the catalog, calendar and completed history',async()=>{
    const {explorer,reads,snapshots}=setup(110);
    await explorer.scan(DEFAULT_EXPLORER);
    const historyReads=reads.bars.mock.calls.length,snapshotReads=reads.snapshots.mock.calls.length;
    snapshots.S109={...snapshots.S109,previous:{...snapshots.S109.previous!,v:1000}};
    await explorer.scan({...DEFAULT_EXPLORER,minRewardRisk:3},true);
    expect(reads.assets).toHaveBeenCalledOnce();expect(reads.calendar).toHaveBeenCalledOnce();
    expect(reads.bars).toHaveBeenCalledTimes(historyReads);expect(reads.snapshots).toHaveBeenCalledTimes(snapshotReads+1);
    expect(explorer.model.rows[0]).toMatchObject({symbol:'S109',rank:1});
    expect(explorer.model.rows.find(row=>row.symbol==='S104')?.analysis).toMatchObject({qualifies:false});
  });
  it('reuses ranking across scan settings but refreshes selected prices before analysis',async()=>{
    let now=EXPLORER_NOW;
    const assets=Array.from({length:110},(_,i)=>({symbol:'S'+i,name:'Instrument '+i}));
    const reads:ExplorerReads={assets:vi.fn(async()=>assets),calendar:async()=>fixture.sessions,bars:async()=>({}),
      snapshots:vi.fn(async(symbols:string[])=>Object.fromEntries(symbols.map((symbol,i)=>[symbol,{...fixture.snapshot,
        price:now>EXPLORER_NOW&&symbol==='S0'?.5:100,priceAt:now,previous:{...fixture.snapshot.previous!,v:110-i}}])))};
    const explorer=new VolumeExplorer(data(reads,()=>now),()=>now);
    await explorer.scan({...DEFAULT_EXPLORER,count:100});now+=3*3600_000;
    await explorer.scan({...DEFAULT_EXPLORER,count:100,timeframe:'1Day'});
    expect(reads.assets).toHaveBeenCalledOnce();
    expect(vi.mocked(reads.snapshots).mock.calls.map(call=>call[0].length)).toEqual([110,100]);
    expect(explorer.model).toMatchObject({phase:'done',rankedAt:EXPLORER_NOW,rankingReused:true,covered:110});
    expect(explorer.model.rows).toHaveLength(99);expect(explorer.model.rows[0]).toMatchObject({symbol:'S1',rank:1,snapshot:{priceAt:now}});
  });
  it('switches the cached ranking to the new completed day after extended trading ends',async()=>{
    let now=EXPLORER_NOW;
    const reads:ExplorerReads={assets:vi.fn(async()=>[{symbol:'AAA',name:'Alpha'},{symbol:'BBB',name:'Beta'}]),
      calendar:async()=>fixture.sessions,bars:async()=>({}),snapshots:async()=>({
        AAA:{...fixture.snapshot,daily:{...fixture.snapshot.daily!,v:10},previous:{...fixture.snapshot.previous!,v:100}},
        BBB:{...fixture.snapshot,daily:{...fixture.snapshot.daily!,v:100},previous:{...fixture.snapshot.previous!,v:10}},
      })};
    const explorer=new VolumeExplorer(data(reads,()=>now),()=>now);
    await explorer.scan(DEFAULT_EXPLORER);
    expect(explorer.model).toMatchObject({volumeDate:'2026-09-16',rankingReused:false});
    expect(explorer.model.rows[0].symbol).toBe('AAA');
    now=Date.parse('2026-09-18T00:01:00Z');await explorer.scan(DEFAULT_EXPLORER);
    expect(explorer.model).toMatchObject({volumeDate:'2026-09-17',rankingReused:false});
    expect(explorer.model.rows[0].symbol).toBe('BBB');
    now+=3600_000;await explorer.scan(DEFAULT_EXPLORER);
    expect(explorer.model.rankingReused).toBe(true);expect(reads.assets).toHaveBeenCalledTimes(2);
  });
});
