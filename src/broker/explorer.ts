import { validSymbol } from '../core/stock';
import { calendarTimeToUtc } from '../core/exchange-session';
import { orderedBars, validatedBarTime } from '../core/bar-history';
import type { Bar } from '../core/types';
import type { ExplorerAsset, ExplorerReads, ExplorerSession, ExplorerSnapshot, ExplorerTimeframe } from '../explorer/types';

type Request = (path:string,options:{data?:boolean;signal:AbortSignal})=>Promise<unknown>;
const object=(value:unknown):Record<string,unknown>=>value&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:{};
const positive=(value:unknown)=>typeof value==='number'&&Number.isFinite(value)&&value>0?value:null;
const time=(value:unknown)=>typeof value==='string'&&Number.isFinite(Date.parse(value))?Date.parse(value):null;
function bar(value:unknown):Bar|undefined{
  const b=object(value),result={t:b.t,o:b.o,h:b.h,l:b.l,c:b.c,v:b.v} as Bar;
  const vwap=positive(b.vw);
  if(vwap!==null)result.vw=vwap;
  return validatedBarTime(result)===null?undefined:result;
}

/** Read-only scan traffic, paced independently of the trading connection.
 * SIP snapshots rank the full eligible universe; the most-actives API caps at 100.
 * https://docs.alpaca.markets/us/reference/mostactives-1
 * https://docs.alpaca.markets/us/reference/stockbars */
export class ExplorerApi implements ExplorerReads {
  private nextRequest=0;
  constructor(private readonly request:Request,private readonly spacing=350){}
  private async read(path:string,data:boolean,signal:AbortSignal){
    const now=performance.now(),wait=Math.max(0,this.nextRequest-now);this.nextRequest=now+wait+this.spacing;
    if(signal.aborted)throw new DOMException('Scan cancelled.','AbortError');
    if(wait)await new Promise<void>((resolve,reject)=>{
      const abort=()=>{clearTimeout(timer);signal.removeEventListener('abort',abort);reject(new DOMException('Scan cancelled.','AbortError'));};
      const timer=setTimeout(()=>{signal.removeEventListener('abort',abort);resolve();},wait);
      signal.addEventListener('abort',abort,{once:true});
    });
    return this.request(path,{data,signal});
  }
  async assets(signal:AbortSignal):Promise<ExplorerAsset[]>{
    const data=await this.read('/v2/assets?asset_class=us_equity&status=active',false,signal);
    if(!Array.isArray(data))throw new Error('Instrument catalog unavailable.');
    const assets=new Map<string,ExplorerAsset>();
    for(const value of data){const a=object(value);
      if(validSymbol(a.symbol)&&a.class==='us_equity'&&a.status==='active'&&a.tradable===true&&a.exchange!=='OTC')
        assets.set(a.symbol,{symbol:a.symbol,name:typeof a.name==='string'?a.name.slice(0,200):a.symbol});
    }
    return [...assets.values()];
  }
  async snapshots(symbols:string[],signal:AbortSignal){
    const tickers=[...new Set(symbols)];
    if(!tickers.length)return {};
    if(tickers.length>200||!tickers.every(validSymbol))throw new Error('Invalid volume snapshot batch.');
    const data=await this.read('/v2/stocks/snapshots?'+new URLSearchParams({symbols:tickers.join(','),feed:'sip'}),true,signal);
    if(!data||typeof data!=='object'||Array.isArray(data))throw new Error('Volume snapshots unavailable.');
    const values=object(data),result:Record<string,ExplorerSnapshot>={};
    for(const symbol of tickers){
      if(!Object.hasOwn(values,symbol))continue;
      const snapshot=object(values[symbol]),trade=object(snapshot.latestTrade),quote=object(snapshot.latestQuote);
      result[symbol]={price:positive(trade.p),priceAt:time(trade.t),bid:positive(quote.bp),ask:positive(quote.ap),quoteAt:time(quote.t),
        daily:bar(snapshot.dailyBar),previous:bar(snapshot.prevDailyBar)};
    }
    return result;
  }
  async calendar(start:string,end:string,signal:AbortSignal):Promise<ExplorerSession[]>{
    const data=await this.read('/v2/calendar?'+new URLSearchParams({start,end}),false,signal);
    if(!Array.isArray(data))throw new Error('Market calendar unavailable.');
    const sessions=new Map<string,ExplorerSession>();
    for(const value of data){const s=object(value);
      if(typeof s.date!=='string'||s.date<start||s.date>end||typeof s.open!=='string'||typeof s.close!=='string')throw new Error('Invalid market calendar.');
      const open=calendarTimeToUtc(s.date,s.open),close=calendarTimeToUtc(s.date,s.close);
      if(close<=open)throw new Error('Invalid market session.');
      const session:ExplorerSession={date:s.date,open,close};
      for(const [field,key] of [['session_open','extendedOpen'],['session_close','extendedClose']] as const){
        if(s[field]==null)continue;
        const value=s[field];
        if(typeof value!=='string'||!/^\d{4}$/.test(value))throw new Error('Invalid extended market session.');
        session[key]=calendarTimeToUtc(s.date,`${value.slice(0,2)}:${value.slice(2)}`);
      }
      if((session.extendedOpen??open)>open||(session.extendedClose??close)<close)throw new Error('Invalid extended market session.');
      sessions.set(s.date,session);
    }
    return [...sessions.values()].sort((a,b)=>a.open-b.open);
  }
  async bars(symbols:string[],timeframe:ExplorerTimeframe,start:string,end:string,signal:AbortSignal){
    const tickers=[...new Set(symbols)];
    if(!tickers.length)return {};
    if(tickers.length>20||!tickers.every(validSymbol)||!['1Hour','1Day'].includes(timeframe)||!Number.isFinite(Date.parse(start))||!Number.isFinite(Date.parse(end)))throw new Error('Invalid explorer history request.');
    const query=new URLSearchParams({symbols:tickers.join(','),timeframe,start,end,feed:'sip',adjustment:'split',sort:'asc',limit:'10000'});
    const collected=new Map(tickers.map(symbol=>[symbol,new Map<number,Bar>()])),tokens=new Set<string>();
    for(let page=0;;page++){
      const data=object(await this.read('/v2/stocks/bars?'+query,true,signal));
      if(!data.bars||typeof data.bars!=='object'||Array.isArray(data.bars))throw new Error('Explorer candle history unavailable.');
      const groups=object(data.bars);
      for(const symbol of tickers){
        if(groups[symbol]!=null&&!Array.isArray(groups[symbol]))throw new Error('Invalid explorer candle history.');
        for(const raw of Array.isArray(groups[symbol])?groups[symbol]:[]){const value=bar(raw);
          if(value){const at=Date.parse(value.t);if(at>=Date.parse(start)&&at<=Date.parse(end))collected.get(symbol)!.set(at,value);}
        }
      }
      if(!data.next_page_token)break;
      const token=data.next_page_token;
      if(typeof token!=='string'||tokens.has(token)||page>=99)throw new Error('Explorer history pagination did not complete.');
      tokens.add(token);query.set('page_token',token);
    }
    return Object.fromEntries([...collected].map(([symbol,bars])=>[symbol,orderedBars(bars)]));
  }
}
