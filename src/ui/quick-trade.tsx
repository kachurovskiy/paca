import { reference } from '../core/reference';
import { chartOnly, isCryptoPair } from '../core/chart-symbol';
import { stockPosition } from '../core/stock';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { Session } from '../app/session';
import type { ChartConfig } from '../charting/workspace';
import type { TradeSetup } from './trade-setup';
import type { TradePlan } from '../analysis/trade-plan';
import { TradeSuggestion } from './trade-suggestion';
import { TicketHistory } from './ticket-history';
import type { Position } from '../core/types';
import { isWorkingOrder } from '../core/orders';
import { freshQuote } from '../core/quote';
import { OrderSessionNotice } from './order-session-notice';
import { suggestedManualLimit, type ManualOrder } from '../trading/manual-order';
import { hasOrderConflict, stopsForFullClose } from '../trading/order-conflicts';
import { chartPrice, money, number, useFeature } from './hooks';
import { Pnl } from './controls';
import { TicketOpinion } from './trade-opinion';

function ReferencePanel({symbol,session}:{symbol:string; session:Session}) {
  const ref=reference(symbol)!;
  const quote=useFeature(session.market).quotes[symbol];
  const [message,setMessage]=useState('');
  async function importCSV(file:File) {
    try {
      if(file.size>500_000)throw new Error('Choose a single M2SL series under 500 KB.');
      await session.market.importM2(await file.text());
      setMessage('M2 history saved in this browser.');
    } catch(error) { setMessage(error instanceof Error?error.message:'Unable to import M2.'); }
  }
  const date=quote && new Date(quote.timestamp).toLocaleDateString('en-US',{
    timeZone:'UTC',month:'short',year:'numeric',day:ref.monthly?undefined:'numeric',
  });
  return <section class="quick-trade reference-panel" aria-label="Reference data">
    <div class="section-heading"><h2>{ref.name}</h2></div>
    {quote&&<p><strong>{chartPrice(symbol,quote.price)}</strong> · {date}</p>}
    <p class="trade-help">{ref.source==='Alpaca'?'Alpaca · index bars · 30s refresh':
      ref.source==='ECB'?'ECB via Frankfurter · daily fixing':
      ref.source==='Fed'?'Federal Reserve · monthly · billions of USD':
      ref.source==='BLS'?'BLS · monthly · 1982–84 = 100':'US Office of Financial Research · daily'} · Chart only</p>
    {symbol==='DXY'&&<p class="trade-help">Estimated from six exchange rates. The official ICE index can differ.</p>}
    {ref.monthly&&<p class="trade-help">Dates show observation months. Figures can be released later and revised.</p>}
    {symbol==='M2'&&<>
      <a href="https://fred.stlouisfed.org/graph/fredgraph.csv?id=M2SL" target="_blank" rel="noreferrer">Download M2SL from FRED</a>
      <label class="m2-import">Import M2SL CSV<input type="file" accept=".csv,text/csv" onChange={event=>{
        const file=event.currentTarget.files?.[0];event.currentTarget.value='';if(file)void importCSV(file);
      }}/></label>
      {message&&<p role="status">{message}</p>}
    </>}
  </section>;
}

export function QuickTrade({session,chart,setup,replaying,notice}:{
  session:Session;chart:ChartConfig;setup:TradeSetup;
  replaying:boolean;notice:(message:string)=>void;
}){
  const {symbol}=chart;
  const [applied,setApplied]=useState<TradePlan>();
  const market=useFeature(session.market), portfolio=useFeature(session.portfolio),trading=useFeature(session.trading);
  const [quantity,setQuantity]=useState('1'),[type,setType]=useState<'market'|'limit'>('market'),[limit,setLimit]=useState(''),[duration,setDuration]=useState<'day'|'gtc'>('day'),[extended,setExtended]=useState(false);
  const [stopEnabled,setStopEnabled]=useState(false),[stopPrice,setStopPrice]=useState('');
  const [busy,setBusy]=useState(false),[hotkeys,setHotkeys]=useState(false),[last,setLast]=useState('');const sending=useRef(false);
  const quote=market.quotes[symbol],position=portfolio.positions.find(p=>p.symbol===symbol);
  // Only an explicit extended-limit action prepares a setup without a stop.
  const applyPlan=(plan:TradePlan,extendedLimit:boolean)=>{
    setApplied(plan);setType('limit');setExtended(extendedLimit);setQuantity(String(plan.shares));
    setLimit(String(plan.entry));setStopPrice(extendedLimit?'':String(plan.stop));setStopEnabled(!extendedLimit);setLast('');
  };
  const resetPlan=()=>{
    setApplied(undefined);setQuantity('1');setType('market');setExtended(false);
    setLimit('');setStopPrice('');setStopEnabled(false);
  };
  const planSide=applied && type==='limit' && Number(limit)===applied.entry &&
    (!stopEnabled || Number(stopPrice)===applied.stop) && Number(quantity)===applied.shares ? applied.side : null;
  useLayoutEffect(()=>{
    if(applied)resetPlan();
  },[chart.id,symbol,chart.timeframe,chart.extended,replaying,!!position]);
  const orderTotal=(side:'buy'|'sell')=>{
    const qty=Number(quantity),price=type==='limit'?(limit.trim()?Number(limit):suggestedManualLimit(side,quote)):side==='buy'?quote?.ask:quote?.bid;
    return Number.isInteger(qty)&&qty>0&&qty<=100_000&&price!=null&&Number.isFinite(price)&&price>0?qty*price:null;
  };
  const allowed=session.environment==='paper'||trading.liveArmed;
  const working=portfolio.orders.some(o=>o.symbol===symbol&&isWorkingOrder(o.status));
  const entryWorking=hasOrderConflict({symbol,type,intent:position?.side==='short'?'open_short':'open_long',side:position?.side==='short'?'sell':'buy'},position,portfolio.orders,quote?.price);
  const protectedClose=!!stopsForFullClose(symbol,position,portfolio.orders)?.length;
  const disabled=chartOnly(symbol)||busy||!!position&&!stockPosition(position)||!allowed||!!trading.hold||replaying;
  const entryDisabled=disabled||entryWorking||stopEnabled&&extended;
  useLayoutEffect(()=>{setLimit('');setStopEnabled(false);setStopPrice('');setLast('');},[symbol]);
  const send=async(intent:NonNullable<ManualOrder['intent']>,closing?:Position,fraction=1)=>{
    if(sending.current)return;
    if(replaying){notice('Exit replay before trading.');return;}
    const ticker=closing?.symbol??symbol,side=intent==='open_long'?'buy':intent==='open_short'?'sell':closing?.side==='short'?'buy':'sell';
    if(chartOnly(ticker))return;
    if(!closing&&planSide&&side!==planSide){notice('Choose the direction shown in the ticket.');return;}
    const qty=closing?fraction===1?Math.abs(closing.qty):Math.floor(Math.abs(closing.qty)*fraction):Number(quantity);
    if(!Number.isFinite(qty)||qty<=0){notice('Enter a positive whole-share quantity.');return;}
    sending.current=true;setBusy(true);setLast(intent==='close'?'Closing position…':'Submitting…');
    try{
      const attachStop=intent!=='close'&&stopEnabled;
      if(attachStop&&extended)throw new Error('Orders with a stop loss execute during regular hours only.');
      const enteredLimit=!!limit.trim()&&ticker===symbol,executionQuote=session.market.quote(ticker);
      if(type==='limit'&&!enteredLimit&&!freshQuote(executionQuote,Date.now(),'limit'))throw new Error('A fresh quote is required to choose a limit price. Enter a limit price manually.');
      const value=type==='limit'?(enteredLimit?Number(limit):suggestedManualLimit(side,executionQuote)??undefined):undefined;
      const result=await session.trading.submitManual(crypto.randomUUID(),{symbol:ticker,intent,side,type,quantity:qty,limitPrice:value,timeInForce:!Number.isInteger(qty)?'day':duration,extendedHours:extended,...(intent==='close'?{closeAll:fraction===1}:{}),...(attachStop?{stopLossPrice:Number(stopPrice)}:{})});
      const status=result.status==='acknowledged'||result.status==='resolved'?`${ticker}: ${side==='buy'?'Buy':'Sell'} ${number(result.order?.qty??qty)} — ${result.order?.status??'accepted'}.`:result.status==='uncertain'?`${ticker}: response uncertain. Reconcile before another order.${intent==='close'&&result.error?` ${result.error}`:''}`:`${ticker}: ${result.error??result.status}`;
      setLast(status);notice(status);await session.portfolio.refresh();
    }catch(e){const message=e instanceof Error?e.message:'Order failed.';setLast(message);notice(message);}
    finally{sending.current=false;setBusy(false);}
  };
  useEffect(()=>{if(!hotkeys)return;const key=(event:KeyboardEvent)=>{
    if(!event.altKey||event.repeat||event.defaultPrevented||disabled||document.querySelector('dialog[open],[role="dialog"],[role="alertdialog"],[role="menu"]')
      ||event.target instanceof HTMLElement&&event.target.closest('input,textarea,select,[contenteditable],dialog,[role=dialog]'))return;
    if(['l','s','x'].includes(event.key.toLowerCase())){event.preventDefault();const k=event.key.toLowerCase();if(k==='x'&&position)void send('close',position);else if(k==='l')void send('open_long');else if(k==='s')void send('open_short');}
  };addEventListener('keydown',key);return()=>removeEventListener('keydown',key);},[hotkeys,disabled,position,symbol,quantity,type,limit,duration,extended,stopEnabled,stopPrice,planSide]);
  if(reference(symbol))return <ReferencePanel key={symbol} symbol={symbol} session={session}/>;
  if(isCryptoPair(symbol))return <section class="quick-trade" aria-label="Crypto market data">
    <div class="section-heading"><h2>Crypto <strong>{symbol}</strong></h2></div>
    <p class="trade-help">Spot price in {symbol.endsWith('/USD')?'US dollars':symbol.split('/')[1]} · {market.cryptoLive?'Live':'Snapshots'} · Chart only</p>
  </section>;
  const direction=setup.side??planSide;
  const history=!replaying&&<TicketHistory portfolio={session.portfolio} symbol={symbol} now={setup.now} compact={!setup.open}
    side={direction ? direction==='buy'?'long':'short' : position?.side}/>;
  return <section class="quick-trade" aria-label="Quick trade"><div class="section-heading"><h2>Trade <strong>{symbol}</strong></h2>
      <span class={`mode-badge ${session.environment}`}>{session.environment}</span>
      <button type="button" class="setup-trigger" aria-expanded={setup.open} onClick={setup.toggle}>Setup</button>
    </div>
    {setup.open&&<TradeSuggestion setup={setup} busy={busy} applied={!!applied} apply={applyPlan} reset={resetPlan} notice={notice}>
      {history}
    </TradeSuggestion>}
    {applied&&!setup.open&&<button type="button" class="text-button" disabled={busy} onClick={resetPlan}>Reset ticket</button>}
    <div class="quote-spread"><div><small>Bid</small><strong class="negative">{money(quote?.bid)}</strong></div><span>{quote?.ask!=null&&quote.bid!=null?`Spread ${(quote.ask-quote.bid).toFixed(2)}`:'Quote unavailable'}</span><div><small>Ask</small><strong class="positive">{money(quote?.ask)}</strong></div></div>
    {!setup.open&&history}
    <div class="trade-type"><button aria-pressed={type==='market'} onClick={()=>{setType('market');setExtended(false);}}>Market</button><button aria-pressed={type==='limit'} onClick={()=>setType('limit')}>Limit</button></div>
    <label>Shares<input aria-label="Order quantity" inputMode="numeric" type="number" min="1" max="100000" step="1" value={quantity} onInput={e=>setQuantity(e.currentTarget.value)}/></label>
    <div class="quantity-presets">{[1,10,100,500].map(q=><button onClick={()=>setQuantity(String(q))}>{q}</button>)}</div>
    {type==='limit'&&<label>Limit price<input aria-label="Limit price" type="number" min="0.0001" step="0.0001" placeholder="Ask to buy · bid to sell" value={limit} onInput={e=>setLimit(e.currentTarget.value)}/></label>}
    <div class="trade-options"><label>Duration<select aria-label="Order duration" value={duration} onChange={e=>setDuration(e.currentTarget.value as 'day'|'gtc')}><option value="day">Day</option><option value="gtc">GTC</option></select></label><label class="checkbox"><input type="checkbox" checked={extended} disabled={stopEnabled} onChange={e=>{setExtended(e.currentTarget.checked);if(e.currentTarget.checked)setType('limit');}}/>Extended hours</label></div>
    <OrderSessionNotice clock={portfolio.clock} extended={extended} market={type==='market'} now={setup.now}/>
    <div class="trade-stop"><label class="checkbox"><input type="checkbox" checked={stopEnabled} disabled={extended} onChange={e=>setStopEnabled(e.currentTarget.checked)}/>Attach stop loss</label>
      {stopEnabled?<><label>Stop price<input aria-label="Stop loss price" type="number" min="0.0001" step="0.0001" placeholder="Price" value={stopPrice} onInput={e=>setStopPrice(e.currentTarget.value)}/></label><p class="trade-help">Below price for longs; above price for shorts. Alpaca activates the stop after these shares fill completely. Both orders execute during regular hours and use {duration==='gtc'?'GTC':'Day'}.</p></>:null}
      {applied&&!stopEnabled ? <p class="trade-help setup-unprotected">No stop attached. The setup stop is for sizing only.</p>
        : extended&&<p class="trade-help">Attached stops cannot execute during extended hours.</p>}
    </div>
    <div class="trade-estimate"><span>Est. value</span><strong>{money(Number(quantity)*(type==='limit'&&limit?Number(limit):quote?.price??NaN))}</strong></div>
    {type==='limit'&&stopEnabled&&Number(quantity)>0&&Number(limit)>0&&Number(stopPrice)>0&&
      <div class="ticket-risk"><span>Ticket risk to stop</span><strong>{money(Math.abs(Number(limit)-Number(stopPrice))*Number(quantity))}</strong></div>}
    <TicketOpinion service={session.tradeOpinions} disabled={replaying || busy} side={planSide ?? (position?.side === 'long' ? 'buy' : position?.side === 'short' ? 'sell' : undefined)}
      inputKey={JSON.stringify([symbol, quantity, type, limit, duration, extended, stopEnabled, stopPrice, planSide, position?.side, replaying])}
      trade={side => ({symbol, side, purpose: 'entry', type, quantity: Number(quantity), limitPrice: type === 'limit' ? Number(limit) : null,
        stopPrice: null, attachedStop: stopEnabled ? Number(stopPrice) : null, takeProfit: null, timeInForce: duration, extendedHours: extended})}/>
    <div class="quick-sides"><button class="buy-button" disabled={entryDisabled||planSide==='sell'||position?.side==='short'} onClick={()=>void send('open_long')}>Buy / Long <small title={type==='market'?'Estimated order total':'Order total'}>{money(orderTotal('buy'))}</small></button><button class="sell-button" disabled={entryDisabled||planSide==='buy'||position?.side==='long'} onClick={()=>void send('open_short')}>Sell / Short <small title={type==='market'?'Estimated order total':'Order total'}>{money(orderTotal('sell'))}</small></button></div>
    {replaying&&<p class="notice">Replay active · trading disabled</p>}
    {working&&(entryWorking&&!protectedClose?<p class="trade-help">Working entry or exit order for {symbol}. Wait for it to complete, or manage it in Orders.</p>
      :<p class="trade-help">{!entryWorking&&'Existing stops keep their current quantities. Attach a stop loss to protect added shares. '}Full close cancels protective stops first. Manage stops in Orders before a partial close.</p>)}
    {position?<div class="active-position"><div><span class={position.side==='long'?'positive':'negative'}>{position.side.toUpperCase()} {number(Math.abs(position.qty))}</span><Pnl value={position.unrealizedPl}/></div><small>Average {money(position.avgEntryPrice)}</small><div class="close-actions"><button disabled={disabled||working||Math.floor(Math.abs(position.qty)*.25)<1} onClick={()=>void send('close',position,.25)}>Close 25%</button><button disabled={disabled||working||Math.floor(Math.abs(position.qty)*.5)<1} onClick={()=>void send('close',position,.5)}>50%</button><button disabled={disabled||working&&!protectedClose} onClick={()=>void send('close',position)}>Close 100%</button></div></div>:<p class="trade-help">No position in {symbol}</p>}
    <div class="trade-estimate"><span>Buying power</span><strong>{money(portfolio.account?.buyingPower)}</strong></div>
    <button class="text-button" disabled={busy} onClick={async()=>{
      if(sending.current)return;sending.current=true;setBusy(true);
      try{await session.trading.reconcile();await session.portfolio.refresh();}
      catch(e){notice(e instanceof Error?e.message:'Reconciliation failed.');}
      finally{sending.current=false;setBusy(false);}
    }}>Reconcile</button>
    <label class="checkbox hotkeys"><input type="checkbox" checked={hotkeys} onChange={e=>setHotkeys(e.currentTarget.checked)}/>Hotkeys: Alt+L / S / X</label>
    {last&&<p class="trade-feedback" role="status">{last}</p>}
  </section>;
}
