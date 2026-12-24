import { nextDate, tradingDate } from '../core/exchange-session';
import { autoTrendlineStart, AUTO_TRENDLINE_BARS } from '../charting/auto-trendlines';
import { analyzeBreakout, completedBars, scanContext, volumeRanking } from './analysis';
import { DEFAULT_EXPLORER, eligibleExplorerPrice, type ExplorerOptions, type ExplorerReads, type ExplorerRow, type ExplorerSnapshot } from './types';
import { ExplorerCache } from './cache';

export interface ExplorerModel {
  options:ExplorerOptions; phase:'idle'|'ranking'|'analyzing'|'done'|'stopped'|'error';
  rows:ExplorerRow[]; progress:number; total:number; universe:number; covered:number;
  volumeDate:string; startedAt:number|null; finishedAt:number|null; error:string;
}
const batches=<T,>(values:T[],size:number)=>Array.from({length:Math.ceil(values.length/size)},(_,i)=>values.slice(i*size,(i+1)*size));
const message=(error:unknown)=>error instanceof Error?error.message:'Market scan unavailable.';
export class VolumeExplorer {
  model:ExplorerModel={options:{...DEFAULT_EXPLORER},phase:'idle',rows:[],progress:0,total:0,universe:0,covered:0,volumeDate:'',startedAt:null,finishedAt:null,error:''};
  private listeners=new Set<()=>void>();
  private controller?:AbortController;
  private disposed=false;
  private readonly cache:ExplorerCache;
  constructor(private readonly reads:ExplorerReads,private readonly now=Date.now){this.cache=new ExplorerCache(reads,now);}
  subscribe(listener:()=>void){this.listeners.add(listener);return()=>this.listeners.delete(listener);}
  private publish(patch:Partial<ExplorerModel>){if(this.disposed)return;this.model={...this.model,...patch};for(const listener of this.listeners)listener();}
  stop(){this.controller?.abort();this.controller=undefined;if(['ranking','analyzing'].includes(this.model.phase))this.publish({phase:'stopped'});}
  dispose(){this.stop();this.disposed=true;this.cache.clear();this.listeners.clear();}
  async scan(options:ExplorerOptions){
    if(this.disposed)return;
    if(!Number.isInteger(options.count)||options.count<100||options.count>1000||options.count%100||!['1Hour','1Day'].includes(options.timeframe)||
      !Number.isFinite(options.minRewardRisk)||options.minRewardRisk<1||options.minRewardRisk>10||!Number.isInteger(options.recentBars)||options.recentBars<1||options.recentBars>10)
      throw new Error('Choose 100–1,000 instruments, reward/risk 1–10, and 1–10 recent candles.');
    this.stop();const controller=new AbortController();this.controller=controller;
    const {signal}=controller,at=this.now(),current=()=>this.controller===controller&&!signal.aborted&&!this.disposed;
    this.publish({options:{...options},phase:'ranking',rows:[],progress:0,total:0,universe:0,covered:0,volumeDate:'',startedAt:at,finishedAt:null,error:''});
    const parallel=async<T,>(groups:T[],work:(group:T)=>Promise<void>)=>{
      let next=0;
      await Promise.all(Array.from({length:Math.min(2,groups.length)},async()=>{
        while(current()&&next<groups.length)await work(groups[next++]);
      }));
    };
    try{
      const start=new Date(options.timeframe==='1Day'?at-550*86400_000:autoTrendlineStart(at/1000,3600)*1000).toISOString(),end=new Date(at).toISOString();
      const date=tradingDate(at),[assets,sessions]=await Promise.all([this.cache.assets(signal),this.cache.calendar(nextDate(start.slice(0,10),-14),date,signal)]);
      if(!current())return;
      const context=scanContext(sessions,at);
      if(!assets.length)throw new Error('No tradable US equities returned by the broker.');
      this.publish({universe:assets.length,total:assets.length,volumeDate:context.volume.date});
      const snapshots:Record<string,ExplorerSnapshot>={};
      await parallel(batches(assets,200),async group=>{
        const values=await this.reads.snapshots(group.map(a=>a.symbol),signal);
        if(!current())return;Object.assign(snapshots,values);this.publish({progress:this.model.progress+group.length});
      });
      if(!current())return;
      const ranked=volumeRanking(assets,snapshots,context.volume.date,assets.length),rows=ranked.slice(0,options.count);
      this.publish({phase:'analyzing',rows,covered:ranked.length,progress:0,total:rows.length});
      await parallel(batches(rows,options.timeframe==='1Day'?20:4),async group=>{
        let updated:ExplorerRow[];
        try{
          const history=await this.cache.bars(group.map(r=>r.symbol),options.timeframe,start,end,sessions,signal);
          if(!current())return;
          const quotes=context.open&&group.some(row=>this.now()-(row.snapshot.priceAt??0)>60_000)
            ?await this.reads.snapshots(group.map(row=>row.symbol),signal):{};
          if(!current())return;
          updated=group.map(row=>{
            const snapshot=quotes[row.symbol]??row.snapshot,raw=history[row.symbol]??[];
            return {...row,snapshot,state:'ready',bars:completedBars(raw,options.timeframe,context,at,sessions).slice(-AUTO_TRENDLINE_BARS),
              analysis:analyzeBreakout(raw,snapshot,options,sessions,at,this.now())};
          });
        }catch(error){if(!current())return;updated=group.map(row=>({...row,state:'error',error:message(error)}));}
        if(!current())return;
        const changes=new Map(updated.map(row=>[row.symbol,row]));
        const rows=this.model.rows.map(row=>changes.get(row.symbol)??row).filter(row=>eligibleExplorerPrice(row.snapshot.price))
          .map((row,i)=>row.rank===i+1?row:{...row,rank:i+1});
        this.publish({rows,progress:this.model.progress+group.length});
      });
      if(current()){this.publish({phase:'done',finishedAt:this.now()});this.controller=undefined;}
    }catch(error){
      if(!current())return;controller.abort();this.controller=undefined;
      this.publish({phase:'error',error:message(error)});
    }
  }
}
