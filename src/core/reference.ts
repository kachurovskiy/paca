import type { Timeframe } from './types';

interface Reference {
  name: string;
  source: 'ECB' | 'OFR' | 'BLS' | 'Fed' | 'Alpaca';
  unit: string;
  precision: number;
  monthly?: boolean;
  series?: string;
}

export const references: Readonly<Record<string, Reference>> = {
  DXY: {name:'US Dollar Index estimate', source:'ECB', unit:'points', precision:3},
  'EUR/USD': {name:'Euro / US dollar', source:'ECB', unit:'USD', precision:5},
  'GBP/USD': {name:'British pound / US dollar', source:'ECB', unit:'USD', precision:5},
  'USD/JPY': {name:'US dollar / Japanese yen', source:'ECB', unit:'JPY', precision:3},
  US02Y: {name:'2-year US Treasury yield', source:'OFR', unit:'%', precision:2, series:'TYLD-TCMR-2Yr-A'},
  US10Y: {name:'10-year US Treasury yield', source:'OFR', unit:'%', precision:2, series:'TYLD-TCMR-10Yr-A'},
  US30Y: {name:'30-year US Treasury yield', source:'OFR', unit:'%', precision:2, series:'TYLD-TCMR-30Yr-A'},
  FEDFUNDS: {name:'Effective federal funds rate', source:'OFR', unit:'%', precision:2, series:'FNYR-EFFR-A'},
  CPI: {name:'US CPI · all items, seasonally adjusted', source:'BLS', unit:'points', precision:3, monthly:true},
  M2: {name:'US M2 · seasonally adjusted', source:'Fed', unit:'bn USD', precision:1, monthly:true},
  SPX: {name:'S&P 500', source:'Alpaca', unit:'points', precision:2},
  NDX: {name:'Nasdaq-100', source:'Alpaca', unit:'points', precision:2},
  VIX: {name:'Cboe Volatility Index', source:'Alpaca', unit:'points', precision:2},
  XSP: {name:'Mini-SPX', source:'Alpaca', unit:'points', precision:2},
  DJX: {name:'Dow Jones 1/100', source:'Alpaca', unit:'points', precision:2},
};

export const reference = (symbol: string): Reference | undefined =>
  Object.hasOwn(references, symbol) ? references[symbol] : undefined;
export const isIndex = (symbol: string) => reference(symbol)?.source === 'Alpaca';
export const isObservation = (symbol: string) => !!reference(symbol) && !isIndex(symbol);
// CPI needs three BLS requests for three decades. Stay below its keyless daily limit.
export const refreshInterval = (symbol: string) => isIndex(symbol) ? 30_000 : (reference(symbol)?.monthly ? 12 : 1) * 3600_000;
export const nativeInterval = (symbol: string) => reference(symbol)?.monthly ? '1Month' : '1Day';

// A daily or monthly comparison should never imply intraday observations.
export function availableInterval(symbol: string, compare: string, interval: Timeframe): Timeframe {
  if (reference(symbol)?.monthly || reference(compare)?.monthly) return '1Month';
  if ((isObservation(symbol) || isObservation(compare)) && /Min|Hour/.test(interval)) return '1Day';
  return interval;
}
