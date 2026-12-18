import type { MarketReads } from '../broker/reads';
import type { Bar, Timeframe } from '../core/types';
import { CHART_LOOKBACK, CHART_PAGE_BARS, CHART_HISTORY_START } from '../core/bar-history';

interface History { bars: Bar[]; loadedAt: number; exhausted: boolean }
interface Options { extendedHistory?: boolean; signal?: AbortSignal; older?: boolean }
const cancelled = () => new DOMException('Chart request cancelled.', 'AbortError');

/** Shared session history. Pages extend the loaded window; refreshes retain that entire window. */
export class ChartHistory {
  private cache = new Map<string, History>();
  private requests = new Map<string, { promise: Promise<Bar[]>; controller: AbortController; older: boolean }>();
  private disposed = false;
  private generation = 0;
  constructor(private readonly read: MarketReads['getBars'], private readonly now: () => number = Date.now) {}
  async getBars(ticker: string, timeframe: Timeframe, options: Options = {}): Promise<Bar[]> {
    if (this.disposed) throw new Error('This chart session is closed.');
    const symbol = ticker.trim().toUpperCase(), key = `${symbol}:${timeframe}`, signal = options.signal;
    if (!/^[A-Z][A-Z0-9.-]{0,14}$/.test(symbol) || !Object.hasOwn(CHART_LOOKBACK, timeframe)) throw new Error('Invalid chart history request.');
    if (signal?.aborted) throw cancelled();
    const pending = this.requests.get(key);
    if (pending) {
      const bars = await pending.promise;
      if (signal?.aborted) throw cancelled();
      // Serialize extensions behind refreshes, and share simultaneous extensions.
      if (options.older && !pending.older) return this.getBars(symbol, timeframe, options);
      return bars;
    }
    const controller = new AbortController(), generation = this.generation;
    const alive = () => { if (this.disposed || controller.signal.aborted || generation !== this.generation) throw cancelled(); };
    const load = async () => {
      const now = this.now(), cached = this.cache.get(key), older = !!options.older && !!cached?.bars.length;
      if (older && cached!.exhausted) return cached!.bars;
      const fresh = cached && now >= cached.loadedAt && now - cached.loadedAt < 15 * 60_000 && cached.bars.length > 0;
      // Revalidate the whole window before extending it across possible split adjustments.
      const replace = !fresh || older;
      const floor = cached?.bars.length ? Date.parse(cached.bars[0].t) : now - CHART_LOOKBACK[timeframe] * 86_400_000;
      const start = replace ? floor : Date.parse(cached!.bars[Math.max(0, cached!.bars.length - 2)].t);
      const recent = await this.read(symbol, timeframe, { extendedHistory: true, start: new Date(start).toISOString(),
        limit: cached?.bars.length ? Number.MAX_SAFE_INTEGER : CHART_PAGE_BARS, signal: controller.signal });
      alive();
      const merged = new Map<string, Bar>();
      if (!replace) for (const bar of cached!.bars) merged.set(bar.t, bar);
      for (const bar of recent) if (Date.parse(bar.t) >= floor) merged.set(bar.t, bar);
      let exhausted = cached?.exhausted ?? false;
      if (older && merged.size) {
        let boundary = Infinity;
        for (const bar of merged.values()) boundary = Math.min(boundary, Date.parse(bar.t));
        const past = await this.read(symbol, timeframe, { extendedHistory: true, start: CHART_HISTORY_START,
          end: new Date(boundary - 1).toISOString(), limit: CHART_PAGE_BARS, signal: controller.signal });
        alive();
        const before = merged.size;
        for (const bar of past) if (Date.parse(bar.t) < boundary) merged.set(bar.t, bar);
        exhausted = past.length < CHART_PAGE_BARS || merged.size === before;
      }
      const bars = [...merged.values()].sort((a, b) => Date.parse(a.t) - Date.parse(b.t));
      this.cache.delete(key); this.cache.set(key, { bars, loadedAt: replace ? now : cached!.loadedAt, exhausted });
      while (this.cache.size > 12) this.cache.delete(this.cache.keys().next().value!);
      return bars;
    };
    const request = { promise: load(), controller, older: !!options.older }; this.requests.set(key, request);
    try { const bars = await request.promise; if (signal?.aborted) throw cancelled(); return bars; }
    finally { if (this.requests.get(key) === request) this.requests.delete(key); }
  }
  clear(): void { this.generation++; this.cache.clear(); for (const request of this.requests.values()) request.controller.abort(); this.requests.clear(); }
  dispose(): void { this.disposed = true; this.clear(); }
}
