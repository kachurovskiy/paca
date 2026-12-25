import { volumeProfile } from '../analysis/volume-profile';
import { expect, test } from 'vitest';
import { defaultDrawingColor, drawingColor } from './drawing-colors';
import { DRAWING_TOOLS, pointsNeeded } from './tools';
import { initialWorkspace, readWorkspace, shareDrawings, workspaceForStorage } from './workspace';

test('rulers retain automatic gain/loss colors without recoloring saved drawings',()=>{
  const points=[{time:100,price:50},{time:200,price:45}];
  const saved={id:'a',symbol:'SPY',tool:'Measure' as const,points,color:'#e7b763'};
  expect(drawingColor(saved)).toBe('#d82d43');
  expect(drawingColor({...saved,points:[...points].reverse()})).toBe('#2962ff');
  expect(drawingColor({...saved,color:defaultDrawingColor('Measure')})).toBe(drawingColor(saved));
  expect(drawingColor({...saved,color:'#2962ff'})).toBe('#2962ff');
  expect(drawingColor({...saved,tool:'Trend line'})).toBe(saved.color);
});

test('drawing tools round-trip their anchors and reject unfinished gestures',()=>{
  const workspace=initialWorkspace(['SPY']);
  const point={time:1700000000,price:101};
  expect(new Set(DRAWING_TOOLS).size).toBe(DRAWING_TOOLS.length);
  const completed=DRAWING_TOOLS.filter(tool=>pointsNeeded(tool)>0).map(tool=>({
    tool,id:tool,symbol:'SPY',color:'#aabbcc',
    points:Array.from({length:tool==='Brush'?300:pointsNeeded(tool)},(_,i)=>({...point,time:point.time+i*.1}))
  }));
  workspace.charts[0].drawings=[...completed,
    {...completed[0],tool:'Triangle',points:[point,point]},
    {...completed[0],tool:'Cursor',points:[point]},
    {...completed[0],tool:'Brush',points:[point]},
    {...completed[0],tool:'Elliott impulse wave',points:[]}
  ];
  expect(readWorkspace({get:()=>workspace},[]).charts[0].drawings).toEqual(completed);
});

test('layout sync merges independent drawings by ID and restores one copy per symbol',()=>{
  const workspace=initialWorkspace(['SPY','QQQ']);
  for(const chart of workspace.charts.slice(0,2)){
    chart.drawings=[{id:chart.id,symbol:chart.symbol,tool:'Horizontal',points:[{time:100,price:50}],color:'#123456'}];
  }
  workspace.charts[0].drawings[0].hidden=true;
  workspace.syncDrawings=true;
  workspace.charts=shareDrawings(workspace.charts);
  const stored=workspaceForStorage(workspace);
  expect(stored.charts.flatMap(c=>c.drawings)).toHaveLength(2);
  const restored=readWorkspace({get:()=>stored},[]);
  expect(restored.syncDrawings).toBe(true);
  for(const chart of restored.charts){
    expect(chart.drawings.map(d=>d.symbol)).toEqual(['SPY','QQQ']);
    expect(chart.drawings.map(d=>d.hidden)).toEqual([true,undefined]);
  }
  expect(shareDrawings(restored.charts)[0].drawings).toHaveLength(2);
});

test('invalid visibility flags leave valid drawings available',()=>{
  const workspace=initialWorkspace(['SPY']);
  const line={id:'line',symbol:'SPY',tool:'Horizontal',points:[{time:100,price:50}],color:'#123456',hidden:'false'};
  const saved={...workspace,charts:[{...workspace.charts[0],drawings:[line]}]};
  expect(readWorkspace({get:()=>saved},[]).charts[0].drawings).toEqual([{...line,hidden:false}]);
});

test('a range profile distributes only selected candle volume, including flat bars at the high',()=>{
  const bars=[
    {time:0,open:12,close:12,low:12,high:12,volume:900},
    {time:1,open:11,close:10,low:10,high:12,volume:200},
    {time:2,open:12,close:12,low:12,high:12,volume:75}
  ];
  expect(volumeProfile(bars,1,2,2)).toEqual([
    {low:10,high:11,up:0,down:100},{low:11,high:12,up:75,down:100}
  ]);
  expect(volumeProfile(bars,2,2).reduce((sum,b)=>sum+b.up+b.down,0)).toBe(75);
});
