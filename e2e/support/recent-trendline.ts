import type { Candle } from '../../src/charting/types';

/** Synthetic daily lower-high rebounds over one month, after a much longer history.
 * This exercises the IBIT screenshot's pattern; it is not reconstructed IBIT data. */
export function recentTrendline(end=Date.parse('2026-09-17T04:00:00Z')/1000,broken=true,count=400):Candle[]{
  const times:number[]=[];
  for(let time=end;times.length<count;time-=86400){const day=new Date(time*1000).getUTCDay();if(day!==0&&day!==6)times.push(time);}
  times.reverse();
  return times.map((time,i)=>{
    const x=i-(count-22),ceiling=42-x*.65;
    const high=x>=0?ceiling-2.2*(1-Math.cos((x-4)*Math.PI*2/11))
      :80-42*i/(count-23)+2*Math.sin(i/12)*Math.sin(Math.PI*i/(count-23));
    const close=x>=20&&broken?ceiling+1:high-.4;
    return {time,open:close-.15,close,high:x>=20&&broken?close+.4:high,low:close-.8,volume:1000};
  });
}
