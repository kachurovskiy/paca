import { marketRefreshDue } from './refresh-policy';
import type { ReadPriority } from './read-scheduler';
import { chartFeed } from '../core/chart-symbol';
import { chartSymbol } from '../core/chart-symbol';
import { candles, liveCandle } from '../core/candles';
import { isObservation } from '../core/reference';
import type { Bar, Candle, Quote, Timeframe } from '../core/types';
import type { SessionCalendar } from '../core/session-calendar';

export type CandleState = Readonly<{
  source: string; bars: readonly Candle[]; loading: boolean; loadingOlder: boolean; moreHistory: boolean; error: string;
  calendar?: SessionCalendar;
  calendarError?: string; calendarLoading?: boolean;
}>;
export interface CandleSubscription {
  readonly model: CandleState;
  loadOlder(): Promise<void>;
  stop(): void;
}
type Listener = (state: CandleState) => void;
type Read = (symbol: string, timeframe: Timeframe, signal: AbortSignal, older: boolean, cached?: (bars: Bar[]) => void) => Promise<Bar[]>;
interface Entry {
  symbol: string; timeframe: Timeframe; model: CandleState; listeners: Map<Listener,ReadPriority>; refreshedAt: number; retryAt: number; failures: number; controller: AbortController;
  history?: Bar[];
  timer?: ReturnType<typeof setInterval>; refreshing?: Promise<void>; extending?: Promise<void>;
  calendarRequest?: {history:Bar[];promise:Promise<void>}; calendarRetryAt?:number; calendarFailures?:number;
}
const initial = (source: string, symbol: string): CandleState =>
  ({source, bars: [], loading: true, loadingOlder: false, moreHistory: !isObservation(symbol), error: '',calendar:undefined,calendarError:'',calendarLoading:false});

/** One canonical live series and refresh schedule. Raw storage and read coalescing remain in ChartHistory. */
export class CandleSubscriptions {
  private entries = new Map<string, Entry>();
  private disposed = false;
  private reads = {initial: 0, poll: 0, older: 0};
  private joins = 0;
  constructor(private readonly read: Read, readonly source: (symbol: string, timeframe: Timeframe) => string,
    private readonly quote: (symbol: string) => Quote | undefined = () => undefined,
    private readonly calendar?: (symbol: string, bars: Bar[], signal: AbortSignal, cached?: (calendar:SessionCalendar)=>void) => Promise<SessionCalendar | undefined>,
    private readonly now: () => number = Date.now) {}

  subscribe(ticker: string, timeframe: Timeframe, listener: Listener, priority: ReadPriority = 'visible'): CandleSubscription {
    if (this.disposed) throw new Error('This candle session is closed.');
    const symbol = chartSymbol(ticker), key = JSON.stringify([symbol, timeframe]);
    let entry = this.entries.get(key);
    if (!entry) {
      entry = {symbol, timeframe, model: initial(this.source(symbol, timeframe), symbol), listeners: new Map(), refreshedAt:0, retryAt:0, failures:0, controller: new AbortController()};
      this.entries.set(key, entry);
      entry.timer = setInterval(() => void this.refresh(entry!, 'poll'), isObservation(symbol) ? 3600_000 : 30_000);
      void this.refresh(entry, 'initial');
    } else this.joins++;
    // Each consumer owns its subscription, even if it supplies the same callback.
    const notify: Listener = state => listener(state);
    entry.listeners.set(notify,priority);
    listener(entry.model);
    const selected = entry;
    let stopped = false;
    return {
      get model() { return selected.model; },
      loadOlder: () => stopped ? Promise.resolve() : this.older(selected),
      stop: () => {
        if (stopped) return;
        stopped = true; selected.listeners.delete(notify);
        if (!selected.listeners.size) { this.close(selected); this.entries.delete(key); }
      },
    };
  }

  priority(symbol: string, timeframe: Timeframe): ReadPriority {
    const priorities=[...(this.entries.get(JSON.stringify([symbol,timeframe]))?.listeners.values() ?? [])];
    return priorities.includes('visible')?'visible':priorities.includes('alert')?'alert':'background';
  }
  /** Apply quotes once per series; feed changes and invalidation reset every consumer together. */
  sync() {
    for (const entry of this.entries.values()) {
      const source = this.source(entry.symbol, entry.timeframe);
      if (source === entry.model.source) {
        const bars = liveCandle(entry.model.bars, this.quote(entry.symbol), entry.timeframe);
        if (bars !== entry.model.bars) this.publish(entry, {bars});
        continue;
      }
      entry.controller.abort(); entry.controller = new AbortController();
      entry.refreshing = entry.extending = entry.history = undefined;
      entry.calendarRequest=undefined;entry.calendarRetryAt=entry.calendarFailures=0;
      entry.refreshedAt=entry.retryAt=entry.failures=0;
      this.publish(entry, initial(source, entry.symbol));
      void this.refresh(entry, 'initial');
    }
  }
  diagnostics() {
    return {series: this.entries.size, subscribers: [...this.entries.values()].reduce((n, entry) => n + entry.listeners.size, 0),
      joins: this.joins, reads: {...this.reads}};
  }
  private publish(entry: Entry, patch: Partial<CandleState>) {
    if (entry.controller.signal.aborted || this.disposed) return;
    entry.model = {...entry.model, ...patch};
    for (const listener of entry.listeners.keys()) listener(entry.model);
  }
  private history(entry: Entry, history: Bar[], patch: Partial<CandleState> = {}) {
    // A changed broker response is authoritative, including corrections. Reusing the
    // same response must preserve extrema already observed in its live candle.
    const bars = history === entry.history ? entry.model.bars : candles(history);
    entry.history = history;
    this.publish(entry, {...patch, bars: liveCandle(bars, this.quote(entry.symbol), entry.timeframe)});
  }
  private refresh(entry: Entry, reason: 'initial' | 'poll'): Promise<void> {
    if (entry.refreshing || entry.extending) return entry.refreshing ?? entry.extending!;
    if (entry.controller.signal.aborted) return Promise.resolve();
    const {signal} = entry.controller;
    if(reason==='poll') {
      if(this.now()<entry.retryAt)return Promise.resolve();
      if(!entry.model.error && !!entry.model.bars.length && !marketRefreshDue(entry.model.calendar,
        chartFeed(entry.symbol,entry.model.source.includes('/boats/')?'boats':'sip'),entry.refreshedAt,this.now()))
        return entry.model.calendarError && entry.history?this.loadCalendar(entry,entry.history,signal):Promise.resolve();
    }
    const pending = Promise.resolve().then(async () => {
      if (signal.aborted) return;
      this.reads[reason]++;
      try {
        const bars = await this.read(entry.symbol, entry.timeframe, signal, false, entry.model.loading ? bars => {
          if (!signal.aborted) {
            this.history(entry, bars);
            void this.loadCalendar(entry,bars,signal);
          }
        } : undefined);
        if (!signal.aborted) {
          entry.refreshedAt=this.now(); entry.retryAt=entry.failures=0;
          this.history(entry, bars, {loading: false, error: ''});
          await this.loadCalendar(entry,bars,signal);
        }
      } catch (error) { if (!signal.aborted) this.failed(entry, error); }
    }).finally(() => { if (entry.refreshing === pending) entry.refreshing = undefined; });
    entry.refreshing = pending;
    return pending;
  }
  private older(entry: Entry): Promise<void> {
    if (entry.extending) return entry.extending;
    if (entry.controller.signal.aborted || !entry.model.moreHistory) return Promise.resolve();
    const {signal} = entry.controller, refresh = entry.refreshing;
    const pending = Promise.resolve().then(async () => {
      await refresh;
      if (signal.aborted) return;
      const first = entry.model.bars[0]?.time;
      this.reads.older++;
      try {
        const bars = await this.read(entry.symbol, entry.timeframe, signal, true);
        if (!signal.aborted) this.history(entry,bars);
        await this.loadCalendar(entry,bars,signal);
        if (!signal.aborted) this.history(entry, bars, {loading: false, error: '',
          moreHistory: !!bars.length && (first === undefined || Date.parse(bars[0].t) / 1000 < first)});
      } catch (error) { if (!signal.aborted) this.failed(entry, error); }
    }).finally(() => {
      if (entry.extending !== pending) return;
      entry.extending = undefined;
      if (!signal.aborted) this.publish(entry, {loadingOlder: false});
    });
    entry.extending = pending;
    this.publish(entry, {loadingOlder: true});
    return pending;
  }
  private loadCalendar(entry: Entry, bars: Bar[], signal: AbortSignal):Promise<void> {
    if(!this.calendar || signal.aborted || this.now()<(entry.calendarRetryAt??0))return Promise.resolve();
    if(entry.calendarRequest?.history===bars)return entry.calendarRequest.promise;
    const active=()=>!signal.aborted && entry.history===bars;
    this.publish(entry,{calendarLoading:true});
    const promise=Promise.resolve().then(async()=>{
      try {
        const calendar=await this.calendar!(entry.symbol,bars,signal,calendar=>{if(active())this.publish(entry,{calendar});});
        if(active()) {entry.calendarRetryAt=entry.calendarFailures=0;this.publish(entry,{calendar,calendarError:'',calendarLoading:false});}
      }catch(error){
        if(active()) {
          const failures=entry.calendarFailures??0;entry.calendarFailures=failures+1;
          entry.calendarRetryAt=this.now()+Math.min(300_000,30_000*2**Math.min(failures,4));
          this.publish(entry,{calendarLoading:false,calendarError:error instanceof Error?error.message:'Session calendar unavailable.'});
        }
      }
    }).finally(()=>{if(entry.calendarRequest?.promise===promise)entry.calendarRequest=undefined;});
    entry.calendarRequest={history:bars,promise};return promise;
  }
  private failed(entry: Entry, error: unknown) {
    entry.retryAt=this.now()+Math.min(300_000,30_000*2**Math.min(entry.failures++,4));
    this.publish(entry, {loading: false, error: (entry.model.bars.length ? 'Showing cached candles. ' : '') +
      (error instanceof Error ? error.message : 'Chart history unavailable.')});
  }
  private close(entry: Entry) { entry.controller.abort(); clearInterval(entry.timer); entry.listeners.clear(); }
  dispose() { this.disposed = true; for (const entry of this.entries.values()) this.close(entry); this.entries.clear(); }
}
