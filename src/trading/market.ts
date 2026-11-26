export { freshQuote } from '../core/quote';
import type { ExecutionQuote } from '../core/quote';
export interface ExecutionMarket { quote(symbol: string): ExecutionQuote | null; ready(): boolean }
