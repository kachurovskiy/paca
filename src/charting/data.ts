import type { Candle, Timeframe } from '../core/types';

const ny = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const exchangeDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year:'numeric', month:'2-digit', day:'2-digit' });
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
