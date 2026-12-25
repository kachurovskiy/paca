import { SessionCalendar } from '../core/session-calendar';
import { nextDate } from '../core/exchange-session';
import type { MarketSession } from '../core/types';
import { SharedRequest } from './shared-request';

type Read = (start: string, end: string, signal: AbortSignal) => Promise<MarketSession[]>;
interface Window {start: string; end: string; values: MarketSession[]; checkedAt: number}

/** One range cache for scans, the market header and future chart dates. Empty holidays count as coverage. */
export class MarketCalendar {
  private windows: Window[] = [];
  private pending = new Set<{start:string; end:string; request:SharedRequest<MarketSession[]>}>();
  private disposed = false;
  private view?: SessionCalendar;
  get current() { return this.view; }
  constructor(private readonly read: Read, private readonly now = Date.now) {}
  async get(start: string, end: string, signal: AbortSignal): Promise<MarketSession[]> {
    signal.throwIfAborted();
    if (this.disposed) throw new DOMException('Calendar closed.', 'AbortError');
    const now = this.now();
    this.windows = this.windows.filter(window => now >= window.checkedAt && now-window.checkedAt < 3600_000);
    let cursor = start;
    const gaps: Array<[string,string]> = [];
    for (const window of [...this.windows].sort((a,b) => a.start.localeCompare(b.start))) {
      if (window.end < cursor || window.start > end) continue;
      if (window.start > cursor) gaps.push([cursor,nextDate(window.start,-1)]);
      cursor = nextDate(window.end,1); if (cursor > end) break;
    }
    if (cursor <= end) gaps.push([cursor,end]);
    for (const [first,last] of gaps) {
      const active = [...this.pending].find(item => !item.request.controller.signal.aborted && item.start <= last && item.end >= first);
      if (active) { await active.request.use(signal); return this.get(start,end,signal); }
      const request = new SharedRequest(async requestSignal => {
        const values = await this.read(first,last,requestSignal);
        requestSignal.throwIfAborted();
        this.windows.push({start:first,end:last,values,checkedAt:this.now()});
        this.view = new SessionCalendar([...new Map(this.windows.flatMap(window=>window.values.map(session=>[session.date,session] as const))).values()]);
        if (this.windows.length > 64) this.windows.shift();
        return values;
      });
      const item = {start:first,end:last,request}; this.pending.add(item);
      const finish = () => this.pending.delete(item);
      void request.promise.then(finish,finish);
      await request.use(signal);
    }
    const sessions = new Map<string,MarketSession>();
    for (const window of this.windows) for (const session of window.values)
      if (session.date >= start && session.date <= end) sessions.set(session.date,session);
    return [...sessions.values()].sort((a,b) => a.date.localeCompare(b.date));
  }
  dispose() {
    this.disposed = true;
    for (const item of this.pending) item.request.controller.abort();
    this.pending.clear(); this.windows = [];
  }
}
