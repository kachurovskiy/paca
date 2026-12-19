import { expect, it } from 'vitest';
import { patternEnds, projectionDates, projectionSpec, projectPrices, requiredBars } from './projection';

function repeats(multipliers: number[]) {
  const closes: number[] = [];
  for (const multiple of [...multipliers, 1]) {
    const pattern = Array.from({length:21}, (_,i) => 100 + (i % 3) * 2 + i);
    closes.push(...pattern, pattern[20] * multiple, pattern[20] * multiple);
  }
  return closes.slice(0, -2).map((close, time) => ({time, open: close, close, high: close, low: close, volume: 1}));
}

it('selects separate recurring shapes before evaluating any of their outcomes', () => {
  const bars = repeats([.8, 1.1, 1.4]);
  expect(bars.length).toBe(requiredBars(2));
  expect(patternEnds(bars, 2)).toEqual([66, 43, 20]);
  expect(patternEnds(repeats([.1, 1, .2]), 2)).toEqual([66, 43, 20]);
  const projection = projectPrices(bars, [101,102])!;
  expect(projection.samples).toEqual([66, 43, 20]);
  const anchor = bars.at(-1)!;
  expect(projection.points[0]).toEqual({ time: anchor.time, low: anchor.close, median: anchor.close, high: anchor.close });
  expect(projection.points[1].low).toBeCloseTo(anchor.close * .95);
  expect(projection.points[1].median).toBeCloseTo(anchor.close * 1.1);
  expect(projection.points[2].high).toBeCloseTo(anchor.close * 1.25);
});

it('preserves shape ranking across price scales and caps the sample', () => {
  const bars = repeats(Array(18).fill(1.05));
  const scaled = bars.map(b => ({...b, close: b.close * 10}));
  const ends = patternEnds(bars, 2);
  expect(ends).toHaveLength(12);
  expect(patternEnds(scaled, 2)).toEqual(ends);
  for (const i of ends) expect(i + 2).toBeLessThan(bars.length - 21);
});

it('ranks a repeated path ahead of a reversed one even when the reversed path is more recent', () => {
  const bars = repeats([.9, 1, 1.1, 1.2]);
  const reversed = bars.slice(69, 90).reverse();
  for (let i = 0; i < reversed.length; i++) bars[69 + i] = reversed[i];
  expect(patternEnds(bars, 2).slice(0, 3)).toEqual([66, 43, 20]);
});

it('declines incomplete, flat or invalid inputs without making up a trajectory', () => {
  const bars = repeats([.9, 1, 1.1]);
  expect(projectPrices(bars.slice(1), [101,102])).toBeNull();
  expect(projectPrices(bars, [101,100])).toBeNull();
  expect(projectPrices(bars.map(b => ({...b, close: 1})), [101,102])).toBeNull();
  bars[0].close = 0;
  expect(projectPrices(bars, [101,102])).toBeNull();
});

it('uses exchange sessions, falls back to estimated weekdays and handles daylight saving', () => {
  expect(projectionSpec('5Min', '3M')).toEqual({cadence:'daily', steps:63});
  expect(projectionSpec('1Week', '6M')).toEqual({cadence:'weekly', steps:26});
  const real = projectionDates('2026-07-02', 'daily', 2, ['2026-07-06','2026-07-07']);
  expect(real.estimated).toBe(false);
  expect(real.times[0]).toBe(Date.parse('2026-07-06T04:00Z') / 1000);
  const approx = projectionDates('2026-10-30', 'daily', 1, []);
  expect(approx.estimated).toBe(true);
  expect(approx.times[0]).toBe(Date.parse('2026-11-02T05:00Z') / 1000);
  const monthly = projectionDates('2026-12-01', 'monthly', 3, []);
  expect(monthly.times[1]).toBe(Date.parse('2027-02-01T05:00Z') / 1000);
});
