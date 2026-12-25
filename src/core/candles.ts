import { reference } from './reference';
import { isCryptoPair } from './chart-symbol';
import { validatedBarTime } from './bar-history';
import type { Bar, Candle, Quote, Timeframe } from './types';
import { INTERVALS } from './intervals';

const exchangeDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year:'numeric', month:'2-digit', day:'2-digit' });
// Cache by bar identity so corrections replace only the changed candles.
const converted = new WeakMap<Bar, Candle>();

export function candles(bars: Bar[]): Candle[] {
  const unique = new Map<number, Candle>();
  for (const b of bars) {
    let candle = converted.get(b);
    if (!candle) {
      const ms = validatedBarTime(b);
      if (ms === null) continue;
      candle = {time:ms / 1000, open:b.o, high:b.h, low:b.l, close:b.c, volume:b.v};
      converted.set(b, candle);
    }
    unique.set(candle.time, candle);
  }
  return [...unique.values()].sort((a,b) => a.time - b.time);
}
/** Only a real trade can extend a live candle; missing historical bars remain missing. */
export function liveCandle(bars: readonly Candle[], quote: Quote | undefined, timeframe: Timeframe): readonly Candle[] {
  const last=bars.at(-1), seconds=INTERVALS.find(t=>t.value===timeframe)!.seconds;
  const continuous=isCryptoPair(quote?.symbol);
  if(!last || !quote || reference(quote.symbol) || !Number.isFinite(quote.price) || quote.price<=0 || (!continuous&&seconds>=86400)) return bars;
  const tradeTime=Date.parse(quote.timestamp)/1000;
  if(!Number.isFinite(tradeTime) || tradeTime<last.time) return bars;
  // Respect the broker's aggregation origin (especially 45-minute/multi-hour bars).
  // After a date boundary, wait for history to establish those bars' new origin/DST offset.
  if(!continuous&&(seconds===2700||seconds>3600)&&exchangeDate.format(tradeTime*1000)!==exchangeDate.format(last.time*1000))return bars;
  const time=timeframe==='1Month' ? Date.UTC(new Date(tradeTime*1000).getUTCFullYear(),new Date(tradeTime*1000).getUTCMonth(),1)/1000
    : last.time+Math.floor((tradeTime-last.time)/seconds)*seconds;
  if(time<last.time)return bars;
  if(time===last.time) return quote.price===last.close?bars:[...bars.slice(0,-1),{...last,close:quote.price,high:Math.max(last.high,quote.price),low:Math.min(last.low,quote.price)}];
  return [...bars,{time,open:quote.price,high:quote.price,low:quote.price,close:quote.price,volume:0}];
}
