import { useEffect, useMemo, useRef } from 'preact/hooks';
import { isCryptoPair } from '../core/chart-symbol';
import { isIndex, isObservation, reference } from '../core/reference';
import type { Quote } from '../core/types';
import type { Market, MarketModel } from '../market/service';
import { liveCandle, matchPeriods, regularCandle } from '../charting/data';
import { alertBarTime, freshAlertQuote, trendlinePrice, TrendlineCrossings } from '../charting/trendline-alerts';
import { INTERVALS, type ChartAlert, type TrendlineAlert } from '../charting/workspace';
import { useChartHistory } from './chart-history';

interface Props {
  market: Market; model: MarketModel; alerts: ChartAlert[];
  fire: (alert: TrendlineAlert, price: number) => void;
  status: (statuses: Record<string,string>) => void;
}

export function TrendlineAlerts(props: Props) {
  const groups=new Map<string,TrendlineAlert[]>();
  for (const alert of props.alerts) if (alert.kind==='trendline'&&!alert.triggeredAt) {
    const key=JSON.stringify([alert.symbol,alert.line.timeframe,alert.line.compare]);
    groups.set(key,[...groups.get(key)??[],alert]);
  }
  return <>{[...groups].map(([key,alerts])=><TrendlineWatch key={key} {...props} alerts={alerts}/>)}</>;
}

function TrendlineWatch({market,model,alerts,fire,status}: Omit<Props,'alerts'> & {alerts: TrendlineAlert[]}) {
  const {symbol,line:{timeframe,compare}}=alerts[0];
  const comparison=useChartHistory(market,model,compare,timeframe);
  const primary=useChartHistory(market,model,symbol,timeframe,comparison.loadOlder);
  const quote=model.quotes[symbol],interval=INTERVALS.find(t=>t.value===timeframe)!.seconds;
  const history=useMemo(()=>liveCandle(primary.history,quote,timeframe),[primary.history,quote,timeframe]);
  const oldest=Math.min(...alerts.flatMap(a=>a.line.points.map(p=>p.time)));
  const tracker=useRef(new TrendlineCrossings()),published=useRef<Record<string,string>>({});
  // An alert must have the complete bar spacing between its anchors before it can watch.
  useEffect(()=>{
    if(primary.ready&&!primary.loadingOlder&&primary.moreHistory&&primary.history[0]?.time>oldest)void primary.loadOlder();
  },[oldest,primary.ready,primary.loadingOlder,primary.moreHistory,primary.history,primary.loadOlder]);
  useEffect(()=>{
    if(compare&&comparison.ready&&!comparison.loadingOlder&&comparison.moreHistory&&comparison.history[0]?.time>oldest)void comparison.loadOlder();
  },[oldest,compare,comparison.ready,comparison.loadingOlder,comparison.moreHistory,comparison.history,comparison.loadOlder]);
  useEffect(()=>{
    const statuses:Record<string,string>={},now=Date.now();
    tracker.current.retain(new Set(alerts.map(a=>a.id)));
    for (const alert of alerts) {
      let state='Watching',price:number|undefined;
      let priceAt: ((quote: Quote) => number | undefined) | undefined;
      const earliest=Math.min(...alert.line.points.map(p=>p.time));
      const regularOnly=!isCryptoPair(symbol)&&!reference(symbol)&&!alert.line.extended&&interval<86400;
      if(primary.error||compare&&comparison.error)state='Candle data unavailable';
      else if(!primary.ready||compare&&!comparison.ready)state='Loading candles';
      else if(primary.history[0]?.time>earliest)state=primary.moreHistory?'Loading earlier anchors':'Earlier anchors unavailable';
      else if(compare&&comparison.moreHistory&&comparison.history[0]?.time>earliest)state='Loading earlier anchors';
      else if(!freshAlertQuote(quote,now)||!['ready','subscribing'].includes(model.status))state='Waiting for live price';
      else if(regularOnly&&!regularCandle({time:Date.parse(quote.timestamp)/1000}))state='Outside regular session';
      else {
        const bars=regularOnly?history.filter(regularCandle):history;
        const barTime=alertBarTime(quote,timeframe,bars);
        let other=comparison.history;
        if(compare)other=isObservation(symbol)||isObservation(compare)?matchPeriods(bars,other,timeframe)
          :other.filter(b=>(isCryptoPair(compare)||isIndex(compare)||alert.line.extended||interval>=86400||regularCandle(b))&&b.time<=(bars.at(-1)?.time??-Infinity));
        const real=[...new Set([...bars,...other].map(b=>b.time))].sort((a,b)=>a-b);
        const times=real.concat(alert.line.future.filter(t=>t>(real.at(-1)??Infinity)));
        if(barTime===undefined)state='Waiting for current bar';
        else if(Math.min(...alert.line.points.map(p=>p.time))<(real[0]??Infinity))
          state=primary.moreHistory?'Loading earlier anchors':'Earlier anchors unavailable';
        else {
          priceAt=sample=>{
            const time=alertBarTime(sample,timeframe,bars);
            return time===undefined?undefined:trendlinePrice(alert.line,times,time);
          };
          price=priceAt(quote);
          if(price===undefined)state='Line outside valid price range';
        }
      }
      if(state!=='Watching'||price===undefined||!priceAt||!quote)tracker.current.reset(alert.id);
      else if(tracker.current.update(alert,quote,priceAt,now))fire(alert,price);
      statuses[alert.id]=state;
    }
    if(JSON.stringify(statuses)!==JSON.stringify(published.current)){
      published.current=statuses;status(statuses);
    }
  },[alerts,history,quote,primary.ready,primary.error,primary.moreHistory,comparison.ready,comparison.error,comparison.history,model.status,interval,symbol,compare,timeframe,fire,status]);
  return null;
}
