import { expect, test } from 'vitest';
import { DrawingHistory } from './drawing-history';
import { initialWorkspace, type Drawing } from './workspace';

const line = (id: string, symbol = 'SPY'): Drawing => ({
  id, symbol, tool: 'Horizontal', points: [{ time: 100, price: 20 }], color: '#ffffff'
});

test('drawing edits restore layer order, support bulk removal and invalidate stale redo', () => {
  const h = new DrawingHistory(), [chart] = initialWorkspace(['SPY']).charts;
  const a = line('a'), b = line('b'), c = line('c');
  const set = (next: Drawing[]) => { h.record(chart, next); chart.drawings = next; };
  set([a,b,c]);
  set([a,c]);
  chart.drawings = h.step(chart, 'undo')!;
  expect(chart.drawings).toEqual([a,b,c]);
  const blue = { ...a, color: '#0000ff' };
  set([blue,b,c]);
  expect(h.can(chart, 'redo')).toBe(false);
  set([]);
  chart.drawings = h.step(chart, 'undo')!;
  expect(chart.drawings).toEqual([blue,b,c]);
  chart.drawings = h.step(chart, 'undo')!;
  expect(chart.drawings).toEqual([a,b,c]);
  chart.drawings = h.step(chart, 'redo')!;
  expect(chart.drawings).toEqual([blue,b,c]);
  expect(h.step(chart, 'redo')).toEqual([]);
});

test('undo is local to the active symbol and pane', () => {
  const h = new DrawingHistory(), [first, second] = initialWorkspace(['SPY']).charts;
  const a = line('a'), b = line('b','QQQ');
  h.record(first,[a]); first.drawings = [a];
  first.symbol = 'QQQ';
  expect(h.can(first, 'undo')).toBe(false);
  h.record(first,[a,b]); first.drawings = [a,b];
  first.symbol = second.symbol = 'SPY';
  expect(h.step(second, 'undo')).toBeUndefined();
  first.drawings = h.step(first, 'undo')!;
  expect(first.drawings).toEqual([b]);
  first.symbol = 'QQQ';
  expect(h.step(first, 'undo')).toEqual([]);
});
