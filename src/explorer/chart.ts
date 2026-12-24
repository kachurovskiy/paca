import { autoTrendlineStyle } from '../charting/auto-trendlines';
import type { Drawing, Workspace } from '../charting/workspace';
import type { ExplorerSelection } from './types';

export function openExplorerChart(workspace:Workspace,activeId:string,selection:ExplorerSelection):Workspace{
  const active=workspace.charts.find(c=>c.id===activeId);
  if(!active)return workspace;
  const interval=selection.timeframe==='1Hour'?3600:86400;
  const generated:Drawing[]=selection.line?[{id:crypto.randomUUID(),symbol:selection.symbol,tool:'Ray',
    points:selection.line.points.map(p=>({...p,interval})),color:autoTrendlineStyle[selection.line.kind].color,
    text:'Explorer · upside resistance break',autoTrendline:selection.line.kind,scale:'linear',session:'regular'}]:[];
  const drawings=selection.line?[...active.drawings.filter(d=>d.symbol!==selection.symbol||!d.autoTrendline),...generated]:active.drawings;
  return {...workspace,charts:workspace.charts.map(chart=>chart.id===activeId
    ?{...chart,symbol:selection.symbol,timeframe:selection.timeframe,extended:false,scale:'normal',inverted:false,compare:'',projection:undefined,drawings}
    :{...chart,...(workspace.syncDrawings?{drawings}:{}),...(workspace.syncSymbol?{symbol:selection.symbol}:{}),
      ...(workspace.syncTimeframe?{timeframe:selection.timeframe}:{})})};
}
