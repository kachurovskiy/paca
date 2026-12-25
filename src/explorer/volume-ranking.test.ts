import 'fake-indexeddb/auto';
import { openDB } from 'idb';
import { describe,expect,it,vi } from 'vitest';
import { openDatabase } from '../core/database';
import { testCipher } from '../core/vault-test-fixtures';
import { VolumeRankings,VolumeRankingStore } from './volume-ranking';
import { explorerBars } from '../../e2e/support/explorer-bars';
import type { ExplorerSnapshot } from '../explorer/types';

const fixture=explorerBars(),session=fixture.sessions.at(-1)!;
const signal=()=>new AbortController().signal;
function setup(count=250){
  let now=session.open+86400_000+3600_000;
  const reads={assets:vi.fn(async()=>Array.from({length:count},(_,i)=>({symbol:'S'+i,name:'Stock '+i}))),
    snapshots:vi.fn(async(symbols:string[]):Promise<Record<string,ExplorerSnapshot>>=>Object.fromEntries(symbols.map(symbol=>[symbol,
      {...fixture.snapshot,daily:{...fixture.snapshot.daily!,v:count-Number(symbol.slice(1))}}])))};
  const cache=new VolumeRankings(reads,()=>now);
  return {cache,reads,setNow:(value:number)=>{now=value;},now:()=>now};
}
describe('shared USD volume rankings',()=>{
  it('reuses a completed day throughout the following session and supports an explicit correction',async()=>{
    const {cache,reads,setNow,now}=setup(),at=now();
    const original=await cache.get(session,signal());
    expect(original).toMatchObject({reused:false,covered:250,universe:250,rankedAt:at});
    setNow(at+6*3600_000);expect(await cache.get(session,signal())).toMatchObject({reused:true,rankedAt:at});
    expect(reads.snapshots).toHaveBeenCalledTimes(2);
    setNow(at+9*3600_000);await cache.get(session,signal());expect(reads.snapshots).toHaveBeenCalledTimes(2);
    await cache.get(session,signal(),true);expect(reads.snapshots).toHaveBeenCalledTimes(4);
  });
  it.each([session.close,session.open+3.5*3600_000])('caches a completed day with close %i across nights and holidays, then changes source days',async close=>{
    const {cache,reads,setNow}=setup(),day={...session,close};
    expect((await cache.get(day,signal())).reused).toBe(false);
    setNow(close+3*86400_000);expect((await cache.get(day,signal())).reused).toBe(true);
    expect(reads.assets).toHaveBeenCalledOnce();
    const next={date:'2026-09-21',open:close+4*86400_000,close:close+4*86400_000+6.5*3600_000};
    setNow(next.close+86400_000);expect((await cache.get(next,signal())).reused).toBe(false);
    expect(reads.assets).toHaveBeenCalledTimes(2);
  });
  it('rejects unfinished days and discards persisted partial-day rankings from the old policy',async()=>{
    const {cache,reads,setNow,now}=setup(1),at=now();
    for(const time of [session.open+3600_000,session.close+3600_000]){
      setNow(time);await expect(cache.get(session,signal())).rejects.toThrow('completed trading day');
    }
    expect(reads.assets).not.toHaveBeenCalled();setNow(at);
    const complete=await cache.get(session,signal());
    for(const rankedAt of [session.open+3600_000,session.close+3600_000]){
      const store={load:vi.fn(async()=>({...complete,rankedAt})),save:vi.fn(async()=>{})};
      const restored=new VolumeRankings(reads,now,store as unknown as VolumeRankingStore);
      expect((await restored.get(session,signal())).reused).toBe(false);
      expect(store.save).toHaveBeenCalledOnce();
    }
  });
  it('rejects future-dated cache entries after a clock rollback',async()=>{
    const {cache,reads,setNow,now}=setup(),at=now();await cache.get(session,signal());
    setNow(at-1);expect((await cache.get(session,signal())).reused).toBe(false);expect(reads.assets).toHaveBeenCalledTimes(2);
  });
  it('shares in-flight work without letting one cancelled consumer cancel another',async()=>{
    const {cache,reads}=setup(1);let release!:(value:Record<string,ExplorerSnapshot>)=>void;
    reads.snapshots.mockImplementationOnce(()=>new Promise(resolve=>{release=resolve;}));
    const first=new AbortController(),a=cache.get(session,first.signal),b=cache.get(session,signal());
    const rejected=expect(a).rejects.toMatchObject({name:'AbortError'});
    await vi.waitFor(()=>expect(release).toBeTypeOf('function'));first.abort();release({S0:fixture.snapshot});
    await rejected;expect((await b).rows).toHaveLength(1);expect(reads.assets).toHaveBeenCalledOnce();
  });
  it('never saves failed batches, aborted late responses or empty volume results',async()=>{
    const {cache,reads}=setup();reads.snapshots.mockRejectedValueOnce(new Error('Rate limited'));
    await expect(cache.get(session,signal())).rejects.toThrow('Rate limited');
    expect((await cache.get(session,signal())).reused).toBe(false);
    let release!:(value:Record<string,ExplorerSnapshot>)=>void;
    reads.snapshots.mockImplementationOnce(()=>new Promise(resolve=>{release=resolve;}));
    const controller=new AbortController(),pending=cache.get(session,controller.signal,true);
    const rejected=expect(pending).rejects.toMatchObject({name:'AbortError'});
    await vi.waitFor(()=>expect(release).toBeTypeOf('function'));controller.abort();release({});await rejected;
    expect((await cache.get(session,signal())).rows).toHaveLength(250);
    const empty=setup(1);empty.reads.snapshots.mockResolvedValue({});
    await empty.cache.get(session,signal());await empty.cache.get(session,signal());expect(empty.reads.assets).toHaveBeenCalledTimes(2);
  });
  it('retains the top thousand and full coverage counts without storing histories or analysis',async()=>{
    const {cache}=setup(1200),result=await cache.get(session,signal());
    expect(result).toMatchObject({universe:1200,covered:1200});expect(result.rows).toHaveLength(1000);
    expect(result.rows.at(-1)).toMatchObject({symbol:'S999',rank:1000,state:'pending'});
    expect(result.rows[0]).not.toHaveProperty('analysis');expect(result.rows[0]).not.toHaveProperty('bars');
  });
  it('falls back to fresh reads when persistent storage is unavailable or malformed',async()=>{
    const {reads,now}=setup(1),store=new VolumeRankingStore({get:vi.fn().mockRejectedValue(new Error('Storage unavailable')),put:vi.fn().mockRejectedValue(new Error('Full'))},
      {broker:'alpaca',accountId:'one',environment:'paper'});
    const cache=new VolumeRankings(reads,now,store);
    expect((await cache.get(session,signal())).rows).toHaveLength(1);expect((await cache.get(session,signal())).reused).toBe(true);
    const damaged=new VolumeRankingStore({get:vi.fn().mockResolvedValue({rows:[]}),put:vi.fn()}, {broker:'alpaca',accountId:'one',environment:'paper'});
    expect(await damaged.load()).toBeUndefined();
  });
  it('persists encrypted rankings across reopen, isolates accounts and replaces the same record on refresh',async()=>{
    const name=crypto.randomUUID(),cipher=await testCipher(),account={broker:'alpaca',accountId:'ranking-account',environment:'paper'} as const;
    let db=await openDatabase(cipher,name);
    const {reads,setNow,now:clock}=setup(2);
    const original=await new VolumeRankings(reads,clock,new VolumeRankingStore(db,account)).get(session,signal());
    db.close();db=await openDatabase(cipher,name);const raw=await openDB(name);
    try{
      setNow(clock()+6*3600_000);
      const restored=new VolumeRankings(reads,clock,new VolumeRankingStore(db,account));
      expect(await restored.get(session,signal())).toMatchObject({...original,reused:true});expect(reads.assets).toHaveBeenCalledOnce();
      await restored.get(session,signal(),true);expect(await raw.count('research')).toBe(1);
      const rows=JSON.stringify(await raw.getAll('research'));
      expect(rows).not.toContain(account.accountId);expect(rows).not.toContain('Stock 0');expect(rows).not.toContain('dollarVolume');
      for(const other of [{...account,accountId:'other'},{...account,environment:'live' as const}])
        expect(await new VolumeRankingStore(db,other).load()).toBeUndefined();
      restored.dispose();await expect(restored.get(session,signal())).rejects.toMatchObject({name:'AbortError'});
    }finally{db.close();raw.close();}
  });
});
