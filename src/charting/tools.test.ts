import { expect, test } from 'vitest';
import { DRAWING_TOOLS, pointsNeeded } from './tools';
import { initialWorkspace, readWorkspace } from './workspace';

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
