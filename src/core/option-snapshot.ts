export interface OptionSnapshot {
  symbol: string;
  expiration: string;
  strike: number;
  type: 'call' | 'put';
  iv: number;
  quoteTime: number;
}

/** Only standard contracts for this exact underlying; adjusted roots are excluded. */
export function optionSnapshot(underlying: string, symbol: string, value: unknown): OptionSnapshot | undefined {
  const match = /^(.*)(\d{6})([CP])(\d{8})$/.exec(symbol);
  if (!match || match[1] !== underlying || !value || typeof value !== 'object') return;
  const expiration = `20${match[2].slice(0, 2)}-${match[2].slice(2, 4)}-${match[2].slice(4)}`;
  const date = Date.parse(expiration), strike = Number(match[4]) / 1000;
  if (!Number.isFinite(date) || new Date(date).toISOString().slice(0, 10) !== expiration || strike <= 0) return;
  const {impliedVolatility: iv, latestQuote} = value as Record<string, unknown>;
  if (typeof iv !== 'number' || !Number.isFinite(iv) || iv <= 0 || !latestQuote || typeof latestQuote !== 'object') return;
  const {bp, ap, t} = latestQuote as Record<string, unknown>;
  const quoteTime = typeof t === 'string' ? Date.parse(t) : NaN;
  if (typeof bp !== 'number' || typeof ap !== 'number' || !Number.isFinite(bp) || !Number.isFinite(ap) || bp <= 0 || ap < bp || !Number.isFinite(quoteTime)) return;
  return {symbol, expiration, strike, type:match[3] === 'C' ? 'call' : 'put', iv, quoteTime};
}
