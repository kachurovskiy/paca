import { accountKey, type AccountScope } from '../core/account';
import { validatedBarTime } from '../core/bar-history';
import type { Database } from '../core/database';
import { tradingDate } from '../core/exchange-session';
import { validSymbol } from '../core/stock';
import { volumeRanking } from '../explorer/analysis';
import { eligibleExplorerPrice, type ExplorerRanking, type ExplorerReads, type ExplorerSession, type ExplorerSnapshot } from '../explorer/types';
import { SharedRequest } from './shared-request';

const sameSession = (a: ExplorerSession, b: ExplorerSession) => a.date === b.date && a.open === b.open && a.close === b.close;
function current(value: ExplorerRanking, session: ExplorerSession, now: number) {
  // No short TTL for a completed day's volume. Reject older intraday/after-hours
  // cache entries from the previous policy, and refresh when the source day changes.
  return sameSession(value.session,session)&&now>=value.rankedAt&&value.rankedAt>=session.close&&tradingDate(value.rankedAt)>session.date;
}
function valid(value: ExplorerRanking): boolean {
  if (!value || !value.session || !/^\d{4}-\d{2}-\d{2}$/.test(value.session.date) ||
    !Number.isFinite(value.session.open) || !Number.isFinite(value.session.close) || value.session.close <= value.session.open ||
    !Number.isFinite(value.rankedAt) || !Number.isInteger(value.universe) || value.universe < 1 ||
    !Number.isInteger(value.covered) || value.covered < 1 || value.covered > value.universe ||
    !Array.isArray(value.rows) || value.rows.length !== Math.min(value.covered,1000)) return false;
  const symbols = new Set<string>();
  return value.rows.every((row,index) => {
    if (!row || !validSymbol(row.symbol) || symbols.has(row.symbol) || typeof row.name !== 'string' || row.name.length > 200 ||
      row.rank !== index+1 || row.state !== 'pending' || !Number.isFinite(row.dollarVolume) || row.dollarVolume <= 0 ||
      (index > 0 && row.dollarVolume > value.rows[index-1].dollarVolume) || !row.snapshot || !eligibleExplorerPrice(row.snapshot.price)) return false;
    symbols.add(row.symbol);
    const snapshot = row.snapshot;
    for (const key of ['priceAt','quoteAt','bid','ask'] as const)
      if (snapshot[key] !== null && (!Number.isFinite(snapshot[key]) || snapshot[key]! < 0)) return false;
    for (const bar of [snapshot.daily,snapshot.previous]) if (bar && validatedBarTime(bar) === null) return false;
    return true;
  });
}

/** One replaceable, encrypted ranking per account and feed; no daily cache accumulation. */
export class VolumeRankingStore {
  private readonly scope: string;
  private readonly key: string;
  constructor(private readonly db: Pick<Database,'get' | 'put'>, account: AccountScope) {
    this.scope = JSON.stringify(['usd-volume-ranking-v1',accountKey(account),'sip','split',1,1000]);
    this.key = JSON.stringify([this.scope,'latest']);
  }
  async load(): Promise<ExplorerRanking | undefined> {
    const value = await this.db.get('research',this.key) as ExplorerRanking & {scope:string;key:string} | undefined;
    if (!value || value.scope !== this.scope || value.key !== this.key || !valid(value)) return;
    return value;
  }
  async save(value: ExplorerRanking) { await this.db.put('research',{...value,scope:this.scope,key:this.key}); }
}

/** Universe-wide snapshots are expensive; quote refreshes for selected stocks bypass this cache. */
export class VolumeRankings {
  private cached?: ExplorerRanking;
  private pending?: {session:ExplorerSession;refresh:boolean;request:SharedRequest<ExplorerRanking & {reused:boolean}>};
  private disposed = false;
  constructor(private readonly reads: Pick<ExplorerReads,'assets' | 'snapshots'>, private readonly now = Date.now,
    private readonly store?: VolumeRankingStore) {}
  async get(session: ExplorerSession, signal: AbortSignal, refresh = false, progress: (checked:number,total:number)=>void = ()=>{}): Promise<ExplorerRanking & {reused:boolean}> {
    signal.throwIfAborted();
    if (this.disposed) throw new DOMException('Market data closed.','AbortError');
    if(session.close>this.now()||session.date>=tradingDate(this.now()))throw new Error('Volume ranking requires a completed trading day.');
    const pending = this.pending;
    if (pending && !pending.request.controller.signal.aborted && sameSession(pending.session,session)) {
      // An explicit refresh must not accidentally join a cache-only load.
      if (!refresh || pending.refresh) return pending.request.use(signal);
      await pending.request.use(signal).catch(()=>{signal.throwIfAborted();});
      return this.get(session,signal,refresh,progress);
    }
    const request = new SharedRequest(async requestSignal => {
      if (!refresh) {
        const saved = this.cached ?? await this.store?.load().catch(()=>undefined);
        requestSignal.throwIfAborted();
        if (saved && current(saved,session,this.now())) { this.cached = saved; return {...saved,reused:true}; }
      }
      const rankedAt = this.now(), assets = await this.reads.assets(requestSignal);
      requestSignal.throwIfAborted();
      if (!assets.length) throw new Error('No tradable US equities returned by the broker.');
      const snapshots: Record<string,ExplorerSnapshot> = {};
      let next = 0, checked = 0;
      progress(0,assets.length);
      await Promise.all(Array.from({length:Math.min(2,Math.ceil(assets.length/200))},async()=>{
        while (next < assets.length) {
          requestSignal.throwIfAborted();
          const group = assets.slice(next,next+200); next += 200;
          const values = await this.reads.snapshots(group.map(asset=>asset.symbol),requestSignal);
          requestSignal.throwIfAborted();
          Object.assign(snapshots,values); checked += group.length; progress(checked,assets.length);
        }
      }));
      requestSignal.throwIfAborted();
      const ranked = volumeRanking(assets,snapshots,session.date,assets.length);
      const value: ExplorerRanking = {session,rankedAt,universe:assets.length,covered:ranked.length,rows:ranked.slice(0,1000)};
      // Empty responses invalidate the previous ranking but are never reused on the next load.
      // Failed or unfinished batches never reach this point.
      this.cached = value.rows.length ? value : undefined;
      await this.store?.save(value).catch(()=>{}); // Storage availability cannot block market reads.
      requestSignal.throwIfAborted();
      return {...value,reused:false};
    });
    const item = {session,refresh,request}; this.pending = item;
    const finish = () => { if (this.pending === item) this.pending = undefined; };
    void request.promise.then(finish,()=>{request.controller.abort();finish();});
    return request.use(signal);
  }
  dispose() { this.disposed = true; this.pending?.request.controller.abort(); this.cached = undefined; }
}
