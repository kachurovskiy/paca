import type { DrawingTool } from './tools';
import type { ChartPoint } from './types';

export interface PositionLevels { entry: number; target: number; stop: number }
export type PositionHandle = keyof PositionLevels | 'start' | 'end' | 'move';

export function validPosition(tool: DrawingTool, {entry, target, stop}: PositionLevels) {
  return [entry, target, stop].every(p => Number.isFinite(p) && p > 0) &&
    (tool === 'Long position' ? stop < entry && entry < target : target < entry && entry < stop);
}

/** Two clicks and legacy drawings specify equal distances, regardless of drag direction. */
export function positionLevels(tool: DrawingTool, points: readonly ChartPoint[]): PositionLevels {
  const [{price: entry}, end, stop] = points;
  if (stop) return {entry, target: end.price, stop: stop.price};
  const distance = Math.abs(end.price - entry) || entry * .01;
  const offset = (tool === 'Long position' ? 1 : -1) * Math.min(distance, entry * .9999);
  return {entry, target: entry + offset, stop: entry - offset};
}

export function positionPoints(start: number | ChartPoint, end: number | ChartPoint, {entry, target, stop}: PositionLevels): ChartPoint[] {
  const a = typeof start === 'number' ? {time: start} : start;
  const b = typeof end === 'number' ? {time: end} : end;
  return [{...a, price: entry}, {...b, price: target}, {...b, price: stop}];
}

export function positionPrice(price: number) {
  // Keep exact decimal inputs visible without showing full pointer-coordinate precision.
  const decimals = Number(price.toFixed(8)) === price ? 8 : price < 1 ? 6 : 4;
  return price.toFixed(decimals).replace(/(\.\d\d\d*?)0+$/, '$1');
}

export const rewardMultiple = ({entry, target, stop}: PositionLevels) => Math.abs((target - entry) / (entry - stop));
export const ratioLabel = (levels: PositionLevels) => {
  const ratio = rewardMultiple(levels);
  return String(Number(ratio < .01 ? ratio.toPrecision(2) : ratio.toFixed(2)));
};

export function dragPosition(tool: DrawingTool, points: readonly ChartPoint[], handle: PositionHandle,
  delta: number, shiftTime: (time: number) => number) {
  const levels = positionLevels(tool, points);
  let [start, end] = points.map(p => p.time);
  if (handle === 'start' || handle === 'move') start = shiftTime(start);
  if (handle === 'end' || handle === 'move') end = shiftTime(end);
  if (start === end && (handle === 'start' || handle === 'end')) return;
  if (handle === 'move') {
    levels.entry += delta;
    levels.target += delta;
    levels.stop += delta;
  } else if (handle !== 'start' && handle !== 'end') {
    levels[handle] += delta;
  }
  return validPosition(tool, levels) ? positionPoints(start, end, levels) : undefined;
}
