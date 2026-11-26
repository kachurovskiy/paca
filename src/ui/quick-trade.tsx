import { useEffect, useRef, useState } from 'preact/hooks';
import type { Session } from '../app/session';
import type { Position } from '../core/types';
import { isWorkingOrder } from '../core/orders';
import { suggestedManualLimit, type ManualOrder } from '../trading/manual-order';
import { money, number, useFeature } from './hooks';
import { Pnl } from './controls';

export function QuickTrade({session,symbol,replaying,notice,onCloseReady}:{session:Session;symbol:string;replaying:boolean;notice:(message:string)=>void;onCloseReady?:(close:(position:Position)=>Promise<void>)=>void}){
  const market=useFeature(session.market), portfolio=useFeature(session.portfolio),trading=useFeature(session.trading);
  const [quantity,setQuantity]=useState('1'),[type,setType]=useState<'market'|'limit'>('market'),[limit,setLimit]=useState(''),[duration,setDuration]=useState<'day'|'gtc'>('day'),[extended,setExtended]=useState(false);
  const [busy,setBusy]=useState(false),[hotkeys,setHotkeys]=useState(false),[last,setLast]=useState('');const sending=useRef(false);
  const quote=market.quotes[symbol],position=portfolio.positions.find(p=>p.symbol===symbol);
  const allowed=session.environment==='paper'||trading.liveArmed;
  const working=portfolio.orders.some(o=>o.symbol===symbol&&isWorkingOrder(o.status));
  const disabled=busy||!allowed||!session.market.ready()||!!trading.hold||replaying;
  useEffect(()=>{setLimit('');setLast('');},[symbol]);
  const send=async(intent:NonNullable<ManualOrder['intent']>,closing?:Position,fraction=1)=>{
    if(sending.current)return;
    if(replaying){notice('Exit replay before trading.');return;}
    const ticker=closing?.symbol??symbol,side=intent==='open_long'?'buy':intent==='open_short'?'sell':closing?.side==='short'?'buy':'sell';
    const qty=closing?fraction===1?Math.abs(closing.qty):Math.floor(Math.abs(closing.qty)*fraction):Number(quantity);
    if(!Number.isFinite(qty)||qty<=0){notice('Enter a positive whole-share quantity.');return;}
    sending.current=true;setBusy(true);setLast('Submitting…');
    try{
      const value=type==='limit'?(limit.trim()&&ticker===symbol?Number(limit):suggestedManualLimit(side,session.market.quote(ticker))??undefined):undefined;
      const result=await session.trading.submitManual(crypto.randomUUID(),{symbol:ticker,intent,side,type,quantity:qty,limitPrice:value,timeInForce:!Number.isInteger(qty)?'day':duration,extendedHours:extended});
      const status=result.status==='acknowledged'||result.status==='resolved'?`${ticker}: ${side==='buy'?'Buy':'Sell'} ${number(qty)} — ${result.order?.status??'accepted'}.`:result.status==='uncertain'?`${ticker}: response uncertain. Reconcile before another order.`:`${ticker}: ${result.error??result.status}`;
      setLast(status);notice(status);await session.portfolio.refresh();
    }catch(e){const message=e instanceof Error?e.message:'Order failed.';setLast(message);notice(message);}
    finally{sending.current=false;setBusy(false);}
  };
  const sendRef=useRef(send);sendRef.current=send;
  useEffect(()=>{onCloseReady?.(p=>sendRef.current('close',p));},[onCloseReady]);
  useEffect(()=>{if(!hotkeys)return;const key=(event:KeyboardEvent)=>{
    if(!event.altKey||event.repeat||disabled||event.target instanceof HTMLElement&&event.target.closest('input,textarea,select,[contenteditable],dialog,[role=dialog]'))return;
    if(['l','s','x'].includes(event.key.toLowerCase())){event.preventDefault();const k=event.key.toLowerCase();if(k==='x'&&position)void send('close',position);else if(k==='l')void send('open_long');else if(k==='s')void send('open_short');}
  };addEventListener('keydown',key);return()=>removeEventListener('keydown',key);},[hotkeys,disabled,position,symbol,quantity,type,limit,duration,extended]);
  return <section class="quick-trade" aria-label="Quick trade"><div class="section-heading"><h2>Trade <strong>{symbol}</strong></h2><span class={`mode-badge ${session.environment}`}>{session.environment}</span></div>
    <div class="quote-spread"><div><small>Bid</small><strong class="negative">{money(quote?.bid)}</strong></div><span>{quote?.ask!=null&&quote.bid!=null?`Spread ${(quote.ask-quote.bid).toFixed(2)}`:'Quote unavailable'}</span><div><small>Ask</small><strong class="positive">{money(quote?.ask)}</strong></div></div>
    <div class="trade-type"><button aria-pressed={type==='market'} onClick={()=>{setType('market');setExtended(false);}}>Market</button><button aria-pressed={type==='limit'} onClick={()=>setType('limit')}>Limit</button></div>
    <label>Shares<input aria-label="Order quantity" inputMode="numeric" type="number" min="1" max="100000" step="1" value={quantity} onInput={e=>setQuantity(e.currentTarget.value)}/></label>
    <div class="quantity-presets">{[1,10,100,500].map(q=><button onClick={()=>setQuantity(String(q))}>{q}</button>)}</div>
    {type==='limit'&&<label>Limit price<input aria-label="Limit price" type="number" min="0.0001" step="0.0001" placeholder="Ask to buy · bid to sell" value={limit} onInput={e=>setLimit(e.currentTarget.value)}/></label>}
    <div class="trade-options"><label>Duration<select aria-label="Order duration" value={duration} onChange={e=>setDuration(e.currentTarget.value as 'day'|'gtc')}><option value="day">Day</option><option value="gtc">GTC</option></select></label><label class="checkbox"><input type="checkbox" checked={extended} onChange={e=>{setExtended(e.currentTarget.checked);if(e.currentTarget.checked)setType('limit');}}/>Extended hours</label></div>
    <div class="trade-estimate"><span>Est. value</span><strong>{money(Number(quantity)*(type==='limit'&&limit?Number(limit):quote?.price??NaN))}</strong></div>
    {session.environment==='live'&&<label class="live-enable"><input type="checkbox" checked={trading.liveArmed} onChange={e=>void session.trading.armLive(e.currentTarget.checked).catch(e=>notice(String(e)))}/>Enable live trading</label>}
    <div class="quick-sides"><button class="buy-button" disabled={disabled||working||position?.side==='short'} onClick={()=>void send('open_long')}>Buy / Long <small>{money(quote?.ask)}</small></button><button class="sell-button" disabled={disabled||working||position?.side==='long'} onClick={()=>void send('open_short')}>Sell / Short <small>{money(quote?.bid)}</small></button></div>
    {replaying&&<p class="notice">Replay active · trading disabled</p>}
    {working&&<p class="trade-help">Working order for {symbol}. Cancel it in Orders before another action.</p>}
    {position?<div class="active-position"><div><span class={position.side==='long'?'positive':'negative'}>{position.side.toUpperCase()} {number(Math.abs(position.qty))}</span><Pnl value={position.unrealizedPl}/></div><small>Average {money(position.avgEntryPrice)}</small><div class="close-actions"><button disabled={disabled||working||Math.floor(Math.abs(position.qty)*.25)<1} onClick={()=>void send('close',position,.25)}>Close 25%</button><button disabled={disabled||working||Math.floor(Math.abs(position.qty)*.5)<1} onClick={()=>void send('close',position,.5)}>50%</button><button disabled={disabled||working} onClick={()=>void send('close',position)}>Close 100%</button></div></div>:<p class="trade-help">No position in {symbol}</p>}
    <div class="trade-estimate"><span>Buying power</span><strong>{money(portfolio.account?.buyingPower)}</strong></div>
    <label class="checkbox hotkeys"><input type="checkbox" checked={hotkeys} onChange={e=>setHotkeys(e.currentTarget.checked)}/>Hotkeys: Alt+L / S / X</label>
    {last&&<p class="trade-feedback" role="status">{last}</p>}
  </section>;
}
