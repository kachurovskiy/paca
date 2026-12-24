import type { Account, Asset, AssetReference, MarketClock, Order, OrderRequest, Position, TradeActivitiesPage } from '../core/types';
import type { InterestActivity } from '../core/cash-interest';
import type { CashActivity } from '../core/cash-activity';
import type { NameChangeActivity } from '../core/name-change';

export interface NameChangeReads {
  getNameChangeActivities(options?: { pageToken?: string; signal?: AbortSignal }): Promise<{ activities: NameChangeActivity[]; nextPageToken: string | null }>;
}

export interface TaxCashReads {
  getTaxCashActivities(options?: { pageToken?: string; signal?: AbortSignal }): Promise<{ activities: CashActivity[]; nextPageToken: string | null }>;
}

export interface InterestReads {
  getInterestActivities(options?: { pageToken?: string; signal?: AbortSignal }): Promise<{ activities: InterestActivity[]; nextPageToken: string | null }>;
}

export interface AssetReads { getAssetCatalog(signal?: AbortSignal): Promise<AssetReference[]> }

export interface OrderHistoryQuery { symbol?: string; before?: string; signal?: AbortSignal }
export interface OrderHistoryPage { orders: Order[]; nextPageToken: string | null }
export interface OrderHistoryReads { getOrderHistory(options?: OrderHistoryQuery): Promise<OrderHistoryPage> }

export interface TradeActivityQuery {
  after?: string;
  pageToken?: string;
  direction?: 'asc' | 'desc';
  signal?: AbortSignal;
}

export interface AccountReads {
  getAccount(): Promise<Account>;
  getAsset(symbol: string): Promise<Asset>;
  getPositions(): Promise<Position[]>;
  getOrders(): Promise<Order[]>;
  getOrder(id: string): Promise<Order>;
  getOrderByClientOrderId(id: string): Promise<Order | null>;
  getTradeActivities(options?: TradeActivityQuery): Promise<TradeActivitiesPage>;
  getClock(): Promise<MarketClock>;
}

/** Only the account executor receives an instance of this capability. */
export interface BrokerMutations {
  submitOrder(request: OrderRequest): Promise<Order>;
  cancelOrder(id: string): Promise<void>;
}

export class BrokerWriteError extends Error {
  constructor(message: string, readonly uncertain: boolean) { super(message); }
}
