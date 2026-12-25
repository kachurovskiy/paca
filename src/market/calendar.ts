import { SessionCalendar } from '../core/session-calendar';
import { nextDate } from '../core/exchange-session';
import type { MarketSession } from '../core/types';
import { SharedRequest } from './shared-request';
import type { CalendarStore, CalendarWindow } from './calendar-store';

type Read = (start: string, end: string, signal: AbortSignal) => Promise<MarketSession[]>;

/** One range cache for scans, the market header and future chart dates. Empty holidays count as coverage. */
export class MarketCalendar {
  private windows: CalendarWindow[] = [];
  private pending = new Set<{start:string; end:string; request:SharedRequest<MarketSession[]>}>();
  private disposed = false;
  private view?: SessionCalendar;
  private restoring?: Promise<void>;
  private saving = Promise.resolve();
  get current() { return this.view; }
  constructor(private readonly read: Read, private readonly now = Date.now, private readonly store?: Pick<CalendarStore,'load'|'save'>) {}
  private values(start: string, end: string) {
    const sessions=new Map<string,MarketSession>();
    for(const window of this.windows) {
      for(const date of sessions.keys())if(date>=window.start && date<=window.end)sessions.delete(date);
      for(const session of window.values)if(session.date>=start && session.date<=end)sessions.set(session.date,session);
    }
    return [...sessions.values()].sort((a,b)=>a.date.localeCompare(b.date));
  }
  private gaps(start:string,end:string,windows:CalendarWindow[]) {
    let cursor=start;
    const gaps:Array<[string,string]>=[];
    for(const window of [...windows].sort((a,b)=>a.start.localeCompare(b.start))) {
      if(window.end<cursor || window.start>end)continue;
      if(window.start>cursor)gaps.push([cursor,nextDate(window.start,-1)]);
      cursor=nextDate(window.end,1);if(cursor>end)break;
    }
    if(cursor<=end)gaps.push([cursor,end]);
    return gaps;
  }
  /** Known coverage may render historical candles while a calendar refresh is unavailable. */
  cached(start:string,end:string): MarketSession[] | undefined {
    return this.gaps(start,end,this.windows).length?undefined:this.values(start,end);
  }
  async get(start: string, end: string, signal: AbortSignal, onCached?: () => void): Promise<MarketSession[]> {
    signal.throwIfAborted();
    if (this.disposed) throw new DOMException('Calendar closed.', 'AbortError');
    if(this.store) {
      this.restoring??=this.store.load().then(windows=>{if(!this.disposed){this.windows=windows;this.view=new SessionCalendar(this.values('0000','9999'));}}).catch(()=>{});
      await this.restoring;signal.throwIfAborted();
      if(this.disposed)throw new DOMException('Calendar closed.','AbortError');
    }
    onCached?.();
    const now=this.now(),fresh=this.windows.filter(window=>now>=window.checkedAt && now-window.checkedAt<3600_000);
    const gaps=this.gaps(start,end,fresh);
    for (const [first,last] of gaps) {
      const active = [...this.pending].find(item => !item.request.controller.signal.aborted && item.start <= last && item.end >= first);
      if (active) { await active.request.use(signal); return this.get(start,end,signal,onCached); }
      const request = new SharedRequest(async requestSignal => {
        const values = await this.read(first,last,requestSignal);
        requestSignal.throwIfAborted();
        this.windows=this.windows.filter(window=>window.start<first || window.end>last);
        this.windows.push({start:first,end:last,values,checkedAt:this.now()});
        if (this.windows.length > 64) this.windows.shift();
        this.view = new SessionCalendar(this.values('0000','9999'));
        if(this.store){const windows=structuredClone(this.windows);this.saving=this.saving.then(()=>this.store!.save(windows)).catch(()=>{});await this.saving;}
        return values;
      });
      const item = {start:first,end:last,request}; this.pending.add(item);
      const finish = () => this.pending.delete(item);
      void request.promise.then(finish,finish);
      await request.use(signal);
    }
    return this.values(start,end);
  }
  dispose() {
    this.disposed = true;
    for (const item of this.pending) item.request.controller.abort();
    this.pending.clear(); this.windows = [];
  }
}
