import { automaticLimitPrice } from '../core/auto-order';
import type { Candle, Position } from '../core/types';
export { positionStops } from '../core/orders';

const exchangeDate = new Intl.DateTimeFormat('en-CA', {timeZone:'America/New_York', year:'numeric', month:'2-digit', day:'2-digit'});
export interface StopSuggestion { price: number; basis: 'atr' | 'percent'; distance: number }

/** Editable starting point: two average daily true ranges, excluding today's incomplete bar. */
export function suggestPositionStop(side: Position['side'], price: number, bars: readonly Candle[], now = Date.now()): StopSuggestion | null {
  if (!Number.isFinite(price) || price <= 0) return null;
  const today = exchangeDate.format(now);
  const daily = bars.filter(bar => Number.isFinite(bar.time) && bar.time * 1000 <= now
    && exchangeDate.format(bar.time * 1000) < today).slice(-15);
  const recent = daily.length === 15 && now - daily[14].time * 1000 <= 7 * 86400_000;
  const ranges = daily.slice(1).map((bar, i) => Math.max(bar.high - bar.low, Math.abs(bar.high - daily[i].close), Math.abs(bar.low - daily[i].close)));
  const atr = recent && daily.every(bar => [bar.high, bar.low, bar.close].every(p => Number.isFinite(p) && p > 0) && bar.high >= bar.low)
    ? ranges.reduce((sum, range) => sum + range, 0) / 14 : 0;
  const distance = atr > 0 && (side === 'short' || atr * 2 < price) ? atr * 2 : price * .05;
  const basis = distance === atr * 2 ? 'atr' : 'percent';
  const suggested = automaticLimitPrice(side === 'long' ? 'sell' : 'buy', price + (side === 'long' ? -distance : distance), price + (side === 'long' ? -distance : distance));
  return suggested === null || (side === 'long' ? suggested >= price : suggested <= price) ? null : {price:suggested, basis, distance};
}
