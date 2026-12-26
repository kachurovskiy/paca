import { stockPosition } from '../core/stock';
import { createBroker } from '../broker/connection';
import { openDatabase, type Database } from '../core/database';
import type { Credentials } from '../core/types';
import { isOvernightTime } from '../core/trading-session';
import { CandleStore } from '../market/candle-store';
import { CalendarStore } from '../market/calendar-store';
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
import { VolumeRankingStore } from '../explorer/volume-ranking';
import { ScanData } from '../explorer/scan-data';
import { WorkspaceStore } from './workspace-store';
import { chartServices, type ChartServices } from './chart-services';
import { AlertService } from './alerts';
import { TaxReportController } from '../taxes/report-controller';
import { AiAlertResearch } from '../research/alert-research';
import { AiResearchStore } from '../research/store';
import type { AiIntegration } from '../research/integration';
import { dailyChartImage } from '../research/chart-image';
import { TradeOpinions } from '../research/opinions';
import { OpinionStore } from '../research/opinion-store';
import { pendingTrades } from '../research/opinion-types';
import { PositionReviews } from '../research/positions';
import { PositionResearchStore } from '../research/position-store';
import { TradeEvaluation } from '../research/evaluation';
import { EvaluationStore } from '../research/evaluation-store';
import { AiActivity } from '../research/activity';
import { AiActivityStore } from '../research/activity-store';
import { savedAiActivity } from '../research/activity-history';

/** Composition and lifetime only. Services own their state, policy and subscriptions. */
export class Session {
  readonly explorer:VolumeExplorer;
  readonly schedule:MarketSchedule;
  readonly orderHistory:OrderHistory;
  readonly workspace: WorkspaceStore;
  readonly alerts: AlertService;
  readonly charts: ChartServices;
  readonly taxReport: TaxReportController;
  readonly aiAlertResearch: AiAlertResearch;
  readonly tradeOpinions: TradeOpinions;
  readonly positionReviews: PositionReviews;
  readonly tradeEvaluation: TradeEvaluation;
  readonly aiActivity: AiActivity;
  get apiActivity() { return this.broker.activity; }
  readonly id = crypto.randomUUID();
  private disposed = false;
  private readonly timer: ReturnType<typeof setInterval>;
  private readonly unwatchPositions: () => void;
  private readonly unwatchWorkspace: () => void;
  private readonly detachAiActivity: () => void;
  private watched: string[] = [];
  private subscriptionKey?: string;
  private readonly scanData: ScanData;
  private constructor(readonly environment: 'paper' | 'live', readonly accountId: string,
    readonly market: Market, readonly portfolio: Portfolio, readonly trading: Trading, readonly taxInstruments: TaxInstruments, readonly taxInterest: TaxInterest, readonly taxCash: TaxCashActivities,
    readonly taxNameChanges: TaxNameChanges, private readonly broker: ReturnType<typeof createBroker>, private readonly db: Database,
    vault: Vault, symbols: string[], readonly ai: AiIntegration) {
    this.charts=chartServices(this.id,market,portfolio);
    this.taxReport=new TaxReportController({portfolio,instruments:taxInstruments,interest:taxInterest,cash:taxCash,nameChanges:taxNameChanges},vault,{broker:'alpaca',id:accountId,environment});
    this.scanData=new ScanData(market.batch!,market.history,market.calendar!,Date.now,
      new VolumeRankingStore(db,{broker:'alpaca',accountId,environment}));
    this.explorer=new VolumeExplorer(this.scanData);
    const account = {broker:'alpaca',accountId,environment}, alertStore = new AiResearchStore(db,account),
      opinionStore = new OpinionStore(db,account), positionStore = new PositionResearchStore(db,account);
    this.aiActivity=new AiActivity(new AiActivityStore(db,account),()=>savedAiActivity(alertStore,opinionStore,positionStore));
    this.detachAiActivity=ai.attachActivity(this.aiActivity);
    this.aiAlertResearch=new AiAlertResearch(this.scanData,ai,alertStore,dailyChartImage);
    this.tradeEvaluation=new TradeEvaluation(this.scanData,new EvaluationStore(db,{broker:'alpaca',accountId,environment}));
    this.tradeOpinions=new TradeOpinions(this.scanData,ai,opinionStore,dailyChartImage,Date.now,this.tradeEvaluation);
    this.positionReviews=new PositionReviews(this.scanData,ai,positionStore,dailyChartImage);
    this.schedule=new MarketSchedule((start,end,signal)=>market.calendar!.get(start,end,signal));
    this.orderHistory=new OrderHistory(broker.orderHistory);
    this.workspace = new WorkspaceStore(vault, symbols);
    this.alerts = new AlertService(market, this.workspace);
    this.unwatchWorkspace = this.workspace.subscribe(() => this.watch(this.watched));
    void this.schedule.refresh();
    this.timer = setInterval(() => { void trading.tick().catch(() => {}); void this.schedule.refresh(); }, 5000);
    this.unwatchPositions = portfolio.subscribe(() => {
      this.watch(this.watched);
      this.tradeOpinions.update(pendingTrades(portfolio.model.orders, portfolio.model.positions));
    });
  }
  static async connect(vault: Vault, credentials: Credentials, symbols: string[], signal: AbortSignal, ai: AiIntegration): Promise<Session> {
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
      const market = new Market(broker.market, broker.stream, broker.routeFeed, Date.now, new CandleStore(db, scope), broker.stockData, new CalendarStore(db,scope));
      const trading = new Trading(owner, broker.account, broker.mutations, market, storage, Date.now, () => vault.assertUnlocked());
      const portfolio = new Portfolio(broker.account, broker.market, trading, new HistoryStore(db, scope));
      const taxInstruments = new TaxInstruments(broker.assets, vault, credentials.environment, account.id);
      const taxInterest = new TaxInterest(broker.interest, vault, credentials.environment, account.id);
      const taxCash = new TaxCashActivities(broker.taxCash, vault, credentials.environment, account.id);
      const taxNameChanges = new TaxNameChanges(broker.nameChanges, vault, credentials.environment, account.id);
      session = new Session(credentials.environment, account.id, market, portfolio, trading, taxInstruments, taxInterest, taxCash, taxNameChanges, broker, db, vault, symbols, ai);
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
    const workspace = this.workspace.model.workspace;
    const tickers = [...new Set([...symbols, ...this.portfolio.model.positions.filter(stockPosition).map(position => position.symbol),
      ...workspace.charts.slice(0, workspace.count).flatMap(chart => [chart.symbol, chart.compare]),
      ...workspace.alerts.filter(alert => !alert.triggeredAt).flatMap(alert => alert.kind === 'trendline' ? [alert.symbol, alert.line.compare] : [alert.symbol]),
    ].filter(Boolean))].sort();
    const key = tickers.join(',');
    if (key !== this.subscriptionKey) { this.subscriptionKey = key; this.market.watch(tickers); }
  }
  async dispose(): Promise<void> {
    if (this.disposed) return; this.disposed = true;
    this.alerts.dispose(); this.unwatchWorkspace();
    const workspaceSaved = this.workspace.dispose();
    const taxReportSaved = this.taxReport.dispose();
    const aiSaved = this.aiAlertResearch.dispose();
    const opinionsSaved = this.tradeOpinions.dispose();
    this.tradeEvaluation.stop();
    const positionsSaved = this.positionReviews.dispose();
    const settled = this.trading.dispose();
    clearInterval(this.timer); this.unwatchPositions(); this.portfolio.dispose(); this.market.dispose(); this.taxInstruments.dispose(); this.taxInterest.dispose(); this.taxCash.dispose();
    this.taxNameChanges.dispose(); this.explorer.dispose(); this.scanData.dispose(); this.schedule.dispose(); this.orderHistory.dispose(); this.broker.stopReads();
    await Promise.all([settled, workspaceSaved, taxReportSaved, aiSaved, opinionsSaved, positionsSaved]);
    await this.tradeEvaluation.dispose(); this.detachAiActivity(); await this.aiActivity.dispose(); this.broker.dispose(); this.db.close();
  }
}
