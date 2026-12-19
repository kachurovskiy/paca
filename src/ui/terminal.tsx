import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { Session } from '../app/session';
import type { Vault } from '../core/vault';
import type { Position } from '../core/types';
import { isWorkingOrder } from '../core/orders';
import { CHART_TYPES, DRAWING_TOOLS, INTERVALS, crossed, readWorkspace, validSymbol, type ChartConfig, type DrawingTool, type PriceAlert } from '../charting/workspace';
import { DrawingHistory } from '../charting/drawing-history';
import { ChartLink, ChartPane } from './chart-pane';
import { ChartGrid } from './chart-grid';
import { IndicatorDialog } from './indicator-dialog';
import { QuickTrade } from './quick-trade';
import { UncertainOrders } from './uncertain-orders';
import { money, number, useFeature } from './hooks';
import { Pnl, EmptyRow } from './controls';
import { Icon, type IconName } from './icons';
import { Watchlist } from './watchlist';

const toolIcons:Record<DrawingTool,IconName>={'Cursor':'cursor','Horizontal':'horizontal','Vertical':'vertical','Trend line':'trend','Ray':'ray','Rectangle':'rectangle','Fibonacci':'fibonacci','Measure':'measure','Long position':'long','Short position':'short','Anchored VWAP':'wave','Text':'text'};

export function TerminalView({session,vault,symbols,changeWatchlist}:{session:Session;vault:Vault;symbols:string[];changeWatchlist:(symbols:string[])=>void}){
  const market=useFeature(session.market),portfolio=useFeature(session.portfolio),trading=useFeature(session.trading);
  const [workspace,setWorkspace]=useState(()=>readWorkspace(vault,symbols)),[maximized,setMaximized]=useState<string>(),[tool,setTool]=useState<DrawingTool>('Cursor'),[magnet,setMagnet]=useState(false);
  const [dialog,setDialog]=useState<string>(),[alertDialog,setAlertDialog]=useState(false),[alertPrice,setAlertPrice]=useState(''),[direction,setDirection]=useState<PriceAlert['direction']>('crossing');
  const [ticker,setTicker]=useState(''),[compare,setCompare]=useState(''),[notice,setNotice]=useState(''),[tab,setTab]=useState<'positions'|'orders'|'alerts'>('positions');
  const [replays,setReplays]=useState<Record<string,boolean>>({}),[sidebar,setSidebar]=useState(true),[dock,setDock]=useState(true),[objects,setObjects]=useState(false);
  const tickerInput=useRef<HTMLInputElement>(null);
  const history=useRef(new DrawingHistory()).current;
  useEffect(()=>{const shortcut=(event:KeyboardEvent)=>{
    if(event.defaultPrevented||event.isComposing||document.querySelector('[role=dialog],[role=alertdialog],dialog[open]'))return;
    if((event.ctrlKey||event.metaKey)&&!event.altKey&&['z','y'].includes(event.key.toLowerCase())){
      if(event.target instanceof HTMLElement&&event.target.closest('input,textarea,[contenteditable]'))return;
      event.preventDefault();
      step(event.shiftKey||event.key.toLowerCase()==='y'?'redo':'undo');
      return;
    }
    if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='k'){event.preventDefault();tickerInput.current?.focus();tickerInput.current?.select();}
    if(event.key==='Escape')setTool('Cursor');
  };addEventListener('keydown',shortcut);return()=>removeEventListener('keydown',shortcut);},[workspace]);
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
  const apply=(id:string,patch:Partial<ChartConfig>)=>setWorkspace(w=>({...w,charts:w.charts.map(c=>c.id===id?{...c,...patch}:{...c,
    ...(w.syncSymbol&&patch.symbol?{symbol:patch.symbol}:{}),...(w.syncTimeframe&&patch.timeframe?{timeframe:patch.timeframe}:{})})}));
  const update=(id:string,patch:Partial<ChartConfig>)=>{
    if(patch.drawings)history.record(workspace.charts.find(c=>c.id===id)!,patch.drawings);
    apply(id,patch);
  };
  const step=(direction:'undo'|'redo')=>{
    const drawings=history.step(active,direction);
    if(drawings)apply(active.id,{drawings});
  };
  const choose=(symbol:string)=>{update(active.id,{symbol});setTicker(symbol);};
  const act=async(work:()=>Promise<unknown>)=>{if(commandBusy.current)return;commandBusy.current=true;try{await work();await session.portfolio.refresh();}catch(e){setNotice(e instanceof Error?e.message:'Action failed.');}finally{commandBusy.current=false;}};
  const working=portfolio.orders.filter(o=>isWorkingOrder(o.status));
  const locked=session.environment==='live'&&!trading.liveArmed;
  return <div class={`workspace ${sidebar?'':'without-sidebar'} ${dock?'':'without-dock'}`}>
    <div class="workspace-toolbar"><form class="symbol-search" onSubmit={e=>{e.preventDefault();const value=ticker.trim().toUpperCase();if(validSymbol(value))choose(value);else setNotice('Enter a valid US equity symbol.');}}><Icon name="search"/><input ref={tickerInput} title="Symbol search (Ctrl+K)" aria-label="Chart ticker" value={ticker} onInput={e=>setTicker(e.currentTarget.value)}/><button title="Load symbol">Go</button></form>
      <div class="timeframe-buttons">{INTERVALS.filter(t=>['1Min','5Min','15Min','1Hour','1Day','1Week'].includes(t.value)).map(t=><button aria-pressed={active.timeframe===t.value} onClick={()=>update(active.id,{timeframe:t.value})}>{t.label}</button>)}<select aria-label="Chart timeframe" value={active.timeframe} onChange={e=>update(active.id,{timeframe:e.currentTarget.value as ChartConfig['timeframe']})}>{INTERVALS.map(t=><option value={t.value}>{t.label}</option>)}</select></div>
      <select aria-label="Chart type" value={active.type} onChange={e=>update(active.id,{type:e.currentTarget.value as ChartConfig['type']})}>{CHART_TYPES.map(t=><option>{t}</option>)}</select>
      <button class="indicators-trigger" onClick={()=>setDialog(active.id)}><Icon name="indicators"/><span>Indicators</span></button>
      <button class="alert-trigger" onClick={()=>{setAlertPrice(String(market.quotes[active.symbol]?.price??''));setAlertDialog(true);}}><Icon name="bell"/><span>Alert</span></button>
      <div class="toolbar-spacer"/><div class="layout-controls" role="group" aria-label="Chart layout">{[1,2,3,4,5,6].map(n=><button aria-label={`${n} ${n===1?'chart':'charts'}`} aria-pressed={workspace.count===n} onClick={()=>{setMaximized(undefined);setWorkspace(w=>({...w,count:n,active:w.charts.slice(0,n).some(c=>c.id===w.active)?w.active:w.charts[0].id}));}}><span class={`layout-icon count-${n}`}>{Array.from({length:n},()=> <i/>)}</span>{n}</button>)}</div>
      <details class="sync-menu"><summary>Sync</summary><div>{(['syncSymbol','syncTimeframe','syncCrosshair','syncViewRange'] as const).map(key=><label class="checkbox"><input type="checkbox" checked={workspace[key]} onChange={e=>setWorkspace(w=>({...w,[key]:e.currentTarget.checked}))}/>{key==='syncSymbol'?'Symbol':key==='syncTimeframe'?'Timeframe':key==='syncCrosshair'?'Crosshair':'View range'}</label>)}</div></details>
      <button class="icon-button" aria-label="Toggle watchlist and trading" aria-pressed={sidebar} title="Watchlist and trading" onClick={()=>setSidebar(!sidebar)}><Icon name="sidebar"/></button>
      <button class="icon-button" aria-label="Focus charts" aria-pressed={!sidebar&&!dock} title="Focus charts" onClick={()=>{const focus=sidebar||dock;setSidebar(!focus);setDock(!focus);}}><Icon name={!sidebar&&!dock?"collapse":"expand"}/></button>
    </div>
    <div class="drawing-rail" role="toolbar" aria-label="Chart annotations">
      {DRAWING_TOOLS.map(t=><button key={t} class="icon-button" aria-label={`${t} tool`} title={`${t}${t==='Cursor'?' (Esc)':''}`} aria-pressed={tool===t} onClick={()=>setTool(t)}><Icon name={toolIcons[t]} size={21}/></button>)}
      <span class="rail-divider"/>
      <button class="icon-button" aria-label="Magnet" aria-pressed={magnet} title="Snap drawings to OHLC" onClick={()=>setMagnet(!magnet)}><Icon name="magnet" size={21}/></button>
      <button class="icon-button" aria-label="Undo drawing" title="Undo drawing (Ctrl+Z)" disabled={!history.can(active,'undo')} onClick={()=>step('undo')}><Icon name="undo" size={20}/></button>
      <button class="icon-button" aria-label="Redo drawing" title="Redo drawing (Ctrl+Shift+Z)" disabled={!history.can(active,'redo')} onClick={()=>step('redo')}><Icon name="redo" size={20}/></button>
      <div class="toolbar-spacer"/>
      <button class="icon-button" aria-label="Object tree" aria-pressed={objects&&sidebar} title="Drawings and studies" onClick={()=>{setObjects(!objects);setSidebar(true);}}><Icon name="layers" size={21}/></button>
    </div>
    <div class="drawing-toolbar"><select aria-label="Drawing tool" value={tool} onChange={e=>setTool(e.currentTarget.value as DrawingTool)}>{DRAWING_TOOLS.map(t=><option>{t}</option>)}</select>
      <span class="drawing-hint">{tool==='Cursor'?'Scroll to zoom · drag to pan':['Horizontal','Vertical','Text','Anchored VWAP'].includes(tool)?'Click a point on the chart':'Click two points on the chart'}</span>
      <div class="toolbar-spacer"/>
      <form class="compare-form" onSubmit={e=>{e.preventDefault();const value=compare.trim().toUpperCase();if(!value||validSymbol(value))update(active.id,{compare:value});else setNotice('Enter a valid comparison symbol.');}}><input aria-label="Compare symbol" placeholder="Compare symbol" value={compare} onInput={e=>setCompare(e.currentTarget.value)}/><button>Compare</button>{active.compare&&<button type="button" aria-label="Remove comparison" onClick={()=>update(active.id,{compare:''})}><Icon name="close" size={14}/></button>}</form>
      <label class="checkbox"><input type="checkbox" checked={active.extended} onChange={e=>update(active.id,{extended:e.currentTarget.checked})}/>Ext</label>
      <select aria-label="Price scale" value={active.scale} onChange={e=>update(active.id,{scale:e.currentTarget.value as ChartConfig['scale']})}><option value="normal">Linear</option><option value="log">Log</option><option value="percent">Percent</option><option value="indexed">Indexed to 100</option></select>
    </div>
    <ChartGrid count={maximized?1:workspace.count} split={maximized?undefined:workspace.splits[String(workspace.count)]} change={split=>setWorkspace(w=>({...w,splits:{...w.splits,[w.count]:split}}))}>
      {visible.filter(c=>!maximized||c.id===maximized).map(c=><ChartPane key={c.id} session={session} config={c} active={active.id===c.id} maximized={maximized===c.id} tool={tool} magnet={magnet} link={link.current} syncCrosshair={workspace.syncCrosshair}
        notice={setNotice} alert={price=>{setAlertPrice(String(price));setAlertDialog(true);}}
        activate={()=>setWorkspace(w=>w.active===c.id?w:{...w,active:c.id})} maximize={()=>{setWorkspace(w=>({...w,active:c.id}));setMaximized(maximized?undefined:c.id);}}
        change={patch=>update(c.id,patch)} indicators={()=>{setDialog(c.id);setWorkspace(w=>({...w,active:c.id}));}} replayChanged={replaying=>setReplays(r=>({...r,[c.id]:replaying}))}/>) }
    </ChartGrid>
    {sidebar&&<aside class="workspace-sidebar">
      {objects?<section class="object-tree"><div class="section-heading"><h2>Object tree</h2><button class="icon-button" aria-label="Back to watchlist" onClick={()=>setObjects(false)}><Icon name="close"/></button></div><div class="object-tree-symbol">{active.symbol}<span>{active.drawings.filter(d=>d.symbol===active.symbol).length} drawings · {active.indicators.length} studies</span></div>
        <div class="object-list">{active.drawings.filter(d=>d.symbol===active.symbol).map(d=><div key={d.id}><Icon name={toolIcons[d.tool]}/><span>{d.text||d.tool}<small>{money(d.points[0]?.price)}</small></span><button class="icon-button" aria-label={`Delete ${d.tool} drawing`} onClick={()=>update(active.id,{drawings:active.drawings.filter(v=>v.id!==d.id)})}><Icon name="trash" size={15}/></button></div>)}
        {!active.drawings.some(d=>d.symbol===active.symbol)&&<p class="watchlist-empty">Choose a drawing tool on the left, then click the chart.</p>}</div>
        <button class="manage-studies" onClick={()=>setDialog(active.id)}><Icon name="indicators"/>Manage {active.indicators.length} studies</button>
      </section>:<Watchlist symbols={symbols} quotes={market.quotes} selected={active.symbol} choose={choose} change={changeWatchlist} notice={setNotice}/>}
      <div class="symbol-overview"><div><span class={`ticker-mark tone-${active.symbol.charCodeAt(0)%5}`}>{active.symbol[0]}</span><strong>{active.symbol}</strong><span>US EQUITY · {market.feed.toUpperCase()}</span></div><div class="symbol-price">{money(market.quotes[active.symbol]?.price)}<span class={(market.quotes[active.symbol]?.changePercent??0)>=0?'positive':'negative'}>{market.quotes[active.symbol]?.changePercent!=null?`${market.quotes[active.symbol].changePercent!>=0?'+':''}${market.quotes[active.symbol].changePercent!.toFixed(2)}%`:'—'}</span></div></div>
      <QuickTrade session={session} symbol={active.symbol} replaying={!!replays[active.id]} notice={setNotice} onCloseReady={fn=>{closePosition.current=fn;}}/>
    </aside>}
    <section class={`trading-dock ${dock?'':'collapsed'}`}><div class="dock-tabs">{(['positions','orders','alerts'] as const).map(t=><button aria-pressed={tab===t} onClick={()=>{setTab(t);setDock(true);}}>{t} <span>{t==='positions'?portfolio.positions.length:t==='orders'?working.length:workspace.alerts.filter(a=>!a.triggeredAt).length}</span></button>)}<div class="toolbar-spacer"/><span class="dock-broker">ALPACA</span><button onClick={()=>void act(()=>session.trading.reconcile())}>Reconcile</button><button class="icon-button" aria-label={dock?'Collapse trading panel':'Expand trading panel'} title={dock?'Collapse trading panel':'Expand trading panel'} onClick={()=>setDock(!dock)}><Icon name="chevron"/></button></div>
      <UncertainOrders trading={session.trading}/>
      <div class="dock-table">{tab==='positions'?<table><thead><tr><th>Symbol</th><th>Side</th><th class="numeric">Shares</th><th class="numeric">Avg. entry</th><th class="numeric">Last</th><th class="numeric">Position value</th><th class="numeric">Unrealized P/L</th><th/></tr></thead><tbody>{portfolio.positions.map(p=><tr><td><button class="text-button" onClick={()=>choose(p.symbol)}>{p.symbol}</button></td><td class={p.side==='long'?'positive':'negative'}>{p.side.toUpperCase()}</td><td class="numeric">{number(Math.abs(p.qty))}</td><td class="numeric">{money(p.avgEntryPrice)}</td><td class="numeric">{money(p.currentPrice)}</td><td class="numeric">{money(p.marketValue)}</td><td class="numeric"><Pnl value={p.unrealizedPl}/></td><td><button disabled={locked||!sidebar||!!replays[active.id]} title={!sidebar?'Open the sidebar to trade':undefined} onClick={()=>void closePosition.current?.(p)}>{p.side==='short'?'Cover':'Close'}</button></td></tr>)}{!portfolio.positions.length&&<EmptyRow columns={8}>No open positions</EmptyRow>}</tbody></table>
      :tab==='orders'?<table><thead><tr><th>Symbol</th><th>Side / type</th><th class="numeric">Filled / shares</th><th class="numeric">Price</th><th>Status</th><th/></tr></thead><tbody>{working.map(o=><tr><td>{o.symbol}</td><td>{o.side.toUpperCase()} · {o.type}</td><td class="numeric">{o.filledQty} / {o.qty}</td><td class="numeric">{money(o.limitPrice??o.stopPrice)}</td><td>{o.status}</td><td><button disabled={locked} onClick={()=>void act(async()=>{const c=await session.trading.cancelManual(crypto.randomUUID(),o.id);setNotice(c.error??'Cancellation requested. Waiting for broker confirmation.');})}>Cancel</button></td></tr>)}{!working.length&&<EmptyRow columns={6}>No working orders</EmptyRow>}</tbody></table>
      :<table><thead><tr><th>Symbol</th><th>Condition</th><th>Status</th><th/></tr></thead><tbody>{workspace.alerts.map(a=><tr><td>{a.symbol}</td><td>{a.direction==='crossing'?'Crossing':`Crossing ${a.direction}`} {money(a.price)}</td><td>{a.triggeredAt?`Triggered ${new Date(a.triggeredAt).toLocaleTimeString()}`:'Watching'}</td><td>{a.triggeredAt&&<button onClick={()=>setWorkspace(w=>({...w,alerts:w.alerts.map(v=>v.id===a.id?{...v,triggeredAt:undefined}:v)}))}>Rearm</button>}<button onClick={()=>setWorkspace(w=>({...w,alerts:w.alerts.filter(v=>v.id!==a.id)}))}>Remove</button></td></tr>)}{!workspace.alerts.length&&<EmptyRow columns={4}>Add an alert to watch a price level</EmptyRow>}</tbody></table>}</div>
    </section>
    {notice&&<div class="workspace-notice" role="status"><span>{notice}</span><button aria-label="Dismiss notification" onClick={()=>setNotice('')}>×</button></div>}
    {dialog&&<IndicatorDialog symbol={workspace.charts.find(c=>c.id===dialog)!.symbol} instances={workspace.charts.find(c=>c.id===dialog)!.indicators} change={instances=>update(dialog,{indicators:instances})} close={()=>setDialog(undefined)}/>}
    {alertDialog&&<div class="modal-backdrop"><form class="panel alert-dialog" role="dialog" aria-modal="true" aria-label="Create price alert" onSubmit={e=>{e.preventDefault();const price=Number(alertPrice);if(!Number.isFinite(price)||price<=0)return;setWorkspace(w=>({...w,alerts:[...w.alerts,{id:crypto.randomUUID(),symbol:active.symbol,price,direction,createdAt:new Date().toISOString()}]}));setAlertDialog(false);setTab('alerts');setDock(true);}}><h2>Price alert · {active.symbol}</h2><label>Price<input autoFocus aria-label="Alert price" type="number" min="0.0001" step="any" required value={alertPrice} onInput={e=>setAlertPrice(e.currentTarget.value)}/></label><label>Condition<select value={direction} onChange={e=>setDirection(e.currentTarget.value as PriceAlert['direction'])}><option value="crossing">Crossing</option><option value="up">Crossing up</option><option value="down">Crossing down</option></select></label><p>Alerts watch live prices while this workspace is open.</p><div class="dialog-actions"><button class="primary">Create alert</button><button type="button" onClick={()=>setAlertDialog(false)}>Cancel</button>{typeof Notification!=='undefined'&&Notification.permission==='default'&&<button type="button" onClick={()=>void Notification.requestPermission()}>Enable notifications</button>}</div></form></div>}
  </div>;
}
