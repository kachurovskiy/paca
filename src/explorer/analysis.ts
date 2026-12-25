import { candles } from '../charting/data';
import { autoTrendlines, AUTO_TRENDLINE_BARS } from '../charting/auto-trendlines';
import { pivothigh } from '../charting/indicators';
import { analyzeTrend, setupStop } from '../charting/trade-plan';
import { trendlinePrice } from '../charting/trendline-alerts';
import type { Bar } from '../core/types';
import { tradingDate } from '../core/exchange-session';
import type { ExplorerAnalysis, ExplorerAsset, ExplorerOptions, ExplorerRow, ExplorerSession, ExplorerSnapshot, ExplorerTimeframe } from './types';
import { eligibleExplorerPrice } from './types';

export const barDate=(bar:Bar)=>bar.t.slice(0,10);
export function scanContext(sessions:ExplorerSession[],at:number){
  const date=tradingDate(at),latest=sessions.filter(s=>s.open<=at).at(-1),closed=sessions.filter(s=>s.close<=at).at(-1);
  // Keep the rank fixed for the trading day, including after-hours. Snapshot daily
  // bars can still accumulate volume after the regular close.
  const volume=sessions.filter(s=>s.date<date&&s.close<=at).at(-1);
  if(!volume||!closed)throw new Error('Need the latest completed market session to scan.');
  let hourly=0;
  for(const session of sessions){
    const first=Math.ceil(session.open/3600_000)*3600_000;
    const last=Math.floor(Math.min(at,session.close)/3600_000)*3600_000-3600_000;
    if(last>=first)hourly=Math.max(hourly,last/1000);
  }
  return {volume,closed,hourly,open:!!latest&&at>=latest.open&&at<latest.close};
}
export function volumeRanking(assets:ExplorerAsset[],snapshots:Record<string,ExplorerSnapshot>,date:string,count:number):ExplorerRow[]{
  return assets.flatMap(asset=>{
    const snapshot=snapshots[asset.symbol];
    const day=snapshot&&[snapshot.daily,snapshot.previous].find(b=>b&&barDate(b)===date);
    if(!day||!Number.isFinite(day.v)||day.v<=0||!eligibleExplorerPrice(snapshot.price))return [];
    // Keep shares and price in the same session, including before the market opens.
    const price=day.vw!=null&&Number.isFinite(day.vw)&&day.vw>0?day.vw:day.c;
    const dollarVolume=day.v*price;
    return Number.isFinite(dollarVolume)&&dollarVolume>0?[{...asset,dollarVolume,snapshot,state:'pending' as const,rank:0}]:[];
  }).sort((a,b)=>b.dollarVolume-a.dollarVolume||a.symbol.localeCompare(b.symbol)).slice(0,count).map((row,i)=>({...row,rank:i+1}));
}
export function completedBars(raw:Bar[],timeframe:ExplorerTimeframe,context:ReturnType<typeof scanContext>,at:number,sessions:ExplorerSession[]){
  const calendar=new Map(sessions.map(s=>[s.date,s]));
  return candles(raw).filter(b=>timeframe==='1Day'?new Date(b.time*1000).toISOString().slice(0,10)<=context.closed.date
    :(()=>{const session=calendar.get(new Date(b.time*1000).toISOString().slice(0,10));return !!session&&b.time*1000>=session.open&&b.time*1000+3600_000<=Math.min(at,session.close);})());
}

/** Levels are estimates from observed prices, never a manufactured target chosen to meet R/R. */
export function analyzeBreakout(raw:Bar[],snapshot:ExplorerSnapshot,options:ExplorerOptions,sessions:ExplorerSession[],at:number,quoteNow=at):ExplorerAnalysis{
  const context=scanContext(sessions,at),bars=completedBars(raw,options.timeframe,context,at,sessions).slice(-AUTO_TRENDLINE_BARS);
  const unavailable=(reason:string):ExplorerAnalysis=>({reason,qualifies:false});
  if(bars.length<30)return unavailable('Not enough completed candles');
  const last=bars.at(-1)!;
  if(options.timeframe==='1Day'?new Date(last.time*1000).toISOString().slice(0,10)!==context.closed.date:last.time<context.hourly)
    return unavailable('Awaiting current candles');
  const lines=autoTrendlines(bars).filter(line=>line.kind==='upside-break'&&line.brokenAt!==undefined)
    .map(line=>({line,barsAgo:bars.length-1-bars.findIndex(b=>b.time===line.brokenAt)})).filter(item=>item.barsAgo<=options.recentBars);
  if(!lines.length)return unavailable('No recent upside break');
  const trend=analyzeTrend(bars,'buy');
  if('reason' in trend)return unavailable(trend.reason);
  const times=bars.map(b=>b.time),highs=pivothigh(bars.map(b=>b.high),3,3);
  const results=lines.map(({line,barsAgo}):ExplorerAnalysis=>{
    const base={line,barsAgo,qualifies:false},price=snapshot.price,priceAt=snapshot.priceAt;
    const fresh=priceAt!==null&&priceAt<=quoteNow+5000&&(context.open?quoteNow-priceAt<=120_000:priceAt>=context.closed.close-1800_000);
    if(price===null||price<=0||!fresh)return {...base,reason:'Price snapshot is stale'};
    const quoted=snapshot.quoteAt!==null&&quoteNow-snapshot.quoteAt>=-5000&&quoteNow-snapshot.quoteAt<=60_000&&snapshot.ask!==null&&snapshot.bid!==null&&snapshot.ask>=snapshot.bid;
    const entry=quoted?snapshot.ask!:price;
    if(quoted&&(snapshot.ask!-snapshot.bid!)/entry>.01)return {...base,reason:'Spread exceeds 1%'};
    const level=trendlinePrice({points:line.points,timeframe:options.timeframe,scale:'linear',extended:false,compare:'',future:[]},times,last.time);
    if(level===undefined||entry<=level)return {...base,reason:'Price is back below resistance'};
    if(entry-level>2*trend.range)return {...base,reason:'More than 2 ATR above the break'};
    const proposed=setupStop(trend,entry,entry);
    if(proposed===null)return {...base,reason:'No valid stop'};
    const limit=Math.min(proposed,level-.25*trend.range),tick=limit>=1?.01:.0001;
    const stop=Number((Math.floor(limit/tick)*tick).toFixed(4));
    if(stop<=0||stop>=entry)return {...base,reason:'No valid stop'};
    const broken=bars.findIndex(b=>b.time===line.brokenAt);
    const targets=highs.filter((high,i)=>i+3<broken&&Number.isFinite(high)&&high>entry+tick);
    if(!targets.length)return {...base,reason:'No overhead swing-high target'};
    const target=Math.min(...targets),rewardRisk=(target-entry)/(entry-stop);
    const plan={entry,stop,target,rewardRisk,riskPercent:(entry-stop)/entry*100,entryBasis:quoted?'ask' as const:'last trade' as const};
    return {...base,plan,qualifies:rewardRisk>=options.minRewardRisk,reason:rewardRisk>=options.minRewardRisk?'Fresh break · favorable R/R':'Reward/risk below minimum'};
  });
  return results.sort((a,b)=>Number(b.qualifies)-Number(a.qualifies)||(b.plan?.rewardRisk??-1)-(a.plan?.rewardRisk??-1)||(a.barsAgo??0)-(b.barsAgo??0))[0];
}
