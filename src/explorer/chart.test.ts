import { describe,expect,it } from 'vitest';
import { initialWorkspace,workspaceForStorage,type Drawing } from '../charting/workspace';
import { openExplorerChart } from './chart';
import type { ExplorerSelection } from './types';

const selection:ExplorerSelection={symbol:'BRKX',timeframe:'1Hour',line:{kind:'upside-break',touches:3,
  points:[{time:100,price:120},{time:200,price:115}],brokenAt:300}};
const manual:Drawing={id:'manual',symbol:'BRKX',tool:'Horizontal',points:[{time:100,price:110}],color:'#123456'};
describe('open explorer chart',()=>{
  it('preserves manual and unrelated drawings and honors workspace sharing from a non-first pane',()=>{
    const workspace=initialWorkspace([]);workspace.active='chart-2';workspace.syncDrawings=true;workspace.syncSymbol=true;workspace.syncTimeframe=true;
    const previous:Drawing={...manual,id:'old',tool:'Ray',points:selection.line!.points,autoTrendline:'resistance'};
    const unrelated={...previous,id:'other',symbol:'QQQ'};
    workspace.charts=workspace.charts.map(c=>({...c,drawings:[manual,previous,unrelated]}));
    const result=openExplorerChart(workspace,'chart-2',selection),chart=result.charts[1];
    expect(chart).toMatchObject({symbol:'BRKX',timeframe:'1Hour',extended:false,scale:'normal',compare:'',inverted:false});
    expect(chart.drawings).toHaveLength(3);expect(chart.drawings).toContain(manual);expect(chart.drawings).toContain(unrelated);
    expect(chart.drawings[2]).toMatchObject({autoTrendline:'upside-break',points:[{interval:3600},{interval:3600}]});
    expect(result.charts.every(c=>c.drawings===chart.drawings&&c.symbol==='BRKX'&&c.timeframe==='1Hour')).toBe(true);
    expect(workspaceForStorage(result).charts[0].drawings).toEqual(chart.drawings);
    expect(workspace.charts[1].drawings).toContain(previous);
  });
  it('keeps unsynced panes and existing lines when opening an instrument without a detected break',()=>{
    const workspace=initialWorkspace([]);workspace.charts[0].drawings=[manual];
    const result=openExplorerChart(workspace,'chart-1',{symbol:'BRKX',timeframe:'1Day'});
    expect(result.charts[0].drawings).toEqual([manual]);expect(result.charts[1]).toEqual(workspace.charts[1]);
  });
});
