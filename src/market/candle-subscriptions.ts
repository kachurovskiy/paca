import { chartSymbol } from '../core/chart-symbol';
import { candles, liveCandle } from '../core/candles';
import { isObservation } from '../core/reference';
import type { Bar, Candle, Quote, Timeframe } from '../core/types';
import type { SessionCalendar } from '../core/session-calendar';

export interface CandleState {
  source: string; bars: Candle[]; loading: boolean; loadingOlder: boolean; moreHistory: boolean; error: string;
  calendar?: SessionCalendar;
}
export interface CandleSubscription {
  readonly model: CandleState;
  loadOlder(): Promise<void>;
  stop(): void;
}
type Listener = (state: CandleState) => void;
type Read = (symbol: string, timeframe: Timeframe, signal: AbortSignal, older: boolean, cached?: (bars: Bar[]) => void) => Promise<Bar[]>;
interface Entry {
  symbol: string; timeframe: Timeframe; model: CandleState; listeners: Set<Listener>; controller: AbortController;
  history?: Bar[];
  timer?: ReturnType<typeof setInterval>; refreshing?: Promise<void>; extending?: Promise<void>;
}
const initial = (source: string, symbol: string): CandleState =>
  ({source, bars: [], loading: true, loadingOlder: false, moreHistory: !isObservation(symbol), error: ''});

/** One canonical live series and refresh schedule. Raw storage and read coalescing remain in ChartHistory. */
export class CandleSubscriptions {
  private entries = new Map<string, Entry>();
  private disposed = false;
  private reads = {initial: 0, poll: 0, older: 0};
  private joins = 0;
  constructor(private readonly read: Read, readonly source: (symbol: string, timeframe: Timeframe) => string,
    private readonly quote: (symbol: string) => Quote | undefined = () => undefined,
    private readonly calendar?: (symbol: string, bars: Bar[], signal: AbortSignal) => Promise<SessionCalendar | undefined>) {}

  subscribe(ticker: string, timeframe: Timeframe, listener: Listener): CandleSubscription {
    if (this.disposed) throw new Error('This candle session is closed.');
    const symbol = chartSymbol(ticker), key = JSON.stringify([symbol, timeframe]);
    let entry = this.entries.get(key);
    if (!entry) {
      entry = {symbol, timeframe, model: initial(this.source(symbol, timeframe), symbol), listeners: new Set(), controller: new AbortController()};
      this.entries.set(key, entry);
      entry.timer = setInterval(() => void this.refresh(entry!, 'poll'), isObservation(symbol) ? 3600_000 : 30_000);
      void this.refresh(entry, 'initial');
    } else this.joins++;
    // Each consumer owns its subscription, even if it supplies the same callback.
    const notify: Listener = state => listener(state);
    entry.listeners.add(notify);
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
    for (const listener of entry.listeners) listener(entry.model);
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
    const pending = Promise.resolve().then(async () => {
      if (signal.aborted) return;
      this.reads[reason]++;
      try {
        const bars = await this.read(entry.symbol, entry.timeframe, signal, false, entry.model.loading ? bars => {
          if (!signal.aborted) {
            this.history(entry, bars);
            void this.loadCalendar(entry,bars,signal).catch(() => { /* The full read reports failures below. */ });
          }
        } : undefined);
        if (!signal.aborted) this.history(entry,bars);
        const calendar = await this.loadCalendar(entry,bars,signal);
        if (!signal.aborted) this.history(entry, bars, {loading: false, error: '',calendar});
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
        const calendar = await this.loadCalendar(entry,bars,signal);
        if (!signal.aborted) this.history(entry, bars, {loading: false, error: '',
          calendar,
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
  private async loadCalendar(entry: Entry, bars: Bar[], signal: AbortSignal) {
    const calendar = await this.calendar?.(entry.symbol,bars,signal);
    if (!signal.aborted && entry.history === bars) this.publish(entry,{calendar});
    return calendar;
  }
  private failed(entry: Entry, error: unknown) {
    this.publish(entry, {loading: false, error: (entry.model.bars.length ? 'Showing cached candles. ' : '') +
      (error instanceof Error ? error.message : 'Chart history unavailable.')});
  }
  private close(entry: Entry) { entry.controller.abort(); clearInterval(entry.timer); entry.listeners.clear(); }
  dispose() { this.disposed = true; for (const entry of this.entries.values()) this.close(entry); this.entries.clear(); }
}
