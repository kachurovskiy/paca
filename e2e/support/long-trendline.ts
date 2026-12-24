import type { Candle } from '../../src/charting/types';

/** Six months of weekday extended-session hours with four broad resistance peaks. */
export function longTrendline(end=Date.parse('2026-09-17T19:00:00Z')/1000,regular=false):Candle[]{
  const times:number[]=[],count=regular?781:2601;
  for(let time=end;times.length<count;time-=3600){
    const date=new Date(time*1000),day=date.getUTCDay();
    if(day!==0&&day!==6&&date.getUTCHours()<20&&(!regular||date.getUTCHours()>=14))times.push(time);
  }
  times.reverse();
  return times.map((time,i)=>{
    const x=i*2600/(count-1),ceiling=60-x*.002,high=ceiling-6*(1-Math.cos((x-100)*Math.PI*2/700));
    const close=x>=2595?ceiling+.18:x>=2500?ceiling-.14:high-.05;
    return {time,open:close-.03,close,high:x>=2500?close+.05:high,low:close-.10,volume:1000};
  });
}
