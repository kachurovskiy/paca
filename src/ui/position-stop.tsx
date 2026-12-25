import { useEffect, useRef, useState } from 'preact/hooks';
import type { Session } from '../app/session';
import type { Candle, Position } from '../core/types';
import { manualMarketError, manualReferencePrice, regularOrderQueued } from '../trading/order-session';
import { OrderSessionNotice } from './order-session-notice';
import { LiveTradingToggle } from './live-trading-toggle';
import { previewManual, type ManualOrder } from '../trading/manual-order';
import { hasOrderConflict } from '../trading/order-conflicts';
import { suggestPositionStop } from '../trading/position-stop';
import { chartPrice, money, number, useFeature } from './hooks';

export function PositionStop({session,position,close,notice,recommendation,reviewOrders,inline=false}:{session:Session;position:Position;close:()=>void;notice:(message:string)=>void;
  recommendation?:{price:number;reason:string;asOf:string};reviewOrders?:()=>void;inline?:boolean}) {
  const portfolio=useFeature(session.portfolio),trading=useFeature(session.trading),market=useFeature(session.market);
  const [bars,setBars]=useState<readonly Candle[]>([]),[loading,setLoading]=useState(true),[now,setNow]=useState(Date.now);
  const [stop,setStop]=useState(()=>String(recommendation?.price??suggestPositionStop(position.side,session.market.model.quotes[position.symbol]?.price??position.currentPrice,[])?.price??''));
  const [duration,setDuration]=useState<'day'|'gtc'>(Number.isInteger(position.qty)?'gtc':'day');
  const [busy,setBusy]=useState(false),[error,setError]=useState('');
  const edited=useRef(!!recommendation),prefilled=useRef(stop?'percent':''),sending=useRef(false),command=useRef(crypto.randomUUID());
  const side=position.side==='long'?'sell':'buy',qty=Math.abs(position.qty);
  const price=market.quotes[position.symbol]?.price??position.currentPrice;
  const suggestion=suggestPositionStop(position.side,price,bars,now);
  useEffect(()=>{
    const subscription=session.market.candles.subscribe(position.symbol,'1Day',state=>{setBars(state.bars);setLoading(state.loading);});
    const timer=setInterval(()=>setNow(Date.now()),1000);
    return ()=>{subscription.stop();clearInterval(timer);};
  },[session,position.symbol]);
  useEffect(()=>{
    if(!edited.current&&suggestion&&prefilled.current!==suggestion.basis){setStop(String(suggestion.price));prefilled.current=suggestion.basis;}
  },[suggestion?.price,suggestion?.basis]);
  const draft:ManualOrder={symbol:position.symbol,intent:'close',closeAll:true,side,type:'stop',quantity:qty,stopPrice:Number(stop),timeInForce:duration,extendedHours:false};
  const current=portfolio.positions.find(p=>p.symbol===position.symbol);
  const executionQuote=session.market.quote(position.symbol),lastTrade=session.market.lastTrade(position.symbol);
  const conflict=hasOrderConflict(draft,current,portfolio.orders,price);
  const preview=previewManual(draft,portfolio.account,current,{price:manualReferencePrice(executionQuote,current,portfolio.clock,now,lastTrade)},0,session.environment);
  const blocked=session.environment==='live'&&!trading.liveArmed?'Enable live trading to submit this stop.'
    :!current||current.side!==position.side||Math.abs(current.qty)!==qty||current.avgEntryPrice!==position.avgEntryPrice?'Position changed. Reopen this ticket to use the current holding.'
    :conflict?'Resolve this symbol’s working orders before adding a stop.'
    :preview.error??manualMarketError(preview.request,portfolio.clock,executionQuote,current,session.market.ready(),now,lastTrade);
  const submit=async()=>{
    if(sending.current||blocked)return;sending.current=true;setBusy(true);setError('');
    try{
      const result=await session.trading.submitManual(command.current,draft);
      notice(result.error??`${position.symbol}: ${side==='sell'?'Sell':'Buy'} stop for ${number(result.order?.qty??qty)} shares at ${chartPrice(position.symbol,Number(stop))} — ${result.order?.status??result.status}.`);
      if(['acknowledged','resolved','uncertain'].includes(result.status)){close();await session.portfolio.refresh();}
      else {command.current=crypto.randomUUID();setError(result.error??'The stop was not submitted.');}
    }catch(error){setError(error instanceof Error?error.message:'Could not submit the stop.');}
    finally{sending.current=false;setBusy(false);}
  };
  return <div class={inline?'position-action-ticket':'modal-backdrop'}><form class={`panel ${inline?'inline-position-ticket':'connect-dialog'}`} role={inline?'form':'dialog'} aria-modal={inline?undefined:'true'} aria-label={`Add stop for ${position.symbol}`}
    onKeyDown={e=>{if(e.key==='Escape'&&!busy)close();}} onSubmit={e=>{e.preventDefault();void submit();}}>
    <h2>Add stop · {position.symbol}</h2>
    {recommendation&&<p class="trade-help">AI suggestion · Daily candles through {recommendation.asOf}: {recommendation.reason} Review the price before submitting.</p>}
    <p>{side==='sell'?'Sell':'Buy to cover'} {number(qty)} shares if the stop triggers. {regularOrderQueued(portfolio.clock,now)?'Last known':'Current'} price {chartPrice(position.symbol,price)}.</p>
    <label>Stop price<input autoFocus aria-label="Stop price" required disabled={busy} type="number" min="0.0001" step="0.0001" value={stop}
      onInput={e=>{edited.current=true;setStop(e.currentTarget.value);}}/></label>
    <p class="trade-help">{loading?'Loading daily candles for a volatility-based suggestion…':suggestion?.basis==='atr'
      ?`${recommendation?'Alternative':'Suggestion'}: two times the 14-day average true range from the current price, using completed daily candles.`
      :`${recommendation?'Alternative':'Suggestion'}: 5% from the current price; recent daily history is unavailable or unsuitable.`}</p>
    {suggestion&&<button type="button" class="text-button" disabled={busy} onClick={()=>{edited.current=true;setStop(String(suggestion.price));}}>{recommendation?'Use alternative':'Use suggested'} {chartPrice(position.symbol,suggestion.price)}</button>}
    <label>Duration<select aria-label="Stop duration" disabled={busy} value={duration} onChange={e=>setDuration(e.currentTarget.value as 'day'|'gtc')}>
      <option value="gtc" disabled={!Number.isInteger(qty)}>GTC</option><option value="day">Day</option></select></label>
    {!Number.isInteger(qty)&&<p class="trade-help">Fractional holdings use Day; the stop expires at the end of the session.</p>}
    {!preview.error&&<p>Price distance: {chartPrice(position.symbol,Math.abs(price-Number(stop)))} ({(Math.abs(price-Number(stop))/price*100).toFixed(1)}%) · {money(Math.abs(price-Number(stop))*qty)} across {number(qty)} shares.</p>}
    <p class="trade-help">Stops trigger during regular hours. The execution price can differ from the stop price.</p>
    <OrderSessionNotice clock={portfolio.clock} now={now}/>
    {side==='buy'&&<p class="trade-help">Alpaca may convert buy stops to stop-limit orders. A gap above that limit can leave the short position open.</p>}
    {blocked&&<p role="status">{blocked}</p>}{error&&<p role="alert">{error}</p>}
    {inline&&session.environment==='live'&&<LiveTradingToggle session={session}/>}
    {conflict&&reviewOrders&&<button type="button" disabled={busy} onClick={reviewOrders}>Review working orders</button>}
    <div class="dialog-actions"><button class="primary" disabled={busy||!!blocked}>{busy?'Submitting…':'Submit stop'}</button><button type="button" disabled={busy} onClick={close}>Cancel</button></div>
  </form></div>;
}
