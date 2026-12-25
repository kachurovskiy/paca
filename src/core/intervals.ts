import type { Timeframe } from './types';

export const INTERVALS: { value: Timeframe; label: string; seconds: number }[] = [
  {
    "value": "1Min",
    "label": "1m",
    "seconds": 60
  },
  {
    "value": "2Min",
    "label": "2m",
    "seconds": 120
  },
  {
    "value": "3Min",
    "label": "3m",
    "seconds": 180
  },
  {
    "value": "5Min",
    "label": "5m",
    "seconds": 300
  },
  {
    "value": "10Min",
    "label": "10m",
    "seconds": 600
  },
  {
    "value": "15Min",
    "label": "15m",
    "seconds": 900
  },
  {
    "value": "30Min",
    "label": "30m",
    "seconds": 1800
  },
  {
    "value": "45Min",
    "label": "45m",
    "seconds": 2700
  },
  {
    "value": "1Hour",
    "label": "1h",
    "seconds": 3600
  },
  {
    "value": "2Hour",
    "label": "2h",
    "seconds": 7200
  },
  {
    "value": "4Hour",
    "label": "4h",
    "seconds": 14400
  },
  {
    "value": "6Hour",
    "label": "6h",
    "seconds": 21600
  },
  {
    "value": "1Day",
    "label": "1D",
    "seconds": 86400
  },
  {
    "value": "1Week",
    "label": "1W",
    "seconds": 604800
  },
  {
    "value": "1Month",
    "label": "1M",
    "seconds": 2592000
  }
];
