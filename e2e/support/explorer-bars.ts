import type { Bar } from '../../src/core/types';
import { calendarTimeToUtc } from '../../src/core/exchange-session';
import type { ExplorerSession, ExplorerSnapshot, ExplorerTimeframe } from '../../src/explorer/types';

export const EXPLORER_NOW=Date.parse('2026-09-17T20:01:00Z');
export function explorerBars(timeframe:ExplorerTimeframe='1Hour',flat=false){
  const sessions:ExplorerSession[]=[];
  for(let i=0;i<600;i++){
    const date=new Date(EXPLORER_NOW-i*86400_000),day=date.getUTCDay();
    if(day===0||day===6)continue;
    const iso=date.toISOString().slice(0,10);
    sessions.unshift({date:iso,open:calendarTimeToUtc(iso,'09:30'),close:calendarTimeToUtc(iso,'16:00')});
  }
  const times=sessions.flatMap(session=>timeframe==='1Day'?[calendarTimeToUtc(session.date,'00:00')]
    :Array.from({length:6},(_,i)=>calendarTimeToUtc(session.date,`${10+i}:00`))).slice(-117);
  const bars:Bar[]=times.map((time,i)=>{
    const x=i+15,ceiling=120-x*.14,high=ceiling-3*(1-Math.cos((x-12)*Math.PI*2/30));
    const close=i>=112?ceiling+.5:high-.4;
    return flat?{t:new Date(time).toISOString(),o:100,h:100.2,l:99.8,c:100,v:1000}
      :{t:new Date(time).toISOString(),o:close-.1,c:close,h:i>=112?close+.4:high,l:close-.6,v:1000};
  });
  const price=bars.at(-1)!.c;
  const snapshot:ExplorerSnapshot={price,priceAt:EXPLORER_NOW-60_000,bid:price-.01,ask:price+.01,quoteAt:EXPLORER_NOW-30_000,
    daily:{t:'2026-09-17T04:00:00Z',o:price,h:price+1,l:price-1,c:price,v:500000},
    previous:{t:'2026-09-16T04:00:00Z',o:price,h:price+1,l:price-1,c:price,v:400000}};
  return {bars,sessions,snapshot};
}
