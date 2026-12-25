import type { ExplorerRow, ExplorerTimeframe } from '../explorer/types';
import { rewardRisk, type AiScanRow } from '../research/types';

export type ExplorerSection = 'market' | 'setups';
export interface SetupFilters {query:string;source:'all'|'breakout'|'ai';direction:'all'|'long'|'short';minRewardRisk:string;sort:'volume'|'reward'}
export interface ExplorerViewState {
  section:ExplorerSection; market:{mode:'grid'|'table';query:string;sort:string}; setups:SetupFilters;
  optionsOpen:boolean;
}
export const initialExplorerView:ExplorerViewState={section:'market',market:{mode:'grid',query:'',sort:'volume'},
  setups:{query:'',source:'all',direction:'all',minRewardRisk:'',sort:'volume'},optionsOpen:false};
export interface SetupEvidence {source:'breakout'|'ai';timeframe:ExplorerTimeframe;direction:'long'|'short';ratio:number|null;title:string}
export interface SetupGroup {symbol:string;name:string;rank:number;market?:ExplorerRow;ai?:AiScanRow;evidence:SetupEvidence[]}

/** Join by symbol, but never combine the conclusions or price levels of separate analyses. */
export function setupGroups(rows:readonly ExplorerRow[], aiRows:readonly AiScanRow[], timeframe:ExplorerTimeframe):SetupGroup[] {
  const groups=new Map<string,SetupGroup>();
  for(const row of rows)groups.set(row.symbol,{symbol:row.symbol,name:row.name,rank:row.rank,market:row,evidence:
    row.state==='ready'&&row.analysis?.qualifies?[{source:'breakout',timeframe,direction:'long',ratio:row.analysis.plan?.rewardRisk??null,title:'Resistance break'}]:[]});
  for(const ai of aiRows){
    const group:SetupGroup=groups.get(ai.symbol)??{symbol:ai.symbol,name:'',rank:ai.rank,evidence:[]};group.ai=ai;
    const idea=ai.finding?.idea;
    if(ai.state==='done'&&idea&&idea.direction!=='none')group.evidence.push({source:'ai',timeframe:'1Day',direction:idea.direction,ratio:rewardRisk(idea),title:idea.pattern.length<=100?idea.pattern:'Chart pattern'});
    groups.set(ai.symbol,group);
  }
  return [...groups.values()].filter(g=>g.evidence.length).sort((a,b)=>a.rank-b.rank||a.symbol.localeCompare(b.symbol));
}
export function filterSetups(groups:readonly SetupGroup[], filters:SetupFilters):SetupGroup[] {
  const query=filters.query.trim().toUpperCase(),minimum=Number(filters.minRewardRisk)||0;
  const values=groups.filter(g=>!query||`${g.symbol} ${g.name}`.toUpperCase().includes(query)).map(g=>({...g,evidence:g.evidence.filter(e=>
    (filters.source==='all'||e.source===filters.source)&&(filters.direction==='all'||e.direction===filters.direction)
    &&(minimum<=0||e.ratio!==null&&e.ratio>=minimum))})).filter(g=>g.evidence.length);
  if(filters.sort==='reward')values.sort((a,b)=>Math.max(...b.evidence.map(e=>e.ratio??-1))-Math.max(...a.evidence.map(e=>e.ratio??-1))||a.rank-b.rank);
  return values;
}
