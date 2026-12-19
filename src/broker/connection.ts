import { type StockFeed } from '../core/stream';
import type { Credentials } from '../core/types';
import { AlpacaApi } from './alpaca';
import { type AccountReads, type BrokerMutations } from './capabilities';
import type { MarketReads, MarketStream } from './reads';
import { AlpacaStream } from './stream';
import { ApiActivity } from '../core/api-activity';

/** Credentials and concrete clients never leave this adapter. Facades are actual objects. */
export function createBroker(credentials: Credentials, feed: StockFeed = 'sip') {
  const activity = new ApiActivity();
  const api = new AlpacaApi(credentials, activity);
  const socket = new AlpacaStream(credentials, { onStatus: () => {}, onTrade: () => {}, onQuote: () => {} }, feed);
  const account: AccountReads = Object.freeze({ getAccount: api.getAccount.bind(api), getAsset: api.getAsset.bind(api), getPositions: api.getPositions.bind(api),
    getOrders: api.getOrders.bind(api), getOrder: api.getOrder.bind(api), getOrderByClientOrderId: api.getOrderByClientOrderId.bind(api),
    getTradeActivities: api.getTradeActivities.bind(api), getClock: api.getClock.bind(api) });
  const market: MarketReads = Object.freeze({ getSnapshots: api.getSnapshots.bind(api),
    getTradingDates: api.getTradingDates.bind(api), getBars: api.getBars.bind(api), getPortfolioHistory: api.getPortfolioHistory.bind(api) });
  const mutations: BrokerMutations = Object.freeze({ submitOrder: api.submitOrder.bind(api), cancelOrder: api.cancelOrder.bind(api) });
  const stream: MarketStream = Object.freeze({ addListener: socket.addListener.bind(socket),
    setOwnerSubscriptions: socket.setOwnerSubscriptions.bind(socket), removeOwner: socket.removeOwner.bind(socket) });
  return { activity, account, market, mutations, stream,
    routeFeed: socket.setFeed.bind(socket),
    connect: (symbols: string[]) => socket.connect(symbols.length ? symbols : ['SPY']),
    stopReads: () => { api.abortReads(); socket.dispose(); },
    dispose: () => api.dispose() };
}
