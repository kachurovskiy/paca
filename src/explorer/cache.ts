import type { Bar } from '../core/types';
import { tradingDate } from '../core/exchange-session';
import { AUTO_TRENDLINE_BARS } from '../charting/auto-trendlines';
import { completedBars, scanContext } from './analysis';
import type { ExplorerAsset, ExplorerReads, ExplorerSession, ExplorerTimeframe } from './types';

const REFERENCE_TTL=3600_000,HISTORY_TTL=600_000,MAX_CACHED_BARS=1_000_000;
interface HistoryEntry {bars:Bar[];start:string;boundary:string;date:string;checkedAt:number}
const fresh=(checkedAt:number,now:number,ttl:number)=>now>=checkedAt&&now-checkedAt<ttl;

/** Connection-local cache. Quotes/volume snapshots always bypass it. */
export class ExplorerCache {
  private catalog?:{values:ExplorerAsset[];checkedAt:number;date:string};
  private sessions?:{values:ExplorerSession[];checkedAt:number;start:string;end:string};
  private history=new Map<string,HistoryEntry>();
  private barCount=0;
  constructor(private readonly reads:ExplorerReads,private readonly now=Date.now){}
  clear(){this.catalog=undefined;this.sessions=undefined;this.history.clear();this.barCount=0;}
  async assets(signal:AbortSignal){
    signal.throwIfAborted();
    const now=this.now(),date=tradingDate(now),cached=this.catalog;
    if(cached&&cached.date===date&&fresh(cached.checkedAt,now,REFERENCE_TTL))return cached.values;
    const values=await this.reads.assets(signal);
    signal.throwIfAborted();
    if(values.length)this.catalog={values,checkedAt:this.now(),date};
    return values;
  }
  async calendar(start:string,end:string,signal:AbortSignal){
    signal.throwIfAborted();
    const cached=this.sessions;
    if(cached&&cached.start<=start&&cached.end>=end&&fresh(cached.checkedAt,this.now(),REFERENCE_TTL))
      return cached.values.filter(session=>session.date>=start&&session.date<=end);
    const values=await this.reads.calendar(start,end,signal);
    signal.throwIfAborted();
    if(values.length)this.sessions={values,checkedAt:this.now(),start,end};
    return values;
  }
  async bars(symbols:string[],timeframe:ExplorerTimeframe,start:string,end:string,sessions:ExplorerSession[],signal:AbortSignal){
    signal.throwIfAborted();
    const at=Date.parse(end),context=scanContext(sessions,at),date=tradingDate(at);
    const boundary=timeframe==='1Day'?context.closed.date:String(context.hourly);
    const values:Record<string,Bar[]>={},missing:string[]=[];
    for(const symbol of symbols){
      const key=`${timeframe}:${symbol}`,cached=this.history.get(key);
      if(cached&&cached.date===date&&cached.boundary===boundary&&cached.start<=start&&fresh(cached.checkedAt,this.now(),HISTORY_TTL)){
        this.history.delete(key);this.history.set(key,cached);
        values[symbol]=cached.bars.filter(bar=>bar.t>=start);
      }else missing.push(symbol);
    }
    if(missing.length){
      const raw=await this.reads.bars(missing,timeframe,start,end,signal);
      signal.throwIfAborted();
      for(const symbol of missing){
        // Retain completed regular-session candles only; never promote an old partial candle to complete.
        const bars=completedBars(raw[symbol]??[],timeframe,context,at,sessions).slice(-AUTO_TRENDLINE_BARS)
          .map(bar=>({t:new Date(bar.time*1000).toISOString(),o:bar.open,h:bar.high,l:bar.low,c:bar.close,v:bar.volume}));
        values[symbol]=bars;
        const last=bars.at(-1),current=last&&(timeframe==='1Day'?last.t.slice(0,10)===boundary:Date.parse(last.t)/1000===context.hourly);
        // Empty or lagging responses are retried on the next scan.
        if(current)this.remember(`${timeframe}:${symbol}`,{bars,start,boundary,date,checkedAt:this.now()});
      }
    }
    return values;
  }
  private remember(key:string,value:HistoryEntry){
    const old=this.history.get(key);if(old)this.barCount-=old.bars.length;
    this.history.delete(key);this.history.set(key,value);this.barCount+=value.bars.length;
    while(this.barCount>MAX_CACHED_BARS||this.history.size>2000){
      const oldest=this.history.keys().next().value!;
      this.barCount-=this.history.get(oldest)!.bars.length;this.history.delete(oldest);
    }
  }
}
