import { pivothigh, pivotlow } from './indicators';
import type { Candle, ChartPoint } from './types';
import type { AutoTrendlineKind, Drawing } from './workspace';

export const AUTO_TRENDLINE_LIMIT = 5;
export const AUTO_TRENDLINE_BARS = 6000;
export const AUTO_TRENDLINE_MIN_BARS = 30;
/** Hourly charts need six calendar months even when extended sessions add many bars. */
export function autoTrendlineStart(time: number, interval: number): number {
  if(interval<3600)return time-1500*interval;
  const date=new Date(time*1000),day=date.getUTCDate();
  date.setUTCDate(1);date.setUTCMonth(date.getUTCMonth()-(interval<86400?6:12));
  date.setUTCDate(Math.min(day,new Date(Date.UTC(date.getUTCFullYear(),date.getUTCMonth()+1,0)).getUTCDate()));
  return date.getTime()/1000;
}
export interface AutoTrendline {
  kind: AutoTrendlineKind;
  points: [ChartPoint, ChartPoint];
  touches: number;
  brokenAt?: number;
}
interface Options {
  logarithmic?: boolean;
  logOffset?: number;
  /** Chart logical positions, including any extra timestamps from a comparison series. */
  positions?: readonly number[];
}
interface Pivot { index: number; strength: number }
interface Candidate extends AutoTrendline {
  at(x: number): number;
  start: number;
  span: number;
  score: number;
  resistance: boolean;
}

/** A bounded, retrospective scan of completed candles supplied by the caller.
 * Fit wick pivots in chart coordinates; require clean formation, separated touches
 * and two closes beyond the line for a break. No projections or future candles. */
export function autoTrendlines(input: readonly Candle[], options: Options = {}): AutoTrendline[] {
  const bars = input.slice(-AUTO_TRENDLINE_BARS), n = bars.length;
  if (n < AUTO_TRENDLINE_MIN_BARS) return [];
  const positions = options.positions?.slice(-AUTO_TRENDLINE_BARS) ?? bars.map((_,i) => i);
  if (positions.length !== n || positions.some((x,i) => !Number.isFinite(x) || i > 0 && x <= positions[i-1])) return [];
  if (bars.some((b,i) => ![b.time,b.open,b.high,b.low,b.close].every(Number.isFinite) || b.low <= 0 ||
    b.high < Math.max(b.open,b.close) || b.low > Math.min(b.open,b.close) || i > 0 && b.time <= bars[i-1].time)) return [];
  const offset = Math.max(0, options.logOffset ?? 0);
  const transform = (price:number) => options.logarithmic ? Math.log(price + offset) : price;
  const high = bars.map(b => transform(b.high)), low = bars.map(b => transform(b.low)), close = bars.map(b => transform(b.close));
  const ranges = high.map((value,i) => Math.max(value-low[i], Math.abs(value-(close[i-1]??close[i])), Math.abs(low[i]-(close[i-1]??close[i]))));
  // Local volatility keeps tolerance meaningful across different prices and volatility regimes.
  let sum = 0;
  const volatility = ranges.map((value,i) => {
    sum += value - (ranges[i-14] ?? 0);
    return Math.max(sum / Math.min(i+1,14), options.logarithmic ? 1e-8 : bars[i].close * 1e-6);
  });
  const tolerance = volatility.map(value => value * .3);
  const candidates: Candidate[] = [];
  // Separate local swings from broader structures. Every candidate is still checked
  // against all original candles through the end, never against a downsampled price path.
  const windows=[...new Set([Math.min(n,300),Math.min(n,1500),n])];
  for(const length of windows){
    const from=n-length,local=Math.max(3,Math.min(8,Math.floor(length/100)));
    const radii=[...new Set([local,...(length>=600?[Math.min(64,Math.floor(length/30))]:[])])];
    for(const radius of radii)for (const resistance of [true,false]) {
    const minSpan = Math.max(radius * 3, Math.floor(length * .04));
    const values = resistance ? high : low, sign = resistance ? 1 : -1;
    const detected = (resistance ? pivothigh : pivotlow)(values,radius,radius);
    const pivots: Pivot[] = [];
    for (let i=from+radius; i<n-radius; i++) {
      if (!Number.isFinite(detected[i])) continue;
      let left = 0, right = 0;
      for (let j=1; j<=radius; j++) {
        left = Math.max(left, sign*(values[i]-values[i-j]));
        right = Math.max(right, sign*(values[i]-values[i+j]));
      }
      const strength = Math.min(left,right) / volatility[i];
      if (strength >= .4) pivots.push({index:i,strength});
    }
    // Keep major pivots distributed through the whole window, not just recent peaks.
    const buckets=new Map<number,Pivot>();
    for(const pivot of pivots){const bucket=Math.min(7,Math.floor((pivot.index-from)/length*8)),prior=buckets.get(bucket);
      if(!prior||pivot.strength>prior.strength)buckets.set(bucket,pivot);
    }
    const anchors = [...new Set([...pivots.slice(-12), ...[...pivots].sort((a,b) => b.strength-a.strength || b.index-a.index).slice(0,12),...buckets.values()])]
      .sort((a,b) => a.index-b.index);
    for (let a=0; a<anchors.length; a++) for (let b=a+1; b<anchors.length; b++) {
      const first=anchors[a], second=anchors[b], start=first.index, end=second.index, span=end-start;
      if (span < minSpan) continue;
      const slope = (values[end]-values[start]) / (positions[end]-positions[start]);
      const at = (x:number) => values[start] + slope*(x-positions[start]);
      const price = options.logarithmic ? Math.exp(at(positions[n-1]))-offset : at(positions[n-1]);
      if (!Number.isFinite(price) || price <= 0) continue;
      let clean = true, wickCuts = 0;
      for (let i=start; i<=end+radius; i++) {
        const line = at(positions[i]), wick = sign*(values[i]-line);
        if (sign*(close[i]-line) > tolerance[i] || wick > tolerance[i]*3) { clean=false;break; }
        if (wick > tolerance[i]) wickCuts++;
      }
      if (!clean || wickCuts > Math.max(2,span*.05)) continue;

      let firstBreak: number | undefined, broken: number | undefined, beyond = 0, returned = 0;
      for (let i=end+radius+1; i<n; i++) {
        const distance = sign*(close[i]-at(positions[i]));
        beyond = distance > tolerance[i] ? beyond+1 : 0;
        returned = distance < -tolerance[i] ? returned+1 : 0;
        if (beyond === 2) { broken=i; firstBreak??=i; }
        if (returned === 2) broken=undefined;
      }
      const distance = sign*(close[n-1]-at(positions[n-1])) / volatility[n-1];
      // Discard failed or stale breaks and distant levels. Wicks alone never count as a break.
      if (firstBreak !== undefined && (broken === undefined || beyond < 2 || n-1-broken > Math.max(12,Math.min(length,1500)*.3))) continue;
      if (Math.abs(distance) > (broken === undefined ? 6 : 12)) continue;
      const touchEnd = (firstBreak ?? n)-radius-1;
      const touches: number[] = [];
      for (const pivot of pivots) {
        const i=pivot.index;
        if (i < start || i > touchEnd || i-(touches.at(-1)??-Infinity) < radius*2) continue;
        if (Math.abs(values[i]-at(positions[i])) <= tolerance[i]) touches.push(i);
      }
      // Two-point lines need a substantial span and prominent anchors; prefer extra touches.
      if (touches.length < 2 || touches.length === 2 && (span < Math.max(20,length*.2) || Math.min(first.strength,second.strength) < .8)) continue;
      const kind = resistance ? broken === undefined ? 'resistance' : 'upside-break' : broken === undefined ? 'support' : 'downside-break';
      const lastTouch = touches.at(-1)!;
      if (broken === undefined && n-1-lastTouch > length*.5) continue;
      const score = (resistance ? broken === undefined ? 100 : 200 : broken === undefined ? 50 : 40) +
        Math.min(touches.length,6)*6 + span/length*15 + Math.log2(1+span)*3 + Math.min(first.strength+second.strength,6) +
        ((broken??lastTouch)-from)/length*10 - wickCuts*.5 - Math.abs(distance);
      candidates.push({kind,resistance,at,start,span,score,touches:touches.length,
        ...(broken === undefined ? {} : {brokenAt:bars[broken].time}),
        points:[start,end].map(i => ({time:bars[i].time,price:resistance?bars[i].high:bars[i].low,snap:resistance?'high':'low'})) as [ChartPoint,ChartPoint]});
    }
  }
  }
  candidates.sort((a,b) => b.score-a.score || b.start-a.start);
  const selected: Candidate[] = [];
  const duplicate=(candidate:Candidate,line:Candidate)=>{
    const start=Math.max(line.start,candidate.start);
    return Math.abs(line.at(positions[start])-candidate.at(positions[start]))<=volatility[start]&&
      Math.abs(line.at(positions[n-1])-candidate.at(positions[n-1]))<=volatility[n-1];
  };
  for (const candidate of candidates) {
    if (selected.filter(line => line.resistance === candidate.resistance).length >= (candidate.resistance ? 3 : 2)) continue;
    // Nearby parallel lines share one representative, even if they use different anchor pairs.
    if (selected.some(line => duplicate(candidate,line))) continue;
    selected.push(candidate);
    if (selected.length === AUTO_TRENDLINE_LIMIT) break;
  }
  // A clean, repeatedly tested long resistance can share the chart with shorter
  // breaks instead of losing every slot to the most recent cluster of swings.
  const resistance=selected.filter(line=>line.resistance),span=Math.max(0,...resistance.map(line=>line.span));
  const broad=candidates.find(line=>line.resistance&&line.touches>=3&&line.span>=Math.max(n*.25,span*2)&&!selected.some(other=>duplicate(line,other)));
  if(broad){
    if(resistance.length>=3)selected.splice(selected.indexOf(resistance.at(-1)!),1);
    if(selected.length<AUTO_TRENDLINE_LIMIT)selected.push(broad);
    selected.sort((a,b)=>b.score-a.score||b.start-a.start);
  }
  return selected.map(({kind,points,touches,brokenAt}) => ({kind,points,touches,...(brokenAt === undefined ? {} : {brokenAt})}));
}

export const autoTrendlineStyle: Record<AutoTrendlineKind,{color:string;label:string;short:string}> = {
  resistance:{color:'#d97706',label:'Resistance',short:'R'},
  'upside-break':{color:'#00897b',label:'Resistance · upside break',short:'R ↑'},
  support:{color:'#2962ff',label:'Support',short:'S'},
  'downside-break':{color:'#d82d43',label:'Support · downside break',short:'S ↓'},
};

/** Moving a generated line or changing its geometry makes it a manual drawing.
 * Its old break classification no longer applies, and future scans must keep it. */
export function preserveEditedTrendlines(before: readonly Drawing[], after: Drawing[]): Drawing[] {
  const generated = new Map(before.filter(d=>d.autoTrendline).map(d=>[d.id,d]));
  return after.map(d=>{
    const old=generated.get(d.id);
    if(!old||!d.autoTrendline)return d;
    const moved=d.scale!==old.scale||d.points.length!==old.points.length||d.points.some((p,i)=>p.time!==old.points[i].time||p.price!==old.points[i].price);
    return moved?{...d,autoTrendline:undefined,text:undefined}:d;
  });
}
