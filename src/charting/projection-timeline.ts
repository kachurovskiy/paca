import { lowerBound } from '../core/bar-history';
import { calendarTimeToUtc, nextDate, tradingDate } from '../core/exchange-session';
import type { Candle } from './types';
import type { ViewRange } from './view-range';

/** Seconds from New York midnight, including negative offsets for overnight bars.
 * Use a recent session with the median bar count so a half day, missing trades
 * or one overnight feed change doesn't set the scale for the entire forecast. */
export function sessionOffsets(bars: readonly Candle[], interval: number, extended: boolean, continuous = false) {
  if (continuous) {
    const origin = (bars.at(-1)?.time ?? 0) % interval;
    return Array.from({length:86400/interval}, (_,i) => origin+i*interval);
  }
  const sessions: {start:number; end:number; midnight:number}[] = [];
  let end = bars.length;
  while (end && sessions.length < 15) {
    const date = tradingDate(bars[end-1].time * 1000);
    const boundary = calendarTimeToUtc(nextDate(date, -1), '20:00') / 1000;
    const start = lowerBound(bars, boundary, b => b.time);
    if (start >= end) break;
    // The first loaded session and the current session may both be partial.
    if (start && end < bars.length) {
      sessions.push({start, end, midnight:calendarTimeToUtc(date, '00:00') / 1000});
    }
    end = start;
  }
  if (sessions.length) {
    sessions.sort((a,b) => (a.end-a.start) - (b.end-b.start));
    const {start, end, midnight} = sessions[Math.floor(sessions.length/2)];
    return bars.slice(start,end).map(bar => bar.time - midnight);
  }

  // A short history still tells us the broker's bar alignment (e.g. 10:00 vs 09:30).
  const last = bars.at(-1)?.time;
  const offset = last === undefined ? 4*3600 : last - calendarTimeToUtc(tradingDate(last*1000), '00:00')/1000;
  const open = extended ? (offset < 4*3600 ? -4 : 4)*3600 : 9.5*3600;
  const close = (extended ? 20 : 16)*3600;
  const times: number[] = [];
  for (let t = offset + Math.ceil((open-offset)/interval)*interval; t < close; t += interval) times.push(t);
  return times;
}

/** Forecast prices are still daily. Only the time axis gets intermediate slots. */
export function projectionTimeline(days: readonly number[], offsets: readonly number[], count: number) {
  const slots: number[] = [];
  for (const day of days.slice(0, count)) {
    for (const offset of offsets) slots.push(day + offset);
  }
  return slots;
}

/** Fit enough recent history to compare with the forecast. Keep the extra
 * context local to this pane and undo it on close, unless the user moved. */
export class ProjectionView {
  private fit?: { shown:number; before:number; margin:number };

  // Store distances from the live edge so new candles don't invalidate the fit.
  observed(range: ViewRange, real: number, extra: number): ViewRange {
    const fit = this.fit;
    if (extra && fit && Math.abs(real-range.from-fit.shown)<.01 && Math.abs(range.to-real-extra-4)<.01)
      return {from:real-fit.before, to:real+fit.margin};
    return {from:range.from, to:range.to>real-1 ? Math.max(real-1,range.to-extra) : range.to};
  }

  range(real: number, extra: number, interval: number, prior?: ViewRange, previousReal = real) {
    const before = prior ? previousReal-prior.from : Math.min(100, real);
    const shown = interval<86400 ? Math.max(before, Math.min(real, extra)) : before;
    const margin = prior ? prior.to-previousReal : 4;
    this.fit = extra && interval<86400 ? {shown, before, margin} : undefined;
    return {from:real-shown, to:real+extra+(extra ? 4 : margin)};
  }
}
