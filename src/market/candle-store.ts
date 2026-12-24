import { accountKey, type AccountScope } from '../core/account';
import { CHART_LOOKBACK, lowerBound, validatedBarTime } from '../core/bar-history';
import type { Database } from '../core/database';
import type { ChartFeed } from '../core/chart-symbol';
import type { Bar, Timeframe } from '../core/types';

export interface Series { symbol: string; timeframe: Timeframe; feed: ChartFeed }
export interface CandleWindow {
  bars: Bar[]; checkedAt: number; exhausted: boolean;
  /** Successfully requested coverage, including periods with no trades. Older caches omit this. */
  coverageStart?: number; fetchedThrough?: number; refreshedAt?: number;
}

interface Header extends Omit<CandleWindow, 'bars'> { key: string; scope: string; count: number }
interface Page { key: string; scope: string; bucket: number; bars: Bar[] }

// Fixed time boundaries keep page keys stable when prepending or appending candles.
function bucketSize(timeframe: Timeframe) {
  const minutes = timeframe.endsWith('Min') ? 1 : timeframe.endsWith('Hour') ? 60 : 1440;
  return 1024 * minutes * parseInt(timeframe, 10) * 60_000;
}

export class CandleStore {
  private readonly account: string;
  constructor(private readonly db: Pick<Database, 'getAllFromIndex' | 'commitCandles'>, account: AccountScope) {
    this.account = accountKey(account);
  }
  private scope({symbol, timeframe, feed}: Series) {
    return JSON.stringify(['candles-v1', this.account, symbol, timeframe, feed, feed === 'sip' || feed === 'boats' ? 'split' : 'raw']);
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
        const time = validatedBarTime(bar);
        if (time === null || time <= previous || Math.floor(time / size) !== page.bucket) throw invalid();
        bars.push(bar); previous = time;
      }
    }
    if (!bars.length || bars.length !== header.count) throw invalid();
    const coverage: Partial<CandleWindow> = {};
    for (const key of ['coverageStart','fetchedThrough','refreshedAt'] as const) {
      if (header[key] === undefined) continue;
      if (!Number.isFinite(header[key])) throw invalid();
      coverage[key] = header[key];
    }
    return {bars, exhausted: header.exhausted, checkedAt: header.checkedAt, ...coverage};
  }
  async save(series: Series, window: CandleWindow, changed: Bar[] | undefined, signal: AbortSignal) {
    const scope = this.scope(series), size = bucketSize(series.timeframe);
    const bucketOf = (bar: Bar) => Math.floor(Date.parse(bar.t) / size);
    // The window is sorted. Locate each changed page without scanning all older bars on every tick.
    const pages: Page[] = [];
    for (const bucket of new Set((changed ?? window.bars).map(bucketOf))) {
      const first = lowerBound(window.bars, bucket, bucketOf);
      const end = lowerBound(window.bars, bucket + 1, bucketOf);
      pages.push({scope, key: JSON.stringify([scope, bucket]), bucket, bars: window.bars.slice(first, end)});
    }
    const header: Header = {scope, key: JSON.stringify([scope, 'header']), count: window.bars.length,
      checkedAt: window.checkedAt, exhausted: window.exhausted,
      coverageStart:window.coverageStart, fetchedThrough:window.fetchedThrough, refreshedAt:window.refreshedAt};
    await this.db.commitCandles(changed ? [] : [scope], [header, ...pages], signal);
  }
  async clear(symbol: string) {
    const scopes: string[] = [];
    for (const timeframe of Object.keys(CHART_LOOKBACK) as Timeframe[]) {
      for (const feed of ['sip', 'boats', 'crypto', 'reference', 'index'] as const) scopes.push(this.scope({symbol, timeframe, feed}));
    }
    await this.db.commitCandles(scopes, []);
  }
}
