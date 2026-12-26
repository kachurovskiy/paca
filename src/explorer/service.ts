import { nextDate, tradingDate } from '../core/exchange-session';
import { completedBars, scanContext } from './analysis';
import { DEFAULT_EXPLORER, eligibleExplorerPrice, type ExplorerData, type ExplorerOptions, type ExplorerRow, type ExplorerSession } from './types';
import type { BarHistoryResult } from '../core/bar-history';

export interface ExplorerModel {
  options:ExplorerOptions; phase:'idle'|'ranking'|'loading'|'done'|'stopped'|'error';
  rows:ExplorerRow[]; progress:number; total:number; universe:number; covered:number;
  volumeDate:string; rankedAt:number|null; rankingReused:boolean; startedAt:number|null; finishedAt:number|null; error:string;
}
const batches=<T,>(values:T[],size:number)=>Array.from({length:Math.ceil(values.length/size)},(_,i)=>values.slice(i*size,(i+1)*size));
const message=(error:unknown)=>error instanceof Error?error.message:'Market charts unavailable.';
const MAX_CHART_BARS=6000;
const historyStart=(options:ExplorerOptions,at:number)=>{
  const date=new Date(at),day=date.getUTCDate();
  if(options.timeframe==='1Day')return new Date(at-550*86400_000).toISOString();
  date.setUTCDate(1);date.setUTCMonth(date.getUTCMonth()-6);
  date.setUTCDate(Math.min(day,new Date(Date.UTC(date.getUTCFullYear(),date.getUTCMonth()+1,0)).getUTCDate()));
  return date.toISOString();
};
export class VolumeExplorer {
  model:ExplorerModel={options:{...DEFAULT_EXPLORER},phase:'idle',rows:[],progress:0,total:0,universe:0,covered:0,volumeDate:'',rankedAt:null,rankingReused:false,startedAt:null,finishedAt:null,error:''};
  private listeners=new Set<()=>void>();
  private controller?:AbortController;
  private disposed=false;
  constructor(private readonly reads:ExplorerData,private readonly now=Date.now){}
  subscribe(listener:()=>void){this.listeners.add(listener);return()=>this.listeners.delete(listener);}
  private publish(patch:Partial<ExplorerModel>){if(this.disposed)return;this.model={...this.model,...patch};for(const listener of this.listeners)listener();}
  stop(){this.controller?.abort();this.controller=undefined;if(['ranking','loading'].includes(this.model.phase))this.publish({phase:'stopped'});}
  dispose(){this.stop();this.disposed=true;this.listeners.clear();}
  async load(options:ExplorerOptions,refreshRanking=false){
    if(this.disposed)return;
    if(!Number.isInteger(options.count)||options.count<100||options.count>1000||options.count%100||!['1Hour','1Day'].includes(options.timeframe))
      throw new Error('Choose 100-1,000 instruments in steps of 100 and an hourly or daily timeframe.');
    const previous=new Map((this.model.options.timeframe===options.timeframe?this.model.rows:[]).map(row=>[row.symbol,row.bars]));
    this.stop();const controller=new AbortController();this.controller=controller;
    const {signal}=controller,at=this.now(),current=()=>this.controller===controller&&!signal.aborted&&!this.disposed;
    this.publish({options:{...options},phase:'ranking',rows:[],progress:0,total:0,universe:0,covered:0,volumeDate:'',rankedAt:null,rankingReused:false,startedAt:at,finishedAt:null,error:''});
    const parallel=async<T,>(groups:T[],work:(group:T)=>Promise<void>)=>{
      let next=0;
      await Promise.all(Array.from({length:Math.min(2,groups.length)},async()=>{
        while(current()&&next<groups.length)await work(groups[next++]);
      }));
    };
    try{
      const start=historyStart(options,at),end=new Date(at).toISOString();
      const date=tradingDate(at),sessions=await this.reads.calendar(nextDate(start.slice(0,10),-14),date,signal);
      if(!current())return;
      const context=scanContext(sessions,at);
      this.publish({volumeDate:context.volume.date});
      const ranking=await this.reads.ranking(context.volume,signal,refreshRanking,(progress,total)=>{
        if(current())this.publish({progress,total,universe:total});
      });
      if(!current())return;
      const rows=ranking.rows.slice(0,options.count).map(row=>({...row,bars:previous.get(row.symbol)}));
      // Reusing a rank must not reuse old displayed prices. Refresh only the selected stocks,
      // in large batches, rather than requesting snapshots of the entire universe again.
      if(ranking.reused&&this.now()-ranking.rankedAt>=60_000)await parallel(batches(rows,200),async group=>{
        const values=await this.reads.snapshots(group.map(row=>row.symbol),signal);
        if(current())for(const row of group)if(values[row.symbol])row.snapshot=values[row.symbol];
      });
      if(!current())return;
      this.publish({phase:'loading',rows,universe:ranking.universe,covered:ranking.covered,rankedAt:ranking.rankedAt,rankingReused:ranking.reused,progress:0,total:rows.length});
      await this.loadHistory(rows,options,start,end,sessions,at,controller);
      if(current()){this.publish({phase:'done',finishedAt:this.now()});this.controller=undefined;}
    }catch(error){
      if(!current())return;controller.abort();this.controller=undefined;
      this.publish({phase:'error',error:message(error)});
    }
  }
  /** Retry only failed cards, keeping successful results, ranks and the scroll layout. */
  async retry(symbol?:string){
    if(this.disposed||this.controller)return;
    const rows=this.model.rows.filter(row=>row.state==='error'&&(!symbol||row.symbol===symbol));
    if(!rows.length)return;
    const controller=new AbortController();this.controller=controller;
    const current=()=>this.controller===controller&&!controller.signal.aborted&&!this.disposed;
    const options=this.model.options,at=this.now(),start=historyStart(options,at),end=new Date(at).toISOString();
    const selected=new Set(rows.map(row=>row.symbol));
    this.publish({phase:'loading',progress:0,total:rows.length,error:'',finishedAt:null,
      rows:this.model.rows.map(row=>selected.has(row.symbol)?{...row,state:'pending',error:undefined}:row)});
    try{
      const sessions=await this.reads.calendar(nextDate(start.slice(0,10),-14),tradingDate(at),controller.signal);
      if(!current())return;
      await this.loadHistory(rows,options,start,end,sessions,at,controller);
      if(current()){this.publish({phase:'done',finishedAt:this.now()});this.controller=undefined;}
    }catch(error){
      if(!current())return;controller.abort();this.controller=undefined;
      this.publish({phase:'error',error:message(error),rows:this.model.rows.map(row=>selected.has(row.symbol)?{...row,state:'error',error:message(error)}:row)});
    }
  }
  private async loadHistory(rows:ExplorerRow[],options:ExplorerOptions,start:string,end:string,sessions:ExplorerSession[],at:number,controller:AbortController){
    const {signal}=controller,current=()=>this.controller===controller&&!signal.aborted&&!this.disposed;
    const context=scanContext(sessions,at),groups=batches(rows,options.timeframe==='1Day'?20:4);
    const display=(raw:BarHistoryResult['bars'])=>completedBars(raw,options.timeframe,context,at,sessions).slice(-MAX_CHART_BARS);
    let next=0;
    await Promise.all(Array.from({length:Math.min(2,groups.length)},async()=>{
      while(current()&&next<groups.length){
        const group=groups[next++];
        let updated:ExplorerRow[];
        let history:Record<string,BarHistoryResult>={};
        try{
          history=await this.reads.bars(group.map(r=>r.symbol),options.timeframe,start,end,signal,(symbol,raw)=>{
            if(current()&&raw.length)this.publish({rows:this.model.rows.map(row=>row.symbol===symbol?{...row,bars:display(raw)}:row)});
          });
          if(!current())return;
          const quotes=context.open&&group.some(row=>this.now()-(row.snapshot.priceAt??0)>60_000)
            ?await this.reads.snapshots(group.map(row=>row.symbol),signal):{};
          if(!current())return;
          updated=group.map(row=>{
            const snapshot=quotes[row.symbol]??row.snapshot,result=history[row.symbol],raw=result?.bars??[];
            if(result?.error)return {...row,snapshot,state:'error',bars:raw.length?display(raw):row.bars,error:result.error};
            return {...row,snapshot,state:'ready',bars:display(raw),error:undefined};
          });
        }catch(error){if(!current())return;updated=group.map(row=>({...row,state:'error',
          bars:history[row.symbol]?.bars.length?display(history[row.symbol].bars):row.bars,error:message(error)}));}
        if(!current())return;
        const changes=new Map(updated.map(row=>[row.symbol,row]));
        const rows=this.model.rows.map(row=>changes.get(row.symbol)??row).filter(row=>eligibleExplorerPrice(row.snapshot.price))
          .map((row,i)=>row.rank===i+1?row:{...row,rank:i+1});
        this.publish({rows,progress:this.model.progress+group.length});
      }
    }));
  }
}
