import { availableInterval, isObservation, reference, references } from '../core/reference';
import { chartOnly, chartSymbol, isCryptoPair, validChartSymbol } from '../core/chart-symbol';
import { stockPosition } from '../core/stock';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { Session } from '../app/session';
import type { Vault } from '../core/vault';
import type { Candle } from '../charting/types';
import type { Position } from '../core/types';
import { isWorkingOrder } from '../core/orders';
import { CHART_TYPES, DRAWING_TOOLS, INTERVALS, crossed, readWorkspace, shareDrawings, workspaceForStorage, type ChartConfig, type DrawingTool, type TrendlineAlert } from '../charting/workspace';
import { toolHint } from '../charting/tools';
import { DrawingHistory } from '../charting/drawing-history';
import { preserveEditedTrendlines } from '../charting/auto-trendlines';
import type { ExplorerSelection } from '../explorer/types';
import { openExplorerChart } from '../explorer/chart';
import { explorerPrice } from '../explorer/format';
import { ChartLink, ChartPane } from './chart-pane';
import { ProjectionControl } from './chart-projection';
import { ImpliedMoveControl } from './implied-moves';
import { ChartGrid } from './chart-grid';
import { IndicatorDialog } from './indicator-dialog';
import { useTradeSetup } from './trade-setup';
import { QuickTrade } from './quick-trade';
import { UncertainOrders } from './uncertain-orders';
import { OrdersPanel, type OrderFilter, type OrderScope } from './orders';
import { chartPrice, money, number, useFeature } from './hooks';
import { Pnl, EmptyRow } from './controls';
import { DrawingRail, initialControls, toolIcon } from './drawing-rail';
import { DrawingSession } from './drawing-session';
import { DrawingScale } from './drawing-scale';
import { AlertDialog, type AlertTarget } from './alert-dialog';
import { TrendlineAlerts } from './trendline-alerts';
import { Icon } from './icons';
import { Watchlist } from './watchlist';


export function TerminalView({session,vault,symbols,changeWatchlist,openChart,chartOpened}:{session:Session;vault:Vault;symbols:string[];changeWatchlist:(symbols:string[])=>void;openChart?:ExplorerSelection;chartOpened?:()=>void}){
  const market=useFeature(session.market),portfolio=useFeature(session.portfolio),trading=useFeature(session.trading);
  const [workspace,setWorkspace]=useState(()=>readWorkspace(vault,symbols)),[maximized,setMaximized]=useState<string>(),[tool,setTool]=useState<DrawingTool>('Cursor'),[controls,setControls]=useState(initialControls);
  const [dialog,setDialog]=useState<string>(),[alertTarget,setAlertTarget]=useState<AlertTarget>();
  const [alertStatuses,setAlertStatuses]=useState<Record<string,string>>({});
  const [notice,setNotice]=useState(''),[tab,setTab]=useState<'positions'|'orders'|'alerts'>('positions');
  const [orderScope,setOrderScope]=useState<OrderScope>('all'),[orderFilter,setOrderFilter]=useState<OrderFilter>('working');
  useEffect(()=>{if(market.cacheWarning)setNotice(market.cacheWarning);},[market.cacheWarning]);
  const [replays,setReplays]=useState<Record<string,boolean>>({}),[sidebar,setSidebar]=useState(true),[dock,setDock]=useState(true),[objects,setObjects]=useState(false);
  const [activeBars, setActiveBars] = useState<readonly Candle[] | null>(null);
  const tickerInput=useRef<HTMLInputElement>(null);
  const history=useRef(new DrawingHistory()).current;
  // Bind shortcuts during the commit so undo sees the same drawings as the object tree.
  useLayoutEffect(()=>{const shortcut=(event:KeyboardEvent)=>{
    if(event.defaultPrevented||event.isComposing||document.querySelector('[role=dialog],[role=alertdialog],[role=menu],dialog[open]'))return;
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
  const visible=useMemo(()=>workspace.charts.slice(0,workspace.count).map((chart):ChartConfig=>{
    const timeframe=availableInterval(chart.symbol,chart.compare,chart.timeframe);
    if(isObservation(chart.symbol))return {...chart,timeframe,type:'Line',projection:undefined};
    return timeframe===chart.timeframe?chart:{...chart,timeframe};
  }),[workspace.charts,workspace.count]);
  const active=visible.find(c=>c.id===workspace.active)??visible[0];
  useLayoutEffect(()=>{
    if(!openChart)return;
    const selection=openChart;
    setWorkspace(w=>openExplorerChart(w,active.id,selection));
    setMaximized(active.id);
    if(selection.plan)setNotice(`${selection.symbol} scan estimate · Entry ${explorerPrice(selection.plan.entry)} · Stop ${explorerPrice(selection.plan.stop)} · Target ${explorerPrice(selection.plan.target)} · ${selection.plan.rewardRisk.toFixed(2)}:1 reward/risk`);
    chartOpened?.();
  },[openChart]);
  const [ticker,setTicker]=useState(active.symbol),[compare,setCompare]=useState(active.compare);
  // Sync each field before paint so a pending update cannot overwrite the next edit.
  useLayoutEffect(()=>setTicker(active.symbol),[active.id,active.symbol]);
  useLayoutEffect(()=>setCompare(active.compare),[active.id,active.compare]);
  const intervals=INTERVALS.filter(t=>availableInterval(active.symbol,active.compare,t.value)===t.value);
  const drawings=useMemo(()=>active.drawings.filter(d=>d.symbol===active.symbol),[active.drawings,active.symbol]);
  const setup=useTradeSetup(session,active,chartOnly(active.symbol)?null:activeBars,workspace.riskPercent,
    riskPercent=>setWorkspace(w=>({...w,riskPercent})),!!replays[active.id]);
  const owner=(chart:ChartConfig)=>workspace.syncDrawings?{...chart,id:'shared'}:chart;
  const selectTool=(next:DrawingTool)=>{
    setTool(next);
    if(next!=='Cursor'&&controls.hideDrawings)setControls({...controls,hideDrawings:false});
  };
  useLayoutEffect(()=>{link.current.views.configure(workspace.syncViewRange,active.id);},[workspace.syncViewRange,active.id]);
  const current=useRef(workspace);current.current=workspace;
  useEffect(()=>{const timer=setTimeout(()=>{void vault.set('workspace',workspaceForStorage(workspace)).catch(()=>setNotice('Workspace could not be saved. Check browser storage.'));},250);return()=>clearTimeout(timer);},[workspace,vault]);
  useEffect(()=>()=>{void vault.set('workspace',workspaceForStorage(current.current)).catch(()=>{});},[vault]);
  const watched=[...new Set([...symbols,...visible.flatMap(c=>[c.symbol,c.compare]),
    ...workspace.alerts.filter(a=>!a.triggeredAt).flatMap(a=>a.kind==='trendline'?[a.symbol,a.line.compare]:[a.symbol])].filter(Boolean))].join(',');
  useEffect(()=>{session.watch(watched.split(','));},[session,watched]);
  const trendlineStatus=useCallback((patch:Record<string,string>)=>setAlertStatuses(old=>
    Object.entries(patch).every(([id,status])=>old[id]===status)?old:{...old,...patch}),[]);
  const fireTrendline=useCallback((alert:TrendlineAlert,price:number)=>{
    const body=`${alert.symbol} crossed its ${alert.line.scale==='log'?'log':'linear'} trend line at ${chartPrice(alert.symbol,price)}.`;
    setNotice('Trendline alert: '+body);
    setWorkspace(w=>({...w,alerts:w.alerts.map(a=>a.id===alert.id&&!a.triggeredAt?{...a,triggeredAt:new Date().toISOString()}:a)}));
    if(typeof Notification!=='undefined'&&Notification.permission==='granted')try{new Notification('Paca trendline alert',{body});}catch{/* In-app alert remains available. */}
  },[]);
  const rearmAlert=(id:string)=>{
    setAlertStatuses(old=>{const next={...old};delete next[id];return next;});
    setWorkspace(w=>({...w,alerts:w.alerts.map(a=>a.id===id?{...a,triggeredAt:undefined}:a)}));
  };
  useEffect(()=>{
    const fired=new Set<string>();
    for(const alert of workspace.alerts){if(alert.kind==='trendline')continue;const q=market.quotes[alert.symbol],previous=prices.current.get(alert.symbol);
      if(alert.triggeredAt||!q||previous===undefined||Date.now()-Date.parse(q.timestamp)>60_000)continue;
      if(crossed(alert,previous,q.price)){fired.add(alert.id);setNotice(`Price alert: ${alert.symbol} crossed ${chartPrice(alert.symbol,alert.price)}.`);
        if(typeof Notification!=='undefined'&&Notification.permission==='granted')try{new Notification('Paca price alert',{body:`${alert.symbol} crossed ${chartPrice(alert.symbol,alert.price)}`});}catch{/* In-app alert remains available if desktop notifications fail. */}
      }
    }
    Object.entries(market.quotes).forEach(([symbol,q])=>prices.current.set(symbol,q.price));
    if(fired.size)setWorkspace(w=>({...w,alerts:w.alerts.map(a=>fired.has(a.id)?{...a,triggeredAt:new Date().toISOString()}:a)}));
  },[market.quotes,workspace.alerts]);
  const apply=(id:string,patch:Partial<ChartConfig>)=>setWorkspace(w=>({...w,charts:w.charts.map(c=>c.id===id?{...c,...patch}:{...c,
    ...(w.syncDrawings&&patch.drawings?{drawings:patch.drawings}:{}),
    ...(w.syncSymbol&&patch.symbol?{symbol:patch.symbol}:{}),...(w.syncTimeframe&&patch.timeframe?{timeframe:patch.timeframe}:{})})}));
  const update=(id:string,patch:Partial<ChartConfig>)=>{
    if(patch.drawings){
      const chart=workspace.charts.find(c=>c.id===id)!;
      patch={...patch,drawings:preserveEditedTrendlines(chart.drawings,patch.drawings)};
      history.record(owner(chart),patch.drawings!);
    }
    apply(id,patch);
  };
  const step=(direction:'undo'|'redo')=>{
    const drawings=history.step(owner(active),direction);
    if(drawings)apply(active.id,{drawings});
  };
  const choose=(symbol:string)=>{update(active.id,{symbol});setTicker(symbol);};
  const act=async(work:()=>Promise<unknown>)=>{if(commandBusy.current)return;commandBusy.current=true;try{await work();await session.portfolio.refresh();}catch(e){setNotice(e instanceof Error?e.message:'Action failed.');}finally{commandBusy.current=false;}};
  const suggestions=useMemo(()=><datalist id="market-symbols">{Object.entries(references).map(([symbol,ref])=><option key={symbol} value={symbol}>{ref.name}</option>)}{market.cryptoPairs?.map(pair=><option key={pair} value={pair}>Crypto · 24/7</option>)}</datalist>,[market.cryptoPairs]);
  const working=portfolio.orders.filter(o=>isWorkingOrder(o.status));
  const locked=session.environment==='live'&&!trading.liveArmed;
  return <div class={`workspace ${sidebar?'':'without-sidebar'} ${dock?'':'without-dock'} ${tab==='orders'?'orders-open':''}`}>
    {suggestions}
    <TrendlineAlerts market={session.market} model={market} alerts={workspace.alerts} fire={fireTrendline} status={trendlineStatus}/>
    <div class="workspace-toolbar"><form class="symbol-search" onSubmit={e=>{e.preventDefault();const value=chartSymbol(ticker);if(validChartSymbol(value))choose(value);else setNotice('Enter a ticker, index, macro series or pair.');}}><Icon name="search"/><input ref={tickerInput} title="Symbol search (Ctrl+K) · Try AAPL, DXY, US10Y or ETH/USD" aria-label="Chart ticker" list="market-symbols" onFocus={session.market.loadCryptoPairs} value={ticker} onInput={e=>setTicker(e.currentTarget.value)}/><button title="Load symbol">Go</button></form>
      <div class="timeframe-buttons">{intervals.filter(t=>['1Min','5Min','15Min','1Hour','1Day','1Week'].includes(t.value)||intervals.length<4).map(t=><button aria-pressed={active.timeframe===t.value} onClick={()=>update(active.id,{timeframe:t.value})}>{t.label}</button>)}<select aria-label="Chart timeframe" value={active.timeframe} onChange={e=>update(active.id,{timeframe:e.currentTarget.value as ChartConfig['timeframe']})}>{intervals.map(t=><option value={t.value}>{t.label}</option>)}</select></div>
      <select aria-label="Chart type" disabled={isObservation(active.symbol)} value={active.type} onChange={e=>update(active.id,{type:e.currentTarget.value as ChartConfig['type']})}>{CHART_TYPES.map(t=><option>{t}</option>)}</select>
      <button class="indicators-trigger" onClick={()=>setDialog(active.id)}><Icon name="indicators"/><span>Indicators</span></button>
      <ImpliedMoveControl chart={active} change={impliedMoves=>update(active.id,{impliedMoves})}/>
      {!isObservation(active.symbol)&&<ProjectionControl chart={active} change={projection=>{
        if (!active.projection && projection) link.current.views.lead(active.id);
        update(active.id,{projection});
      }}/>}
      <button class="alert-trigger" onClick={()=>setAlertTarget({symbol:active.symbol,price:market.quotes[active.symbol]?.price})}><Icon name="bell"/><span>Alert</span></button>
      <div class="toolbar-spacer"/><div class="layout-controls" role="group" aria-label="Chart layout">{[1,2,3,4,5,6].map(n=><button aria-label={`${n} ${n===1?'chart':'charts'}`} aria-pressed={workspace.count===n} onClick={()=>{setMaximized(undefined);setWorkspace(w=>({...w,count:n,active:w.charts.slice(0,n).some(c=>c.id===w.active)?w.active:w.charts[0].id}));}}><span class={`layout-icon count-${n}`}>{Array.from({length:n},()=> <i/>)}</span>{n}</button>)}</div>
      <details class="sync-menu"><summary>Sync</summary><div>{(['syncSymbol','syncTimeframe','syncCrosshair','syncViewRange'] as const).map(key=><label class="checkbox"><input type="checkbox" checked={workspace[key]} onChange={e=>setWorkspace(w=>({...w,[key]:e.currentTarget.checked}))}/>{key==='syncSymbol'?'Symbol':key==='syncTimeframe'?'Timeframe':key==='syncCrosshair'?'Crosshair':'View range'}</label>)}</div></details>
      <button class="icon-button" aria-label="Toggle watchlist and trading" aria-pressed={sidebar} title="Watchlist and trading" onClick={()=>setSidebar(!sidebar)}><Icon name="sidebar"/></button>
      <button class="icon-button" aria-label="Focus charts" aria-pressed={!sidebar&&!dock} title="Focus charts" onClick={()=>{const focus=sidebar||dock;setSidebar(!focus);setDock(!focus);}}><Icon name={!sidebar&&!dock?"collapse":"expand"}/></button>
    </div>
    <DrawingRail tool={tool} select={selectTool} controls={controls} setControls={setControls}
      synced={workspace.syncDrawings} sync={()=>{
        history.clear();
        setWorkspace(w=>({...w,syncDrawings:!w.syncDrawings,charts:w.syncDrawings?w.charts:shareDrawings(w.charts)}));
      }}
      objects={objects&&sidebar} toggleObjects={()=>{setObjects(!objects||!sidebar);setSidebar(true);}}
      drawingCount={drawings.length} studyCount={active.indicators.length}
      remove={(drawings,studies)=>update(active.id,{
        ...(drawings?{drawings:active.drawings.filter(d=>d.symbol!==active.symbol)}:{}),
        ...(studies?{indicators:[]}:{}),
      })}/>
    <div class="drawing-toolbar">
      <button class="icon-button" aria-label="Undo drawing" title="Undo drawing (Ctrl+Z)" disabled={!history.can(owner(active),'undo')} onClick={()=>step('undo')}><Icon name="undo" size={17}/></button>
      <button class="icon-button" aria-label="Redo drawing" title="Redo drawing (Ctrl+Shift+Z)" disabled={!history.can(owner(active),'redo')} onClick={()=>step('redo')}><Icon name="redo" size={17}/></button>
      <select aria-label="Drawing tool" value={tool} onChange={e=>selectTool(e.currentTarget.value as DrawingTool)}>{DRAWING_TOOLS.map(t=><option>{t}</option>)}</select>
      <span class="drawing-hint">{toolHint(tool)}</span>
      <div class="toolbar-spacer"/>
      <form class="compare-form" onSubmit={e=>{e.preventDefault();const value=chartSymbol(compare);if(!value||validChartSymbol(value))update(active.id,{compare:value});else setNotice('Enter a valid comparison symbol.');}}><input aria-label="Compare symbol" list="market-symbols" onFocus={session.market.loadCryptoPairs} placeholder="Symbol" value={compare} onInput={e=>setCompare(e.currentTarget.value)}/><button>Compare</button>{active.compare&&<button type="button" aria-label="Remove comparison" onClick={()=>update(active.id,{compare:''})}><Icon name="close" size={14}/></button>}</form>
      {reference(active.symbol)?<span>{reference(active.symbol)?.source}</span>:isCryptoPair(active.symbol)?<span title="Spot crypto trades every day">24/7</span>:
        <label class="checkbox"><input type="checkbox" checked={active.extended} onChange={e=>update(active.id,{extended:e.currentTarget.checked})}/>Ext</label>}
      <select aria-label="Price scale" value={active.scale} onChange={e=>update(active.id,{scale:e.currentTarget.value as ChartConfig['scale']})}><option value="normal">Linear</option><option value="log">Log</option><option value="percent">Percent</option><option value="indexed">Indexed to 100</option></select>
    </div>
    <ChartGrid count={maximized?1:workspace.count} split={maximized?undefined:workspace.splits[String(workspace.count)]} change={split=>setWorkspace(w=>({...w,splits:{...w.splits,[w.count]:split}}))}>
      {visible.filter(c=>!maximized||c.id===maximized).map(c=><ChartPane key={c.id} publishBars={setActiveBars} session={session} config={c} active={active.id===c.id} maximized={maximized===c.id} tool={tool} done={()=>{if(!controls.keep||tool.startsWith('Zoom'))setTool('Cursor');}}
        setup={active.id===c.id&&!chartOnly(c.symbol)&&!controls.hideSetup?setup:undefined}
        magnet={controls.magnet} hidden={controls.hideDrawings} locked={controls.locked} hideStudies={controls.hideStudies} hideOrders={controls.hideOrders} link={link.current} syncCrosshair={workspace.syncCrosshair}
        notice={setNotice} alert={price=>setAlertTarget({symbol:c.symbol,price})} trendlineAlert={line=>setAlertTarget({symbol:c.symbol,line})}
        orders={()=>{setWorkspace(w=>({...w,active:c.id}));setOrderScope('chart');setOrderFilter('all');setTab('orders');setDock(true);}}
        activate={()=>setWorkspace(w=>w.active===c.id?w:{...w,active:c.id})} maximize={()=>{setWorkspace(w=>({...w,active:c.id}));setMaximized(maximized?undefined:c.id);}}
        change={patch=>update(c.id,patch)} indicators={()=>{setDialog(c.id);setWorkspace(w=>({...w,active:c.id}));}} replayChanged={replaying=>setReplays(r=>({...r,[c.id]:replaying}))}/>) }
    </ChartGrid>
    {sidebar&&<aside class={`workspace-sidebar ${!chartOnly(active.symbol)&&setup.open?'with-setup':''}`}><div class="sidebar-content">
      {objects?<section class="object-tree">
        <div class="section-heading"><h2>Object tree</h2><button class="icon-button" aria-label="Back to watchlist" onClick={()=>setObjects(false)}><Icon name="close"/></button></div>
        <div class="object-tree-symbol">{active.symbol}<span>{drawings.length} drawings · {active.indicators.length} studies</span></div>
        {controls.hideDrawings&&drawings.length>0&&<div class="object-tree-mask">Drawings hidden
          <button onClick={()=>setControls({...controls,hideDrawings:false})}>Restore visibility</button>
        </div>}
        <div class="object-list">
          {drawings.map(d=>{
            const visibility=`${d.hidden?'Show':'Hide'} ${d.tool} drawing`;
            return <div key={d.id} data-hidden={d.hidden||undefined}>
              <div class="object-item-heading"><Icon name={toolIcon(d.tool)} size={16}/>
                <span title={d.text||d.tool}>{d.text||d.tool}</span>
                <button class="icon-button" aria-label={visibility} title={visibility}
                  onClick={()=>update(active.id,{drawings:active.drawings.map(v=>v===d?{...d,hidden:!d.hidden}:v)})}>
                  <Icon name={d.hidden?'eyeOff':'eye'} size={17}/>
                </button>
                <button class="icon-button" aria-label={`Delete ${d.tool} drawing`} title="Delete drawing"
                  onClick={()=>update(active.id,{drawings:active.drawings.filter(v=>v!==d)})}><Icon name="trash" size={15}/></button>
              </div>
              <div class="object-item-details">
                <small title={`Anchor price: ${chartPrice(d.symbol,d.points[0]?.price)}${d.hidden?' · Hidden':''}`}>{chartPrice(d.symbol,d.points[0]?.price)}{d.hidden&&' · Hidden'}</small>
                <DrawingSession compact drawing={d} change={session=>update(active.id,{drawings:active.drawings.map(v=>v===d?{...d,session}:v)})}/>
                <DrawingScale compact drawing={d} change={scale=>update(active.id,{drawings:active.drawings.map(v=>v===d?{...d,scale}:v)})}/>
              </div>
            </div>;
          })}
          {!drawings.length&&<p class="watchlist-empty">Choose a drawing tool on the left, then click the chart.</p>}
        </div>
        <button class="manage-studies" onClick={()=>setDialog(active.id)}><Icon name="indicators"/>Manage {active.indicators.length} studies</button>
      </section>:<Watchlist loadPairs={session.market.loadCryptoPairs} symbols={symbols} quotes={market.quotes} selected={active.symbol} choose={choose} change={changeWatchlist} notice={setNotice}/>}
      <QuickTrade session={session} chart={active} setup={setup} replaying={!!replays[active.id]} notice={setNotice} onCloseReady={fn=>{closePosition.current=fn;}}/>
    </div></aside>}
    <section class={`trading-dock ${dock?'':'collapsed'}`}><div class="dock-tabs">{(['positions','orders','alerts'] as const).map(t=><button aria-pressed={tab===t} onClick={()=>{setTab(t);setDock(true);}}>{t} <span>{t==='positions'?portfolio.positions.length:t==='orders'?working.length:workspace.alerts.filter(a=>!a.triggeredAt).length}</span></button>)}<div class="toolbar-spacer"/><span class="dock-broker">ALPACA</span><button onClick={()=>void act(()=>session.trading.reconcile())}>Reconcile</button><button class="icon-button" aria-label={dock?'Collapse trading panel':'Expand trading panel'} title={dock?'Collapse trading panel':'Expand trading panel'} onClick={()=>setDock(!dock)}><Icon name="chevron"/></button></div>
      <UncertainOrders trading={session.trading}/>
      <div class="dock-table">{tab==='positions'?<table><thead><tr><th>Symbol</th><th>Side</th><th class="numeric">Shares</th><th class="numeric">Avg. entry</th><th class="numeric">Last</th><th class="numeric">Position value</th><th class="numeric">Unrealized P/L</th><th/></tr></thead><tbody>{portfolio.positions.map(p=><tr><td>{stockPosition(p)?<button class="text-button" onClick={()=>choose(p.symbol)}>{p.symbol}</button>:p.symbol}</td><td class={p.side==='long'?'positive':'negative'}>{p.side.toUpperCase()}</td><td class="numeric">{number(Math.abs(p.qty))}</td><td class="numeric">{money(p.avgEntryPrice)}</td><td class="numeric">{money(p.currentPrice)}</td><td class="numeric">{money(p.marketValue)}</td><td class="numeric"><Pnl value={p.unrealizedPl}/></td><td><button disabled={!stockPosition(p)||locked||!sidebar||!!replays[active.id]} title={!stockPosition(p)?'Only US stock and ETF positions can be traded here':!sidebar?'Open the sidebar to trade':undefined} onClick={()=>void closePosition.current?.(p)}>{p.side==='short'?'Cover':'Close'}</button></td></tr>)}{!portfolio.positions.length&&<EmptyRow columns={8}>No open positions</EmptyRow>}</tbody></table>
      :tab==='orders'?<OrdersPanel history={session.orderHistory} current={portfolio.orders} symbol={active.symbol} scope={orderScope} filter={orderFilter}
        changeScope={setOrderScope} changeFilter={setOrderFilter} locked={locked} choose={choose} reconcile={()=>void act(()=>session.trading.reconcile())}
        cancel={id=>void act(async()=>{const c=await session.trading.cancelManual(crypto.randomUUID(),id);setNotice(c.error??'Cancellation requested. Waiting for broker confirmation.');})}/>
      :<table><thead><tr><th>Symbol</th><th>Condition</th><th>Status</th><th/></tr></thead><tbody>{workspace.alerts.map(a=><tr key={a.id}><td>{a.symbol}</td><td title={a.kind==='trendline'?a.line.points.map(p=>`${new Date(p.time*1000).toLocaleString()}: ${chartPrice(a.symbol,p.price)}`).join(' → '):undefined}>{a.direction==='crossing'?'Crossing':`Crossing ${a.direction}`} {a.kind==='trendline'?`trend line ${a.line.points.map(p=>chartPrice(a.symbol,p.price)).join(' → ')} · ${INTERVALS.find(t=>t.value===a.line.timeframe)!.label} · ${a.line.scale==='log'?'Log':'Linear'}`:chartPrice(a.symbol,a.price)}</td><td>{a.triggeredAt?`Triggered ${new Date(a.triggeredAt).toLocaleTimeString()}`:a.kind==='trendline'?(alertStatuses[a.id]??'Loading candles'):'Watching'}</td><td>{a.triggeredAt&&<button onClick={()=>rearmAlert(a.id)}>Rearm</button>}<button onClick={()=>setWorkspace(w=>({...w,alerts:w.alerts.filter(v=>v.id!==a.id)}))}>Remove</button></td></tr>)}{!workspace.alerts.length&&<EmptyRow columns={4}>Add an alert to watch a price level or trendline break</EmptyRow>}</tbody></table>}</div>
    </section>
    {notice&&<div class="workspace-notice" role="status"><span>{notice}</span><button aria-label="Dismiss notification" onClick={()=>setNotice('')}>×</button></div>}
    {dialog&&<IndicatorDialog symbol={workspace.charts.find(c=>c.id===dialog)!.symbol} instances={workspace.charts.find(c=>c.id===dialog)!.indicators} change={instances=>update(dialog,{indicators:instances})} close={()=>setDialog(undefined)}/>}
    {alertTarget&&<AlertDialog target={alertTarget} close={()=>setAlertTarget(undefined)} save={alert=>{
      setWorkspace(w=>({...w,alerts:[...w.alerts,alert]}));setAlertTarget(undefined);setTab('alerts');setDock(true);
    }}/>}
  </div>;
}
