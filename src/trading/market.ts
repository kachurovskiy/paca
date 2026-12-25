export { freshQuote } from '../core/quote';
import type { ExecutionQuote } from '../core/quote';
import type { Quote } from '../core/types';
export interface ExecutionMarket {
  quote(symbol: string): ExecutionQuote | null;
  /** Last known trade from REST or streaming, for queued-order estimates only. */
  lastTrade(symbol:string):Pick<Quote,'price'|'timestamp'>|null;
  ready(): boolean;
}
