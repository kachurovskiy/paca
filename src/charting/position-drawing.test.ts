import { expect, test } from 'vitest';
import { dragPosition, positionLevels, positionPoints, positionPrice, ratioLabel, validPosition } from './position-drawing';
import { initialWorkspace, readWorkspace, type Drawing, workspaceForStorage } from './workspace';

const legacy = [{time: 10, price: 100}, {time: 20, price: 95}];
const long = 'Long position', short = 'Short position';
const shift = (time: number) => time + 3;

test('two-point positions work in either drag direction and horizontal placement has usable levels', () => {
  for (const price of [95, 105]) {
    const points = [legacy[0], {...legacy[1], price}];
    expect(positionLevels(long, points)).toEqual({entry: 100, target: 105, stop: 95});
    expect(positionLevels(short, points)).toEqual({entry: 100, target: 95, stop: 105});
  }
  expect(positionLevels(long, [legacy[0], legacy[0]])).toEqual({entry: 100, target: 101, stop: 99});
  expect(validPosition(short, positionLevels(short, [{time: 10, price: 1}, legacy[1]]))).toBe(true);
});

test('price tags retain typed precision and shorten raw chart coordinates', () => {
  expect(positionPrice(100)).toBe('100.00');
  expect(positionPrice(1.02501)).toBe('1.02501');
  expect(positionPrice(.00000235)).toBe('0.00000235');
  expect(positionPrice(101.123456789012)).toBe('101.1235');
});

test('each price moves independently and invalid drags cannot cross the entry', () => {
  const change = (handle: 'stop' | 'target' | 'entry', delta: number) => dragPosition(long, legacy, handle, delta, shift);
  expect(change('stop', 3)).toEqual(positionPoints(10, 20, {entry: 100, target: 105, stop: 98}));
  expect(ratioLabel(positionLevels(long, change('stop', 3)!))).toBe('2.5');
  expect(change('entry', 1)).toEqual(positionPoints(10, 20, {entry: 101, target: 105, stop: 95}));
  expect(change('target', 5)).toEqual(positionPoints(10, 20, {entry: 100, target: 110, stop: 95}));
  expect(change('target', -5)).toBeUndefined();
  expect(change('stop', 6)).toBeUndefined();
  expect(change('entry', -6)).toBeUndefined();
  expect(change('stop', -95)).toBeUndefined();
  expect(change('target', Infinity)).toBeUndefined();
  expect(legacy[1].price).toBe(95);
});

test('short position sides only change duration and dragging the fill preserves risk and reward', () => {
  const levels = {entry: 100, target: 90, stop: 105};
  const points = dragPosition(short, legacy, 'target', -5, shift)!;
  expect(ratioLabel(positionLevels(short, points))).toBe('2');
  expect(dragPosition(short, points, 'start', 10, shift)).toEqual(positionPoints(13, 20, levels));
  expect(dragPosition(short, points, 'end', -7, shift)).toEqual(positionPoints(10, 23, levels));
  expect(dragPosition(short, points, 'move', 3, shift)).toEqual(positionPoints(13, 23, {entry: 103, target: 93, stop: 108}));
  expect(dragPosition(short, points, 'entry', 5, shift)).toBeUndefined();
  expect(dragPosition(short, points, 'stop', -6, shift)).toBeUndefined();
});

test('workspace keeps old and edited positions while rejecting reversed levels or extra points', () => {
  const workspace = initialWorkspace(['SPY']);
  const old: Drawing = {id: 'old', symbol: 'SPY', tool: long, points: legacy, color: '#123456'};
  const edited = {...old, id: 'edited', points: dragPosition(long, legacy, 'target', 4, shift)!};
  workspace.charts[0].drawings = [old, edited, {...edited, tool: short}, {...edited, points: [...edited.points, legacy[1]]}];
  expect(readWorkspace({get: () => workspaceForStorage(workspace)}, []).charts[0].drawings).toEqual([old, edited]);
});
