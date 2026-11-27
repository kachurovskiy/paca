import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { Session } from '../app/session';
import type { Vault } from '../core/vault';
import type { Position } from '../core/types';
import { isWorkingOrder } from '../core/orders';
import { CHART_TYPES, DRAWING_TOOLS, INTERVALS, crossed, readWorkspace, validSymbol, type ChartConfig, type DrawingTool, type PriceAlert } from '../charting/workspace';
import { ChartLink, ChartPane } from './chart-pane';
import { ChartGrid } from './chart-grid';
import { IndicatorDialog } from './indicator-dialog';
import { QuickTrade } from './quick-trade';
import { UncertainOrders } from './uncertain-orders';
import { money, number, useFeature } from './hooks';
import { Pnl, EmptyRow } from './controls';

export function TerminalView({session,vault,symbols,changeWatchlist}:{session:Session;vault:Vault;symbols:string[];changeWatchlist:(symbols:string[])=>void}){
  const market=useFeature(session.market),portfolio=useFeature(session.portfolio),trading=useFeature(session.trading);
  const [workspace,setWorkspace]=useState(()=>readWorkspace(vault,symbols)),[maximized,setMaximized]=useState<string>(),[tool,setTool]=useState<DrawingTool>('Cursor'),[magnet,setMagnet]=useState(false);
  const [dialog,setDialog]=useState<string>(),[alertDialog,setAlertDialog]=useState(false),[alertPrice,setAlertPrice]=useState(''),[direction,setDirection]=useState<PriceAlert['direction']>('crossing');
  const [add,setAdd]=useState(''),[ticker,setTicker]=useState(''),[compare,setCompare]=useState(''),[notice,setNotice]=useState(''),[tab,setTab]=useState<'positions'|'orders'|'alerts'>('positions');
  const [replays,setReplays]=useState<Record<string,boolean>>({}),[sidebar,setSidebar]=useState(true),[dock,setDock]=useState(true);
  const link=useRef(new ChartLink()),prices=useRef(new Map<string,number>()),closePosition=useRef<(p:Position)=>Promise<void>>(),commandBusy=useRef(false);
  const visible=workspace.charts.slice(0,workspace.count),active=visible.find(c=>c.id===workspace.active)??visible[0];
  useLayoutEffect(()=>{link.current.views.configure(workspace.syncViewRange,active.id);},[workspace.syncViewRange,active.id]);
  const current=useRef(workspace);current.current=workspace;
  useEffect(()=>{setTicker(active.symbol);setCompare(active.compare);},[active.id,active.symbol,active.compare]);
  useEffect(()=>{const timer=setTimeout(()=>{void vault.set('workspace',workspace).catch(()=>setNotice('Workspace could not be saved. Check browser storage.'));},250);return()=>clearTimeout(timer);},[workspace,vault]);
  useEffect(()=>()=>{void vault.set('workspace',current.current).catch(()=>{});},[vault]);
  const watched=[...new Set([...symbols,...visible.flatMap(c=>[c.symbol,c.compare].filter(Boolean)),...workspace.alerts.filter(a=>!a.triggeredAt).map(a=>a.symbol)])].join(',');
  useEffect(()=>{session.watch(watched.split(','));},[session,watched]);
  useEffect(()=>{
    const fired=new Set<string>();
    for(const alert of workspace.alerts){const q=market.quotes[alert.symbol],previous=prices.current.get(alert.symbol);
      if(alert.triggeredAt||!q||previous===undefined||Date.now()-Date.parse(q.timestamp)>60_000)continue;
      if(crossed(alert,previous,q.price)){fired.add(alert.id);setNotice(`Price alert: ${alert.symbol} crossed ${money(alert.price)}.`);
        if(typeof Notification!=='undefined'&&Notification.permission==='granted')try{new Notification('Paca price alert',{body:`${alert.symbol} crossed ${money(alert.price)}`});}catch{/* In-app alert remains available if desktop notifications fail. */}
      }
    }
    Object.entries(market.quotes).forEach(([symbol,q])=>prices.current.set(symbol,q.price));
    if(fired.size)setWorkspace(w=>({...w,alerts:w.alerts.map(a=>fired.has(a.id)?{...a,triggeredAt:new Date().toISOString()}:a)}));
  },[market.quotes,workspace.alerts]);
  const update=(id:string,patch:Partial<ChartConfig>)=>setWorkspace(w=>({...w,charts:w.charts.map(c=>c.id===id?{...c,...patch}:{...c,
    ...(w.syncSymbol&&patch.symbol?{symbol:patch.symbol}:{}),...(w.syncTimeframe&&patch.timeframe?{timeframe:patch.timeframe}:{})})}));
  const choose=(symbol:string)=>{update(active.id,{symbol});setTicker(symbol);};
  const act=async(work:()=>Promise<unknown>)=>{if(commandBusy.current)return;commandBusy.current=true;try{await work();await session.portfolio.refresh();}catch(e){setNotice(e instanceof Error?e.message:'Action failed.');}finally{commandBusy.current=false;}};
  const working=portfolio.orders.filter(o=>isWorkingOrder(o.status));
  const locked=session.environment==='live'&&!trading.liveArmed;
  return <div class={`workspace ${sidebar?'':'without-sidebar'} ${dock?'':'without-dock'}`}>
    <div class="workspace-toolbar"><form class="symbol-search" onSubmit={e=>{e.preventDefault();const value=ticker.trim().toUpperCase();if(validSymbol(value))choose(value);else setNotice('Enter a valid US equity symbol.');}}><span>⌕</span><input aria-label="Chart ticker" value={ticker} onInput={e=>setTicker(e.currentTarget.value)}/><button title="Load symbol">Go</button></form>
      <div class="timeframe-buttons">{INTERVALS.filter(t=>['1Min','5Min','15Min','1Hour','1Day'].includes(t.value)).map(t=><button aria-pressed={active.timeframe===t.value} onClick={()=>update(active.id,{timeframe:t.value})}>{t.label}</button>)}<select aria-label="Chart timeframe" value={active.timeframe} onChange={e=>update(active.id,{timeframe:e.currentTarget.value as ChartConfig['timeframe']})}>{INTERVALS.map(t=><option value={t.value}>{t.label}</option>)}</select></div>
      <select aria-label="Chart type" value={active.type} onChange={e=>update(active.id,{type:e.currentTarget.value as ChartConfig['type']})}>{CHART_TYPES.map(t=><option>{t}</option>)}</select>
      <button class="indicators-trigger" onClick={()=>setDialog(active.id)}>ƒx <span>Indicators</span></button>
      <button onClick={()=>{setAlertPrice(String(market.quotes[active.symbol]?.price??''));setAlertDialog(true);}}>＋ Alert</button>
      <div class="toolbar-spacer"/><div class="layout-controls" role="group" aria-label="Chart layout">{[1,2,3,4,5,6].map(n=><button aria-label={`${n} ${n===1?'chart':'charts'}`} aria-pressed={workspace.count===n} onClick={()=>{setMaximized(undefined);setWorkspace(w=>({...w,count:n,active:w.charts.slice(0,n).some(c=>c.id===w.active)?w.active:w.charts[0].id}));}}><span class={`layout-icon count-${n}`}>{Array.from({length:n},()=> <i/>)}</span>{n}</button>)}</div>
      <details class="sync-menu"><summary>Sync</summary><div>{(['syncSymbol','syncTimeframe','syncCrosshair','syncViewRange'] as const).map(key=><label class="checkbox"><input type="checkbox" checked={workspace[key]} onChange={e=>setWorkspace(w=>({...w,[key]:e.currentTarget.checked}))}/>{key==='syncSymbol'?'Symbol':key==='syncTimeframe'?'Timeframe':key==='syncCrosshair'?'Crosshair':'View range'}</label>)}</div></details>
      <button aria-pressed={sidebar} title="Toggle watchlist and trading" onClick={()=>setSidebar(!sidebar)}>Sidebar</button>
    </div>
    <div class="drawing-toolbar"><select aria-label="Drawing tool" value={tool} onChange={e=>setTool(e.currentTarget.value as DrawingTool)}>{DRAWING_TOOLS.map(t=><option>{t}</option>)}</select><button aria-pressed={magnet} title="Snap drawings to OHLC" onClick={()=>setMagnet(!magnet)}>Magnet</button>
      <button title="Remove last drawing on this symbol" disabled={!active.drawings.some(d=>d.symbol===active.symbol)} onClick={()=>{const last=active.drawings.filter(d=>d.symbol===active.symbol).at(-1);update(active.id,{drawings:active.drawings.filter(d=>d.id!==last?.id)});}}>Undo drawing</button>
      <span class="drawing-hint">{tool==='Cursor'?'Drag to pan · scroll to zoom':['Horizontal','Vertical','Text','Anchored VWAP'].includes(tool)?'Click a point on the chart':'Click the first point, then the second'}</span>
      <div class="toolbar-spacer"/><label class="checkbox"><input type="checkbox" checked={active.extended} onChange={e=>update(active.id,{extended:e.currentTarget.checked})}/>Ext</label>
      <select aria-label="Price scale" value={active.scale} onChange={e=>update(active.id,{scale:e.currentTarget.value as ChartConfig['scale']})}><option value="normal">Linear</option><option value="log">Log</option><option value="percent">Percent</option></select>
      <form class="compare-form" onSubmit={e=>{e.preventDefault();const value=compare.trim().toUpperCase();if(!value||validSymbol(value))update(active.id,{compare:value});else setNotice('Enter a valid comparison symbol.');}}><input aria-label="Compare symbol" placeholder="Compare symbol" value={compare} onInput={e=>setCompare(e.currentTarget.value)}/><button>Compare</button>{active.compare&&<button type="button" aria-label="Remove comparison" onClick={()=>update(active.id,{compare:''})}>×</button>}</form>
      <button aria-pressed={dock} onClick={()=>setDock(!dock)}>Positions {portfolio.positions.length}</button>
    </div>
    <ChartGrid count={maximized?1:workspace.count} split={maximized?undefined:workspace.splits[String(workspace.count)]} change={split=>setWorkspace(w=>({...w,splits:{...w.splits,[w.count]:split}}))}>
      {visible.filter(c=>!maximized||c.id===maximized).map(c=><ChartPane key={c.id} session={session} config={c} active={active.id===c.id} maximized={maximized===c.id} tool={tool} magnet={magnet} link={link.current} syncCrosshair={workspace.syncCrosshair}
        activate={()=>setWorkspace(w=>w.active===c.id?w:{...w,active:c.id})} maximize={()=>{setWorkspace(w=>({...w,active:c.id}));setMaximized(maximized?undefined:c.id);}}
        change={patch=>update(c.id,patch)} indicators={()=>{setDialog(c.id);setWorkspace(w=>({...w,active:c.id}));}} replayChanged={replaying=>setReplays(r=>({...r,[c.id]:replaying}))}/>) }
    </ChartGrid>
    {sidebar&&<aside class="workspace-sidebar"><section class="workspace-watchlist"><div class="section-heading"><h2>Watchlist</h2><span>{symbols.length} symbols</span></div><div class="watchlist-columns"><span>Symbol</span><span>Last</span><span>Change</span></div>
      <div class="watchlist-items">{symbols.map(s=>{const q=market.quotes[s];return <div class={s===active.symbol?'selected':''}><button onClick={()=>choose(s)}><strong>{s}</strong><span>{q?number(q.price):'—'}</span><span class={(q?.changePercent??0)>=0?'positive':'negative'}>{q?.changePercent!=null?`${q.changePercent>=0?'+':''}${q.changePercent.toFixed(2)}%`:'—'}</span></button><button aria-label={`Remove ${s} from watchlist`} onClick={()=>changeWatchlist(symbols.filter(v=>v!==s))}>×</button></div>;})}</div>
      <form class="watchlist-add" onSubmit={e=>{e.preventDefault();const value=add.trim().toUpperCase();if(validSymbol(value)&&symbols.length<100){changeWatchlist([...new Set([...symbols,value])]);setAdd('');}else setNotice('Enter a valid symbol. Watchlists support 100 symbols.');}}><input aria-label="Add ticker" placeholder="Add symbol…" value={add} onInput={e=>setAdd(e.currentTarget.value)}/><button aria-label="Add symbol">+</button></form></section>
      <QuickTrade session={session} symbol={active.symbol} replaying={!!replays[active.id]} notice={setNotice} onCloseReady={fn=>{closePosition.current=fn;}}/>
    </aside>}
    {dock&&<section class="trading-dock"><div class="dock-tabs">{(['positions','orders','alerts'] as const).map(t=><button aria-pressed={tab===t} onClick={()=>setTab(t)}>{t} <span>{t==='positions'?portfolio.positions.length:t==='orders'?working.length:workspace.alerts.filter(a=>!a.triggeredAt).length}</span></button>)}<div class="toolbar-spacer"/><button onClick={()=>void act(()=>session.trading.reconcile())}>Reconcile</button></div>
      <UncertainOrders trading={session.trading}/>
      <div class="dock-table">{tab==='positions'?<table><thead><tr><th>Symbol</th><th>Side</th><th class="numeric">Shares</th><th class="numeric">Avg. entry</th><th class="numeric">Last</th><th class="numeric">Position value</th><th class="numeric">Unrealized P/L</th><th/></tr></thead><tbody>{portfolio.positions.map(p=><tr><td><button class="text-button" onClick={()=>choose(p.symbol)}>{p.symbol}</button></td><td class={p.side==='long'?'positive':'negative'}>{p.side.toUpperCase()}</td><td class="numeric">{number(Math.abs(p.qty))}</td><td class="numeric">{money(p.avgEntryPrice)}</td><td class="numeric">{money(p.currentPrice)}</td><td class="numeric">{money(p.marketValue)}</td><td class="numeric"><Pnl value={p.unrealizedPl}/></td><td><button disabled={locked||!sidebar||!!replays[active.id]} title={!sidebar?'Open the sidebar to trade':undefined} onClick={()=>void closePosition.current?.(p)}>{p.side==='short'?'Cover':'Close'}</button></td></tr>)}{!portfolio.positions.length&&<EmptyRow columns={8}>No open positions</EmptyRow>}</tbody></table>
      :tab==='orders'?<table><thead><tr><th>Symbol</th><th>Side / type</th><th class="numeric">Filled / shares</th><th class="numeric">Price</th><th>Status</th><th/></tr></thead><tbody>{working.map(o=><tr><td>{o.symbol}</td><td>{o.side.toUpperCase()} · {o.type}</td><td class="numeric">{o.filledQty} / {o.qty}</td><td class="numeric">{money(o.limitPrice??o.stopPrice)}</td><td>{o.status}</td><td><button disabled={locked} onClick={()=>void act(async()=>{const c=await session.trading.cancelManual(crypto.randomUUID(),o.id);setNotice(c.error??'Cancellation requested. Waiting for broker confirmation.');})}>Cancel</button></td></tr>)}{!working.length&&<EmptyRow columns={6}>No working orders</EmptyRow>}</tbody></table>
      :<table><thead><tr><th>Symbol</th><th>Condition</th><th>Status</th><th/></tr></thead><tbody>{workspace.alerts.map(a=><tr><td>{a.symbol}</td><td>{a.direction==='crossing'?'Crossing':`Crossing ${a.direction}`} {money(a.price)}</td><td>{a.triggeredAt?`Triggered ${new Date(a.triggeredAt).toLocaleTimeString()}`:'Watching'}</td><td>{a.triggeredAt&&<button onClick={()=>setWorkspace(w=>({...w,alerts:w.alerts.map(v=>v.id===a.id?{...v,triggeredAt:undefined}:v)}))}>Rearm</button>}<button onClick={()=>setWorkspace(w=>({...w,alerts:w.alerts.filter(v=>v.id!==a.id)}))}>Remove</button></td></tr>)}{!workspace.alerts.length&&<EmptyRow columns={4}>Add an alert to watch a price level</EmptyRow>}</tbody></table>}</div>
    </section>}
    {notice&&<div class="workspace-notice" role="status"><span>{notice}</span><button aria-label="Dismiss notification" onClick={()=>setNotice('')}>×</button></div>}
    {dialog&&<IndicatorDialog symbol={workspace.charts.find(c=>c.id===dialog)!.symbol} instances={workspace.charts.find(c=>c.id===dialog)!.indicators} change={instances=>update(dialog,{indicators:instances})} close={()=>setDialog(undefined)}/>}
    {alertDialog&&<div class="modal-backdrop"><form class="panel alert-dialog" role="dialog" aria-modal="true" aria-label="Create price alert" onSubmit={e=>{e.preventDefault();const price=Number(alertPrice);if(!Number.isFinite(price)||price<=0)return;setWorkspace(w=>({...w,alerts:[...w.alerts,{id:crypto.randomUUID(),symbol:active.symbol,price,direction,createdAt:new Date().toISOString()}]}));setAlertDialog(false);setTab('alerts');setDock(true);}}><h2>Price alert · {active.symbol}</h2><label>Price<input autoFocus aria-label="Alert price" type="number" min="0.0001" step="any" required value={alertPrice} onInput={e=>setAlertPrice(e.currentTarget.value)}/></label><label>Condition<select value={direction} onChange={e=>setDirection(e.currentTarget.value as PriceAlert['direction'])}><option value="crossing">Crossing</option><option value="up">Crossing up</option><option value="down">Crossing down</option></select></label><p>Alerts watch live prices while this workspace is open.</p><div class="dialog-actions"><button class="primary">Create alert</button><button type="button" onClick={()=>setAlertDialog(false)}>Cancel</button>{typeof Notification!=='undefined'&&Notification.permission==='default'&&<button type="button" onClick={()=>void Notification.requestPermission()}>Enable notifications</button>}</div></form></div>}
  </div>;
}
