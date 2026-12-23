import { expect, test } from 'vitest';
import { defaultDrawingScale, drawingInScale } from './drawing-scale';
import { initialWorkspace, readWorkspace, shareDrawings, workspaceForStorage, type ChartConfig, type Drawing, type DrawingScale } from './workspace';

const line: Drawing = {id:'line',symbol:'SPY',tool:'Trend line',color:'#123456',points:[{time:100,price:50},{time:200,price:100}]};
const scales: ChartConfig['scale'][] = ['normal','log','percent','indexed'];

test('linear, percent and indexed charts share drawings; legacy drawings remain visible everywhere',()=>{
  const visibility = (scale?: DrawingScale) => scales.map(mode=>drawingInScale({...line,scale},mode));
  expect(visibility('linear')).toEqual([true,false,true,true]);
  expect(visibility('log')).toEqual([false,true,false,false]);
  expect(visibility('both')).toEqual([true,true,true,true]);
  expect(visibility()).toEqual([true,true,true,true]);
});

test('sloped lines and channels default to their creation scale while levels and annotations are shared',()=>{
  for (const tool of ['Trend line','Ray','Extended line','Parallel channel','Fib channel','Pitchfork'] as const)
    expect(scales.map(scale=>defaultDrawingScale(tool,scale))).toEqual(['linear','log','linear','linear']);
  for (const tool of ['Horizontal','Horizontal ray','Vertical','Cross line','Note','Callout','Long position','Short position'] as const)
    expect(scales.map(scale=>defaultDrawingScale(tool,scale))).toEqual(['both','both','both','both']);
});

test('scale choices round-trip in shared layouts without duplicating or rewriting anchors',()=>{
  const workspace=initialWorkspace(['SPY']);
  workspace.charts[0].drawings=[undefined,'both','linear','log'].map((scale,i)=>({
    ...line,id:String(i),...(scale ? {scale:scale as DrawingScale} : {}),
  }));
  workspace.charts[1].scale='log';
  workspace.syncDrawings=true;
  workspace.charts=shareDrawings(workspace.charts);
  const stored=workspaceForStorage(workspace),restored=readWorkspace({get:()=>stored},[]);
  expect(stored.charts.flatMap(c=>c.drawings)).toHaveLength(4);
  for (const chart of restored.charts) expect(chart.drawings).toEqual(workspace.charts[0].drawings);
  expect(restored.charts.map(c=>c.scale)).toEqual(workspace.charts.map(c=>c.scale));
  for (const scale of ['normal','invalid',null,42,{}]) {
    const saved={...stored,charts:[{...stored.charts[0],drawings:[{...line,scale}]}]};
    expect(readWorkspace({get:()=>saved},[]).charts[0].drawings).toEqual([{...line,scale:'both'}]);
  }
});
