import { isIndex, isObservation, reference } from '../core/reference';
import { isTimestamp } from '../core/time';
import { INTEREST_TYPES, isInterestActivity, type InterestActivity } from '../core/cash-interest';
import { TAX_CASH_TYPES, isCashActivity, type CashActivity } from '../core/cash-activity';
import { NAME_CHANGE_TYPES, isNameChangeActivity, type NameChangeActivity } from '../core/name-change';
import { optionSnapshot, type OptionSnapshot } from '../core/option-snapshot';
import { nextDate } from '../core/exchange-session';
import { isCryptoPair, chartSymbol, type ChartFeed } from '../core/chart-symbol';
import { dailyChange, validSymbol } from '../core/stock';
import { CHART_LOOKBACK, CHART_PAGE_BARS, orderedBars, validatedBarTime } from '../core/bar-history';
import { isOvernightTime } from '../core/trading-session';
import { executionRulesError } from '../core/orders';
import type { Account, AssetReference, Bar, Credentials, MarketClock, Order, OrderRequest, Period, PortfolioHistory, Position, Quote, Timeframe, TradeActivitiesPage, TradeActivity } from '../core/types';
import { AlpacaRequestError, BrokerTransport } from './http';
import type { OrderHistoryPage, OrderHistoryQuery, TradeActivityQuery } from './capabilities';
import type { ApiActivity } from '../core/api-activity';
import { StockDataApi } from './stock-data';
export { AlpacaRequestError } from './http';

type JsonObject = Record<string, unknown>;
const PAPER_URL = 'https://paper-api.alpaca.markets';
const LIVE_URL = 'https://api.alpaca.markets';
const DATA_URL = 'https://data.alpaca.markets';
const CRYPTO = '/v1beta3/crypto/us';
const MAX_BARS = 400;
const BAR_LOOKBACK: Record<Timeframe, number> = { '1Min': 5, '2Min': 7, '3Min': 7, '10Min': 21, '30Min': 45, '45Min': 60, '2Hour': 90, '4Hour': 180, '6Hour': 180, '1Month': 7300, '5Min': 14, '15Min': 21, '1Hour': 90, '1Day': 600, '1Week': 3000 };
const ACTIVITY_PAGE_SIZE = 100;
const CASH_TRANSFER_TYPES = ['CSD', 'CSW', 'JNLC', 'ACATC'] as const;

const object = (value: unknown): JsonObject => value && typeof value === 'object' && !Array.isArray(value) ? value as JsonObject : {};
const string = (value: unknown): string => typeof value === 'string' ? value : '';
const isNumeric = (value: unknown): boolean => (typeof value === 'number' || (typeof value === 'string' && value.trim() !== '')) && Number.isFinite(Number(value));
const nullableNumeric = (value: unknown): number | null => isNumeric(value) ? Number(value) : null;
const optionalNumeric = (value: unknown): number | undefined => nullableNumeric(value) ?? undefined;
const positiveNumeric = (value: unknown): number | null => isNumeric(value) && Number(value) > 0 ? Number(value) : null;
const nonnegativeNumeric = (value: unknown): number | null => isNumeric(value) && Number(value) >= 0 ? Number(value) : null;
const timestamp = (value: unknown) => isTimestamp(value) ? value : null;
const identifier = (value: unknown): string | null => typeof value === 'string' && value.trim().length > 0 && value.length <= 256 && !/[\u0000-\u001f\u007f]/.test(value) ? value : null;

function symbol(value: string): string {
  const normalized = value.trim().toUpperCase();
  if (!validSymbol(normalized)) throw new Error('Enter a valid US stock or ETF ticker.');
  return normalized;
}

function mapOrder(value: unknown, parentOrderId?: string): Order {
  const data = object(value);
  if (!string(data.id) || !string(data.symbol) || !string(data.status) || (data.side !== 'buy' && data.side !== 'sell')) {
    throw new Error('Alpaca returned an incomplete order. Refresh orders before trying again.');
  }
  if (data.legs != null && (!Array.isArray(data.legs) || data.legs.length > 2 || parentOrderId !== undefined && data.legs.length > 0)) {
    throw new Error('Alpaca returned invalid attached orders. Reconcile before trading.');
  }
  return {
    id: string(data.id), symbol: string(data.symbol), qty: nonnegativeNumeric(data.qty), filledQty: nonnegativeNumeric(data.filled_qty),
    side: data.side === 'sell' ? 'sell' : 'buy', type: string(data.type) as Order['type'], status: string(data.status),
    submittedAt: string(data.submitted_at) || string(data.created_at), filledAvgPrice: optionalNumeric(data.filled_avg_price),
    limitPrice: optionalNumeric(data.limit_price), clientOrderId: identifier(data.client_order_id) ?? undefined, filledAt: timestamp(data.filled_at),
    updatedAt: timestamp(data.updated_at),
    stopPrice: optionalNumeric(data.stop_price), timeInForce: string(data.time_in_force) || undefined,
    orderClass: string(data.order_class) || undefined, extendedHours: data.extended_hours === true, ...(parentOrderId ? { parentOrderId } : {}),
    ...(Array.isArray(data.legs) ? { legs: data.legs.map(leg => mapOrder(leg, string(data.id))) } : {}),
  };
}

function mapTradeActivity(value: unknown, index: number): TradeActivity {
  const data = object(value);
  function invalid(field: string): never {
    // Identify the failing field without echoing account data or broker payloads.
    throw new Error(`Alpaca returned incomplete trade activity data. Row ${index + 1} on this page has a missing or invalid ${field} field.`);
  }
  if (data.activity_type !== 'FILL') invalid('activity_type');
  // Activity sides include short sales. FIFO uses buys and sells to determine
  // which shares open a short and which cover it. Order validation is separate.
  const side = data.side === 'sell_short' || data.side === 'sell_short_exempt' ? 'sell' : data.side;
  if (side !== 'buy' && side !== 'sell') invalid('side');
  if (data.type !== 'fill' && data.type !== 'partial_fill') invalid('type');
  return {
    id: identifier(data.id) ?? invalid('id'),
    orderId: identifier(data.order_id) ?? invalid('order_id'),
    symbol: identifier(data.symbol) ?? invalid('symbol'),
    transactionTime: timestamp(data.transaction_time) ?? invalid('transaction_time'),
    qty: positiveNumeric(data.qty) ?? invalid('qty'),
    price: positiveNumeric(data.price) ?? invalid('price'),
    side, type: data.type,
  };
}

function mapBar(value: unknown): Bar {
  const {t, o, h, l, c, v} = object(value);
  return {t: string(t), o: nullableNumeric(o) ?? NaN, h: nullableNumeric(h) ?? NaN,
    l: nullableNumeric(l) ?? NaN, c: nullableNumeric(c) ?? NaN, v: nullableNumeric(v) ?? NaN};
}

/** Direct browser REST adapter. Credentials live only in this instance and are cleared on dispose. */
export class AlpacaApi {
  readonly stockData = new StockDataApi((path,options)=>this.request(path,options));
  readonly environment: 'paper' | 'live';
  private readonly baseUrl: string;
  private readonly transport: BrokerTransport;
  private disposed = false;
  private accountCreatedAt: string | null | undefined;

  constructor(credentials: Credentials, activity?: ApiActivity) {
    if (credentials.environment !== 'paper' && credentials.environment !== 'live') throw new Error('Choose a paper or live account.');
    if (!credentials.keyId.trim() || !credentials.secretKey.trim()) throw new Error('Both the API key and secret are required.');
    if (/[\r\n]/.test(credentials.keyId + credentials.secretKey)) throw new Error('API credentials must not contain line breaks.');
    this.environment = credentials.environment;
    this.baseUrl = credentials.environment === 'live' ? LIVE_URL : PAPER_URL;
    this.transport = new BrokerTransport(credentials, undefined, activity);
  }

  dispose(): void {
    this.disposed = true;
    this.transport.dispose();
    this.accountCreatedAt = undefined;
  }

  abortReads(): void { this.transport.abortReads(); }
  private cleanMessage(message: string): string { return this.transport.clean(message); }
  private request(path: string, options: { method?: 'GET' | 'POST' | 'DELETE'; body?: unknown; data?: boolean; signal?: AbortSignal } = {}): Promise<unknown> {
    if (this.disposed) return Promise.reject(new Error('This connection is closed.'));
    return this.transport.request((options.data ? DATA_URL : this.baseUrl) + path, options);
  }

  private mapSubmittedOrder(value: unknown): Order {
    try { return mapOrder(value); }
    catch (error) {
      // A successful write with an invalid body may already have executed.
      throw new AlpacaRequestError(this.cleanMessage(error instanceof Error ? error.message : 'Alpaca returned an incomplete order.'), true);
    }
  }

  async getAccount(): Promise<Account> {
    const data = object(await this.request('/v2/account'));
    if (['equity', 'last_equity', 'buying_power', 'cash'].some(key => !isNumeric(data[key])) || typeof data.trading_blocked !== 'boolean' || !string(data.status)) {
      throw new Error('Alpaca returned incomplete account data. Trading is paused until balances are available.');
    }
    this.accountCreatedAt = timestamp(data.created_at);
    return {
      id: typeof data.id === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$/.test(data.id) ? data.id : null,
      equity: Number(data.equity), lastEquity: Number(data.last_equity), buyingPower: Number(data.buying_power), regtBuyingPower: nonnegativeNumeric(data.regt_buying_power),
      cash: Number(data.cash), portfolioValue: nullableNumeric(data.portfolio_value), daytradeCount: nonnegativeNumeric(data.daytrade_count),
      tradingBlocked: data.trading_blocked === true || data.account_blocked === true || data.trade_suspended_by_user === true || (typeof data.status === 'string' && data.status !== 'ACTIVE'),
      createdAt: this.accountCreatedAt,
      shortingEnabled: data.shorting_enabled === true,
    };
  }

  async getCryptoPairs(): Promise<string[]> {
    const data = await this.request('/v2/assets?asset_class=crypto&status=active');
    if (!Array.isArray(data)) throw new Error('Crypto symbol list unavailable.');
    const pairs = data.map(object).filter(asset => asset.class === 'crypto' && asset.status === 'active')
      .map(asset => chartSymbol(string(asset.symbol))).filter(isCryptoPair);
    return [...new Set(pairs)].sort();
  }

  async getOptionSnapshots(ticker: string, price: number, signal?: AbortSignal): Promise<OptionSnapshot[]> {
    const underlying = symbol(ticker);
    if (reference(underlying) || !Number.isFinite(price) || price <= 0) throw new Error('Options data requires a stock or ETF price.');
    const today = new Intl.DateTimeFormat('en-CA', {timeZone:'America/New_York', year:'numeric', month:'2-digit', day:'2-digit'}).format(Date.now());
    const query = new URLSearchParams({feed:'opra', limit:'1000', root_symbol:underlying,
      strike_price_gte:(price * .9).toFixed(3), strike_price_lte:(price * 1.1).toFixed(3),
      expiration_date_gte:nextDate(today, 1), expiration_date_lte:nextDate(today, 125)});
    const snapshots = new Map<string, OptionSnapshot>(), tokens = new Set<string>();
    for (;;) {
      const data = object(await this.request(`/v1beta1/options/snapshots/${encodeURIComponent(underlying)}?${query}`, {data:true, signal})
        .catch(error => {
          if (error instanceof AlpacaRequestError && error.status === 403)
            throw new Error('Implied moves require Alpaca OPRA options data access.');
          throw error;
        }));
      if (!data.snapshots || typeof data.snapshots !== 'object' || Array.isArray(data.snapshots)) throw new Error('Options snapshots unavailable.');
      for (const [contract, raw] of Object.entries(data.snapshots)) {
        const snapshot = optionSnapshot(underlying, contract, raw);
        if (snapshot) snapshots.set(contract, snapshot);
      }
      if (data.next_page_token == null || data.next_page_token === '') break;
      if (typeof data.next_page_token !== 'string' || tokens.has(data.next_page_token)) throw new Error('Options pagination did not advance.');
      tokens.add(data.next_page_token); query.set('page_token', data.next_page_token);
    }
    return [...snapshots.values()];
  }

  async getAssetCatalog(signal?: AbortSignal): Promise<AssetReference[]> {
    // Omit status: historical trades also need inactive/delisted securities.
    const data = await this.request('/v2/assets?asset_class=us_equity', { signal });
    if (!Array.isArray(data)) throw new Error('Alpaca returned an invalid instrument catalog.');
    return data.flatMap(value => {
      const item = object(value), ticker = string(item.symbol);
      if (!/^[A-Z][A-Z0-9.-]*$/.test(ticker)) return [];
      return [{ symbol: ticker, name: string(item.name).slice(0, 1000), assetClass: string(item.class), status: string(item.status),
        attributes: Array.isArray(item.attributes) ? item.attributes.filter((value): value is string => typeof value === 'string') : [] }];
    });
  }

  async getAsset(ticker: string) {
    const data = object(await this.request(`/v2/assets/${encodeURIComponent(symbol(ticker))}`));
    if (data.symbol !== symbol(ticker) || typeof data.tradable !== 'boolean') throw new Error('Asset eligibility is unavailable.');
    return { symbol: string(data.symbol), tradable: data.tradable === true && data.status === 'active',
      shortable: data.shortable === true, easyToBorrow: data.easy_to_borrow === true,
      overnightTradable: Array.isArray(data.attributes) && data.attributes.includes('overnight_tradable') && !data.attributes.includes('overnight_halted') };
  }

  async getPositions(): Promise<Position[]> {
    const data = await this.request('/v2/positions');
    if (!Array.isArray(data)) throw new Error('Alpaca returned incomplete position data.');
    return data.map(value => {
      const item = object(value);
      if (!string(item.symbol) || !isNumeric(item.qty) || !isNumeric(item.avg_entry_price) || (item.side !== 'long' && item.side !== 'short')) {
        throw new Error('Alpaca returned incomplete position data. Trading is paused until holdings are available.');
      }
      return {
        ...(item.asset_class != null ? {assetClass: string(item.asset_class)} : {}),
        symbol: string(item.symbol), qty: Number(item.qty), avgEntryPrice: Number(item.avg_entry_price), currentPrice: nullableNumeric(item.current_price),
        marketValue: nullableNumeric(item.market_value), unrealizedPl: nullableNumeric(item.unrealized_pl), unrealizedPlpc: nullableNumeric(item.unrealized_plpc),
        side: item.side === 'short' ? 'short' : 'long',
      };
    });
  }

  async getOrders(): Promise<Order[]> {
    // Open orders need a separate query: an old GTC order can be older than hundreds of filled orders.
    const [open, closed] = await Promise.all([
      this.request('/v2/orders?status=open&limit=500&direction=desc&nested=true'),
      this.request('/v2/orders?status=closed&limit=100&direction=desc&nested=true'),
    ]);
    if (!Array.isArray(open) || !Array.isArray(closed)) throw new Error('Alpaca returned incomplete order data.');
    // Trading needs the entire working set in one snapshot. Paginated browsing is separate.
    if (open.length >= 500) throw new Error('500 or more open orders prevent a complete safety check. Reduce open orders in Alpaca before trading here.');
    // Keep the public list flat for account conflict checks, while retaining legs
    // on each parent for manual reconciliation from the same broker batch.
    const flatten = (values: unknown[]): Order[] => values.flatMap(value => { const order = mapOrder(value); return [order, ...(order.legs ?? [])]; });
    const pending = [...new Map(flatten(open).map(order => [order.id, order])).values()];
    const pendingIds = new Set(pending.map(order => order.id));
    // Pending orders first also keeps old orders accessible in the terminal's compact table.
    return [...pending, ...[...new Map(flatten(closed).map(order => [order.id, order])).values()].filter(order => !pendingIds.has(order.id))];
  }

  /** Read-only history, paginated by order ID so equal submission times cannot skip orders. */
  async getOrderHistory(options: OrderHistoryQuery = {}): Promise<OrderHistoryPage> {
    const limit = 100;
    const ticker = options.symbol === undefined ? undefined : symbol(options.symbol);
    const query = new URLSearchParams({status:'all', limit:String(limit), direction:'desc', nested:'true'});
    if (ticker !== undefined) query.set('symbols', ticker);
    if (options.before !== undefined) {
      if (!identifier(options.before)) throw new Error('The order history cursor is invalid.');
      query.set('before_order_id', options.before);
    }
    const data = await this.request(`/v2/orders?${query}`, {signal:options.signal});
    if (!Array.isArray(data) || data.length > limit) throw new Error('Alpaca returned an invalid order history page.');
    const parents = data.map(value => mapOrder(value));
    if (new Set(parents.map(order => order.id)).size !== parents.length || parents.some(order => order.id === options.before))
      throw new Error('Alpaca repeated an order history page. Retry to load older orders.');
    const orders = [...new Map(parents.flatMap(order => [order, ...(order.legs ?? [])]).map(order => [order.id, order])).values()];
    if (ticker !== undefined && orders.some(order => order.symbol !== ticker))
      throw new Error('Alpaca returned orders for a different symbol.');
    return {orders, nextPageToken:parents.length === limit ? parents.at(-1)!.id : null};
  }

  async getOrder(id: string): Promise<Order> {
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(id)) throw new Error('The order ID is invalid.');
    const order = mapOrder(await this.request(`/v2/orders/${encodeURIComponent(id)}?nested=true`));
    if (order.id !== id) throw new Error('Alpaca returned a different order. Refresh orders before trying again.');
    return order;
  }

  /** One broker page of executions, including separate partial fills per order. */
  async getTradeActivities(options: TradeActivityQuery = {}): Promise<TradeActivitiesPage> {
    const query = new URLSearchParams({ page_size: String(ACTIVITY_PAGE_SIZE), direction: options.direction ?? 'desc' });
    if (options.after !== undefined) {
      if (!timestamp(options.after) && !(/^\d{4}-\d{2}-\d{2}$/.test(options.after) && Number.isFinite(Date.parse(options.after)))) {
        throw new Error('Choose a valid trade history start date.');
      }
      query.set('after', options.after);
    }
    if (options.pageToken !== undefined) {
      if (!identifier(options.pageToken)) throw new Error('The trade history page token is invalid.');
      query.set('page_token', options.pageToken);
    }
    const data = await this.request(`/v2/account/activities/FILL?${query}`, { signal: options.signal });
    if (!Array.isArray(data) || data.length > ACTIVITY_PAGE_SIZE) throw new Error('Alpaca returned an invalid trade history page. Import is incomplete.');
    const activities = data.map(mapTradeActivity);
    const ids = new Set(activities.map(activity => activity.id));
    if (ids.size !== activities.length || (options.pageToken && ids.has(options.pageToken))) {
      throw new Error('Alpaca returned a repeated trade history cursor. Import is incomplete.');
    }
    return { activities, nextPageToken: activities.length === ACTIVITY_PAGE_SIZE ? activities.at(-1)!.id : null };
  }

  /** Paid interest and related withholding; transfers and dividends are separate activities. */
  async getInterestActivities(options: { pageToken?: string; signal?: AbortSignal } = {}) {
    const query = new URLSearchParams({ activity_types: INTEREST_TYPES.join(','), page_size: String(ACTIVITY_PAGE_SIZE), direction: 'asc' });
    if (options.pageToken !== undefined) {
      if (!identifier(options.pageToken)) throw new Error('The interest history page token is invalid.');
      query.set('page_token', options.pageToken);
    }
    // Do not filter by created_at: a December payment can be posted in January.
    const data = await this.request(`/v2/account/activities?${query}`, { signal: options.signal });
    if (!Array.isArray(data) || data.length > ACTIVITY_PAGE_SIZE) throw new Error('Alpaca returned an invalid interest history page. Import is incomplete.');
    const activities = data.map((value): InterestActivity => {
      const item = object(value), netAmountUsd = nullableNumeric(item.net_amount), quantity = nullableNumeric(item.qty);
      const type = item.activity_type ?? item.entry_type;
      // Alpaca's sweep example books interest as SWEEPFDIC quantity with zero
      // net cash movement because the credited money remains in the sweep.
      const sweep = type === 'INT' && item.symbol === 'SWEEPFDIC' && netAmountUsd === 0;
      const activity = { id: item.id, type, date: item.date ?? item.settle_date, netAmountUsd, quantity,
        symbol: string(item.symbol), status: item.status == null ? 'executed' : string(item.status),
        amountUsd: sweep ? quantity : netAmountUsd, amountSource: sweep ? 'sweep_qty' : 'net_amount', description: string(item.description) };
      if (!isInterestActivity(activity) || (item.currency != null && item.currency !== 'USD')) {
        throw new Error('Alpaca returned an invalid interest activity. Import is incomplete.');
      }
      return activity;
    });
    const ids = new Set(activities.map(activity => activity.id));
    if (ids.size !== activities.length || (options.pageToken && ids.has(options.pageToken))) throw new Error('Alpaca returned a repeated interest cursor. Import is incomplete.');
    return { activities, nextPageToken: activities.length === ACTIVITY_PAGE_SIZE ? activities.at(-1)!.id : null };
  }

  async getTaxCashActivities(options: { pageToken?: string; signal?: AbortSignal } = {}) {
    const query = new URLSearchParams({ activity_types: TAX_CASH_TYPES.join(','), page_size: String(ACTIVITY_PAGE_SIZE), direction: 'asc' });
    if (options.pageToken !== undefined) {
      if (!identifier(options.pageToken)) throw new Error('The cash activity page token is invalid.');
      query.set('page_token', options.pageToken);
    }
    const data = await this.request(`/v2/account/activities?${query}`, { signal: options.signal });
    if (!Array.isArray(data) || data.length > ACTIVITY_PAGE_SIZE) throw new Error('Alpaca returned an invalid cash activity page. Import is incomplete.');
    const activities = data.map((value): CashActivity => {
      const item = object(value), activity = { id: item.id, type: item.activity_type ?? item.entry_type,
        date: item.date ?? item.settle_date, amountUsd: nullableNumeric(item.net_amount), symbol: string(item.symbol),
        description: string(item.description), subtype: string(item.activity_sub_type ?? item.activity_subtype ?? item.entry_sub_type),
        orderId: string(item.order_id), status: item.status == null ? 'executed' : string(item.status) };
      if (!isCashActivity(activity) || item.currency != null && item.currency !== 'USD') throw new Error('Alpaca returned an invalid cash activity. Import is incomplete.');
      return activity;
    });
    const ids = new Set(activities.map(item => item.id));
    if (ids.size !== activities.length || options.pageToken && ids.has(options.pageToken)) throw new Error('Alpaca returned a repeated cash activity cursor. Import is incomplete.');
    return { activities, nextPageToken: activities.length === ACTIVITY_PAGE_SIZE ? activities.at(-1)!.id : null };
  }

  async getNameChangeActivities(options: { pageToken?: string; signal?: AbortSignal } = {}) {
    const query = new URLSearchParams({ activity_types: NAME_CHANGE_TYPES.join(','), page_size: String(ACTIVITY_PAGE_SIZE), direction: 'asc' });
    if (options.pageToken !== undefined) {
      if (!identifier(options.pageToken)) throw new Error('The name change page token is invalid.');
      query.set('page_token', options.pageToken);
    }
    const data = await this.request(`/v2/account/activities?${query}`, { signal: options.signal });
    if (!Array.isArray(data) || data.length > ACTIVITY_PAGE_SIZE) throw new Error('Alpaca returned an invalid name change page. Import is incomplete.');
    const activities = data.map((value): NameChangeActivity => {
      const item = object(value), activity = { id: item.id, type: item.activity_type ?? item.entry_type,
        date: item.date ?? item.settle_date, qty: nullableNumeric(item.qty), amountUsd: nullableNumeric(item.net_amount),
        symbol: string(item.symbol), description: string(item.description), status: item.status == null ? 'executed' : string(item.status) };
      if (!isNameChangeActivity(activity) || item.currency != null && item.currency !== 'USD') throw new Error('Alpaca returned an invalid name change activity. Import is incomplete.');
      return activity;
    });
    const ids = new Set(activities.map(item => item.id));
    if (ids.size !== activities.length || options.pageToken && ids.has(options.pageToken)) throw new Error('Alpaca returned a repeated name change cursor. Import is incomplete.');
    return { activities, nextPageToken: activities.length === ACTIVITY_PAGE_SIZE ? activities.at(-1)!.id : null };
  }

  async getClock(): Promise<MarketClock> {
    const data = object(await this.request('/v2/clock'));
    if (typeof data.is_open !== 'boolean' || ![data.timestamp, data.next_open, data.next_close].every(value => timestamp(value))) throw new Error('Alpaca returned incomplete market-clock data.');
    return { isOpen: data.is_open, timestamp: new Date(string(data.timestamp)).toISOString(),
      nextOpen: new Date(string(data.next_open)).toISOString(), nextClose: new Date(string(data.next_close)).toISOString() };
  }

  async getTradingDates(start: string, end: string, signal?: AbortSignal): Promise<string[]> {
    const query = new URLSearchParams({start, end});
    const rows = await this.request(`/v2/calendar?${query}`, {signal});
    if (!Array.isArray(rows)) throw new Error('Market calendar unavailable.');
    const dates = rows.map(row => string(object(row).date));
    if (dates.some(date => !/^\d{4}-\d{2}-\d{2}$/.test(date) || date < start || date > end ||
        !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date))
      throw new Error('Invalid market calendar date.');
    return [...new Set(dates)].sort();
  }

  async getSnapshots(symbols: string[]): Promise<Record<string, Quote>> {
    const tickers = [...new Set(symbols.map(chartSymbol))];
    if (!tickers.length) return {};
    const stocks = tickers.filter(s => !isCryptoPair(s) && !reference(s)).map(symbol);
    let snapshots: JsonObject = {};
    if (stocks.length) {
      const feed = isOvernightTime() ? 'boats' : 'sip';
      const query = new URLSearchParams({symbols:stocks.join(','), feed});
      snapshots = object(await this.request(`/v2/stocks/snapshots?${query}`, {data:true}));
    }
    const pairs = tickers.filter(isCryptoPair);
    if (pairs.length) {
      const data = object(await this.request(`${CRYPTO}/snapshots?${new URLSearchParams({symbols:pairs.join(',')})}`, {data:true}));
      const crypto = object(data.snapshots);
      for (const pair of pairs) snapshots[pair] = crypto[pair];
    }
    const result: Record<string, Quote> = {};
    for (const ticker of tickers) {
      const snapshot = object(snapshots[ticker]);
      const trade = object(snapshot.latestTrade);
      const quote = object(snapshot.latestQuote);
      const minute = object(snapshot.minuteBar);
      const daily = object(snapshot.dailyBar);
      const previous = object(snapshot.prevDailyBar);
      const candidates = [
        { price: positiveNumeric(trade.p), timestamp: string(trade.t) },
        { price: positiveNumeric(minute.c), timestamp: string(minute.t) },
        { price: positiveNumeric(daily.c), timestamp: string(daily.t) },
      ].filter((candidate): candidate is { price: number; timestamp: string } => candidate.price !== null && Number.isFinite(Date.parse(candidate.timestamp)));
      candidates.sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp));
      const latest = candidates[0];
      if (!latest) continue;
      const previousClose = positiveNumeric(previous.c);
      result[ticker] = {
        symbol: ticker, price: latest.price, previousClose, ...dailyChange(latest.price, previousClose),
        bid: positiveNumeric(quote.bp), ask: positiveNumeric(quote.ap), volume: nonnegativeNumeric(daily.v),
        high: positiveNumeric(daily.h), low: positiveNumeric(daily.l), timestamp: latest.timestamp,
      };
    }
    return result;
  }

  async getBars(ticker: string, timeframe: Timeframe, options: { extendedHistory?: boolean; includeOvernight?: boolean; feed?: 'sip' | 'boats'; signal?: AbortSignal; start?: string; end?: string; limit?: number } = {}): Promise<Bar[]> {
    const lookback = options.extendedHistory ? CHART_LOOKBACK : BAR_LOOKBACK;
    if (!(timeframe in lookback)) throw new Error('Choose a supported chart interval.');
    const value = chartSymbol(ticker);
    if (isObservation(value)) throw new Error('Public series use the reference data feed.');
    const normalized = isCryptoPair(value) ? value : symbol(ticker), now = Date.now();
    if (options.start !== undefined && !Number.isFinite(Date.parse(options.start))) throw new Error('Choose a valid chart history start.');
    if (options.end !== undefined && !Number.isFinite(Date.parse(options.end))) throw new Error('Choose a valid chart history end.');
    if (options.limit !== undefined && (!Number.isSafeInteger(options.limit) || options.limit < 1)) throw new Error('Choose a valid chart history limit.');
    const floor = now - lookback[timeframe] * 86_400_000;
    const start = new Date(options.extendedHistory && options.start ? Date.parse(options.start) : Math.max(floor, options.start ? Date.parse(options.start) : 0)).toISOString();
    const maxBars = options.limit ?? (options.extendedHistory ? CHART_PAGE_BARS : MAX_BARS);
    const history = (feed: ChartFeed, end = options.end) => this.getBarsForFeed(normalized, timeframe, start, feed, maxBars, end, options.signal);
    if (isIndex(normalized)) {
      try { return orderedBars(await history('index'), maxBars); }
      catch (error) {
        if (error instanceof AlpacaRequestError && error.status === 403)
          throw new Error(`Alpaca requires a separate index data subscription for ${normalized}.`);
        throw error;
      }
    }
    if (isCryptoPair(normalized)) return orderedBars(await history('crypto'), maxBars);
    const histories = [history('sip')];
    if ((options.feed === 'boats' || (options.feed === undefined && (isOvernightTime(now) || options.includeOvernight))) && (timeframe.endsWith('Min') || timeframe.endsWith('Hour'))) {
      histories.push(history('boats', new Date(Math.min(now, options.end ? Date.parse(options.end) : now)).toISOString()));
    }
    const [bars, overnight] = await Promise.all(histories);
    if (overnight) for (const [time, bar] of overnight) bars.set(time, bar);
    return orderedBars(bars, maxBars);
  }

  private async getBarsForFeed(ticker: string, timeframe: Timeframe, start: string, feed: ChartFeed, maxBars: number, end?: string, signal?: AbortSignal): Promise<Map<number, Bar>> {
    const grouped = feed === 'crypto' || feed === 'index';
    const path = feed === 'index' ? '/v1beta1/indices/bars' : feed === 'crypto' ? `${CRYPTO}/bars` : `/v2/stocks/${encodeURIComponent(ticker)}/bars`;
    const query = new URLSearchParams({timeframe, start, limit:String(Math.min(CHART_PAGE_BARS, maxBars)), sort:'desc'});
    if (grouped) query.set('symbols', ticker);
    else { query.set('adjustment','split'); query.set('feed',feed); }
    if (end) query.set('end', end);
    const bars = new Map<number, Bar>();
    const seenTokens = new Set<string>();
    let emptyPages = 0;
    while (bars.size < maxBars) {
      const before = bars.size;
      const data = object(await this.request(`${path}?${query}`, { data: true, signal }));
      const page = grouped ? object(data.bars)[ticker] : data.bars;
      for (const value of Array.isArray(page) ? page : []) {
        const bar = mapBar(value);
        if (feed === 'index') bar.v = 0;
        const time = validatedBarTime(bar);
        if (time !== null) bars.set(time, bar);
      }
      const token = string(data.next_page_token);
      if (!token || bars.size >= maxBars) break;
      if (seenTokens.has(token)) throw new Error('Alpaca returned a repeated chart history cursor. Try refreshing.');
      emptyPages = bars.size === before ? emptyPages + 1 : 0;
      if (emptyPages >= 100) throw new Error('Chart history exceeded the paging limit without new bars. Try refreshing.');
      seenTokens.add(token);
      query.set('page_token', token);
      query.set('limit', String(Math.min(CHART_PAGE_BARS, maxBars - bars.size)));
    }
    return bars;
  }

  async getPortfolioHistory(period: Period): Promise<PortfolioHistory> {
    const resolutions: Record<Period, string> = { '1D': '1Min', '1W': '5Min', '1M': '15Min', ALL: '1D' };
    if (!(period in resolutions)) throw new Error('Choose a supported portfolio period.');
    const query = new URLSearchParams({
      timeframe: resolutions[period], pnl_reset: 'no_reset', intraday_reporting: 'extended_hours',
      cashflow_types: CASH_TRANSFER_TYPES.join(','),
    });
    if (period === 'ALL') {
      if (this.accountCreatedAt === undefined) await this.getAccount();
      const now = Date.now(), age = this.accountCreatedAt ? now - Date.parse(this.accountCreatedAt) : NaN;
      if (!Number.isFinite(age) || age < 0) {
        throw new Error('Alpaca account creation date is unavailable. All-time portfolio history cannot be requested.');
      }
      // Preserve the complete lifetime. Recent accounts can use intraday data;
      // Alpaca only supports daily history for windows longer than 30 days.
      query.set('timeframe', age <= 86_400_000 ? '1Min' : age <= 7 * 86_400_000 ? '5Min' : age <= 30 * 86_400_000 ? '15Min' : '1D');
      query.set('start', this.accountCreatedAt!);
      query.set('end', new Date(now).toISOString());
    } else {
      // A calendar month may span 31 days, beyond Alpaca's intraday limit.
      query.set('period', period === '1M' ? '30D' : period);
    }
    const data = object(await this.request(`/v2/account/portfolio/history?${query}`));
    if (![data.timestamp, data.equity, data.profit_loss].every(Array.isArray)) {
      throw new Error('Alpaca returned incomplete portfolio history. History import is incomplete.');
    }
    const timestamps = Array.isArray(data.timestamp) ? data.timestamp : [];
    const equity = Array.isArray(data.equity) ? data.equity : [];
    const profitLoss = Array.isArray(data.profit_loss) ? data.profit_loss : [];
    const profitLossPct = Array.isArray(data.profit_loss_pct) ? data.profit_loss_pct : [];
    const result: PortfolioHistory = { timestamp: [], equity: [], profitLoss: [], profitLossPct: [], baseValue: nullableNumeric(data.base_value) };
    if (data.cashflow != null && (typeof data.cashflow !== 'object' || Array.isArray(data.cashflow))) {
      throw new Error('Alpaca returned incomplete cash transfer history. Portfolio P/L is unavailable.');
    }
    const cashflow = object(data.cashflow);
    const transfers = timestamps.map(() => 0);
    for (const type of CASH_TRANSFER_TYPES) {
      const amounts = cashflow[type];
      if (amounts === undefined) continue;
      if (!Array.isArray(amounts) || amounts.length !== timestamps.length || amounts.some(amount => !isNumeric(amount))) {
        throw new Error('Alpaca returned incomplete cash transfer history. Portfolio P/L is unavailable.');
      }
      amounts.forEach((amount, index) => { transfers[index] += Number(amount); });
    }
    if (transfers.some(amount => amount !== 0) && result.baseValue === null) {
      throw new Error('Alpaca portfolio baseline is unavailable. P/L excluding cash transfers cannot be calculated.');
    }
    // cashflow contains amounts for each window, not a cumulative balance. The
    // query requests transfers only: dividends, interest, and fees remain in P/L.
    // Without a prior closing baseline, initial funding is already in base_value.
    const baselineIndex = data.base_value_asof ? -1 : equity.findIndex(value => isNumeric(value) && Number(value) !== 0);
    let netTransfers = 0;
    for (let index = 0; index < timestamps.length; index++) {
      // Count transfers even when an equity observation in that window is missing.
      if (index > baselineIndex) netTransfers += transfers[index];
      // New accounts and future slots may be null. Never turn these gaps into a fictitious total loss.
      if (![timestamps[index], equity[index], profitLoss[index]].every(isNumeric)) continue;
      const adjusted = result.baseValue === null ? Number(profitLoss[index])
        : index < baselineIndex ? 0 : Math.round((Number(equity[index]) - result.baseValue - netTransfers) * 100) / 100;
      result.timestamp.push(Number(timestamps[index]));
      result.equity.push(Number(equity[index]));
      result.profitLoss.push(adjusted);
      result.profitLossPct.push(result.baseValue !== null && result.baseValue > 0 ? adjusted / result.baseValue
        : result.baseValue === null ? nullableNumeric(profitLossPct[index]) : null);
    }
    return result;
  }

  async submitOrder(order: OrderRequest): Promise<Order> {
    const ticker = symbol(order.symbol);
    if (!Number.isFinite(order.qty) || order.qty <= 0 || order.qty > 1_000_000_000) throw new Error('Quantity must be a positive number.');
    if (order.side !== 'buy' && order.side !== 'sell') throw new Error('Choose buy or sell.');
    if (!['market', 'limit', 'stop'].includes(order.type)) throw new Error('Choose a market, limit or stop order.');
    const executionError = executionRulesError(order);
    if (executionError) throw new Error(executionError);
    if (order.clientOrderId && !/^[A-Za-z0-9_-]{1,128}$/.test(order.clientOrderId)) throw new Error('The order reference is invalid.');
    const body = {
      symbol: ticker, qty: String(order.qty), side: order.side, type: order.type, time_in_force: order.timeInForce ?? 'day', extended_hours: order.extendedHours === true,
      ...(order.type === 'limit' ? { limit_price: String(order.limitPrice) } : {}),
      ...(order.type === 'stop' ? { stop_price: String(order.stopPrice) } : {}),
      ...(order.stopLoss ? { order_class: 'oto', stop_loss: { stop_price: String(order.stopLoss.stopPrice) } } : {}),
      client_order_id: order.clientOrderId ?? `paca-${crypto.randomUUID()}`,
    };
    return this.mapSubmittedOrder(await this.request('/v2/orders', { method: 'POST', body }));
  }

  async getOrderByClientOrderId(clientOrderId: string): Promise<Order | null> {
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(clientOrderId)) throw new Error('The order reference is invalid.');
    try {
      const order = mapOrder(await this.request(`/v2/orders:by_client_order_id?client_order_id=${encodeURIComponent(clientOrderId)}`));
      return order.orderClass === 'oto' ? this.getOrder(order.id) : order;
    } catch (error) {
      if (error instanceof AlpacaRequestError && error.status === 404) return null;
      throw error;
    }
  }

  async cancelOrder(id: string): Promise<void> {
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(id)) throw new Error('The order ID is invalid.');
    await this.request(`/v2/orders/${encodeURIComponent(id)}`, { method: 'DELETE' });
  }
}
