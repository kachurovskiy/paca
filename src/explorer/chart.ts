import type { Workspace } from '../charting/workspace';
import type { ExplorerSelection } from './types';

export function openExplorerChart(workspace:Workspace,activeId:string,selection:ExplorerSelection):Workspace{
  const active=workspace.charts.find(c=>c.id===activeId);
  if(!active)return workspace;
  return {...workspace,charts:workspace.charts.map(chart=>chart.id===activeId
    ?{...chart,symbol:selection.symbol,timeframe:selection.timeframe,extended:false,scale:'normal',inverted:false,compare:'',projection:undefined}
    :{...chart,...(workspace.syncSymbol?{symbol:selection.symbol}:{}),
      ...(workspace.syncTimeframe?{timeframe:selection.timeframe}:{})})};
}
