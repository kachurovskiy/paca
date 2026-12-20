import { ReferenceData, parseM2 } from './reference-data';
import { reference, refreshInterval } from '../core/reference';
import { chartFeed, chartSymbol, validChartSymbol } from '../core/chart-symbol';
import type { MarketReads } from '../broker/reads';
import type { Bar, Timeframe } from '../core/types';
import type { StockFeed } from '../core/stream';
import { CHART_LOOKBACK, CHART_PAGE_BARS, CHART_HISTORY_START, orderedBars } from '../core/bar-history';
import type { CandleStore, CandleWindow, Series } from './candle-store';

type Stored = Pick<CandleStore, 'load' | 'save' | 'clear'>;
type Cached = (bars: Bar[]) => void;
interface Options { extendedHistory?: boolean; signal?: AbortSignal; older?: boolean; feed?: StockFeed; onCached?: Cached }
interface Request { promise: Promise<Bar[]>; controller: AbortController; older: boolean; listeners: Cached[] }
interface History extends CandleWindow { unsaved?: boolean; loadedAt?: number }
const cancelled = () => new DOMException('Chart request cancelled.', 'AbortError');
const time = (bar: Bar) => Date.parse(bar.t);
const same = (a: Bar, b: Bar) => a.o === b.o && a.h === b.h && a.l === b.l && a.c === b.c && a.v === b.v;
const normalized = (ticker: string) => {
  const symbol = chartSymbol(ticker);
  if (!validChartSymbol(symbol)) throw new Error('Invalid chart history request.');
  return symbol;
};

/** A small in-memory working set backed by encrypted, independently replaceable candle pages. */
export class ChartHistory {
  private cache = new Map<string, History>();
  private readonly publicData = new ReferenceData();
  private requests = new Map<string, Request>();
  private clearing = new Map<string, Promise<void>>();
  private disposed = false;
  constructor(private readonly read: MarketReads['getBars'], private readonly now: () => number = Date.now,
    private readonly store?: Stored, private readonly storageError?: (symbol: string) => void) {}

  async getBars(ticker: string, timeframe: Timeframe, options: Options = {}): Promise<Bar[]> {
    if (this.disposed) throw new Error('This chart session is closed.');
    const symbol = normalized(ticker), {signal, onCached} = options;
    const feed = chartFeed(symbol, options.feed ?? 'sip');
    if (!Object.hasOwn(CHART_LOOKBACK, timeframe)) throw new Error('Invalid chart history request.');
    const key = [symbol, timeframe, feed].join(':');
    if (signal?.aborted) throw cancelled();
    const notify = (bars: Bar[]) => { if (!signal?.aborted) onCached?.(bars); };
    const pending = this.requests.get(key);
    if (pending) {
      const current = this.cache.get(key);
      if (current) notify(current.bars);
      else if (onCached) pending.listeners.push(notify);
      const bars = await pending.promise;
      if (signal?.aborted) throw cancelled();
      // Serialize extensions behind refreshes, and share simultaneous extensions.
      if (options.older && !pending.older) return this.getBars(symbol, timeframe, options);
      return bars;
    }
    const controller = new AbortController(), listeners = [notify], series: Series = {symbol, timeframe, feed};
    const alive = () => { if (this.disposed || controller.signal.aborted) throw cancelled(); };
    const load = async () => {
      const clearing = this.clearing.get(symbol);
      if (clearing) { await clearing; alive(); }
      let cached = this.cache.get(key);
      if (!cached && this.store) {
        try { cached = await this.store.load(series); }
        catch { /* Missing or damaged cache pages are replaced only after a successful download. */ }
        alive();
        if (cached) this.remember(key, cached);
      }
      if (cached) for (const listener of listeners) listener(cached.bars);
      if (options.older && cached?.exhausted) return cached.bars;
      const now = this.now();
      if (feed === 'index' && !options.older && cached?.loadedAt && now - cached.loadedAt < 14_000) return cached.bars;
      if (feed === 'reference' && cached && now >= cached.checkedAt && now - cached.checkedAt < refreshInterval(symbol)) return cached.bars;
      const {window, changed} = feed === 'reference'
        ? await this.observations(symbol, now, cached, controller.signal)
        : await this.refresh(series, cached, !!options.older, controller.signal);
      window.loadedAt = now;
      alive();
      if (!window.bars.length) return window.bars;
      if (this.store && (!changed || changed.length || cached?.unsaved ||
          cached?.exhausted !== window.exhausted || cached?.checkedAt !== window.checkedAt)) {
        try { await this.store.save(series, window, cached?.unsaved ? undefined : changed, controller.signal); }
        catch {
          alive();
          window.unsaved = true;
          this.storageError?.(symbol);
        }
        alive();
      }
      this.remember(key, window);
      return window.bars;
    };
    const request = {promise: load(), controller, older: !!options.older, listeners};
    this.requests.set(key, request);
    try { const bars = await request.promise; if (signal?.aborted) throw cancelled(); return bars; }
    finally { if (this.requests.get(key) === request) this.requests.delete(key); }
  }

  private async observations(symbol: string, checkedAt: number, cached: History | undefined, signal: AbortSignal) {
    try {
      const bars = await this.publicData.load(symbol, checkedAt, signal);
      if (cached && time(bars.at(-1)!) < time(cached.bars.at(-1)!)) throw new Error('Older release.');
      // Releases can revise past months. Replace the full series together.
      const window: History = {bars, checkedAt, exhausted:true};
      return {window, changed:undefined};
    } catch (error) {
      if (signal.aborted) throw cancelled();
      if (symbol === 'M2') throw new Error('M2 update unavailable. Import the FRED M2SL CSV in the sidebar.');
      throw new Error(`${reference(symbol)?.source} data unavailable for ${symbol}. Try again later.`, {cause:error});
    }
  }

  async importM2(csv: string) {
    const bars = parseM2(csv);
    const key = 'M2:1Month:reference';
    this.requests.get(key)?.controller.abort();
    this.requests.delete(key);
    const window: History = {bars, checkedAt:this.now(), exhausted:true};
    const controller = new AbortController();
    const save = async () => {
      await this.store?.save({symbol:'M2',timeframe:'1Month',feed:'reference'}, window, undefined, controller.signal);
      if (controller.signal.aborted || this.disposed) throw cancelled();
      this.remember(key, window);
      return bars;
    };
    const request = {promise:save(),controller,older:false,listeners:[]};
    this.requests.set(key, request);
    try { return await request.promise; }
    finally { if (this.requests.get(key) === request) this.requests.delete(key); }
  }

  private remember(key: string, value: History) {
    this.cache.delete(key); this.cache.set(key, value);
    while (this.cache.size > 12) this.cache.delete(this.cache.keys().next().value!);
  }

  private async refresh({symbol, timeframe}: Series, cached: History | undefined, older: boolean, signal: AbortSignal) {
    const now = this.now(), previous = cached?.bars ?? [];
    const read = async (start: number, limit: number, end?: number) => {
      const bars = await this.read(symbol, timeframe, {extendedHistory: true, signal, limit,
        start: new Date(start).toISOString(), end: end === undefined ? undefined : new Date(end).toISOString()});
      if (signal.aborted) throw cancelled();
      return bars;
    };
    const floor = previous.length ? time(previous[0]) : now - CHART_LOOKBACK[timeframe] * 86_400_000;
    const tail = previous.slice(-2), start = tail.length ? time(tail[0]) : floor;
    let recent = await read(start, cached ? Number.MAX_SAFE_INTEGER : CHART_PAGE_BARS);
    let checkedAt = cached?.checkedAt ?? now;
    // A changed opening price on the completed overlap can indicate a split. Also sample the
    // oldest candle periodically to catch adjustments published after the live window moved on.
    let replace = !cached || (start > floor && recent.some(b => time(b) === start && b.o !== tail[0].o));
    if (cached && (now < checkedAt || now - checkedAt >= 15 * 60_000)) {
      if (!replace && start > floor) {
        const [anchor] = await read(floor, 1, floor + 1);
        replace = !!anchor && time(anchor) === floor && !same(anchor, previous[0]);
      }
      checkedAt = now;
    }
    if (replace && cached) {
      recent = await read(floor, Number.MAX_SAFE_INTEGER);
      if (!recent.length) throw new Error('Could not verify adjusted candle history.');
      checkedAt = now;
    }
    const merged = new Map<number, Bar>(), changed: Bar[] = [];
    if (!replace) for (const bar of tail) merged.set(time(bar), bar);
    for (const bar of recent) {
      const at = time(bar);
      if (at < (replace ? floor : start)) continue;
      const prior = merged.get(at);
      if (prior && same(prior, bar)) continue;
      merged.set(at, bar); changed.push(bar);
    }
    let bars = previous;
    if (changed.length || replace) {
      const updated = orderedBars(merged);
      bars = replace ? updated : previous.slice(0, -tail.length).concat(updated);
    }
    let exhausted = cached?.exhausted ?? false;
    if (older && cached && bars.length) {
      const boundary = time(bars[0]);
      const past = await read(Date.parse(CHART_HISTORY_START), CHART_PAGE_BARS, boundary - 1);
      const before = past.filter(b => time(b) < boundary);
      exhausted = past.length < CHART_PAGE_BARS || !before.length;
      bars = before.concat(bars);
      changed.push(...before);
    }
    const window: History = {bars, checkedAt, exhausted};
    return {window, changed: replace ? undefined : changed};
  }

  async clearSymbol(ticker: string) {
    const symbol = normalized(ticker), prefix = symbol + ':';
    if (reference(symbol)?.source === 'ECB') this.publicData.clearFX();
    const pending = this.clearing.get(symbol);
    if (pending) return pending;
    for (const key of this.cache.keys()) if (key.startsWith(prefix)) this.cache.delete(key);
    for (const [key, request] of this.requests) if (key.startsWith(prefix)) {
      request.controller.abort(); this.requests.delete(key);
    }
    if (!this.store) return;
    const clearing = this.store.clear(symbol);
    this.clearing.set(symbol, clearing);
    try { await clearing; } finally { this.clearing.delete(symbol); }
  }
  clear(stocksOnly = false): void {
    if (!stocksOnly) this.publicData.clearFX();
    const remove = (key: string) => !stocksOnly || key.endsWith(':sip') || key.endsWith(':boats');
    for (const key of this.cache.keys()) if (remove(key)) this.cache.delete(key);
    for (const [key, request] of this.requests) if (remove(key)) {
      request.controller.abort(); this.requests.delete(key);
    }
  }
  dispose(): void { this.disposed = true; this.clear(); }
}
