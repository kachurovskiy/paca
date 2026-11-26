import type { StockFeed } from '../core/stream';

// Conditions that update minute open/close prices, by tape. Every condition on
// a trade must qualify; e.g. B is bunched on Nasdaq but average-price on NYSE.
// https://docs.alpaca.markets/us/docs/market-data-faq#how-are-bars-aggregated
const priceConditions: Readonly<Record<string, ReadonlySet<string>>> = {
  A: new Set([' ', 'E', 'F', 'K', 'L', 'O', 'T', 'X', '5', '6']),
  B: new Set([' ', 'E', 'F', 'K', 'L', 'O', 'T', 'X', '5', '6']),
  C: new Set(['@', 'A', 'B', 'D', 'F', 'K', 'L', 'O', 'T', 'X', 'Y', '5', '6']),
  O: new Set(['@', 'T']),
};

/** Only price-forming trades may refresh executable prices or live candles. */
export function updatesTradePrice(feed: StockFeed, tape: unknown, conditions: unknown): boolean {
  if (!Array.isArray(conditions) || !conditions.every(value => typeof value === 'string')) return false;
  // Overnight has its own tape, not SIP condition semantics. Accept unflagged
  // trades only; never interpret an unknown condition as permission to price.
  if (feed === 'boats') return tape === 'N' && conditions.length === 0;
  if (typeof tape !== 'string' || !Object.hasOwn(priceConditions, tape) || !conditions.length) return false;
  return conditions.every(condition => priceConditions[tape].has(condition));
}
