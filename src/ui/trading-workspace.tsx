import { createContext, type ComponentChildren } from 'preact';
import { useContext, useEffect, useState } from 'preact/hooks';
import type { Session } from '../app/session';
import type { OrderFilter } from './orders';
import { chartPrice, useFeature } from './hooks';

export type PortfolioSection = 'positions' | 'orders' | 'alerts';
function useWorkspaceState(session: Session, symbols: string[]) {
  const {workspace,error}=useFeature(session.workspace),setWorkspace=session.workspace.update;
  const alerts=useFeature(session.alerts);
  const [notice,setNotice]=useState('');
  const [portfolioSection,setPortfolioSection]=useState<PortfolioSection>(),[portfolioSymbol,setPortfolioSymbol]=useState('');
  const [orderFilter,setOrderFilter]=useState<OrderFilter>('working');
  const [analysing,setAnalysing]=useState<string>();
  useEffect(()=>{session.watch(symbols);},[session,symbols]);
  useEffect(()=>{if(error)setNotice(error);},[error]);
  useEffect(()=>{
    const events=session.alerts.model.notifications;
    if(!events.length)return;
    const messages=events.map(({alert,price})=>{
      const trendline=alert.kind==='trendline';
      const body=trendline?`${alert.symbol} crossed its ${alert.line.scale==='log'?'log':'linear'} trend line at ${chartPrice(alert.symbol,price)}.`
        :`${alert.symbol} crossed ${chartPrice(alert.symbol,price)}.`;
      if(typeof Notification!=='undefined'&&Notification.permission==='granted')try{new Notification(`Paca ${trendline?'trendline':'price'} alert`,{body});}catch{/* In-app alert remains available. */}
      return `${trendline?'Trendline':'Price'} alert: ${body}`;
    });
    setNotice(messages.join(' · '));
    events.forEach(event=>session.alerts.acknowledge(event.id));
  },[session,alerts.notifications]);
  const openPortfolio=(section:PortfolioSection,symbol='')=>{
    setPortfolioSection(section);setPortfolioSymbol(symbol);
    if(section==='orders')setOrderFilter(symbol?'all':'working');
    location.hash='#portfolio';
  };
  const openStockChart=(symbol:string)=>{
    setWorkspace(w=>{
      const visible=w.charts.slice(0,w.count),target=visible.find(c=>c.symbol===symbol)??visible.find(c=>c.id===w.active)??visible[0];
      return {...w,active:target.id,charts:w.charts.map(c=>c.id===target.id||w.syncSymbol?{...c,symbol}:c)};
    });
    location.hash='#terminal';
  };
  const saveWorkspace=async()=>{
    await session.workspace.flush();
    if(session.workspace.model.error)throw new Error(session.workspace.model.error);
  };
  return {workspace,setWorkspace,saveWorkspace,notice,setNotice,alertStatuses:alerts.statuses,alertTimelines:alerts.timelines,rearmAlert:session.alerts.rearm,
    portfolioSection,setPortfolioSection,portfolioSymbol,setPortfolioSymbol,orderFilter,setOrderFilter,openPortfolio,openStockChart,analysing,setAnalysing};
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
