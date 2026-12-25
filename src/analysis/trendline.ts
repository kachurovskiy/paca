import { indexAtTime } from '../core/candle-time';
export interface TrendlineGeometry { points: readonly [{time:number;price:number},{time:number;price:number}]; scale:'linear'|'log'; logOffset?:number }

/** Use logical candle positions, including compressed session gaps, just like the drawing renderer. */
export function trendlinePrice(line: TrendlineGeometry, times: readonly number[], time: number, interval: number): number | undefined {
  if (!times.length) return;
  const [a,b]=line.points;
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

