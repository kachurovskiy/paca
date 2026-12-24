import type { Candle } from '../../src/charting/types';

/** Synthetic broad decline with a small rising rebound, inspired by the WULF screenshot.
 * These are generated test prices, not WULF market data. */
export function decliningTrend(end=Date.parse('2026-12-24T18:00:00Z')/1000): Candle[] {
  const count=2600,times:number[]=[];
  for(let time=end;times.length<count;time-=3600){
    const date=new Date(time*1000),hour=date.getUTCHours();
    if(date.getUTCDay()%6!==0&&hour>=8&&hour<24)times.push(time);
  }
  times.reverse();
  const turns=[[0,.35],[260,.2],[500,0],[790,.24],[1100,0],[1450,.24],[1800,0],[2010,.2],[2160,0],[2519,.25]];
  return times.map((time,i)=>{
    let high:number,close:number;
    if(i<2520){
      const right=turns.findIndex(([index])=>index>=i),b=turns[right],a=turns[Math.max(0,right-1)];
      const depth=a[1]+(b[1]-a[1])*(i-a[0])/Math.max(1,b[0]-a[0]);
      const ceiling=29*Math.exp(-(i-500)*.000453);
      const noise=.003*(1-Math.cos(i*.8))*Math.min(1,depth*100);
      high=ceiling*(1-depth-noise);close=high-.07;
    }else{
      const x=i-2520;close=9+x*.021+.4*Math.sin(x*Math.PI*2/32);
      high=close+.09;
    }
    return {time,open:close-.025,close,high,low:close-.1,volume:1000+300*Math.sin(i/9)**2};
  });
}
