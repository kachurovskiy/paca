import { reference } from '../core/reference';
import { isCryptoPair } from '../core/chart-symbol';
import { validatedBarTime } from '../core/bar-history';
import type { Bar, Quote, Timeframe } from '../core/types';
import type { Candle } from './types';
import { INTERVALS } from './workspace';

const ny = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const exchangeDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year:'numeric', month:'2-digit', day:'2-digit' });
// Broker corrections and live updates replace individual bars. Cache by object
// lifetime so long histories don't evict their own first bars on every tick.
const converted = new WeakMap<Bar, Candle>();
const calendar = new WeakMap<Candle, Candle>();
const regular = new WeakMap<Pick<Candle, 'time'>, boolean>();

/** Wickline's daily studies expect exchange-local calendar dates, while chart coordinates stay UTC. */
export function exchangeCalendarBars(bars: Candle[]): Candle[] {
  return bars.map(bar => {
    let local = calendar.get(bar);
    if (!local) {
      const parts = Object.fromEntries(exchangeDate.formatToParts(bar.time * 1000).map(p => [p.type, p.value]));
      const time = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day)) / 1000;
      local = {...bar, time};
      calendar.set(bar, local);
    }
    return local;
  });
}

export function regularCandle(bar: Pick<Candle, 'time'>): boolean {
  const prior = regular.get(bar);
  if (prior !== undefined) return prior;
  const parts = Object.fromEntries(ny.formatToParts(bar.time * 1000).map(p => [p.type, p.value]));
  const minute = Number(parts.hour) * 60 + Number(parts.minute);
  const inSession = minute >= 570 && minute < 960;
  regular.set(bar, inSession);
  return inSession;
}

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
// Reference dates denote periods. Plot matching values on the primary timeline even when
// the comparison uses exchange-local midnight or a different day of the week for its bars.
export function matchPeriods(primary: Candle[], comparison: Candle[], timeframe: Timeframe) {
  const period = (time: number) => timeframe === '1Month' ? new Date(time*1000).toISOString().slice(0,7)
    : timeframe === '1Week' ? Math.floor((time/86400+3)/7) : Math.floor(time/86400);
  const values = new Map(comparison.map(bar => [period(bar.time),bar]));
  const result: Candle[] = [];
  for (const {time} of primary) {
    const value = values.get(period(time));
    if (value) result.push({...value,time});
  }
  return result;
}

/** Only a real trade can extend a live candle; missing historical bars remain missing. */
export function liveCandle(bars: Candle[], quote: Quote | undefined, timeframe: Timeframe): Candle[] {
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
