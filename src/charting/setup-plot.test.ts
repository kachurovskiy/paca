import { expect, it, vi } from 'vitest';
import type { Logical, SeriesAttachedParameter } from 'lightweight-charts';
import { labelPositions, SetupLayer, type SetupPlot } from './setup-plot';

const long: SetupPlot = { time: 100, entry: 105, stop: 95, entryLabel: 'Long setup', stopLabel: 'Stop', compactEntry: 'Long', compactStop: 'Stop' };

it('keeps entry and stop labels apart, in price-coordinate order and inside the pane', () => {
  expect(labelPositions(50, 150, 200)).toEqual([50, 150]);
  for (const height of [48, 110, 125, 390]) {
    const inset = height >= 120 ? 40 : 12;
    for (const y of [0, height / 2, height - 1]) {
      const [top, bottom] = labelPositions(y, y + 1, height);
      expect(top).toBeGreaterThanOrEqual(inset);
      expect(bottom).toBeLessThanOrEqual(height - inset);
      expect(bottom - top).toBeGreaterThanOrEqual(24);
      expect(labelPositions(y + 1, y, height)).toEqual([bottom, top]);
    }
  }
});

it('includes the setup in autoscale only when viewing its candle and drops it when hidden', () => {
  const requestUpdate = vi.fn();
  const layer = new SetupLayer();
  const timeToIndex = (time: number) => time === long.time ? 80 : null;
  layer.attached({ chart: { timeScale: () => ({ timeToIndex }) }, requestUpdate } as unknown as SeriesAttachedParameter);
  const range = (from: number, to: number) => layer.autoscaleInfo(from as Logical, to as Logical);
  expect(range(50, 100)).toBeNull();
  layer.update(long);
  layer.update(long);
  expect(requestUpdate).toHaveBeenCalledTimes(1);
  expect(range(50, 79)).toBeNull();
  expect(range(81, 110)).toBeNull();
  expect(range(50, 80)).toEqual({ priceRange: { minValue: 95, maxValue: 105 } });
  layer.update({ ...long, entry: 100, stop: 110 });
  expect(range(50, 100)).toEqual({ priceRange: { minValue: 100, maxValue: 110 } });
  layer.update(null);
  expect(range(50, 100)).toBeNull();
  expect(requestUpdate).toHaveBeenCalledTimes(3);
  layer.detached();
  layer.update(long);
  expect(range(50, 100)).toBeNull();
  expect(requestUpdate).toHaveBeenCalledTimes(3);
});
