import { stockPosition } from '../core/stock';
import { automaticLimitPrice } from '../core/auto-order';
import { executionRulesError, limitPriceError, stopDirectionError, stopLossDistanceError } from '../core/orders';
import type { ExecutionQuote } from '../core/quote';
import type { Account, Environment, Order, OrderRequest, Position } from '../core/types';
import { observeOrder } from './facts';

export interface ManualOrder {
  intent?: 'open_long' | 'open_short' | 'close';
  /** Full-close UI intent; the captured quantity remains the maximum authorized holding. */
  closeAll?: boolean;
  symbol: string;
  side: 'buy' | 'sell';
  type: 'market' | 'limit' | 'stop';
  quantity: number;
  limitPrice?: number;
  stopPrice?: number;
  stopLossPrice?: number;
  timeInForce: 'day' | 'gtc';
  extendedHours: boolean;
}

/** Quote-side first, then latest trade. Used only to prefill an editable field. */
export function suggestedManualLimit(side: 'buy' | 'sell', quote: Pick<ExecutionQuote, 'bid' | 'ask' | 'price'> | null | undefined): number | null {
  const positive = (value: number | null | undefined): value is number => value != null && Number.isFinite(value) && value > 0;
  const sidePrice = side === 'buy' ? quote?.ask : quote?.bid;
  const crossed = positive(quote?.bid) && positive(quote?.ask) && quote.bid > quote.ask;
  const price = !crossed && positive(sidePrice) ? sidePrice : quote?.price;
  return positive(price) ? automaticLimitPrice(side, price, price) : null;
}

export interface ManualPreview {
  request: OrderRequest;
  estimatedValue: number;
  positionQty: number;
  positionAfter: number;
  availableCapital: number | null;
  confirmationReasons: string[];
  error: string | null;
}

export function previewManual(draft: ManualOrder, account: Account | null, position: Position | undefined,
  quote: Pick<ExecutionQuote,'price'> | null, availableCapital: number | null, environment: Environment): ManualPreview {
  const price = draft.type === 'limit' ? draft.limitPrice : draft.type === 'stop' ? draft.stopPrice : quote?.price;
  const quantity = draft.quantity;
  const request: OrderRequest = { symbol: draft.symbol, side: draft.side, qty: quantity,
    type: draft.type, timeInForce: draft.timeInForce, extendedHours: draft.extendedHours,
    ...(draft.type === 'limit' ? { limitPrice: draft.limitPrice } : {}),
    ...(draft.type === 'stop' ? { stopPrice: draft.stopPrice } : {}),
    ...(draft.stopLossPrice !== undefined ? { stopLoss: { stopPrice: draft.stopLossPrice } } : {}) };
  const positionQty = position ? Math.abs(position.qty) * (position.side === 'short' ? -1 : 1) : 0;
  const intent = draft.intent ?? (draft.side === 'buy' ? 'open_long' : 'close');
  const closing = intent === 'close';
  const estimatedValue = quantity * (price ?? NaN);
  const confirmationReasons: string[] = [];
  if (draft.side === 'sell' && positionQty > 0 && quantity === positionQty) confirmationReasons.push(draft.type === 'stop'
    ? 'This sells your entire holding if the stop triggers.' : 'This closes your entire holding.');
  if (environment === 'live' && Number.isFinite(estimatedValue)) {
    if (estimatedValue >= 10_000) confirmationReasons.push('This live order is estimated at $10,000 or more.');
    if (account && account.equity > 0 && estimatedValue >= account.equity * .25) confirmationReasons.push('This live order uses at least 25% of account equity.');
  }
  const currentPrice = quote?.price;
  const stopError = draft.type === 'stop' || draft.stopLossPrice !== undefined
    ? currentPrice == null || !Number.isFinite(currentPrice) || currentPrice <= 0 ? 'A current market price is required to validate the stop.'
      : draft.type === 'stop' ? stopDirectionError(draft.side, draft.stopPrice!, currentPrice)
        : stopLossDistanceError(draft.side, draft.stopLossPrice!, currentPrice)
    : null;
  const error = !account || availableCapital === null ? 'Account balances are unavailable.'
    : position && !stockPosition(position) ? 'Only US stock and ETF positions can be traded here.'
    : !['open_long', 'open_short', 'close'].includes(intent) ? 'Choose an opening or closing action.'
    : closing && draft.stopLossPrice !== undefined ? 'Attach a stop loss to an opening order only.'
    : draft.type === 'stop' && !closing ? 'Standalone stops can only protect an existing position.'
    : closing && (!positionQty || draft.side !== (positionQty > 0 ? 'sell' : 'buy') || quantity > Math.abs(positionQty)) ? 'Insufficient confirmed inventory to close; refresh the position.'
    : !closing && (intent === 'open_long' ? draft.side !== 'buy' || positionQty < 0 : draft.side !== 'sell' || positionQty > 0) ? 'Close the opposite position before opening a new direction.'
    : intent === 'open_short' && account.shortingEnabled !== true ? 'Short selling is not enabled for this account.'
    : !['market', 'limit', 'stop'].includes(draft.type) ? 'Choose a market, limit or stop order.'
    : !['day', 'gtc'].includes(draft.timeInForce) || typeof draft.extendedHours !== 'boolean' ? 'Choose an order duration and permitted trading sessions.'
    : executionRulesError(request) ?? stopError
      ?? (!price || !Number.isFinite(price) || price <= 0 ? 'A valid order price is required.'
        : !Number.isFinite(quantity) || quantity <= 0 || quantity > (closing && quantity === Math.abs(positionQty) ? 1e9 : 100_000)
          || !(Number.isInteger(quantity) || closing && quantity === Math.abs(positionQty)) ? 'Use whole shares or close the full fractional remainder.'
          : !closing && estimatedValue > availableCapital ? 'Insufficient available capital after Paca reservations.' : null);
  return { request, estimatedValue, positionQty, positionAfter: positionQty + (draft.side === 'buy' ? quantity : -quantity),
    availableCapital, confirmationReasons, error };
}

/** Reconcile the manual entry and its broker-held stop. */
export function observeManualOrder(request: OrderRequest, previous: Order | null, next: Order): Order {
  // Some Alpaca routes convert buy stops to a capped stop-limit (4% below $50, 2.5% otherwise).
  // Accept only that documented conversion, with rounding to an adjacent permitted tick.
  const cap=request.stopPrice!*(request.stopPrice!<50?1.04:1.025),tick=cap>=1?.01:.0001;
  const converted=request.type==='stop'&&request.side==='buy'&&next.type==='stop_limit'&&next.limitPrice!==undefined
    &&!limitPriceError(next.limitPrice)&&next.limitPrice>=Math.floor(cap/tick+1e-8)*tick-1e-8
    &&next.limitPrice<=Math.ceil(cap/tick-1e-8)*tick+1e-8
    &&(previous?.type!=='stop_limit'||previous.limitPrice===next.limitPrice);
  if (next.type !== request.type && !converted || request.type === 'limit' && next.limitPrice !== request.limitPrice
    || (request.type === 'stop' || request.stopLoss) && next.timeInForce !== request.timeInForce
    || request.type === 'stop' && next.stopPrice !== request.stopPrice) throw new Error('Broker order does not match its recorded execution rules.');
  let observed = observeOrder(previous ? [previous] : [], next)[0];
  if (request.stopLoss) {
    const child = next.legs?.[0], prior = previous?.legs?.[0];
    if (next.orderClass !== 'oto' || next.legs?.length !== 1 || !child || child.id === next.id || child.parentOrderId !== next.id
      || child.symbol !== next.symbol || child.side !== (request.side === 'buy' ? 'sell' : 'buy') || child.type !== 'stop' || child.qty !== request.qty
      || child.timeInForce !== request.timeInForce || child.stopPrice !== request.stopLoss.stopPrice || child.legs?.length
      || next.extendedHours || child.extendedHours
      || prior && prior.id !== child.id) throw new Error('Attached broker stop is unconfirmed or changed. Reconcile the original order; do not resubmit.');
    observed = { ...observed, legs: observeOrder(prior ? [prior] : [], child) };
  }
  return observed;
}

/** Bind a review to the actual order and consequences, never just a generic yes/no. */
export function manualReviewKey(preview: ManualPreview): string {
  // A market order authorizes a variable fill price; a moving estimate alone must
  // not cause another confirmation unless it crosses a consequential threshold.
  return JSON.stringify([preview.request, preview.positionQty, preview.confirmationReasons]);
}
