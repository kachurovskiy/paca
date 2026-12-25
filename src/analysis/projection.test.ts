import { expect, it } from 'vitest';
import { estimatedDate, compareProjection, historyThroughCandle, projectionWindow, patternEnds, projectionDates, projectionSpec, projectPrices, requiredBars } from './projection';

function repeats(multipliers: number[], steps = 2) {
  const closes: number[] = [];
  for (const multiple of [...multipliers, 1]) {
    const pattern = Array.from({length:21}, (_,i) => 100 + (i % 3) * 2 + i);
    closes.push(...pattern, ...Array(steps).fill(pattern[20] * multiple));
  }
  return closes.slice(0, -steps).map((close, time) => ({time, open: close, close, high: close, low: close, volume: 1}));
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

it.each([[2,2],[.5,.5],[.2,1/3]])('rescales matched log moves for a %s× recent RMS without changing the matches', (ratio, scale) => {
  const bars = repeats([.8, 1.1, 1.4]);
  const start = bars.at(-1)!.close;
  for (const bar of bars.slice(-21)) bar.close = start * (bar.close / start) ** ratio;
  const raw = projectPrices(bars, [101,102], false)!;
  const adjusted = projectPrices(bars, [101,102])!;
  expect(adjusted.samples).toEqual(raw.samples);
  expect(raw.points[1].median).toBeCloseTo(start * 1.1);
  expect(adjusted.points[1].median).toBeCloseTo(start * 1.1 ** scale);
  expect(adjusted.points[1].low).toBeCloseTo(start * (.8 ** scale + 1.1 ** scale) / 2);
  expect(adjusted.points[1].high).toBeCloseTo(start * (1.1 ** scale + 1.4 ** scale) / 2);
  expect(adjusted.points[2].median).toBe(adjusted.points[1].median);
});

it('uses only preceding moves to scale each step', () => {
  const bars = repeats([1.1, 1.1, 1.1]);
  const start = bars.at(-1)!.close;
  for (const i of [22, 45, 68]) bars[i].close *= 1.02;
  const adjusted = projectPrices(bars, [101,102])!;
  const priorRms = Math.sqrt(bars.slice(2, 22).reduce((sum, b, i) =>
    sum + Math.log(b.close / bars[i + 1].close) ** 2, 0) / 20);
  expect(adjusted.points[2].median).toBeCloseTo(start * 1.1 * 1.02 ** (adjusted.moveRms / priorRms));
  expect(adjusted.points[2].median).toBeLessThan(projectPrices(bars, [101,102], false)!.points[2].median);
});

it('caps amplification after an unusually quiet window and leaves a zero-volatility move unscaled', () => {
  const bars = repeats([1,1,1], 21);
  const times = Array.from({length:21}, (_,i) => bars.length + i);
  for (const i of [41,83,125]) bars[i].close *= 1.01;
  const flat = projectPrices(bars, times)!.points;
  expect(flat[21].median / flat[20].median).toBeCloseTo(1.01, 8);
  for (const i of [40,82,124]) bars[i].close *= 1.0001;
  const quiet = projectPrices(bars, times)!.points;
  expect(quiet[21].median / quiet[20].median).toBeCloseTo((1.01 / 1.0001) ** 3, 8);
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
  expect(estimatedDate('2026-10-30', 'daily', 6)).toBe('2026-11-09');
  expect(estimatedDate('2026-10-31', 'daily', 1)).toBe('2026-11-02');
  expect(estimatedDate('2026-11-01', 'daily', 5)).toBe('2026-11-06');
  expect(estimatedDate('2026-11-02', 'daily', 260)).toBe('2027-11-01');
  expect(estimatedDate('2026-11-02', 'weekly', 52)).toBe('2027-11-01');
  const monthly = projectionDates('2026-12-01', 'monthly', 3, []);
  expect(monthly.times[1]).toBe(Date.parse('2027-02-01T05:00Z') / 1000);
});

it('forecasts from a historical cutoff without reading the realized closes or reusing their returns', () => {
  const training = repeats([.8, 1.1, 1.4]);
  const last = training.at(-1)!;
  const unseen = [{...last, time:101, close:last.close * 1.2}, {...last, time:105, close:last.close * .7}];
  const full = [...training, ...unseen, {...last, time:110}];
  const {history, actual} = projectionWindow(full, last.time, 2, false)!;
  expect(history).toEqual(training);
  expect(actual).toEqual(unseen);
  const projection = projectPrices(history, actual.map(b => b.time))!;
  const changed = projectionWindow([...training, ...unseen.map(b => ({...b, close:1}))], last.time, 2, false)!;
  expect(projectPrices(changed.history, changed.actual.map(b => b.time))).toEqual(projection);
  const score = compareProjection(projection.points, actual);
  expect(score.inside).toBe(1);
  expect(score.meanError).toBeCloseTo(25);
  expect(compareProjection(projection.points, [])).toMatchObject({inside:0, meanError:null});
  expect(projectionWindow(full, 102, 2, false)).toBeUndefined();
  expect(projectionWindow(full, 105, 2, false)?.actual).toEqual(full.slice(-1));
  expect(projectionWindow(full, undefined, 2, false)?.history).toBe(full);
});

it('excludes the chosen intraday session from training and compares one close per subsequent trading day', () => {
  const at = (date: string, close: number) => ({time:Date.parse(date)/1000, open:close, high:close, low:close, close, volume:1});
  const bars = [
    at('2026-03-06T15:00Z',100), at('2026-03-06T20:55Z',200),
    at('2026-03-09T00:00Z',101), at('2026-03-09T13:30Z',102), at('2026-03-09T19:55Z',103),
    at('2026-03-10T00:00Z',104), at('2026-03-10T13:30Z',105), at('2026-03-11T13:30Z',106),
  ];
  const daily = [at('2026-03-05T05:00Z',90), at('2026-03-06T05:00Z',200), at('2026-03-09T04:00Z',103)];
  const window = projectionWindow(bars, bars[0].time, 2, true)!;
  expect(historyThroughCandle(daily, window.history[0])).toEqual([daily[0], bars[0]]);
  expect(window.actual).toEqual([bars[4], bars[6]]);
  expect(historyThroughCandle(daily, bars[2])).toEqual([daily[0], daily[1], bars[2]]);
  expect(projectionWindow(bars, bars[3].time, 5, true)?.actual).toEqual([bars[6], bars[7]]);
  expect(projectionWindow(bars, bars[6].time, 5, true)?.actual).toEqual([bars[7]]);
  expect(projectionWindow(bars.slice(0, 2), bars[0].time, 5, true)?.actual).toEqual([]);
});
