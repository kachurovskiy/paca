import { pivothigh, pivotlow } from './indicators';
import type { Candle, ChartPoint } from './types';
import type { AutoTrendlineKind, Drawing } from './workspace';

export const AUTO_TRENDLINE_LIMIT = 3;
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
  lastTouch: number;
  slope: number;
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
  const high = bars.map(b => transform(b.high)), low = bars.map(b => transform(b.low)), close = bars.map(b => transform(b.close)), open=bars.map(b=>transform(b.open));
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
  // Daily month-long structures must compete alongside hourly and multi-month ones.
  // Windowed searches and wrong-side area / fit-error ranking are ideas also used by
  // https://github.com/GregoryMorse/trendln; this implementation keeps wick anchors.
  const windows=[...new Set([40,100,300,1500,n].map(length=>Math.min(n,length)))];
  const extrema=new Map<string,number[]>();
  for(const length of windows){
    const from=n-length,local=Math.max(2,Math.min(8,Math.floor(length/100)));
    // Rounded highs can be weak over a few candles but prominent over a swing.
    // Include an intermediate radius inside each window instead of requiring a longer history.
    const radii=[...new Set([local,...(local===2?[3]:[]),local*2,...(length>=600?[Math.min(64,Math.floor(length/30))]:[])])];
    for(const radius of radii)for (const resistance of [true,false]) {
    const minSpan = Math.max(radius * 3, Math.floor(length * .04));
    const values = resistance ? high : low, sign = resistance ? 1 : -1;
    const key=`${resistance}:${radius}`;
    let detected=extrema.get(key);
    if(!detected){detected=(resistance?pivothigh:pivotlow)(values,radius,radius);extrema.set(key,detected);}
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
      let clean = true, wickCuts = 0, excursion = 0;
      for (let i=start; i<=end+radius; i++) {
        const line = at(positions[i]), wick = sign*(values[i]-line);
        const body=resistance?Math.max(open[i],close[i]):Math.min(open[i],close[i]);
        if (sign*(body-line) > tolerance[i] || wick > tolerance[i]*3) { clean=false;break; }
        if (wick > tolerance[i]) wickCuts++;
        if (i<=end) excursion += Math.max(0,resistance?line-low[i]:high[i]-line);
      }
      if (!clean || wickCuts > Math.max(2,span*.05)) continue;

      let broken: number | undefined, beyond = 0, returned = 0, failed=false;
      for (let i=end+radius+1; i<n; i++) {
        const distance = sign*(close[i]-at(positions[i]));
        beyond = distance > tolerance[i] ? beyond+1 : 0;
        returned = distance < -tolerance[i] ? returned+1 : 0;
        if (beyond === 2 && broken===undefined) broken=i;
        // A failed break retires this formation. A later re-break needs new anchors.
        if (broken!==undefined && returned===2) {failed=true;break;}
      }
      // A months-long ceiling can remain relevant above a quiet hourly rebound.
      // Use the formation's typical depth as well as today's candle volatility.
      const relevance = broken===undefined ? Math.max(volatility[n-1],excursion/(span+1)*.25) : volatility[n-1];
      const distance = sign*(close[n-1]-at(positions[n-1])) / relevance;
      // Discard failed or stale breaks and distant levels. Wicks alone never count as a break.
      if (failed || broken!==undefined && (beyond<2 || n-1-broken>Math.max(6,Math.min(40,span*.5)))) continue;
      if (Math.abs(distance) > (broken === undefined ? 6 : 12)) continue;
      const touchEnd = (broken ?? n)-radius-1;
      const touches: number[] = [];
      for (const pivot of pivots) {
        const i=pivot.index;
        if (i < start || i > touchEnd || i-(touches.at(-1)??-Infinity) < radius*2) continue;
        if (Math.abs(values[i]-at(positions[i])) <= tolerance[i]) touches.push(i);
      }
      // Two-point lines need a substantial span and prominent anchors; prefer extra touches.
      if (touches.length < 2 || touches.length === 2 && (span < Math.max(radius*3,length*.2) || Math.min(first.strength,second.strength) < .8)) continue;
      const kind = resistance ? broken === undefined ? 'resistance' : 'upside-break' : broken === undefined ? 'support' : 'downside-break';
      const lastTouch = touches.at(-1)!;
      if (broken === undefined && n-1-lastTouch > Math.max(12,span*.75)) continue;
      // Check the whole life before a break, not just the first two anchors.
      // A rare overshoot is acceptable; a line repeatedly slicing candles is not.
      const formationEnd=broken===undefined?n-1:broken-2,formationBars=formationEnd-start+1;
      let wickArea=0,bodyArea=0,cuts=0;
      for(let i=start;i<=formationEnd;i++){
        const line=at(positions[i]),body=resistance?Math.max(open[i],close[i]):Math.min(open[i],close[i]);
        const wick=Math.max(0,sign*(values[i]-line)-tolerance[i])/volatility[i];
        wickArea+=wick;bodyArea+=Math.max(0,sign*(body-line)-tolerance[i])/volatility[i];
        if(wick>0)cuts++;
      }
      wickArea/=formationBars;bodyArea/=formationBars;
      if(wickArea>.08||bodyArea>.025||cuts>Math.max(2,formationBars*.1))continue;
      // Volatility-normalized touch residuals and extrapolation uncertainty prevent
      // imprecise, tightly clustered anchors from winning on their age alone.
      const center=touches.reduce((sum,i)=>sum+positions[i],0)/touches.length;
      const spread=touches.reduce((sum,i)=>sum+(positions[i]-center)**2,0);
      const error=Math.sqrt(touches.reduce((sum,i)=>sum+((values[i]-at(positions[i]))/volatility[i])**2,0)/touches.length);
      const uncertainty=(error+.05)*Math.sqrt(1+(positions[n-1]-center)**2/spread);
      if(uncertainty>1)continue;
      const age=n-1-(broken??lastTouch);
      const score = (resistance?80:60)+(broken===undefined?0:20*Math.exp(-age/12)) +
        Math.min(touches.length,6)*8+Math.log2(1+span)*2+Math.min(first.strength+second.strength,6)+
        30*Math.sqrt(span/n)+(resistance&&slope<0?8:0)+
        10*Math.exp(-age/Math.max(5,span*.3))-wickArea*80-bodyArea*160-error*12-uncertainty*4-Math.abs(distance)*2;
      candidates.push({kind,resistance,at,start,span,lastTouch,slope,score,touches:touches.length,
        ...(broken === undefined ? {} : {brokenAt:bars[broken].time}),
        points:[start,end].map(i => ({time:bars[i].time,price:resistance?bars[i].high:bars[i].low,snap:resistance?'high':'low'})) as [ChartPoint,ChartPoint]});
    }
  }
  }
  candidates.sort((a,b) => b.score-a.score || b.start-a.start);
  const selected: Candidate[] = [];
  const duplicate=(candidate:Candidate,line:Candidate)=>{
    const start=Math.max(line.start,candidate.start);
    const horizon=Math.max(8,Math.min(line.span,candidate.span)),scale=Math.max(volatility[start],volatility[n-1]);
    // Several old anchors can fan into the same recent swing. One representative
    // is enough at a comparable horizon, even when those lines are not parallel.
    // A genuinely shorter local formation can still coexist with the broad line.
    const end=line.start+line.span,candidateEnd=candidate.start+candidate.span,touch=Math.floor((end+candidateEnd)/2);
    if(candidate.resistance===line.resistance&&Math.min(line.span,candidate.span)>=Math.max(line.span,candidate.span)*.35&&
      Math.abs(end-candidateEnd)<=Math.max(3,Math.min(line.span,candidate.span)*.12)&&
      Math.abs(line.at(positions[touch])-candidate.at(positions[touch]))<=Math.max(volatility[end],volatility[candidateEnd])*2)return true;
    // Wick noise can shift two otherwise equivalent fits by more than one ATR.
    // Keep distinct support/resistance boundaries separate in a tight channel.
    const separation=candidate.resistance===line.resistance?2:1;
    return Math.abs(line.at(positions[n-1])-candidate.at(positions[n-1]))<=volatility[n-1]*separation&&
      Math.abs(line.slope-candidate.slope)*(positions[n-1]-positions[Math.max(0,n-1-horizon)])<=scale*separation&&
      Math.abs(line.at(positions[start])-candidate.at(positions[start]))<=scale*separation;
  };
  const add=(candidate:Candidate|undefined)=>{
    if(!candidate||selected.length===AUTO_TRENDLINE_LIMIT)return;
    if(selected.filter(line=>line.resistance===candidate.resistance).length>=(candidate.resistance?2:1))return;
    // Nearby parallel lines share one representative, even if they use different anchor pairs.
    if(selected.some(line=>duplicate(candidate,line)))return;
    selected.push(candidate);
  };
  // A larger intact ceiling must not crowd a newly confirmed break out of the scan.
  add(candidates.find(line=>line.kind==='upside-break'));
  // Keep a well-tested broad resistance before filling the remaining local slots.
  // Both pass the same quality gates; neither is fabricated to fill a slot.
  add(candidates.find(line=>line.resistance&&line.span>=n*.25));
  add(candidates[0]);
  const recent=candidates.find(line=>line.resistance&&line.start>=n-100&&line.lastTouch>=n-13);
  add(recent);
  for(const candidate of candidates)add(candidate);
  selected.sort((a,b)=>b.score-a.score||b.start-a.start);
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
