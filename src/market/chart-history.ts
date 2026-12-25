import { ReferenceData, parseM2 } from './reference-data';
import { reference, refreshInterval } from '../core/reference';
import { chartFeed, chartSymbol, validChartSymbol } from '../core/chart-symbol';
import type { MarketReads } from '../broker/reads';
import type { Bar, Timeframe } from '../core/types';
import type { StockFeed } from '../core/stream';
import { CHART_LOOKBACK, CHART_PAGE_BARS, CHART_HISTORY_START, orderedBars, type BarHistoryResult } from '../core/bar-history';
import type { CandleStore, CandleWindow, Series } from './candle-store';
import { tradingDate } from '../core/exchange-session';
import type { BatchMarketReads, BatchTimeframe } from './contracts';
import { BarBatches } from './bar-batches';
import { SharedRequest } from './shared-request';

type Stored = Pick<CandleStore, 'load' | 'save' | 'clear'>;
type Cached = (bars: Bar[]) => void;
interface Range { start: number; end: number; completedThrough: number; current: (bars: Bar[]) => boolean; settledSince?: number }
interface Options { extendedHistory?: boolean; signal?: AbortSignal; older?: boolean; feed?: StockFeed; onCached?: Cached; range?: Range;
  restored?: {value?: History; generation:number} }
type Request = SharedRequest<Bar[]> & {older: boolean; listeners: Cached[]; range?: Range};
interface History extends CandleWindow { unsaved?: boolean; loadedAt?: number }
const cancelled = () => new DOMException('Chart request cancelled.', 'AbortError');
const time = (bar: Bar) => Date.parse(bar.t);
const same = (a: Bar, b: Bar) => a.o === b.o && a.h === b.h && a.l === b.l && a.c === b.c && a.v === b.v;
const freshRange = (cached: History, range: Range, now: number) => cached.refreshedAt !== undefined &&
  now >= cached.refreshedAt && (cached.fetchedThrough ?? 0) >= range.completedThrough && range.current(cached.bars) &&
  ((now-cached.refreshedAt < 600_000 && tradingDate(now) === tradingDate(cached.refreshedAt)) ||
    (range.settledSince !== undefined && now >= range.settledSince && cached.refreshedAt >= range.settledSince &&
      (cached.fetchedThrough ?? 0) >= range.settledSince));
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
  private restoring = new Map<string,Promise<History | undefined>>();
  private generation = 0;
  private disposed = false;
  private readonly batches?: BarBatches;
  constructor(private readonly read: MarketReads['getBars'], private readonly now: () => number = Date.now,
    private readonly store?: Stored, private readonly storageError?: (symbol: string) => void,
    batchRead?: BatchMarketReads['bars'], private readonly settledSince?: (series: Series, now: number, signal: AbortSignal) => Promise<number | undefined>) { if (batchRead) this.batches = new BarBatches(batchRead); }

  async range(symbols: string[], timeframe: BatchTimeframe, start: string, end: string,
    completedThrough: number, current: Range['current'], signal: AbortSignal,
    onCached?: (symbol: string, bars: Bar[]) => void, settledSince?: number): Promise<Record<string,BarHistoryResult>> {
    const range = {start:Date.parse(start),end:Date.parse(end),completedThrough,current,settledSince};
    if (!Number.isFinite(range.start) || !Number.isFinite(range.end) || range.start > range.end)
      throw new Error('Invalid candle range.');
    signal.throwIfAborted();
    const generation = this.generation;
    // Finish disk reads together so slower decryption does not turn a four-symbol batch into four requests.
    const restored = await Promise.all(symbols.map(symbol => this.restore({symbol:normalized(symbol),timeframe,feed:'sip'}).catch(() => undefined)));
    signal.throwIfAborted();
    return Object.fromEntries(await Promise.all(symbols.map(async (symbol,index) => {
      let cached: Bar[] = [];
      const within = (bars: Bar[]) => bars.filter(bar => time(bar) >= range.start && time(bar) <= range.end);
      try {
        const bars = await this.getBars(symbol,timeframe,{feed:'sip',signal,range,restored:{value:restored[index],generation},onCached:bars=>{
          cached = within(bars); onCached?.(symbol,cached);
        }});
        return [symbol,{bars:within(bars)}];
      } catch (error) {
        // Cancellation/invalidation must not revive obsolete data. Ordinary refresh
        // failures are isolated per symbol and never promote cached bars to fresh data.
        signal.throwIfAborted();
        if (this.disposed || generation !== this.generation) throw cancelled();
        return [symbol,{bars:cached,error:error instanceof Error ? error.message : 'Candle refresh unavailable.'}];
      }
    })));
  }

  private restore(series: Series): Promise<History | undefined> {
    const clearing = this.clearing.get(series.symbol);
    if (clearing) return clearing.then(() => this.restore(series));
    const key = [series.symbol,series.timeframe,series.feed].join(':');
    const cached = this.cache.get(key);
    if (cached || !this.store) return Promise.resolve(cached);
    const pending = this.restoring.get(key); if (pending) return pending;
    const request = this.store.load(series);
    this.restoring.set(key,request);
    const finish = () => { if (this.restoring.get(key) === request) this.restoring.delete(key); };
    void request.then(finish,finish);
    return request;
  }

  async getBars(ticker: string, timeframe: Timeframe, options: Options = {}): Promise<Bar[]> {
    if (this.disposed) throw new Error('This chart session is closed.');
    const symbol = normalized(ticker), {signal, onCached} = options;
    // Daily and coarser stock bars always come from SIP, even while live quotes use BOATS.
    const intraday = timeframe.endsWith('Min') || timeframe.endsWith('Hour');
    const feed = chartFeed(symbol, intraday ? options.feed ?? 'sip' : 'sip');
    if (!Object.hasOwn(CHART_LOOKBACK, timeframe)) throw new Error('Invalid chart history request.');
    const key = [symbol, timeframe, feed].join(':');
    if (signal?.aborted) throw cancelled();
    const notify = (bars: Bar[]) => { if (!signal?.aborted) onCached?.(bars); };
    const pending = this.requests.get(key);
    if (pending && !pending.controller.signal.aborted) {
      const current = this.cache.get(key);
      if (current) notify(current.bars);
      else if (onCached) pending.listeners.push(notify);
      const bars = await pending.use(signal);
      // Serialize extensions behind refreshes, and share simultaneous extensions.
      if (options.older && !pending.older) return this.getBars(symbol, timeframe, options);
      if (options.range && (!pending.range || pending.range.start > options.range.start || pending.range.end < options.range.end))
        return this.getBars(symbol,timeframe,options);
      if (!options.range && pending.range) return this.getBars(symbol,timeframe,options);
      return bars;
    }
    const listeners = [notify], series: Series = {symbol, timeframe, feed};
    const load = async (requestSignal: AbortSignal) => {
      const alive = () => { if (this.disposed || requestSignal.aborted) throw cancelled(); };
      const clearing = this.clearing.get(symbol);
      if (clearing) { await clearing; alive(); }
      let cached = this.cache.get(key);
      if (!cached && this.store) {
        try { cached = options.restored?.generation === this.generation ? options.restored.value : await this.restore(series); }
        catch { /* Missing or damaged cache pages are replaced only after a successful download. */ }
        alive();
        if (cached) this.remember(key, cached);
      }
      if (cached) for (const listener of listeners) listener(cached.bars);
      if (options.older && cached?.exhausted) return cached.bars;
      const now = this.now();
      const range = options.range;
      if (range && cached && (cached.exhausted || (cached.coverageStart ?? time(cached.bars[0])) <= range.start) &&
          freshRange(cached,range,now)) {
        this.remember(key,cached); return cached.bars;
      }
      if (this.settledSince && !range && !options.older && cached?.refreshedAt && cached.bars.length &&
          (cached.exhausted || cached.bars.length>=CHART_PAGE_BARS || (cached.coverageStart ?? Infinity)<=now-CHART_LOOKBACK[timeframe]*86_400_000)) {
        const settled=await this.settledSince?.(series,now,requestSignal); alive();
        if (settled!==undefined && now>=cached.refreshedAt && cached.refreshedAt>=settled && (cached.fetchedThrough ?? 0)>=settled) return cached.bars;
      }
      if (feed === 'index' && !options.older && cached?.loadedAt && now - cached.loadedAt < 14_000) return cached.bars;
      if (feed === 'reference' && cached && now >= cached.checkedAt && now - cached.checkedAt < refreshInterval(symbol)) return cached.bars;
      const {window, changed} = feed === 'reference'
        ? await this.observations(symbol, now, cached, requestSignal)
        : await this.refresh(series, cached, !!options.older, requestSignal, range);
      window.loadedAt = now;
      alive();
      if (!window.bars.length) return window.bars;
      if (this.store && (!changed || changed.length || cached?.unsaved ||
          cached?.exhausted !== window.exhausted || cached?.checkedAt !== window.checkedAt ||
          cached?.coverageStart !== window.coverageStart || cached?.fetchedThrough !== window.fetchedThrough || cached?.refreshedAt !== window.refreshedAt)) {
        try { await this.store.save(series, window, cached?.unsaved ? undefined : changed, requestSignal); }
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
    const request: Request = Object.assign(new SharedRequest(load),{older:!!options.older,listeners,range:options.range});
    this.requests.set(key, request);
    const finish = () => { if (this.requests.get(key) === request) this.requests.delete(key); };
    void request.promise.then(finish,finish);
    return request.use(signal);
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
    const save = async (signal: AbortSignal) => {
      await this.store?.save({symbol:'M2',timeframe:'1Month',feed:'reference'}, window, undefined, signal);
      if (signal.aborted || this.disposed) throw cancelled();
      this.remember(key, window);
      return bars;
    };
    const request: Request = Object.assign(new SharedRequest(save),{older:false,listeners:[]});
    this.requests.set(key, request);
    try { return await request.use(); }
    finally { if (this.requests.get(key) === request) this.requests.delete(key); }
  }

  private remember(key: string, value: History) {
    this.cache.delete(key); this.cache.set(key, value);
    let bars = 0; for (const history of this.cache.values()) bars += history.bars.length;
    while (this.cache.size > (this.batches ? 2000 : 12) || (bars > 1_000_000 && this.cache.size > 1)) {
      const oldest = this.cache.keys().next().value!;
      bars -= this.cache.get(oldest)!.bars.length; this.cache.delete(oldest);
    }
  }

  private async refresh({symbol, timeframe, feed}: Series, cached: History | undefined, older: boolean, signal: AbortSignal, range?: Range) {
    const now = this.now(), previous = cached?.bars ?? [];
    const read = async (start: number, limit: number, end?: number) => {
      const from = new Date(start).toISOString(), through = end ?? range?.end;
      const bars = range && this.batches
        ? (await this.batches.get(symbol,timeframe as BatchTimeframe,from,new Date(through!).toISOString(),signal)).slice(-limit)
        : await this.read(symbol, timeframe, {extendedHistory: true, signal, limit, feed:feed === 'boats' ? 'boats' : 'sip',
          start:from, end:through === undefined ? undefined : new Date(through).toISOString()});
      if (signal.aborted) throw cancelled();
      return bars;
    };
    const floor = previous.length ? time(previous[0]) : range?.start ?? now - CHART_LOOKBACK[timeframe] * 86_400_000;
    const tail = previous.slice(-2), start = tail.length ? time(tail[0]) : floor;
    const reuseRecent = !!(range && cached && freshRange(cached,range,now));
    let recent = reuseRecent ? tail : await read(start, cached || range ? Number.MAX_SAFE_INTEGER : CHART_PAGE_BARS);
    // The overlap includes candles we already have. An empty response cannot
    // certify that their final values were fetched after the market closed.
    if (range && cached && !recent.length) throw new Error('Candle refresh returned no history. Saved candles are shown.');
    let coverageStart = cached?.coverageStart ?? (cached ? floor : recent.length < CHART_PAGE_BARS || range ? floor : time(recent[0]));
    let checkedAt = cached?.checkedAt ?? now;
    // A changed opening price on the completed overlap can indicate a split. Also sample the
    // oldest candle periodically to catch adjustments published after the live window moved on.
    let replace = !cached || (start > floor && recent.some(b => time(b) === start && b.o !== tail[0].o));
    if (cached && !reuseRecent && (now < checkedAt || now - checkedAt >= 15 * 60_000 || tradingDate(now) !== tradingDate(checkedAt))) {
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
    if (range && cached && !exhausted && range.start < coverageStart) {
      const past = await read(range.start,Number.MAX_SAFE_INTEGER,time(bars[0])-1);
      const before = past.filter(bar => time(bar) < time(bars[0]));
      bars = before.concat(bars); changed.push(...before); coverageStart = range.start;
    }
    // A scan may have warmed a shorter window than a full chart initially loads. Fill only its missing prefix.
    const chartFloor = now-CHART_LOOKBACK[timeframe]*86_400_000;
    if (!range && !older && cached?.coverageStart !== undefined && !exhausted &&
        bars.length < CHART_PAGE_BARS && coverageStart > chartFloor) {
      const boundary = time(bars[0]), limit = CHART_PAGE_BARS-bars.length;
      const past = await read(chartFloor,limit,boundary-1), before = past.filter(bar => time(bar) < boundary);
      bars = before.concat(bars); changed.push(...before);
      coverageStart = past.length < limit ? chartFloor : time(bars[0]);
    }
    if (older && cached && bars.length) {
      const boundary = time(bars[0]);
      const past = await read(Date.parse(CHART_HISTORY_START), CHART_PAGE_BARS, boundary - 1);
      const before = past.filter(b => time(b) < boundary);
      exhausted = past.length < CHART_PAGE_BARS || !before.length;
      bars = before.concat(bars);
      changed.push(...before);
      coverageStart = exhausted ? Date.parse(CHART_HISTORY_START) : time(bars[0]);
    }
    const window: History = {bars, checkedAt, exhausted, coverageStart,
      fetchedThrough:reuseRecent ? cached!.fetchedThrough : Math.max(cached?.fetchedThrough ?? 0,range?.end ?? now),
      refreshedAt:reuseRecent ? cached!.refreshedAt : now};
    return {window, changed: replace ? undefined : changed};
  }

  async clearSymbol(ticker: string) {
    const symbol = normalized(ticker), prefix = symbol + ':';
    if (reference(symbol)?.source === 'ECB') this.publicData.clearFX();
    const pending = this.clearing.get(symbol);
    if (pending) return pending;
    this.generation++; this.restoring.clear();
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
    this.generation++; this.restoring.clear();
    if (!stocksOnly) this.publicData.clearFX();
    const remove = (key: string) => !stocksOnly || key.endsWith(':sip') || key.endsWith(':boats');
    for (const key of this.cache.keys()) if (remove(key)) this.cache.delete(key);
    for (const [key, request] of this.requests) if (remove(key)) {
      request.controller.abort(); this.requests.delete(key);
    }
  }
  dispose(): void { this.disposed = true; this.clear(); }
}
