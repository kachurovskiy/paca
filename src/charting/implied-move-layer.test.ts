import { expect, it, vi } from 'vitest';
import type { Logical, SeriesAttachedParameter } from 'lightweight-charts';
import { ImpliedMoveLayer } from './implied-move-layer';
import type { ImpliedMove } from '../analysis/implied-moves';

it('fits active implied bounds but leaves historical views alone and removes hidden ranges', () => {
  const layer = new ImpliedMoveLayer();
  layer.attached({chart:{timeScale:() => ({timeToIndex:() => 100})}, requestUpdate:vi.fn()} as unknown as SeriesAttachedParameter);
  const move:ImpliedMove = {period:'1D', iv:.2, low:99, high:101, move:1, percent:1, expiration:'2026-09-18', strike:100, quoteTime:1};
  const range = (from:number, to:number) => layer.autoscaleInfo(from as Logical, to as Logical);
  layer.update([move, {...move, period:'1W', low:95, high:105}], 1, String);
  expect(range(50, 105)).toEqual({priceRange:{minValue:95, maxValue:105}});
  expect(range(50, 99)).toBeNull();
  expect(range(101, 110)).toBeNull();
  layer.update([{...move, low:0, high:250}], 1, String);
  expect(range(50, 105)).toEqual({priceRange:{minValue:0, maxValue:250}});
  layer.update([], 1, String);
  expect(range(50, 105)).toBeNull();
  layer.detached();
  layer.update([move], 1, String);
  expect(range(50, 105)).toBeNull();
});
