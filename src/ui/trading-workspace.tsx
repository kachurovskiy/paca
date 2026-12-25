import { createContext, type ComponentChildren } from 'preact';
import { useCallback, useContext, useEffect, useRef, useState } from 'preact/hooks';
import type { Session } from '../app/session';
import type { Vault } from '../core/vault';
import { crossed, readWorkspace, workspaceForStorage, type TrendlineAlert } from '../charting/workspace';
import type { AlertTimelines } from '../charting/trendline-alerts';
import type { OrderFilter } from './orders';
import { chartPrice, useFeature } from './hooks';
import { TrendlineAlerts } from './trendline-alerts';

export type PortfolioTab = 'positions' | 'orders' | 'alerts';
function useWorkspaceState(session: Session, vault: Vault, symbols: string[]) {
  const [workspace,setWorkspace]=useState(()=>readWorkspace(vault,symbols));
  const [notice,setNotice]=useState(''),[alertStatuses,setAlertStatuses]=useState<Record<string,string>>({});
  const [alertTimelines,setAlertTimelines]=useState<AlertTimelines>({});
  const [portfolioTab,setPortfolioTab]=useState<PortfolioTab>('positions'),[portfolioSymbol,setPortfolioSymbol]=useState('');
  const [orderFilter,setOrderFilter]=useState<OrderFilter>('working');
  const market=useFeature(session.market),prices=useRef(new Map<string,number>());
  const current=useRef(workspace);current.current=workspace;
  useEffect(()=>{const timer=setTimeout(()=>{void vault.set('workspace',workspaceForStorage(workspace)).catch(()=>setNotice('Workspace could not be saved. Check browser storage.'));},250);return()=>clearTimeout(timer);},[workspace,vault]);
  useEffect(()=>()=>{void vault.set('workspace',workspaceForStorage(current.current)).catch(()=>{});},[vault]);
  const watched=[...new Set([...symbols,...workspace.charts.slice(0,workspace.count).flatMap(c=>[c.symbol,c.compare]),
    ...workspace.alerts.filter(a=>!a.triggeredAt).flatMap(a=>a.kind==='trendline'?[a.symbol,a.line.compare]:[a.symbol])].filter(Boolean))].join(',');
  useEffect(()=>{session.watch(watched.split(','));},[session,watched]);
  const trendlineStatus=useCallback((patch:Record<string,string>)=>setAlertStatuses(old=>
    Object.entries(patch).every(([id,status])=>old[id]===status)?old:{...old,...patch}),[]);
  const trendlineTimelines=useCallback((patch:AlertTimelines)=>setAlertTimelines(old=>
    Object.entries(patch).every(([id,path])=>old[id]===path||!!path&&old[id]?.latest===path.latest&&old[id]?.times.length===path.times.length&&path.times.every((t,i)=>old[id]!.times[i]===t))
      ?old:{...old,...patch}),[]);
  useEffect(()=>{
    const ids=new Set(workspace.alerts.filter(a=>a.kind==='trendline'&&!a.triggeredAt).map(a=>a.id));
    setAlertTimelines(old=>Object.keys(old).every(id=>ids.has(id))?old:Object.fromEntries(Object.entries(old).filter(([id])=>ids.has(id))));
  },[workspace.alerts]);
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
        if(typeof Notification!=='undefined'&&Notification.permission==='granted')try{new Notification('Paca price alert',{body:`${alert.symbol} crossed ${chartPrice(alert.symbol,alert.price)}`});}catch{/* In-app alert remains available. */}
      }
    }
    Object.entries(market.quotes).forEach(([symbol,q])=>prices.current.set(symbol,q.price));
    if(fired.size)setWorkspace(w=>({...w,alerts:w.alerts.map(a=>fired.has(a.id)?{...a,triggeredAt:new Date().toISOString()}:a)}));
  },[market.quotes,workspace.alerts]);
  const openPortfolio=(tab:PortfolioTab,symbol='')=>{
    setPortfolioTab(tab);setPortfolioSymbol(symbol);
    if(tab==='orders')setOrderFilter(symbol?'all':'working');
    location.hash='#portfolio';
  };
  const openStockChart=(symbol:string)=>{
    setWorkspace(w=>{
      const visible=w.charts.slice(0,w.count),target=visible.find(c=>c.symbol===symbol)??visible.find(c=>c.id===w.active)??visible[0];
      return {...w,active:target.id,charts:w.charts.map(c=>c.id===target.id||w.syncSymbol?{...c,symbol}:c)};
    });
    location.hash='#terminal';
  };
  return {workspace,setWorkspace,notice,setNotice,alertStatuses,alertTimelines,rearmAlert,market,fireTrendline,trendlineStatus,trendlineTimelines,
    portfolioTab,setPortfolioTab,portfolioSymbol,setPortfolioSymbol,orderFilter,setOrderFilter,openPortfolio,openStockChart};
}
const WorkspaceContext=createContext<ReturnType<typeof useWorkspaceState>|null>(null);
export function useTradingWorkspace() {
  const value=useContext(WorkspaceContext);
  if(!value)throw new Error('Trading workspace is unavailable');
  return value;
}
export function TradingWorkspace({session,vault,symbols,children}:{session:Session;vault:Vault;symbols:string[];children:ComponentChildren}) {
  const state=useWorkspaceState(session,vault,symbols);
  return <WorkspaceContext.Provider value={state}>
    <TrendlineAlerts market={session.market} model={state.market} alerts={state.workspace.alerts} fire={state.fireTrendline} status={state.trendlineStatus} timelines={state.trendlineTimelines}/>
    {children}
    {state.notice&&<div class="workspace-notice" role="status"><span>{state.notice}</span><button aria-label="Dismiss notification" onClick={()=>state.setNotice('')}>×</button></div>}
  </WorkspaceContext.Provider>;
}
