import { pitchfork } from './tools';
import type { ChartConfig, Drawing, DrawingScale, DrawingTool } from './workspace';

const slopedTools: readonly DrawingTool[] = [
  'Trend line','Ray','Info line','Extended line','Trend angle',
  'Parallel channel','Regression trend','Flat top/bottom','Disjoint channel','Fib channel',
];

// Percent and indexed scales are affine price transforms, so they share linear drawings.
const scaleGroup = (scale: ChartConfig['scale']) => scale === 'log' ? 'log' : 'linear';

export function defaultDrawingScale(tool: DrawingTool, scale: ChartConfig['scale']): DrawingScale {
  return slopedTools.includes(tool) || pitchfork(tool) ? scaleGroup(scale) : 'both';
}

export function drawingInScale(drawing: Drawing, scale: ChartConfig['scale']): boolean {
  return !drawing.scale || drawing.scale === 'both' || drawing.scale === scaleGroup(scale);
}
