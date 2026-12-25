import type { Order, OrderRequest, Position } from './types';

/** Unknown broker states are working, never evidence of completion. */
export const isWorkingOrder = (status: string): boolean =>
  !['filled', 'canceled', 'expired', 'rejected', 'replaced'].includes(status);

/** Include nested and flat broker stops once; pending stops still block duplicates. */
export function positionStops(position: Position, orders: readonly Order[]): Order[] {
  const side = position.side === 'long' ? 'sell' : 'buy';
  return [...new Map(orders.flatMap(order => [order, ...(order.legs ?? [])])
    .filter(order => order.symbol === position.symbol && order.side === side && isWorkingOrder(order.status)
      && ['stop', 'stop_limit', 'trailing_stop'].includes(order.type)).map(order => [order.id, order])).values()];
}

/** Alpaca US equity ticks: cents at $1 and above, ten-thousandths below $1. */
export function limitPriceError(price: number | undefined): string | null {
  if (price === undefined || !Number.isFinite(price) || price <= 0) return 'Enter a positive limit price.';
  return Number(price.toFixed(price >= 1 ? 2 : 4)) === price ? null
    : price >= 1 ? 'Limit prices at $1 or above must use $0.01 increments.' : 'Limit prices below $1 must use $0.0001 increments.';
}

export function stopPriceError(price: number | undefined): string | null {
  return limitPriceError(price)?.replaceAll('limit', 'stop').replaceAll('Limit', 'Stop') ?? null;
}

export function stopDirectionError(side: 'buy' | 'sell', stop: number, price: number | null | undefined): string | null {
  if (price == null || !Number.isFinite(price) || price <= 0) return 'A current market price is required to validate the stop.';
  return (side === 'sell' ? stop >= price : stop <= price)
    ? `${side === 'sell' ? 'Sell' : 'Buy'} stop must be ${side === 'sell' ? 'below' : 'above'} the current market price.` : null;
}

/** Alpaca OTO stops must clear both the entry limit and current market price by a cent. */
export function stopLossDistanceError(side: 'buy' | 'sell', stopPrice: number, basePrice: number | null | undefined,
  reference = 'current market price'): string | null {
  if (basePrice == null || !Number.isFinite(basePrice) || basePrice <= 0) return 'A current market price is required to validate the stop.';
  const distance = side === 'buy' ? basePrice - stopPrice : stopPrice - basePrice;
  return distance < 0.01 - 1e-9 ? `Stop loss must be at least $0.01 ${side === 'buy' ? 'below' : 'above'} the ${reference}.` : null;
}

export function executionRulesError(order: OrderRequest): string | null {
  if (order.timeInForce !== undefined && !['day', 'gtc'].includes(order.timeInForce)) return 'Unsupported order duration.';
  if (order.extendedHours && order.type !== 'limit') return 'Extended-hours trading requires a limit order.';
  if (order.timeInForce === 'gtc' && !Number.isInteger(order.qty)) return 'GTC orders require whole shares. Choose Day for a fractional close.';
  if (order.type === 'limit') { const error = limitPriceError(order.limitPrice); if (error) return error; }
  if (order.type === 'stop') {
    const error = stopPriceError(order.stopPrice);
    if (error) return error;
  }
  if (order.stopLoss) {
    if (!['market', 'limit'].includes(order.type)) return 'A stop loss can only be attached to a market or limit entry.';
    if (order.extendedHours) return 'Orders with a stop loss execute during regular hours only.';
    if (!Number.isInteger(order.qty)) return 'Orders with a stop loss require whole shares.';
    const error = stopPriceError(order.stopLoss.stopPrice); if (error) return error;
    if (order.type === 'limit') return stopLossDistanceError(order.side, order.stopLoss.stopPrice, order.limitPrice, `${order.side} limit`);
  }
  return null;
}
