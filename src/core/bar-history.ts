import type { Timeframe } from './types';

export const MAX_CHART_BARS = 10_000;
export const CHART_LOOKBACK: Record<Timeframe, number> = { '1Min': 60, '2Min': 90, '3Min': 90, '10Min': 180, '30Min': 365, '45Min': 365, '2Hour': 1095, '4Hour': 1095, '6Hour': 1095, '1Month': 7300, '5Min': 180, '15Min': 365, '1Hour': 1095, '1Day': 7300, '1Week': 7300 };
