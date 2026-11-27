import type { Bar, Quote, Timeframe } from '../core/types';
import type { Candle } from './types';
import { INTERVALS } from './workspace';

const ny = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const exchangeDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year:'numeric', month:'2-digit', day:'2-digit' });
const dayCache = new Map<number,number>();
const regularCache = new Map<number,boolean>();
/** Wickline's daily studies expect exchange-local calendar dates, while chart coordinates stay UTC. */
export function exchangeCalendarBars(bars: Candle[]): Candle[] {
  return bars.map(bar=>{
    let time=dayCache.get(bar.time);
    if(time===undefined){const parts=Object.fromEntries(exchangeDate.formatToParts(bar.time*1000).map(p=>[p.type,p.value]));
      time=Date.UTC(Number(parts.year),Number(parts.month)-1,Number(parts.day))/1000;dayCache.set(bar.time,time);
      if(dayCache.size>60000)dayCache.delete(dayCache.keys().next().value!);
    }
    return {...bar,time};
  });
}
export function regularBar(time: number): boolean {
  const cached=regularCache.get(time);if(cached!==undefined)return cached;
  const parts=Object.fromEntries(ny.formatToParts(time*1000).map(p=>[p.type,p.value]));
  const minute=Number(parts.hour)*60+Number(parts.minute),regular=minute>=570 && minute<960;
  regularCache.set(time,regular);if(regularCache.size>60000)regularCache.delete(regularCache.keys().next().value!);
  return regular;
}
export function candles(bars: Bar[]): Candle[] {
  const unique=new Map<number,Candle>();
  for (const b of bars) { const time=Date.parse(b.t)/1000;
    if(!Number.isFinite(time) || ![b.o,b.h,b.l,b.c,b.v].every(Number.isFinite) || b.l<=0 || b.h<Math.max(b.o,b.c,b.l) || b.l>Math.min(b.o,b.c) || b.v<0) continue;
    unique.set(time,{time,open:b.o,high:b.h,low:b.l,close:b.c,volume:b.v});
  } return [...unique.values()].sort((a,b)=>a.time-b.time);
}
/** Only a real trade can extend a live candle; missing historical bars remain missing. */
export function liveCandle(bars: Candle[], quote: Quote | undefined, timeframe: Timeframe): Candle[] {
  const last=bars.at(-1), seconds=INTERVALS.find(t=>t.value===timeframe)!.seconds;
  if(!last || !quote || !Number.isFinite(quote.price) || quote.price<=0 || seconds>=86400) return bars;
  const tradeTime=Date.parse(quote.timestamp)/1000;
  if(!Number.isFinite(tradeTime) || tradeTime<last.time) return bars;
  // Respect the broker's aggregation origin (especially 45-minute/multi-hour bars).
  // After a date boundary, wait for history to establish those bars' new origin/DST offset.
  if((seconds===2700||seconds>3600)&&exchangeDate.format(tradeTime*1000)!==exchangeDate.format(last.time*1000))return bars;
  const time=last.time+Math.floor((tradeTime-last.time)/seconds)*seconds;
  if(time===last.time) return quote.price===last.close?bars:[...bars.slice(0,-1),{...last,close:quote.price,high:Math.max(last.high,quote.price),low:Math.min(last.low,quote.price)}];
  return [...bars,{time,open:quote.price,high:quote.price,low:quote.price,close:quote.price,volume:0}];
}
