import { describe, expect, it, vi } from 'vitest';
import type { UTCTimestamp } from 'lightweight-charts';
import { SeriesData, type ChartDatum } from './series-data';
import { INDICATORS, defaultParams } from './indicators';
import { exchangeCalendarBars } from './data';
import type { Candle } from './types';

const point = (time: number, value?: number, color?: string): ChartDatum => ({ time: time as UTCTimestamp, ...(value === undefined ? {} : { value }), ...(color ? { color } : {}) });
function recordingSeries() {
  let data: ChartDatum[] = [];
  return {
    setData: vi.fn((next: ChartDatum[]) => { data = [...next]; }),
    update: vi.fn((next: ChartDatum) => {
      const last = data.at(-1);
      if (last && last.time > next.time) throw new Error('Cannot update an earlier bar');
      if (last?.time === next.time) data[data.length - 1] = next; else data.push(next);
    }),
    data: () => data,
  };
}

describe('incremental chart series', () => {
  it('updates the live point, skips unchanged snapshots and appends every new point', () => {
    const writer = new SeriesData(), series = recordingSeries();
    writer.write(series, [point(1, 10), point(2, 20)]);
    writer.write(series, [point(1, 10), point(2, 20)]);
    expect(series.update).not.toHaveBeenCalled();
    const next = [point(1, 10), point(2, 22), point(4), point(5, 30)];
    writer.write(series, next);
    expect(series.setData).toHaveBeenCalledTimes(1);
    expect(series.update).toHaveBeenCalledTimes(3);
    expect(series.data()).toEqual(next);
  });

  it('preserves candle wicks and color changes without replacing history', () => {
    const writer = new SeriesData(), series = recordingSeries();
    const candle = { time: 1 as UTCTimestamp, open: 10, high: 12, low: 9, close: 11 };
    writer.write(series, [candle]);
    writer.write(series, [{ ...candle, high: 15 }]);
    expect(series.update).toHaveBeenLastCalledWith({ ...candle, high: 15 });
    const histogram = recordingSeries();
    writer.write(histogram, [point(1, 10, 'green')]);
    writer.write(histogram, [point(1, 10, 'red')]);
    expect(histogram.update).toHaveBeenLastCalledWith(point(1, 10, 'red'));
  });

  it('handles whitespace becoming a value and a value becoming whitespace', () => {
    const writer = new SeriesData(), series = recordingSeries();
    writer.write(series, [point(1), point(2)]);
    writer.write(series, [point(1), point(2, 20)]);
    writer.write(series, [point(1), point(2)]);
    expect(series.setData).toHaveBeenCalledTimes(1);
    expect(series.update).toHaveBeenCalledTimes(2);
    expect(series.data()).toEqual([point(1), point(2)]);
  });

  it('replaces revised history, backfills, shifted timestamps, replay and rolling windows', () => {
    const original = [point(1), point(3, 30), point(4, 40)];
    for (const next of [
      [point(1, 10), point(3, 30), point(4, 40)],
      [point(1), point(3, 30, 'red'), point(4, 40)],
      [point(1), point(2, 20), point(3, 30), point(4, 40)],
      [point(1), point(3, 30), point(5, 40)],
      original.slice(0, 1),
      [...original.slice(1), point(5, 50)],
      [],
    ]) {
      const writer = new SeriesData(), series = recordingSeries();
      writer.write(series, original); writer.write(series, next);
      expect(series.setData).toHaveBeenCalledTimes(2);
      expect(series.update).not.toHaveBeenCalled();
      expect(series.data()).toEqual(next);
      writer.write(series, original); expect(series.data()).toEqual(original);
    }
  });

  it('keeps separate series independent and can resume after empty history', () => {
    const writer = new SeriesData(), first = recordingSeries(), second = recordingSeries();
    writer.write(first, []); writer.write(first, []);
    expect(first.setData).toHaveBeenCalledTimes(1);
    writer.write(second, [point(1, 10)]);
    writer.write(first, [point(1, 20)]);
    expect(first.data()).toEqual([point(1, 20)]);
    expect(second.data()).toEqual([point(1, 10)]);
  });

  const history: Candle[] = Array.from({ length: 300 }, (_, i) => {
    const open = 100 + Math.sin(i * .19) * 2, close = open + Math.sin(i * .8) * .8;
    return { time: 1_700_000_000 + i * 300, open, high: Math.max(open, close) + .5, low: Math.min(open, close) - .5, close, volume: 1000 + i * 7 };
  });
  for (const [type, definition] of Object.entries(INDICATORS)) it(`${type}: streamed output matches full recalculation, including revisions`, () => {
    const writer = new SeriesData(), series = definition.plots.map(() => recordingSeries());
    const tick = [...history.slice(0, -1), { ...history.at(-1)!, high: 108, close: 107 }];
    const append = [...tick, { ...tick.at(-1)!, time: tick.at(-1)!.time + 300, close: 99, low: 98 }];
    const revision = append.map((bar, i) => i === 250 ? { ...bar, high: 125, volume: 1_000_000 } : bar);
    for (const bars of [history, tick, append, revision, revision.slice(0, 100), revision]) {
      const input = ['vwap', 'vwapbands', 'pivots'].includes(type) ? exchangeCalendarBars(bars) : bars;
      const output = definition.calc(input, defaultParams(type), { tfSec: 300 });
      definition.plots.forEach((plot, index) => {
        const expected = bars.map((bar, i) => Number.isFinite(output[plot.key][i]) ? point(bar.time, output[plot.key][i], plot.colorFn?.(i, output, bars)) : point(bar.time));
        writer.write(series[index], expected);
        expect(series[index].data(), plot.key).toEqual(expected);
      });
    }
  });
});
