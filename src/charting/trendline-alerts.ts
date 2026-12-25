import { isCryptoPair } from '../core/chart-symbol';
import { tradingDate } from '../core/exchange-session';
import { isIndex, isObservation, reference } from '../core/reference';
import type { Quote, Timeframe } from '../core/types';
import { matchPeriods } from './data';
import type { Candle } from './types';
import { candleIndex, indexAtTime } from './view-range';
import { crossed, INTERVALS, type ChartConfig, type Drawing, type TrendlineAlert, type TrendlineCondition } from './workspace';

export interface AlertTimeline { times: readonly number[]; latest: number }
export type AlertTimelines = Readonly<Record<string, AlertTimeline | undefined>>;

/** Monitoring and overlays must use the saved session and comparison's candle spacing. */
export function trendlineData(alert: TrendlineAlert, history: Candle[], comparison: Candle[], regular: (bar: Pick<Candle,'time'>) => boolean) {
  const {symbol,line}=alert,interval=INTERVALS.find(t=>t.value===line.timeframe)!.seconds;
  const regularOnly=!isCryptoPair(symbol)&&!reference(symbol)&&!line.extended&&interval<86400;
  const bars=regularOnly?history.filter(regular):history;
  const other=!line.compare?[]:isObservation(symbol)||isObservation(line.compare)?matchPeriods(bars,comparison,line.timeframe)
    :comparison.filter(b=>(isCryptoPair(line.compare)||isIndex(line.compare)||line.extended||interval>=86400||regular(b))&&b.time<=(bars.at(-1)?.time??-Infinity));
  const real=[...new Set([...bars,...other].map(b=>b.time))].sort((a,b)=>a-b);
  const times=real.concat(line.future.filter(t=>t>(real.at(-1)??Infinity)));
  return {bars,times,regularOnly};
}

export function canAlertOnDrawing(drawing: Drawing): boolean {
  return ['Trend line','Ray','Extended line','Info line','Trend angle'].includes(drawing.tool)
    && drawing.points.length === 2 && drawing.points[0].time !== drawing.points[1].time;
}

/** Recover the chart's log(price + offset) transform through its public coordinate conversions. */
export function logarithmicOffset(price: number, priceY: (price:number)=>number|null, coordinatePrice: (y:number)=>number|null): number {
  const low=price/2,high=price*2,a=priceY(low),b=priceY(high);
  if(a===null||b===null||a===b)return 0;
  const middle=coordinatePrice((a+b)/2);
  if(middle===null)return 0;
  const offset=(middle*middle-low*high)/(low+high-2*middle);
  return Number.isFinite(offset)&&offset>0 ? offset : 0;
}

/** Freeze the displayed anchors; later drawing edits and chart changes cannot move an armed alert. */
export function snapshotTrendline(drawing: Drawing, chart: ChartConfig, future: number[], logOffset=0): TrendlineCondition {
  const [a,b]=drawing.points;
  return {points:[{time:a.time,price:a.price},{time:b.time,price:b.price}],timeframe:chart.timeframe,
    scale:chart.scale==='log'?'log':'linear',...(chart.scale==='log'&&logOffset>0?{logOffset}:{}),
    extended:chart.extended,compare:chart.compare,future:[...future]};
}

/** Use logical candle positions, including compressed session gaps, just like the drawing renderer. */
export function trendlinePrice(line: TrendlineCondition, times: readonly number[], time: number): number | undefined {
  if (!times.length) return;
  const [a,b]=line.points,interval=INTERVALS.find(t=>t.value===line.timeframe)!.seconds;
  if (Math.min(a.time,b.time)<times[0]) return;
  const x1=indexAtTime(a.time,times,interval),x2=indexAtTime(b.time,times,interval);
  if (x1===x2) return;
  const fraction=(indexAtTime(time,times,interval)-x1)/(x2-x1);
  if(a.price===b.price||fraction===0)return a.price;
  if(fraction===1)return b.price;
  const offset=line.logOffset??0;
  const price=line.scale==='log' ? Math.exp(Math.log(a.price+offset)+(Math.log(b.price+offset)-Math.log(a.price+offset))*fraction)-offset
    : a.price+(b.price-a.price)*fraction;
  return Number.isFinite(price)&&price>0 ? price : undefined;
}

export function freshAlertQuote(quote: Quote | undefined, now: number): quote is Quote {
  if (!quote || !Number.isFinite(quote.price) || quote.price<=0) return false;
  const age=now-Date.parse(quote.timestamp);
  return Number.isFinite(age)&&age>=-5000&&age<=60_000;
}

/** A live price belongs to its current candle, not an interpolated point between candle centers. */
export function alertBarTime(quote: Quote, timeframe: Timeframe, bars: readonly Candle[]): number | undefined {
  const time=Date.parse(quote.timestamp)/1000;
  if (!bars.length || !Number.isFinite(time)) return;
  const index=candleIndex(bars,time),last=bars[bars[index].time>time?index-1:index];
  if (!last) return;
  const seconds=INTERVALS.find(t=>t.value===timeframe)!.seconds;
  if (seconds<86400) return time<last.time+seconds ? last.time : undefined;
  const date=(at:number)=>isCryptoPair(quote.symbol)?new Date(at*1000).toISOString().slice(0,10):tradingDate(at*1000);
  const period=(at:number)=>{
    const day=date(at);
    return timeframe==='1Month'?day.slice(0,7):timeframe==='1Week'?Math.floor((Date.parse(day)/86400_000+3)/7):day;
  };
  return period(time)===period(last.time) ? last.time : undefined;
}

type Sample = {alert: TrendlineAlert; quote: Quote; fired: boolean};
export class TrendlineCrossings {
  private samples=new Map<string,Sample>();
  reset(id: string) { this.samples.delete(id); }
  retain(ids: Set<string>) { for (const id of this.samples.keys()) if (!ids.has(id)) this.samples.delete(id); }
  update(alert: TrendlineAlert, quote: Quote, priceAt: (quote: Quote) => number | undefined, now: number): boolean {
    const threshold=priceAt(quote);
    if (alert.triggeredAt || !freshAlertQuote(quote,now) || threshold===undefined || !Number.isFinite(threshold) || threshold<=0) { this.reset(alert.id);return false; }
    const previous=this.samples.get(alert.id),time=Date.parse(quote.timestamp),previousTime=Date.parse(previous?.quote.timestamp??'');
    if (previous?.alert===alert) {
      if (previous.fired || time<previousTime || time===previousTime&&quote.price===previous.quote.price) return false;
    }
    // Loading/rearming establishes a baseline. Never infer a live break across a stale-data gap.
    // Re-evaluate both observations on the same timeline: a history correction is not a price break.
    const previousThreshold=previous&&previous.alert===alert&&time-previousTime<=60_000?priceAt(previous.quote):undefined;
    const fired=!!previous && previousThreshold!==undefined && Number.isFinite(previousThreshold) && previousThreshold>0
      && crossed({price:0,direction:alert.direction},previous.quote.price-previousThreshold,quote.price-threshold);
    this.samples.set(alert.id,{alert,quote,fired});
    return fired;
  }
}
