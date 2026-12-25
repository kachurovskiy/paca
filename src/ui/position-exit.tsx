import { useEffect, useRef, useState } from 'preact/hooks';
import type { Session } from '../app/session';
import type { Position } from '../core/types';
import { previewManual, suggestedManualLimit, type ManualOrder } from '../trading/manual-order';
import { hasOrderConflict, stopsForFullClose } from '../trading/order-conflicts';
import { manualMarketError, manualReferencePrice } from '../trading/order-session';
import { OrderSessionNotice } from './order-session-notice';
import { LiveTradingToggle } from './live-trading-toggle';
import { number, useFeature } from './hooks';

export interface ExitRecommendation {quantity:number;price:number|null;reason:string;asOf:string}

export function PositionExit({session,position,close,notice,recommendation,reviewOrders,inline=false}:{session:Session;position:Position;close:()=>void;
  notice:(message:string)=>void;recommendation?:ExitRecommendation;reviewOrders?:()=>void;inline?:boolean}) {
  const portfolio=useFeature(session.portfolio),trading=useFeature(session.trading),market=useFeature(session.market);
  const [type,setType]=useState<'market'|'limit'>(recommendation?.price!=null?'limit':'market');
  const [limit,setLimit]=useState(String(recommendation?.price??'')),[extended,setExtended]=useState(false);
  const [quantity,setQuantity]=useState(String(recommendation?.quantity??Math.abs(position.qty)));
  const [busy,setBusy]=useState(false),[error,setError]=useState(''),[now,setNow]=useState(Date.now);
  const sending=useRef(false),command=useRef(crypto.randomUUID());
  useEffect(()=>{const timer=setInterval(()=>setNow(Date.now()),1000);return()=>clearInterval(timer);},[]);
  const side=position.side==='short'?'buy':'sell',qty=Number(quantity),full=qty===Math.abs(position.qty),verb=side==='buy'?'Cover':'Close';
  const current=portfolio.positions.find(p=>p.symbol===position.symbol);
  const draft:ManualOrder={symbol:position.symbol,intent:'close',closeAll:full,side,type,quantity:qty,
    ...(type==='limit'?{limitPrice:Number(limit)}:{}),timeInForce:'day',extendedHours:extended};
  const quote=session.market.quote(position.symbol),lastTrade=session.market.lastTrade(position.symbol);
  const price=manualReferencePrice(quote,current,portfolio.clock,now,lastTrade);
  const preview=previewManual(draft,portfolio.account,current,{price},0,session.environment);
  const stops=full?stopsForFullClose(position.symbol,current,portfolio.orders):null;
  const conflict=hasOrderConflict(draft,current,portfolio.orders,price)&&!stops?.length;
  const blocked=session.environment==='live'&&!trading.liveArmed?'Enable live trading to submit this order.'
    :!current||current.side!==position.side||Math.abs(current.qty)!==Math.abs(position.qty)||current.avgEntryPrice!==position.avgEntryPrice
      ?'Position changed. Reopen this ticket to use the current holding.'
    :conflict?'Resolve this symbol’s working orders before reducing the position.'
    :preview.error??manualMarketError(preview.request,portfolio.clock,quote,current,session.market.ready(),now,lastTrade);
  const send=async()=>{
    if(sending.current||blocked)return;sending.current=true;setBusy(true);setError('');
    try{
      const result=await session.trading.submitManual(command.current,draft);
      const message=result.error??`${position.symbol}: ${side==='buy'?'Buy':'Sell'} ${number(result.order?.qty??qty)} — ${result.order?.status??result.status}.`;
      notice(message);
      if(['acknowledged','resolved','uncertain'].includes(result.status)){close();await session.portfolio.refresh();}
      else {command.current=crypto.randomUUID();setError(message);}
    }catch(e){setError(e instanceof Error?e.message:'Order failed.');}
    finally{sending.current=false;setBusy(false);}
  };
  return <div class={inline?'position-action-ticket':'modal-backdrop'}><form class={`panel ${inline?'inline-position-ticket':'connect-dialog'}`} role={inline?'form':'dialog'} aria-modal={inline?undefined:'true'} aria-label={`${verb} ${position.symbol} position`}
    onKeyDown={e=>{if(e.key==='Escape'&&!busy)close();}} onSubmit={e=>{e.preventDefault();void send();}}>
    <h2>{verb} {number(qty)} {position.symbol}</h2><p>{side==='buy'?'Buy to cover':'Sell'} {full?'the full position':`${number(qty)} of ${number(Math.abs(position.qty))} shares`}.</p>
    {recommendation&&<><p class="trade-help">AI suggestion · Daily candles through {recommendation.asOf}: {recommendation.reason} Review the size and price before submitting.</p>
      <label>Shares<input autoFocus required disabled={busy} type="number" min="0.000000001" step="any" max={Math.abs(position.qty)} value={quantity} onInput={e=>setQuantity(e.currentTarget.value)}/></label>
      <p class="trade-help">Partial exits use whole shares; fractional shares can be included when closing the full holding.</p></>}
    <label>Order type<select autoFocus={!recommendation} disabled={busy} value={type} onChange={e=>{const value=e.currentTarget.value as 'market'|'limit';setType(value);if(value==='market')setExtended(false);else if(!limit)setLimit(String(suggestedManualLimit(side,market.quotes[position.symbol])??''));}}><option value="market">Market</option><option value="limit">Limit</option></select></label>
    {type==='limit'&&<label>Limit price<input required disabled={busy} type="number" min="0.0001" step="0.0001" value={limit} onInput={e=>setLimit(e.currentTarget.value)}/></label>}
    <label class="checkbox"><input type="checkbox" disabled={busy||type!=='limit'} checked={extended} onChange={e=>setExtended(e.currentTarget.checked)}/>Extended hours</label>
    <OrderSessionNotice clock={portfolio.clock} now={now} extended={extended} market={type==='market'}/>
    {!!stops?.length&&<p role="status">Submitting this full exit cancels the existing protective stops first. {type==='limit'?'The position will have no stop protection while the limit order waits to fill.':''}</p>}
    {blocked&&<p role="status">{blocked}</p>}{error&&<p role="alert">{error}</p>}
    {inline&&session.environment==='live'&&<LiveTradingToggle session={session}/>}
    {conflict&&reviewOrders&&<button type="button" disabled={busy} onClick={reviewOrders}>Review working orders</button>}
    <div class="dialog-actions"><button class="primary" disabled={busy||!!blocked}>{busy?'Submitting…':full?`${verb} position`:'Submit reduction'}</button><button type="button" disabled={busy} onClick={close}>Cancel</button></div>
  </form></div>;
}
