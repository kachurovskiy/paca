import type { Drawing } from './workspace';
import type { AutoTrendlineKind } from '../analysis/auto-trendlines';
export * from '../analysis/auto-trendlines';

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
