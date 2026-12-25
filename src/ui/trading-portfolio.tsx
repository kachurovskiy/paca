import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { Session } from '../app/session';
import type { Position } from '../core/types';
import { chartSymbol, validChartSymbol } from '../core/chart-symbol';
import { stockPosition } from '../core/stock';
import { isWorkingOrder } from '../core/orders';
import { suggestedManualLimit } from '../trading/manual-order';
import { OrderSessionNotice } from './order-session-notice';
import { positionStops } from '../trading/position-stop';
import { INTERVALS } from '../charting/workspace';
import { OrdersPanel } from './orders';
import { UncertainOrders } from './uncertain-orders';
import { PositionStop } from './position-stop';
import { PositionAnalysis } from './ai-research';
import { EmptyRow, Pnl } from './controls';
import { chartPrice, money, number, useFeature } from './hooks';
import { useTradingWorkspace } from './trading-workspace';
import './trading-portfolio.css';

export function TradingPortfolio({session}:{session:Session}) {
  const portfolio=useFeature(session.portfolio),trading=useFeature(session.trading),market=useFeature(session.market);
  const {workspace,setWorkspace,alertStatuses,rearmAlert,setNotice,portfolioSection,setPortfolioSection,
    portfolioSymbol:symbol,setPortfolioSymbol,orderFilter,setOrderFilter,openStockChart,openPortfolio}=useTradingWorkspace();
  const [ticker,setTicker]=useState(symbol),[closing,setClosing]=useState<Position>(),[protecting,setProtecting]=useState<Position>();
  const [analysing,setAnalysing]=useState<string>();
  useLayoutEffect(()=>setTicker(symbol),[symbol]);
  const [busy,setBusy]=useState(false),sending=useRef(false);
  useLayoutEffect(()=>{
    if(!portfolioSection)return;
    const heading=document.getElementById(`portfolio-${portfolioSection}-heading`);
    heading?.scrollIntoView({block:'nearest'});heading?.focus({preventScroll:true});
    setPortfolioSection(undefined);
  },[portfolioSection]);
  const locked=session.environment==='live'&&!trading.liveArmed;
  const act=async(work:()=>Promise<unknown>)=>{
    if(sending.current)return;sending.current=true;setBusy(true);
    try{await work();await session.portfolio.refresh();}
    catch(e){setNotice(e instanceof Error?e.message:'Action failed.');}
    finally{sending.current=false;setBusy(false);}
  };
  const positions=portfolio.positions.filter(p=>!symbol||p.symbol===symbol),alerts=workspace.alerts.filter(a=>!symbol||a.symbol===symbol);
  const counts={positions:positions.length,orders:portfolio.orders.filter(o=>(!symbol||o.symbol===symbol)&&isWorkingOrder(o.status)).length,alerts:alerts.filter(a=>!a.triggeredAt).length};
  return <section class="feature-page trading-portfolio" aria-label="Portfolio">
    <div class="page-heading"><div><h1>Portfolio</h1><p>Positions, orders and alerts{symbol?` · ${symbol}`:''}</p></div>
      <div class="portfolio-tools">
      <form class="portfolio-filter" onSubmit={e=>{e.preventDefault();const value=chartSymbol(ticker);if(!value||validChartSymbol(value))setPortfolioSymbol(value);else setNotice('Enter a valid symbol.');}}>
        <label>Symbol<input key={symbol} aria-label="Portfolio symbol" placeholder="All symbols" value={ticker} list="portfolio-symbols" onInput={e=>setTicker(e.currentTarget.value)}/></label>
        <datalist id="portfolio-symbols">{[...new Set([...portfolio.positions.map(p=>p.symbol),...portfolio.orders.map(o=>o.symbol),...workspace.alerts.map(a=>a.symbol),...workspace.charts.map(c=>c.symbol)])].sort().map(value=><option key={value} value={value}/>)}</datalist>
        <button>Filter</button>{symbol&&<button type="button" onClick={()=>{setTicker('');setPortfolioSymbol('');}}>All symbols</button>}
      </form>
      <button disabled={busy} onClick={()=>void act(()=>session.trading.reconcile())}>{busy?'Refreshing…':'Reconcile'}</button>
      </div></div>
    <UncertainOrders trading={session.trading}/>
    <div class="portfolio-overview"><div class="portfolio-holdings">
    <section class="portfolio-panel" id="portfolio-positions" aria-label="Positions">
      <h2 id="portfolio-positions-heading" tabIndex={-1}>Positions <span>{counts.positions}</span></h2>
      <div class="portfolio-table"><table><thead><tr><th>Symbol</th><th>Side</th><th class="numeric">Shares</th><th class="numeric">Avg. entry</th><th class="numeric">Last</th><th class="numeric">Position value</th><th class="numeric">Unrealized P/L</th><th>Stop</th><th/></tr></thead>
        <tbody>{positions.map(p=><tr key={p.symbol}><td>{stockPosition(p)?<button class="text-button" onClick={()=>openStockChart(p.symbol)}>{p.symbol}</button>:p.symbol}</td>
          <td class={p.side==='long'?'positive':'negative'}>{p.side.toUpperCase()}</td><td class="numeric">{number(Math.abs(p.qty))}</td><td class="numeric">{money(p.avgEntryPrice)}</td><td class="numeric">{money(p.currentPrice)}</td><td class="numeric">{money(p.marketValue)}</td><td class="numeric"><Pnl value={p.unrealizedPl}/></td>
          <td>{!stockPosition(p)?'—':positionStops(p,portfolio.orders).length
            ?<button class="text-button" onClick={()=>openPortfolio('orders',p.symbol)}>View stop</button>
            :<button disabled={busy} onClick={()=>setProtecting(p)}>Add stop</button>}</td>
          <td>{stockPosition(p)&&<button aria-label={`Analyse ${p.symbol} position with AI`} onClick={()=>setAnalysing(p.symbol)}>AI analysis</button>}
            <button disabled={!stockPosition(p)||locked||busy} title={!stockPosition(p)?'Only US stock and ETF positions can be traded here':undefined} onClick={()=>setClosing(p)}>{p.side==='short'?'Cover':'Close'}</button></td></tr>)}
          {!positions.length&&<EmptyRow columns={9}>{symbol?`No open positions in ${symbol}`:'No open positions'}</EmptyRow>}</tbody></table></div>
    </section>
    <section class="portfolio-panel" id="portfolio-orders" aria-label="Orders">
      <h2 id="portfolio-orders-heading" tabIndex={-1}>Orders <span>{counts.orders} working</span></h2>
      <OrdersPanel history={session.orderHistory} current={portfolio.orders} opinions={session.tradeOpinions} symbol={symbol} filter={orderFilter} changeFilter={setOrderFilter}
        locked={locked||busy} choose={openStockChart} reconcile={()=>void act(()=>session.trading.reconcile())}
        cancel={id=>void act(async()=>{const result=await session.trading.cancelManual(crypto.randomUUID(),id);setNotice(result.error??'Cancellation requested. Waiting for broker confirmation.');})}/>
    </section>
    </div>
    <section class="portfolio-panel portfolio-alerts" id="portfolio-alerts" aria-label="Alerts">
      <h2 id="portfolio-alerts-heading" tabIndex={-1}>Alerts <span>{counts.alerts} active</span></h2>
      <div class="portfolio-table"><table><thead><tr><th>Symbol</th><th>Condition</th><th class="numeric">Last</th><th>Status</th><th/></tr></thead><tbody>{alerts.map(a=><tr key={a.id}>
        <td><button class="text-button" onClick={()=>openStockChart(a.symbol)}>{a.symbol}</button></td>
        <td title={a.kind==='trendline'?a.line.points.map(p=>`${new Date(p.time*1000).toLocaleString()}: ${chartPrice(a.symbol,p.price)}`).join(' → '):undefined}>
          {a.direction==='crossing'?'Crossing':`Crossing ${a.direction}`} {a.kind==='trendline'?`trend line ${a.line.points.map(p=>chartPrice(a.symbol,p.price)).join(' → ')} · ${INTERVALS.find(t=>t.value===a.line.timeframe)!.label} · ${a.line.scale==='log'?'Log':'Linear'}`:chartPrice(a.symbol,a.price)}</td>
        <td class="numeric alert-price">{chartPrice(a.symbol,market.quotes[a.symbol]?.price)}</td>
        <td>{a.triggeredAt?`Triggered ${new Date(a.triggeredAt).toLocaleString()}`:a.kind==='trendline'?(alertStatuses[a.id]??'Loading candles'):'Watching'}</td>
        <td>{a.triggeredAt&&<button onClick={()=>rearmAlert(a.id)}>Rearm</button>}<button onClick={()=>setWorkspace(w=>({...w,alerts:w.alerts.filter(v=>v.id!==a.id)}))}>Remove</button></td>
      </tr>)}{!alerts.length&&<EmptyRow columns={5}>{symbol?`No alerts for ${symbol}`:'Add an alert from a chart to watch a price level or trendline break'}</EmptyRow>}</tbody></table></div>
    </section>
    </div>
    {closing&&<ClosePosition key={closing.symbol} session={session} position={closing} close={()=>setClosing(undefined)} notice={setNotice}/>}
    {protecting&&<PositionStop key={protecting.symbol} session={session} position={protecting} close={()=>setProtecting(undefined)} notice={setNotice}/>}
    {analysing&&<PositionAnalysis key={analysing} session={session} symbol={analysing} close={()=>setAnalysing(undefined)}/>}
  </section>;
}

function ClosePosition({session,position,close,notice}:{session:Session;position:Position;close:()=>void;notice:(message:string)=>void}) {
  const trading=useFeature(session.trading),market=useFeature(session.market);
  const [type,setType]=useState<'market'|'limit'>('market'),[limit,setLimit]=useState(''),[extended,setExtended]=useState(false);
  const [busy,setBusy]=useState(false),[error,setError]=useState(''),sending=useRef(false);
  const side=position.side==='short'?'buy':'sell',qty=Math.abs(position.qty),verb=side==='buy'?'Cover':'Close';
  const locked=session.environment==='live'&&!trading.liveArmed;
  const send=async()=>{
    if(sending.current||locked)return;sending.current=true;setBusy(true);setError('');
    try{
      const result=await session.trading.submitManual(crypto.randomUUID(),{symbol:position.symbol,intent:'close',closeAll:true,side,type,quantity:qty,
        ...(type==='limit'?{limitPrice:Number(limit)}:{}),timeInForce:'day',extendedHours:extended});
      const message=result.error??`${position.symbol}: ${side==='buy'?'Buy':'Sell'} ${number(result.order?.qty??qty)} — ${result.order?.status??result.status}.`;
      notice(message);await session.portfolio.refresh();
      if(['acknowledged','resolved','uncertain'].includes(result.status))close();else setError(message);
    }catch(e){setError(e instanceof Error?e.message:'Order failed.');}
    finally{sending.current=false;setBusy(false);}
  };
  return <div class="modal-backdrop"><form class="panel connect-dialog" role="dialog" aria-modal="true" aria-label={`${verb} ${position.symbol} position`} onKeyDown={e=>{if(e.key==='Escape'&&!busy)close();}} onSubmit={e=>{e.preventDefault();void send();}}>
    <h2>{verb} {number(qty)} {position.symbol}</h2><p>{position.side==='short'?'Buy to cover':'Sell'} the full position.</p>
    <label>Order type<select autoFocus disabled={busy} value={type} onChange={e=>{const value=e.currentTarget.value as 'market'|'limit';setType(value);if(value==='market')setExtended(false);else setLimit(String(suggestedManualLimit(side,market.quotes[position.symbol])??''));}}><option value="market">Market</option><option value="limit">Limit</option></select></label>
    {type==='limit'&&<label>Limit price<input required disabled={busy} type="number" min="0.0001" step="0.0001" value={limit} onInput={e=>setLimit(e.currentTarget.value)}/></label>}
    <label class="checkbox"><input type="checkbox" disabled={busy||type!=='limit'} checked={extended} onChange={e=>setExtended(e.currentTarget.checked)}/>Extended hours</label>
    <OrderSessionNotice clock={session.portfolio.model.clock} extended={extended} market={type==='market'}/>
    {error&&<p role="alert">{error}</p>}
    <div class="dialog-actions"><button class="primary" disabled={busy||locked}>{busy?'Submitting…':`${verb} position`}</button><button type="button" disabled={busy} onClick={close}>Cancel</button></div>
  </form></div>;
}
