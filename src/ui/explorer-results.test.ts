import { describe, expect, it } from 'vitest';
import { setupGroups, filterSetups, initialExplorerView } from './explorer-results';
import type { ExplorerRow } from '../explorer/types';
import type { AiScanRow } from '../research/types';

const market=(symbol:string,rank=1,qualifies=true):ExplorerRow=>({symbol,name:`Company ${symbol}`,rank,state:'ready',dollarVolume:1e6,snapshot:{},
  analysis:{qualifies,reason:'Range',plan:{entry:100,stop:95,target:110,rewardRisk:2,riskPercent:5,entryBasis:'ask'}}} as ExplorerRow);
const ai=(symbol:string,direction:'long'|'short'|'none'='short'):AiScanRow=>({symbol,rank:9,state:'done',finding:{symbol,model:'test/model',fingerprint:'saved',asOf:'2026-09-17',createdAt:1,cost:null,
  idea:{direction,pattern:'Range',summary:'Evidence',trigger:'Break',invalidation:'Support',entry:100,stop:105,target:80}}});

describe('Explore candidate views',()=>{
  it('groups matching symbols while preserving opposing conclusions and different timeframes',()=>{
    const groups=setupGroups([market('AAA')],[ai('AAA')],'1Hour');
    expect(groups).toHaveLength(1);expect(groups[0].evidence).toEqual([
      {source:'breakout',timeframe:'1Hour',direction:'long',ratio:2,title:'Resistance break'},
      {source:'ai',timeframe:'1Day',direction:'short',ratio:4,title:'Range'}]);
    expect(groups[0].market?.analysis?.plan?.stop).toBe(95);expect(groups[0].ai?.finding?.idea.stop).toBe(105);
  });
  it('includes saved AI-only candidates and excludes no-setups, errors and unfinished analyses',()=>{
    const groups=setupGroups([market('AAA',1,false),{...market('BBB'),state:'error'}],
      [ai('AAA','none'),ai('CCC'),{...ai('DDD'),state:'pending'},{...ai('EEE'),state:'error'}],'1Day');
    expect(groups.map(g=>g.symbol)).toEqual(['CCC']);expect(groups[0].market).toBeUndefined();
  });
  it('applies all filters to the same evidence rather than mixing a long breakout with short AI reward/risk',()=>{
    const groups=setupGroups([market('AAA')],[ai('AAA')],'1Hour'),filters=initialExplorerView.setups;
    expect(filterSetups(groups,{...filters,direction:'long',minRewardRisk:'3'})).toEqual([]);
    expect(filterSetups(groups,{...filters,source:'breakout',direction:'short'})).toEqual([]);
    const selected=filterSetups(groups,{...filters,source:'ai',direction:'short',minRewardRisk:'3'});
    expect(selected[0].evidence.map(e=>e.source)).toEqual(['ai']);expect(groups[0].evidence).toHaveLength(2);
    expect(filterSetups(groups,{...filters,query:'company aaa'})).toHaveLength(1);
    expect(filterSetups(groups,{...filters,query:'missing'})).toEqual([]);
  });
  it('sorts by the matching evidence, with rank as a stable tie breaker',()=>{
    const groups=setupGroups([market('AAA',2),market('BBB',1)],[ai('AAA')],'1Day');
    expect(filterSetups(groups,{...initialExplorerView.setups,sort:'reward'}).map(g=>g.symbol)).toEqual(['AAA','BBB']);
    expect(filterSetups(groups,{...initialExplorerView.setups,source:'breakout',sort:'reward'}).map(g=>g.symbol)).toEqual(['BBB','AAA']);
  });
});
