import type { ExplorerAsset, ExplorerData, ExplorerReads } from './types';
import { scanContext } from './analysis';
import { nextDate, tradingDate } from '../core/exchange-session';
import { lowerBound } from '../core/bar-history';
import type { Bar } from '../core/types';
import type { ChartHistory } from '../market/chart-history';
import { MarketCalendar } from '../market/calendar';
import { SharedRequest } from '../market/shared-request';
import { VolumeRankings, type VolumeRankingStore } from './volume-ranking';
import { settledHistorySince } from '../market/history-freshness';

/** Scan reads use the same raw candle repository as full charts. Filtering happens only in analysis. */
export class ScanData implements ExplorerData {
  private catalog?: {values:ExplorerAsset[]; checkedAt:number};
  private pending?: SharedRequest<ExplorerAsset[]>;
  private disposed = false;
  private readonly rankings: VolumeRankings;
  constructor(private readonly reads: ExplorerReads, private readonly history: Pick<ChartHistory, 'range'>,
    private readonly sessions: MarketCalendar, private readonly now = Date.now, store?: VolumeRankingStore) {
    this.rankings = new VolumeRankings({assets:signal=>this.assets(signal),snapshots:reads.snapshots.bind(reads)},now,store);
  }
  ranking: ExplorerData['ranking'] = (session,signal,refresh,progress) => this.rankings.get(session,signal,refresh,progress);
  async assets(signal: AbortSignal) {
    signal.throwIfAborted();
    if (this.disposed) throw new DOMException('Market data closed.', 'AbortError');
    const now = this.now(), cached = this.catalog;
    if (cached && now >= cached.checkedAt && now-cached.checkedAt < 3600_000 && tradingDate(now) === tradingDate(cached.checkedAt)) return cached.values;
    if (this.pending && !this.pending.controller.signal.aborted) return this.pending.use(signal);
    const request = new SharedRequest(async requestSignal => {
      const values = await this.reads.assets(requestSignal);
      requestSignal.throwIfAborted();
      if (values.length) this.catalog = {values,checkedAt:this.now()};
      return values;
    });
    this.pending = request;
    const finish = () => { if (this.pending === request) this.pending = undefined; };
    void request.promise.then(finish,finish);
    return request.use(signal);
  }
  calendar: ExplorerReads['calendar'] = (start,end,signal) => this.sessions.get(start,end,signal);
  snapshots: ExplorerReads['snapshots'] = (symbols,signal) => this.reads.snapshots(symbols,signal);
  bars: ExplorerData['bars'] = async (symbols,timeframe,start,end,signal,cached) => {
    const at = Date.parse(end), sessions = await this.calendar(nextDate(start.slice(0,10),-14),tradingDate(at),signal);
    const context = scanContext(sessions,at);
    const completedThrough = timeframe === '1Day' ? context.closed.close : (context.hourly+3600)*1000;
    const current = (bars: Bar[]) => {
      const expected = timeframe === '1Day' ? Date.parse(context.closed.date) : context.hourly*1000;
      const bar = bars[lowerBound(bars,expected,bar=>Date.parse(bar.t))];
      return !!bar && (timeframe === '1Day' ? new Date(bar.t).toISOString().slice(0,10) === context.closed.date : Date.parse(bar.t) === expected);
    };
    return this.history.range(symbols,timeframe,start,end,completedThrough,current,signal,cached,settledHistorySince(sessions,timeframe,at));
  };
  dispose() { this.disposed = true; this.pending?.controller.abort(); this.rankings.dispose(); this.catalog = undefined; }
}
