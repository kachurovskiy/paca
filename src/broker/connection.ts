import { type StockFeed } from '../core/stream';
import type { Credentials } from '../core/types';
import { AlpacaApi } from './alpaca';
import { type AccountReads, type AssetReads, type BrokerMutations, type InterestReads, type TaxCashReads, type NameChangeReads, type OrderHistoryReads } from './capabilities';
import type { MarketReads, MarketStream } from './reads';
import { AlpacaStream } from './stream';
import { ApiActivity } from '../core/api-activity';
import type { BatchMarketReads } from '../market/contracts';

/** Credentials and concrete clients never leave this adapter. Facades are actual objects. */
export function createBroker(credentials: Credentials, feed: StockFeed = 'sip') {
  const activity = new ApiActivity();
  const api = new AlpacaApi(credentials, activity);
  const stockData:BatchMarketReads=Object.freeze({assets:api.stockData.assets.bind(api.stockData),snapshots:api.stockData.snapshots.bind(api.stockData),
    calendar:api.stockData.calendar.bind(api.stockData),bars:api.stockData.bars.bind(api.stockData)});
  const handlers = { onStatus: () => {}, onTrade: () => {}, onQuote: () => {} };
  const socket = new AlpacaStream(credentials, handlers, feed);
  const crypto = new AlpacaStream(credentials, handlers, 'crypto');
  const account: AccountReads = Object.freeze({ getAccount: api.getAccount.bind(api), getAsset: api.getAsset.bind(api), getPositions: api.getPositions.bind(api),
    getOrders: api.getOrders.bind(api), getOrder: api.getOrder.bind(api), getOrderByClientOrderId: api.getOrderByClientOrderId.bind(api),
    getTradeActivities: api.getTradeActivities.bind(api), getClock: api.getClock.bind(api) });
  const market: MarketReads = Object.freeze({ getSnapshots: api.getSnapshots.bind(api), getCryptoPairs: api.getCryptoPairs.bind(api),
    getOptionSnapshots: api.getOptionSnapshots.bind(api),
    getTradingDates: api.getTradingDates.bind(api), getBars: api.getBars.bind(api), getPortfolioHistory: api.getPortfolioHistory.bind(api) });
  const mutations: BrokerMutations = Object.freeze({ submitOrder: api.submitOrder.bind(api), cancelOrder: api.cancelOrder.bind(api) });
  const assets: AssetReads = Object.freeze({ getAssetCatalog: api.getAssetCatalog.bind(api) });
  const orderHistory: OrderHistoryReads = Object.freeze({ getOrderHistory: api.getOrderHistory.bind(api) });
  const interest: InterestReads = Object.freeze({ getInterestActivities: api.getInterestActivities.bind(api) });
  const taxCash: TaxCashReads = Object.freeze({ getTaxCashActivities: api.getTaxCashActivities.bind(api) });
  const nameChanges: NameChangeReads = Object.freeze({ getNameChangeActivities: api.getNameChangeActivities.bind(api) });
  const stream: MarketStream = Object.freeze<MarketStream>({
    watchCrypto(pairs, listener) {
      const unsubscribe = crypto.addListener(listener);
      const update = (trades: string[]) => {
        crypto.setOwnerSubscriptions('market', {trades});
        // Reuse a healthy socket, or retry after a rejected subscription is edited.
        void crypto.connect().catch(() => {}); // onStatus reports connection failures
      };
      update(pairs);
      return { update, stop() { unsubscribe(); crypto.disconnect(); } };
    },
    addListener: socket.addListener.bind(socket),
    setOwnerSubscriptions: socket.setOwnerSubscriptions.bind(socket), removeOwner: socket.removeOwner.bind(socket) });
  return { activity, account, assets, orderHistory, interest, taxCash, nameChanges, market, stockData, mutations, stream,
    routeFeed: socket.setFeed.bind(socket),
    connect: () => socket.connect(),
    stopReads: () => { api.abortReads(); socket.dispose(); crypto.dispose(); },
    dispose: () => api.dispose() };
}
