import type { MarketSession } from '../core/types';
import { nextDate, tradingDate } from '../core/exchange-session';

/** Shared header calendar; refresh hourly without delaying connection or account reads. */
export class MarketSchedule {
  model:{sessions:readonly MarketSession[]|null}={sessions:null};
  private listeners=new Set<()=>void>();
  private controller?:AbortController;
  private retryAt=0;
  private disposed=false;
  constructor(private readonly calendar:(start:string,end:string,signal:AbortSignal)=>Promise<MarketSession[]>,private readonly now=Date.now){}
  subscribe(listener:()=>void){this.listeners.add(listener);return()=>this.listeners.delete(listener);}
  async refresh(){
    const at=this.now();
    if(this.disposed||this.controller||at<this.retryAt)return;
    const controller=this.controller=new AbortController();
    try{
      const date=tradingDate(at),sessions=await this.calendar(nextDate(date,-1),nextDate(date,14),controller.signal);
      if(this.disposed||controller.signal.aborted)return;
      this.model={sessions};this.retryAt=this.now()+3600_000;
    }catch{
      if(this.disposed||controller.signal.aborted)return;
      this.model={sessions:null};this.retryAt=this.now()+60_000;
    }finally{if(this.controller===controller)this.controller=undefined;}
    for(const listener of this.listeners)listener();
  }
  dispose(){this.disposed=true;this.controller?.abort();this.listeners.clear();}
}
