import type { Timeframe } from './types';

/** A download batch, not a limit on the chart's accumulated history. */
export const CHART_PAGE_BARS = 10_000;
export const CHART_HISTORY_START = '1970-01-01T00:00:00.000Z';
export const CHART_LOOKBACK: Record<Timeframe, number> = { '1Min': 60, '2Min': 90, '3Min': 90, '10Min': 180, '30Min': 365, '45Min': 365, '2Hour': 1095, '4Hour': 1095, '6Hour': 1095, '1Month': 7300, '5Min': 180, '15Min': 365, '1Hour': 1095, '1Day': 7300, '1Week': 7300 };
