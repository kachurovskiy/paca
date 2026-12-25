import { createContext, type ComponentChildren } from 'preact';
import { useContext, useEffect, useState } from 'preact/hooks';
import type { Session } from '../app/session';
import type { OrderFilter } from './orders';
import { chartPrice, useFeature } from './hooks';

export type PortfolioTab = 'positions' | 'orders' | 'alerts';
function useWorkspaceState(session: Session, symbols: string[]) {
  const {workspace,error}=useFeature(session.workspace),setWorkspace=session.workspace.update;
  const alerts=useFeature(session.alerts);
  const [notice,setNotice]=useState('');
  const [portfolioTab,setPortfolioTab]=useState<PortfolioTab>('positions'),[portfolioSymbol,setPortfolioSymbol]=useState('');
  const [orderFilter,setOrderFilter]=useState<OrderFilter>('working');
  useEffect(()=>{session.watch(symbols);},[session,symbols]);
  useEffect(()=>{if(error)setNotice(error);},[error]);
  useEffect(()=>{
    const event=alerts.notification;
    if(!event)return;
    const {alert,price}=event,trendline=alert.kind==='trendline';
    const body=trendline?`${alert.symbol} crossed its ${alert.line.scale==='log'?'log':'linear'} trend line at ${chartPrice(alert.symbol,price)}.`
      :`${alert.symbol} crossed ${chartPrice(alert.symbol,price)}.`;
    setNotice(`${trendline?'Trendline':'Price'} alert: ${body}`);
    session.alerts.acknowledge(event.id);
    if(typeof Notification!=='undefined'&&Notification.permission==='granted')try{new Notification(`Paca ${trendline?'trendline':'price'} alert`,{body});}catch{/* In-app alert remains available. */}
  },[session,alerts.notification]);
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
  return {workspace,setWorkspace,notice,setNotice,alertStatuses:alerts.statuses,alertTimelines:alerts.timelines,rearmAlert:session.alerts.rearm,
    portfolioTab,setPortfolioTab,portfolioSymbol,setPortfolioSymbol,orderFilter,setOrderFilter,openPortfolio,openStockChart};
}
const WorkspaceContext=createContext<ReturnType<typeof useWorkspaceState>|null>(null);
export function useTradingWorkspace() {
  const value=useContext(WorkspaceContext);
  if(!value)throw new Error('Trading workspace is unavailable');
  return value;
}
export function TradingWorkspace({session,symbols,children}:{session:Session;symbols:string[];children:ComponentChildren}) {
  const state=useWorkspaceState(session,symbols);
  return <WorkspaceContext.Provider value={state}>
    {children}
    {state.notice&&<div class="workspace-notice" role="status"><span>{state.notice}</span><button aria-label="Dismiss notification" onClick={()=>state.setNotice('')}>×</button></div>}
  </WorkspaceContext.Provider>;
}
