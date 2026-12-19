import { accountKey, type AccountScope } from '../core/account';
import { CHART_LOOKBACK } from '../core/bar-history';
import type { Database } from '../core/database';
import type { StockFeed } from '../core/stream';
import type { Bar, Timeframe } from '../core/types';

export interface Series { symbol: string; timeframe: Timeframe; feed: StockFeed }
export interface CandleWindow { bars: Bar[]; checkedAt: number; exhausted: boolean }

interface Header { key: string; scope: string; count: number; checkedAt: number; exhausted: boolean }
interface Page { key: string; scope: string; bucket: number; bars: Bar[] }

// Fixed time boundaries keep page keys stable when prepending or appending candles.
function bucketSize(timeframe: Timeframe) {
  const minutes = timeframe.endsWith('Min') ? 1 : timeframe.endsWith('Hour') ? 60 : 1440;
  return 1024 * minutes * parseInt(timeframe, 10) * 60_000;
}

function validBar(b: Bar) {
  return typeof b?.t === 'string' && Number.isFinite(Date.parse(b.t)) &&
    [b.o, b.h, b.l, b.c].every(price => Number.isFinite(price) && price > 0) &&
    b.h >= Math.max(b.o, b.c) && b.l <= Math.min(b.o, b.c) && Number.isFinite(b.v) && b.v >= 0;
}

export class CandleStore {
  private readonly account: string;
  constructor(private readonly db: Pick<Database, 'getAllFromIndex' | 'commitCandles'>, account: AccountScope) {
    this.account = accountKey(account);
  }
  private scope({symbol, timeframe, feed}: Series) {
    return JSON.stringify(['candles-v1', this.account, symbol, timeframe, feed, 'split']);
  }
  async load(series: Series): Promise<CandleWindow | undefined> {
    const scope = this.scope(series);
    const rows = await this.db.getAllFromIndex('candles', 'scope', scope) as (Header | Page)[];
    if (!rows.length) return;
    const header = rows.find((row): row is Header => row.key === JSON.stringify([scope, 'header']));
    const invalid = () => new Error('Incomplete or damaged candle cache.');
    if (!header || !Number.isFinite(header.checkedAt) || typeof header.exhausted !== 'boolean') throw invalid();
    const pages = rows.filter((row): row is Page => row !== header).sort((a,b) => a.bucket - b.bucket);
    const bars: Bar[] = [], size = bucketSize(series.timeframe);
    let previous = -Infinity;
    for (const page of pages) {
      if (page.key !== JSON.stringify([scope, page.bucket]) || !Array.isArray(page.bars)) throw invalid();
      for (const bar of page.bars) {
        if (!validBar(bar)) throw invalid();
        const time = Date.parse(bar.t);
        if (time <= previous || Math.floor(time / size) !== page.bucket) throw invalid();
        bars.push(bar); previous = time;
      }
    }
    if (!bars.length || bars.length !== header.count) throw invalid();
    return {bars, exhausted: header.exhausted, checkedAt: header.checkedAt};
  }
  async save(series: Series, window: CandleWindow, changed: Bar[] | undefined, signal: AbortSignal) {
    const scope = this.scope(series), size = bucketSize(series.timeframe);
    const bucketOf = (bar: Bar) => Math.floor(Date.parse(bar.t) / size);
    const dirty = changed && new Set(changed.map(bucketOf));
    const pages = new Map<number, Page>();
    if (!dirty || dirty.size) for (const bar of window.bars) {
      const bucket = bucketOf(bar);
      if (dirty && !dirty.has(bucket)) continue;
      let page = pages.get(bucket);
      if (!page) {
        page = {scope, key: JSON.stringify([scope, bucket]), bucket, bars: []};
        pages.set(bucket, page);
      }
      page.bars.push(bar);
    }
    const header: Header = {scope, key: JSON.stringify([scope, 'header']), count: window.bars.length,
      checkedAt: window.checkedAt, exhausted: window.exhausted};
    await this.db.commitCandles(dirty ? [] : [scope], [header, ...pages.values()], signal);
  }
  async clear(symbol: string) {
    const scopes: string[] = [];
    for (const timeframe of Object.keys(CHART_LOOKBACK) as Timeframe[]) {
      for (const feed of ['sip', 'boats'] as const) scopes.push(this.scope({symbol, timeframe, feed}));
    }
    await this.db.commitCandles(scopes, []);
  }
}
