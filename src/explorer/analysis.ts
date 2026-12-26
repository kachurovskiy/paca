import { SessionCalendar } from '../core/session-calendar';
import { candles } from '../core/candles';
import type { Bar } from '../core/types';
import { tradingDate } from '../core/exchange-session';
import type { ExplorerAsset, ExplorerRow, ExplorerSession, ExplorerSnapshot, ExplorerTimeframe } from './types';
import { eligibleExplorerPrice } from './types';

export const barDate=(bar:Bar)=>bar.t.slice(0,10);
export function scanContext(sessions:ExplorerSession[],at:number){
  const date=tradingDate(at),latest=sessions.filter(s=>s.open<=at).at(-1),closed=sessions.filter(s=>s.close<=at).at(-1);
  // Keep the rank fixed for the trading day, including after-hours. Snapshot daily
  // bars can still accumulate volume after the regular close.
  const volume=sessions.filter(s=>s.date<date&&s.close<=at).at(-1);
  if(!volume||!closed)throw new Error('Need the latest completed market session to load charts.');
  const hourly=new SessionCalendar(sessions).latestCompleted(3600,at);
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
export function completedBars(raw:Bar[],timeframe:ExplorerTimeframe,_context:ReturnType<typeof scanContext>,at:number,sessions:ExplorerSession[]){
  const calendar=new SessionCalendar(sessions);
  return candles(raw).filter(b=>calendar.completed(b,timeframe==='1Day'?86400:3600,at));
}
