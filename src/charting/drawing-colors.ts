import type { Drawing, DrawingTool } from './workspace';

// Saved rulers use the original gold default as a marker for automatic gain/loss colors.
const autoRuler = '#e7b763', blue = '#2962ff';
export const defaultDrawingColor = (tool:DrawingTool) => tool==='Measure' ? autoRuler : blue;
export function drawingColor({tool, color, points}:Drawing) {
  if(tool!=='Measure'||color!==autoRuler)return color;
  return points[1].price < points[0].price ? '#d82d43' : blue;
}
