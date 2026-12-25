import type { Order, Position, Quote } from '../core/types';
import type { StockFeed } from '../core/stream';
import type { Market } from '../market/service';
import type { Portfolio } from '../portfolio/service';

/** Chart capabilities: display data and cache commands, without account execution or session lifecycle access. */
export function chartServices(id: string, market: Market, portfolio: Portfolio) {
  return Object.freeze({id,
    market:Object.freeze({
      get model(): Readonly<{quotes:Readonly<Record<string,Readonly<Quote>>>;feed:StockFeed;cryptoPairs?:readonly string[]}> { const {quotes,feed,cryptoPairs}=market.model; return {quotes,feed,cryptoPairs}; },
      subscribe:market.subscribe.bind(market),
      candles:Object.freeze({source:market.candles.source,subscribe:market.candles.subscribe.bind(market.candles)}),
      bars:market.bars.bind(market),futureSessions:market.futureSessions.bind(market),
      impliedMoveInputs:market.impliedMoveInputs.bind(market),clearCandleCache:market.clearCandleCache.bind(market),
    }),
    portfolio:Object.freeze({
      get model(): Readonly<{positions:readonly Readonly<Position>[];orders:readonly Readonly<Order>[]}> { const {positions,orders}=portfolio.model; return {positions,orders}; },
      subscribe:portfolio.subscribe.bind(portfolio),
    }),
  });
}
export type ChartServices = ReturnType<typeof chartServices>;
export type ChartMarket = ChartServices['market'];
