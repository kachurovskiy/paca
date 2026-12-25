import { stockPosition } from '../core/stock';
import { createBroker } from '../broker/connection';
import { openDatabase, type Database } from '../core/database';
import type { Credentials } from '../core/types';
import { isOvernightTime } from '../core/trading-session';
import { CandleStore } from '../market/candle-store';
import { Market } from '../market/service';
import { HistoryStore } from '../portfolio/history-store';
import { Portfolio } from '../portfolio/service';
import { Trading } from '../trading/executor';
import { AccountOwnership } from '../trading/ownership';
import { ExecutionStore } from '../trading/storage';
import type { Vault } from '../core/vault';
import { TaxInstruments } from '../taxes/instruments';
import { TaxInterest } from '../taxes/interest';
import { TaxCashActivities } from '../taxes/cash-activities';
import { TaxNameChanges } from '../taxes/name-change-import';
import { VolumeExplorer } from '../explorer/service';
import { MarketSchedule } from '../market/schedule';
import { OrderHistory } from '../portfolio/orders';
import { VolumeRankingStore } from '../market/volume-ranking';

/** Composition and lifetime only. Services own their state, policy and subscriptions. */
export class Session {
  readonly explorer:VolumeExplorer;
  readonly schedule:MarketSchedule;
  readonly orderHistory:OrderHistory;
  get apiActivity() { return this.broker.activity; }
  readonly id = crypto.randomUUID();
  private disposed = false;
  private readonly timer: ReturnType<typeof setInterval>;
  private readonly unwatchPositions: () => void;
  private watched: string[] = [];
  private constructor(readonly environment: 'paper' | 'live', readonly accountId: string,
    readonly market: Market, readonly portfolio: Portfolio, readonly trading: Trading, readonly taxInstruments: TaxInstruments, readonly taxInterest: TaxInterest, readonly taxCash: TaxCashActivities,
    readonly taxNameChanges: TaxNameChanges, private readonly broker: ReturnType<typeof createBroker>, private readonly db: Database) {
    this.explorer=new VolumeExplorer(market.scans!);
    this.schedule=new MarketSchedule((start,end,signal)=>market.calendar!.get(start,end,signal));
    this.orderHistory=new OrderHistory(broker.orderHistory);
    void this.schedule.refresh();
    this.timer = setInterval(() => { void trading.tick().catch(() => {}); void this.schedule.refresh(); }, 5000);
    this.unwatchPositions = portfolio.subscribe(() => this.watch(this.watched));
  }
  static async connect(vault: Vault, credentials: Credentials, symbols: string[], signal: AbortSignal): Promise<Session> {
    const feed = isOvernightTime() ? 'boats' : 'sip';
    const broker = createBroker(credentials, feed);
    let owner: AccountOwnership | null = null, db: Database | null = null, session: Session | null = null;
    const active = () => { vault.assertUnlocked(); if (signal.aborted) throw new DOMException('Connection cancelled.', 'AbortError'); };
    const abort = () => broker.stopReads(); signal.addEventListener('abort', abort, { once: true });
    try {
      active(); const account = await broker.account.getAccount(); active();
      if (!account.id) throw new Error('The broker returned no stable account identity.');
      const scope = { broker: 'alpaca', accountId: account.id, environment: credentials.environment };
      owner = await AccountOwnership.acquire(scope); active(); db = await openDatabase(vault.cipher, vault.databaseName); active();
      const storage = new ExecutionStore(db);
      const market = new Market(broker.market, broker.stream, broker.routeFeed, Date.now, new CandleStore(db, scope), broker.explorer, new VolumeRankingStore(db, scope));
      const trading = new Trading(owner, broker.account, broker.mutations, market, storage, Date.now, () => vault.assertUnlocked());
      const portfolio = new Portfolio(broker.account, broker.market, trading, new HistoryStore(db, scope));
      const taxInstruments = new TaxInstruments(broker.assets, vault, credentials.environment, account.id);
      const taxInterest = new TaxInterest(broker.interest, vault, credentials.environment, account.id);
      const taxCash = new TaxCashActivities(broker.taxCash, vault, credentials.environment, account.id);
      const taxNameChanges = new TaxNameChanges(broker.nameChanges, vault, credentials.environment, account.id);
      session = new Session(credentials.environment, account.id, market, portfolio, trading, taxInstruments, taxInterest, taxCash, taxNameChanges, broker, db);
      await trading.initialize(); active();
      session.watch(symbols.length ? symbols : ['SPY']);
      await broker.connect(); active();
      await portfolio.refresh(); active();
      return session;
    } catch (error) {
      if (session) await session.dispose();
      else { broker.stopReads(); broker.dispose(); db?.close(); await owner?.release(); }
      throw error;
    } finally { signal.removeEventListener('abort', abort); }
  }
  watch(symbols: string[]): void {
    if (this.disposed) return; this.watched = symbols;
    this.market.watch([...symbols, ...this.portfolio.model.positions.filter(stockPosition).map(position => position.symbol)]);
  }
  async dispose(): Promise<void> {
    if (this.disposed) return; this.disposed = true;
    const settled = this.trading.dispose();
    clearInterval(this.timer); this.unwatchPositions(); this.portfolio.dispose(); this.market.dispose(); this.taxInstruments.dispose(); this.taxInterest.dispose(); this.taxCash.dispose();
    this.taxNameChanges.dispose(); this.explorer.dispose(); this.schedule.dispose(); this.orderHistory.dispose(); this.broker.stopReads();
    await settled; this.broker.dispose(); this.db.close();
  }
}
