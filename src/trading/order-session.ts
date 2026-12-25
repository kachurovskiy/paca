import type { ExecutionQuote } from '../core/quote';
import { freshQuote } from '../core/quote';
import { stopDirectionError, stopLossDistanceError } from '../core/orders';
import type { MarketClock, OrderRequest, Position, Quote } from '../core/types';

/** The broker holds regular-hours orders. A clock that has crossed its next open cannot authorize stale prices. */
export function regularOrderQueued(clock: MarketClock | null, now: number): boolean {
  if (!clock || !Number.isFinite(now)) return false;
  const timestamp=Date.parse(clock.timestamp),open=Date.parse(clock.nextOpen),close=Date.parse(clock.nextClose);
  return [timestamp,open,close].every(Number.isFinite) && timestamp<=now+5000 && now<open
    && (!clock.isOpen || now>=close);
}

const positive=(value:number|null|undefined):value is number=>value!=null&&Number.isFinite(value)&&value>0;

/** Closed-market estimates may use the last trade, or the broker's position mark if no trade is available. */
export function manualReferencePrice(quote:ExecutionQuote|null,position:Position|undefined,clock:MarketClock|null,now:number,
  lastTrade?:Pick<Quote,'price'|'timestamp'>|null):number|null {
  const live=quote&&positive(quote.price)&&quote.tradeAt!==null&&Number.isFinite(quote.tradeAt)&&quote.tradeAt<=now+5000?quote:null;
  if(regularOrderQueued(clock,now)) {
    const at=lastTrade?Date.parse(lastTrade.timestamp):NaN;
    if(positive(lastTrade?.price)&&Number.isFinite(at)&&at<=now+5000&&(!live||at>live.tradeAt!))return lastTrade.price;
    return live?.price??(positive(position?.currentPrice)?position.currentPrice:null);
  }
  return live?.price??null;
}

/** Order-entry eligibility is distinct from execution hours. Explicit limits need no live price. */
export function manualMarketError(request:OrderRequest,clock:MarketClock|null,quote:ExecutionQuote|null,
  position:Position|undefined,ready:boolean,now:number,lastTrade?:Pick<Quote,'price'|'timestamp'>|null):string|null {
  if(request.type==='limit'&&!request.stopLoss)return null;
  if(request.extendedHours || !regularOrderQueued(clock,now)) {
    if(!ready)return 'A real-time feed is required during trading hours.';
    if(!freshQuote(quote,now,'market'))return 'A fresh market price is required.';
  }
  const price=manualReferencePrice(quote,position,clock,now,lastTrade);
  if(price===null)return 'A last known market price is required. Enter a limit price or wait for market data.';
  if(request.stopLoss)return stopLossDistanceError(request.side,request.stopLoss.stopPrice,price);
  if(request.type==='stop')return stopDirectionError(request.side,request.stopPrice!,price);
  return null;
}
