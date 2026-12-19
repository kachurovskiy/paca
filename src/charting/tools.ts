/** The first entry in each group is its initial shortcut. Saved drawings keep their original names. */
export const toolGroups = [
  {name:'Cursors', tools:['Cursor','Dot','Arrow cursor','Eraser']},
  {name:'Trend tools', tools:['Trend line','Ray','Info line','Extended line','Trend angle','Horizontal','Horizontal ray','Vertical','Cross line','Parallel channel','Regression trend','Flat top/bottom','Disjoint channel','Pitchfork','Schiff pitchfork','Modified Schiff pitchfork','Inside pitchfork']},
  {name:'Fibonacci and Gann', tools:['Fibonacci','Trend-based fib extension','Fib channel','Fib time zone','Fib speed resistance fan','Trend-based fib time','Fib circles','Fib spiral','Fib speed resistance arcs','Fib wedge','Pitchfan','Gann box','Gann square','Gann fan']},
  {name:'Patterns', tools:['XABCD pattern','Cypher pattern','ABCD pattern','Three drives','Head and shoulders','Triangle pattern','Elliott impulse wave','Elliott correction wave','Cyclic lines','Time cycles','Sine line']},
  {name:'Forecasting and measurement', tools:['Long position','Short position','Forecast','Bars pattern','Ghost feed','Sector','Anchored VWAP','Fixed range volume profile','Anchored volume profile','Date range','Price range','Date and price range']},
  {name:'Geometric shapes', tools:['Brush','Highlighter','Arrow','Arrow marker','Arrow up','Arrow down','Rectangle','Rotated rectangle','Circle','Ellipse','Triangle','Arc','Curve','Double curve','Path','Polyline']},
  {name:'Annotation tools', tools:['Text','Note','Callout','Comment','Table','Pin','Price label','Price note','Signpost','Flag']},
  {name:'Icons', tools:['Smile','Star','Heart','Check mark','Cross mark','Rocket','Fire','Bull','Bear']},
  {name:'Measure', tools:['Measure']},
  {name:'Zoom', tools:['Zoom in','Zoom out']},
] as const;
export type DrawingTool = typeof toolGroups[number]['tools'][number];
export const DRAWING_TOOLS: DrawingTool[] = toolGroups.flatMap(group => [...group.tools]);
export const stamps: Partial<Record<DrawingTool,string>> = {
  Smile:'🙂',Star:'⭐',Heart:'❤️','Check mark':'✅','Cross mark':'❌',Rocket:'🚀',Fire:'🔥',Bull:'🐂',Bear:'🐻'
};
export const toolName = (tool: DrawingTool) => ({
  Cursor:'Cross',Horizontal:'Horizontal line',Vertical:'Vertical line',Fibonacci:'Fib retracement'
} as Partial<Record<DrawingTool,string>>)[tool] ?? tool;
export const patterns: Partial<Record<DrawingTool,string[]>> = {
  'XABCD pattern':['X','A','B','C','D'], 'Cypher pattern':['X','A','B','C','D'],
  'ABCD pattern':['A','B','C','D'], 'Three drives':['','1','A','2','B','3',''],
  'Head and shoulders':['','L','', 'Head','','R',''], 'Triangle pattern':['A','B','C','D','E'],
  'Elliott impulse wave':['0','1','2','3','4','5'], 'Elliott correction wave':['0','A','B','C']
};
export const cursorTool = (tool:DrawingTool) => tool==='Cursor'||tool==='Dot'||tool==='Arrow cursor';
export const positionTool = (tool:DrawingTool) => tool==='Long position'||tool==='Short position';
export const freehand = (tool:DrawingTool) => tool==='Brush'||tool==='Highlighter';
export const pathTool = (tool:DrawingTool) => tool==='Path'||tool==='Polyline'||tool==='Ghost feed';
export const textTool = (tool:DrawingTool) => ['Text','Callout','Comment','Table','Note','Signpost'].includes(tool);
export const pitchfork = (tool:DrawingTool) => tool.toLowerCase().endsWith('pitchfork');

export function pointsNeeded(tool: DrawingTool): number {
  if (cursorTool(tool)||tool==='Eraser'||tool==='Zoom in'||tool==='Zoom out') return 0;
  if (stamps[tool]||['Horizontal','Horizontal ray','Vertical','Cross line','Text','Note','Signpost','Flag','Comment','Table','Pin','Anchored volume profile',
    'Arrow up','Arrow down','Price label','Anchored VWAP'].includes(tool)) return 1;
  if (pitchfork(tool)||['Parallel channel','Flat top/bottom','Fib channel','Trend-based fib extension',
    'Trend-based fib time','Triangle','Rotated rectangle','Curve','Arc','Sector','Fib wedge','Pitchfan','Bars pattern'].includes(tool)) return 3;
  if (tool==='Double curve'||tool==='Disjoint channel') return 4;
  return patterns[tool]?.length ?? 2;
}

export function validPointCount(tool:DrawingTool, length:number) {
  if (positionTool(tool)) return length===2||length===3;
  return freehand(tool)||pathTool(tool) ? length>=2 : length>0 && length===pointsNeeded(tool);
}
export function toolHint(tool: DrawingTool) {
  if (cursorTool(tool)) return 'Scroll to zoom · drag to pan · Shift+click to measure';
  if (tool==='Eraser') return 'Click a drawing to erase it';
  if (tool==='Zoom in') return 'Drag an area to zoom in';
  if (tool==='Zoom out') return 'Click to zoom out';
  if (freehand(tool)) return 'Drag to draw';
  if (positionTool(tool)) return 'Drag from entry to size · adjust stop and target separately';
  if (tool==='Bars pattern') return 'Select start and end bars, then place the copy';
  if (tool==='Table') return 'Click to place · commas separate columns and | separates rows';
  if (pathTool(tool)) return 'Click points · double-click to finish';
  return pointsNeeded(tool)===1 ? 'Click a point on the chart' : 'Click '+pointsNeeded(tool)+' points on the chart';
}
