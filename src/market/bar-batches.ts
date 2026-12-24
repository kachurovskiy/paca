import type { Bar } from '../core/types';
import type { ExplorerReads, ExplorerTimeframe } from '../explorer/types';

interface Pending {
  symbol: string; timeframe: ExplorerTimeframe; start: string; end: string; signal: AbortSignal;
  resolve: (bars: Bar[]) => void; reject: (error: unknown) => void;
}

/** Coalesce range reads without giving any one symbol ownership of a whole batch. */
export class BarBatches {
  private pending: Pending[] = [];
  constructor(private readonly read: ExplorerReads['bars']) {}
  get(symbol: string, timeframe: ExplorerTimeframe, start: string, end: string, signal: AbortSignal): Promise<Bar[]> {
    return new Promise((resolve, reject) => {
      this.pending.push({symbol,timeframe,start,end,signal,resolve,reject});
      if (this.pending.length === 1) queueMicrotask(() => this.flush());
    });
  }
  private flush() {
    const groups = new Map<string, Pending[]>();
    for (const item of this.pending.splice(0)) {
      if (item.signal.aborted) { item.reject(new DOMException('Request cancelled.', 'AbortError')); continue; }
      const key = [item.timeframe,item.start,item.end].join('|'), group = groups.get(key) ?? [];
      group.push(item); groups.set(key,group);
    }
    for (const group of groups.values()) {
      const size = group[0].timeframe === '1Hour' ? 4 : 20;
      for (let i=0; i<group.length; i+=size) void this.fetch(group.slice(i,i+size));
    }
  }
  private async fetch(group: Pending[]) {
    const controller = new AbortController();
    const abort = () => { if (group.every(item => item.signal.aborted)) controller.abort(); };
    for (const item of group) item.signal.addEventListener('abort',abort);
    try {
      abort(); controller.signal.throwIfAborted();
      const {timeframe,start,end} = group[0];
      const values = await this.read(group.map(item => item.symbol),timeframe,start,end,controller.signal);
      for (const item of group) {
        if (item.signal.aborted) item.reject(new DOMException('Request cancelled.', 'AbortError'));
        else item.resolve(values[item.symbol] ?? []);
      }
    } catch (error) { for (const item of group) item.reject(error); }
    finally { for (const item of group) item.signal.removeEventListener('abort',abort); }
  }
}
