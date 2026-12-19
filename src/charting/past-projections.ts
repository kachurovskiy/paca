import { lowerBound } from '../core/bar-history';
import { calendarTimeToUtc, nextDate } from '../core/exchange-session';
import { forecast, historyThroughCandle, projectionWindow, requiredBars, type Projection, type projectionOptions } from './projection';
import type { Candle } from './types';

export type PastProjection = Projection & { months: number; onChart: boolean; comparison: NonNullable<Projection['comparison']> };

/** Count back from the original date each time so February never shifts a later anniversary. */
function monthsBefore(date: string, months: number) {
  const [year, month, day] = date.split('-').map(Number);
  const target = new Date(Date.UTC(year, month - months, 0));
  target.setUTCDate(Math.min(day, target.getUTCDate()));
  return target.toISOString().slice(0, 10);
}

const before = (bars: Candle[], date: string) =>
  lowerBound(bars, calendarTimeToUtc(date, '20:00') / 1000, b => b.time);

/** Compare with completed bars only. Intraday charts can still review daily forecasts
 * in the results list when the corresponding intraday candles aren't loaded. */
export function* pastProjections(history: Candle[], date: string, options: ReturnType<typeof projectionOptions>,
  intradayBars?: Candle[]): Generator<PastProjection> {
  const complete = history.slice(0, -1);
  const displayed = intradayBars?.slice(0, before(intradayBars, nextDate(date, -1)));
  const minimum = requiredBars(options.at(-1)!.steps);
  const steps = options[0].steps;
  let previous = Infinity;
  for (let months = 6; ; months += 6) {
    const target = monthsBefore(date, months);
    const count = before(complete, target);
    if (count < minimum) break;
    const index = displayed ? before(displayed, target) - 1 : -1;
    const onChart = !displayed || index >= 0;
    const bars = displayed && onChart ? displayed : complete;
    const start = bars[displayed && onChart ? index : count - 1];
    if (start.time >= previous) continue;
    previous = start.time;
    const intraday = !!displayed && onChart;
    const window = projectionWindow(bars, start.time, steps, intraday)!;
    const training = intraday ? historyThroughCandle(complete, start) : window.history;
    const result = forecast(training, options, window.actual);
    if (result?.comparison) yield {...result, comparison:result.comparison, months, onChart};
  }
}
