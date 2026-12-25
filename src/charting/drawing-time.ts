import { lowerBound } from '../core/bar-history';
import { isCryptoPair } from '../core/chart-symbol';
import { calendarTimeToUtc, tradingDate } from '../core/exchange-session';
import { isObservation, reference } from '../core/reference';
import { estimatedRegularCandle, type SessionCalendar } from '../core/session-calendar';
import { freehand, positionTool } from './tools';
import type { Candle, ChartPoint } from './types';
import type { Drawing } from './workspace';

const regularCandle = (point: ChartPoint, calendar?: SessionCalendar) => calendar ? calendar.regularCandle(point) : estimatedRegularCandle(point);
const day = 86400;
const at = (bars: readonly Candle[], time: number) => lowerBound(bars,time,b=>b.time);
const dateOf = (time:number) => new Date(time*1000).toISOString().slice(0,10);

/** Remember where an intraday anchor was placed, including extrapolated empty space.
 * Recompute on a time edit; price-only edits retain the original session context. */
export function drawingPoint(point: ChartPoint, symbol: string, interval: number, extended: boolean, calendar?: SessionCalendar): ChartPoint {
  const regularSpace = !extended && interval < day && !isCryptoPair(symbol) && !reference(symbol) && !regularCandle(point,calendar);
  if (!!point.regularSpace === regularSpace) return point;
  const {regularSpace: _regularSpace, ...value} = point;
  return regularSpace ? {...value, regularSpace:true} : value;
}

function period(date: string, interval: number) {
  const start = Date.parse(date)/1000;
  if (interval === day) return [start,start+day];
  const d = new Date(start*1000);
  if (interval === 7*day) {
    const monday = start - ((d.getUTCDay()+6)%7)*day;
    return [monday,monday+7*day];
  }
  return [Date.UTC(d.getUTCFullYear(),d.getUTCMonth(),1)/1000,
    Date.UTC(d.getUTCFullYear(),d.getUTCMonth()+1,1)/1000];
}

// Old workspaces only stored the timestamp. US daily bars start at New York midnight,
// which can also be an exact overnight candle. New points explicitly distinguish the two.
function legacyDaily(time: number, us: boolean) {
  const seconds = time % day;
  if (seconds === 0) return true;
  return us && (seconds === 4*3600 || seconds === 5*3600)
    && calendarTimeToUtc(dateOf(time),'00:00') === time*1000;
}

// Visit one regular session at a time for weekly/monthly stock anchors. Do the
// time zone conversion per day, never per minute on a long intraday chart.
function finerTime(point: ChartPoint, bars: readonly Candle[], interval: number, start: number, end: number,
  regular: boolean, matchPrice: boolean, calendar?: SessionCalendar) {
  const field = matchPrice ? point.snap : undefined;
  const extremes = matchPrice && (field==='high' || field==='low' || !point.interval);
  let first: Candle | undefined, last: Candle | undefined, high: Candle | undefined, low: Candle | undefined;
  const step = regular ? day : end-start;
  for (let date=start; date<end; date+=step) {
    if (date+step<=bars[0].time || date>bars.at(-1)!.time) continue;
    const session = calendar?.session(dateOf(date));
    if (regular && calendar && !session) continue;
    const open = regular ? (session?.open ?? calendarTimeToUtc(dateOf(date),'09:30'))/1000 : date;
    // Include a bucket starting before 09:30 if it contains the opening trade.
    const from = at(bars,regular ? open-interval+1 : open);
    const to = at(bars,regular ? (session?.close ? session.close/1000 : open+6.5*3600) : end);
    if (from>=to) continue;
    first ??= bars[from];
    last = bars[to-1];
    if (!extremes && field!=='close') return first.time;
    if (extremes) for (let i=from;i<to;i++) {
      const bar = bars[i];
      if (!high || bar.high>high.high) high=bar;
      if (!low || bar.low<low.low) low=bar;
      // The hourly bucket covering the open can also include premarket prices.
      if ((field==='high' && bar.high===point.price) || (field==='low' && bar.low===point.price)) return bar.time;
    }
  }
  if (field==='close' && last) return last.time;
  if (high && (field==='high' || (!field && point.price>=high.high))) return high.time;
  if (low && (field==='low' || (!field && point.price<=low.low))) return low.time;
  return first?.time ?? point.time;
}

function anchorTime(point: ChartPoint, bars: readonly Candle[], interval: number, us: boolean, matchPrice: boolean, calendar?: SessionCalendar) {
  const {time} = point;
  if (point.interval === interval || !Number.isFinite(new Date(time*1000).getTime())) return time;
  const source = point.interval ?? (legacyDaily(time,us) ? day : 0);
  if (interval < day && source < day) {
    if (source>interval) return finerTime(point,bars,interval,time,time+source,false,matchPrice);
    // A finer timestamp belongs to the enclosing bar, never across a session gap.
    const i = at(bars,time);
    if (bars[i]?.time === time || !i || time-bars[i-1].time >= interval) return time;
    return bars[i-1].time;
  }
  const date = us && source<day ? tradingDate(time*1000) : dateOf(time);
  const [start,end] = period(date,Math.max(source,interval));
  if (interval>=source) {
    const bar = bars[at(bars,start)];
    return bar && bar.time<end ? bar.time : time;
  }
  return finerTime(point,bars,interval,start,end,us && interval<day,matchPrice,calendar);
}

/** Project onto loaded candles only for painting and gestures. Never rewrite saved points on zoom or interval changes. */
export function drawingAtInterval(drawing: Drawing, bars: readonly Candle[], interval: number, calendar?: SessionCalendar): Drawing {
  if (!bars.length || freehand(drawing.tool)) return drawing;
  const us = !isCryptoPair(drawing.symbol) && !isObservation(drawing.symbol);
  const matchPrice = !positionTool(drawing.tool) && drawing.tool!=='Vertical' && drawing.tool!=='Bars pattern';
  let changed = false;
  const points = drawing.points.map(point=>{
    const time = anchorTime(point,bars,interval,us,matchPrice,calendar);
    if (time === point.time) return point;
    changed = true;
    return {...point,time};
  });
  return changed ? {...drawing,points} : drawing;
}

/** Use the unfiltered history for both projection and visibility so Ext cannot choose a different anchor. */
export function drawingInSession(drawing: Drawing, bars: readonly Candle[], interval: number, extended: boolean, calendar?: SessionCalendar): boolean {
  if (interval >= day || isCryptoPair(drawing.symbol) || reference(drawing.symbol)) return true;
  const session = drawing.session ?? 'both';
  if (session !== 'both' && session !== (extended ? 'extended' : 'regular')) return false;
  // A full-width price level has no time dependency, even if placed overnight.
  if (extended || drawing.tool === 'Horizontal') return true;
  const displayed = drawingAtInterval(drawing,bars,interval,calendar);
  return drawing.points.every((point,i) => {
    if (!Number.isFinite(new Date(point.time*1000).getTime())) return false;
    if (point.regularSpace) return true;
    const source = point.interval ?? (!freehand(drawing.tool) && legacyDaily(point.time,true) ? day : 0);
    if (source < day && !regularCandle(point,calendar)) return false;
    const projected = displayed.points[i];
    // Unloaded daily/weekly/monthly anchors remain dates, not midnight intraday candles.
    return source >= day && projected.time === point.time || regularCandle(projected,calendar);
  });
}
