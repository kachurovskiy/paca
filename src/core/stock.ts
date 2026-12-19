import type { Position } from './types';

export const validSymbol = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Z][A-Z0-9.-]{0,14}$/.test(value);

/** Account responses can include assets that the stock stream and ticket don't support. */
export const stockPosition = (position: Position) =>
  (position.assetClass === undefined || position.assetClass === 'us_equity') && validSymbol(position.symbol);
