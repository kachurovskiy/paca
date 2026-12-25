import { nextDate, tradingDate } from '../core/exchange-session';
import { autoTrendlineStart, AUTO_TRENDLINE_BARS } from '../charting/auto-trendlines';
import { analyzeBreakout, completedBars, scanContext } from './analysis';
import { DEFAULT_EXPLORER, eligibleExplorerPrice, type ExplorerData, type ExplorerOptions, type ExplorerRow } from './types';

export interface ExplorerModel {
  options:ExplorerOptions; phase:'idle'|'ranking'|'analyzing'|'done'|'stopped'|'error';
  rows:ExplorerRow[]; progress:number; total:number; universe:number; covered:number;
  volumeDate:string; rankedAt:number|null; rankingReused:boolean; startedAt:number|null; finishedAt:number|null; error:string;
}
const batches=<T,>(values:T[],size:number)=>Array.from({length:Math.ceil(values.length/size)},(_,i)=>values.slice(i*size,(i+1)*size));
const message=(error:unknown)=>error instanceof Error?error.message:'Market scan unavailable.';
export class VolumeExplorer {
  model:ExplorerModel={options:{...DEFAULT_EXPLORER},phase:'idle',rows:[],progress:0,total:0,universe:0,covered:0,volumeDate:'',rankedAt:null,rankingReused:false,startedAt:null,finishedAt:null,error:''};
  private listeners=new Set<()=>void>();
  private controller?:AbortController;
  private disposed=false;
  constructor(private readonly reads:ExplorerData,private readonly now=Date.now){}
  subscribe(listener:()=>void){this.listeners.add(listener);return()=>this.listeners.delete(listener);}
  private publish(patch:Partial<ExplorerModel>){if(this.disposed)return;this.model={...this.model,...patch};for(const listener of this.listeners)listener();}
  stop(){this.controller?.abort();this.controller=undefined;if(['ranking','analyzing'].includes(this.model.phase))this.publish({phase:'stopped'});}
  dispose(){this.stop();this.disposed=true;this.listeners.clear();}
  async scan(options:ExplorerOptions,refreshRanking=false){
    if(this.disposed)return;
    if(!Number.isInteger(options.count)||options.count<100||options.count>1000||options.count%100||!['1Hour','1Day'].includes(options.timeframe)||
      !Number.isFinite(options.minRewardRisk)||options.minRewardRisk<1||options.minRewardRisk>10||!Number.isInteger(options.recentBars)||options.recentBars<1||options.recentBars>10)
      throw new Error('Choose 100–1,000 instruments, reward/risk 1–10, and 1–10 recent candles.');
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
      const start=new Date(options.timeframe==='1Day'?at-550*86400_000:autoTrendlineStart(at/1000,3600)*1000).toISOString(),end=new Date(at).toISOString();
      const date=tradingDate(at),sessions=await this.reads.calendar(nextDate(start.slice(0,10),-14),date,signal);
      if(!current())return;
      const context=scanContext(sessions,at);
      this.publish({volumeDate:context.volume.date});
      const ranking=await this.reads.ranking(context.volume,signal,refreshRanking,(progress,total)=>{
        if(current())this.publish({progress,total,universe:total});
      });
      if(!current())return;
      const rows=ranking.rows.slice(0,options.count).map(row=>({...row}));
      // Reusing a rank must not reuse old trade estimates. Refresh only the selected stocks,
      // in large batches, rather than requesting snapshots of the entire universe again.
      if(ranking.reused&&this.now()-ranking.rankedAt>=60_000)await parallel(batches(rows,200),async group=>{
        const values=await this.reads.snapshots(group.map(row=>row.symbol),signal);
        if(current())for(const row of group)if(values[row.symbol])row.snapshot=values[row.symbol];
      });
      if(!current())return;
      this.publish({phase:'analyzing',rows,universe:ranking.universe,covered:ranking.covered,rankedAt:ranking.rankedAt,rankingReused:ranking.reused,progress:0,total:rows.length});
      await parallel(batches(rows,options.timeframe==='1Day'?20:4),async group=>{
        let updated:ExplorerRow[];
        try{
          const history=await this.reads.bars(group.map(r=>r.symbol),options.timeframe,start,end,signal);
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
