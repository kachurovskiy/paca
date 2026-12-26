import { describe, expect, it, vi } from 'vitest';
import { AiAlertResearch } from './alert-research';
import { AiIntegration } from './integration';
import { AiResearchStore, type AiArchive } from './store';
import type { AiSettings, TradeIdea } from './types';
import type { ExplorerData } from '../explorer/types';
import type { BarHistoryResult } from '../core/bar-history';
import { EXPLORER_NOW, explorerBars } from '../../e2e/support/explorer-bars';

const idea: TradeIdea = {direction:'long',pattern:'Breakout',summary:'A consolidation.',trigger:'Close above 100.',invalidation:'Below 95.',entry:100,stop:95,target:110};
const signal=()=>new AbortController().signal;
function setup(){
  const fixture=explorerBars('1Day');
  let at=EXPLORER_NOW,archive:AiArchive|undefined,saved:AiSettings|undefined;
  const history:Record<string,BarHistoryResult>=Object.fromEntries(['S0','S1','S2'].map(symbol=>[symbol,{bars:structuredClone(fixture.bars)}]));
  const data={calendar:vi.fn(async()=>fixture.sessions),bars:vi.fn<ExplorerData['bars']>(async symbols=>Object.fromEntries(symbols.map(symbol=>[symbol,history[symbol]])))};
  const provider={review:vi.fn(),reviewPosition:vi.fn(),models:vi.fn(async()=>[]),analyze:vi.fn(async()=>({idea,cost:.001}))};
  const store={load:vi.fn(async()=>archive),save:vi.fn(async(value:AiArchive)=>{archive=structuredClone(value);})};
  const vault={get:vi.fn(()=>saved),set:vi.fn(async(_key:string,value:unknown)=>{saved=value as AiSettings|undefined;}),assertUnlocked:vi.fn()};
  const integration=new AiIntegration(vault,provider,async()=>{});
  const create=()=>new AiAlertResearch(data,integration,store,()=> 'data:image/png;base64,chart',()=>at);
  const research=create(),configure=()=>integration.configure({apiKey:'synthetic-key',model:'vendor/vision'});
  return {research,integration,configure,data,provider,store,vault,create,history,fixture,setNow:(value:number)=>{at=value;}};
}

describe('manual chart alert research',()=>{
  it('shares concurrent results and reuses them after reload, changing only when candles or model change',async()=>{
    const s=setup();await s.configure();
    const [first,second]=await Promise.all([s.research.review('S0',signal()),s.research.review('S0',signal())]);
    expect(first).toEqual(second);expect(s.provider.analyze).toHaveBeenCalledTimes(1);
    await s.research.dispose();const next=s.create();
    expect((await next.review('S0',signal())).asOf).toBe('2026-09-17');expect(s.provider.analyze).toHaveBeenCalledTimes(1);
    s.history.S0.bars=s.history.S0.bars.map((bar,i)=>i===0?{...bar,v:bar.v+1}:bar);
    await next.review('S0',signal());expect(s.provider.analyze).toHaveBeenCalledTimes(2);
    await s.integration.configure({model:'other/vision'});await next.review('S0',signal());expect(s.provider.analyze).toHaveBeenCalledTimes(3);
    await next.dispose();
  });
  it('cancels a review on key removal and rejects unsupported symbols before reading data',async()=>{
    const s=setup();await s.configure();
    await expect(s.research.review('BTC/USD',signal())).rejects.toThrow('stocks and ETFs');expect(s.data.bars).not.toHaveBeenCalled();
    let finish!:(value:{idea:TradeIdea;cost:number})=>void;
    s.provider.analyze.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;}));
    const request=s.research.review('S0',signal()),rejected=expect(request).rejects.toMatchObject({name:'AbortError'});
    await vi.waitFor(()=>expect(s.provider.analyze).toHaveBeenCalledTimes(1));await s.integration.configure({},true);
    finish({idea,cost:.002});await rejected;expect(s.store.save).not.toHaveBeenCalled();await s.research.dispose();
  });
  it('does no market/provider work without an explicit request and keeps keys out of public state',async()=>{
    const s=setup();await s.configure();await s.research.dispose();
    expect(s.data.bars).not.toHaveBeenCalled();expect(s.data.calendar).not.toHaveBeenCalled();
    expect(s.provider.analyze).not.toHaveBeenCalled();expect(s.provider.models).not.toHaveBeenCalled();
    expect(JSON.stringify(s.integration.model)).not.toContain('synthetic-key');
    expect(s.vault.set).toHaveBeenCalledWith('openrouter',{apiKey:'synthetic-key',model:'vendor/vision',scanEnabled:true,opinionsEnabled:true});
  });
  it('excludes incomplete sessions and rejects missing or stale daily history before inference',async()=>{
    const s=setup();s.setNow(EXPLORER_NOW-3600_000);await s.configure();
    s.history.S1={bars:s.fixture.bars.slice(0,20)};s.history.S2={bars:s.fixture.bars.slice(0,-2)};
    expect((await s.research.review('S0',signal())).asOf).toBe('2026-09-16');
    await expect(s.research.review('S1',signal())).rejects.toThrow('60 daily candles');
    await expect(s.research.review('S2',signal())).rejects.toThrow('latest completed');
    expect(s.provider.analyze).toHaveBeenCalledTimes(1);await s.research.dispose();
  });
  it('does not charge for stale fallback data when history refresh fails',async()=>{
    const s=setup();await s.configure();s.history.S0.error='Cannot reach Alpaca.';
    await expect(s.research.review('S0',signal())).rejects.toThrow('Cannot reach Alpaca.');
    expect(s.provider.analyze).not.toHaveBeenCalled();await s.research.dispose();
  });
  it('requires a new manual request after a provider failure',async()=>{
    const s=setup();await s.configure();s.provider.analyze.mockRejectedValueOnce(new Error('OpenRouter rate limit reached.'));
    await expect(s.research.review('S0',signal())).rejects.toThrow('rate limit');expect(s.provider.analyze).toHaveBeenCalledTimes(1);
    await s.research.review('S0',signal());expect(s.provider.analyze).toHaveBeenCalledTimes(2);await s.research.dispose();
  });
  it('ignores a late response after disposal',async()=>{
    const s=setup();await s.configure();let finish!:(value:{idea:TradeIdea;cost:number})=>void;
    s.provider.analyze.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;}));
    const request=s.research.review('S0',signal()),rejected=expect(request).rejects.toMatchObject({name:'AbortError'});
    await vi.waitFor(()=>expect(s.provider.analyze).toHaveBeenCalledTimes(1));
    const disposing=s.research.dispose();finish({idea,cost:.001});await disposing;await rejected;expect(s.store.save).not.toHaveBeenCalled();
  });
  it('removing the key disables further paid work',async()=>{
    const s=setup();await s.configure();await s.research.review('S0',signal());await s.integration.configure({},true);
    await expect(s.research.review('S1',signal())).rejects.toMatchObject({name:'AbortError'});
    expect(s.provider.analyze).toHaveBeenCalledTimes(1);expect(s.vault.set).toHaveBeenLastCalledWith('openrouter',undefined);await s.research.dispose();
  });
  it('does not submit another paid request until an unsaved result is persisted',async()=>{
    const s=setup();await s.configure();s.store.save.mockRejectedValue(new Error('Storage full'));
    await expect(s.research.review('S0',signal())).rejects.toThrow('Storage full');
    await expect(s.research.review('S1',signal())).rejects.toThrow('Storage full');expect(s.provider.analyze).toHaveBeenCalledTimes(1);
    s.store.save.mockResolvedValue();await s.research.review('S0',signal());expect(s.provider.analyze).toHaveBeenCalledTimes(1);await s.research.dispose();
  });
});
it('reads legacy scan archives by account and validates their findings',async()=>{
  const rows=new Map<string,unknown>();
  const db={get:vi.fn(async(_store:string,key:string)=>rows.get(key)),put:vi.fn(async(_store:string,value:any)=>{rows.set(value.key,value);})};
  const account={broker:'alpaca',accountId:'one',environment:'paper' as const};
  const first=new AiResearchStore(db,account),second=new AiResearchStore(db,{...account,accountId:'two'});
  const archive={symbols:['SPY'],model:'vendor/vision',volumeDate:'2026-09-16',findings:[{symbol:'SPY',model:'vendor/vision',fingerprint:'a'.repeat(64),asOf:'2026-09-17',createdAt:EXPLORER_NOW,idea,cost:null}]};
  await first.save(archive);expect(await first.load()).toMatchObject(archive);expect(await second.load()).toBeUndefined();
  archive.findings[0].idea={...idea,stop:101};await first.save(archive);expect(await first.load()).toBeUndefined();
});
