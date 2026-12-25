import { expect, it } from 'vitest';
import { maxTrials, minTrials, projectionSkill, projectionTrials, projectPrices, requiredBars } from '../analysis/projection';

const candles = (count: number) => Array.from({length: count}, (_, i) => {
  const close = 100 + 3 * Math.sin(i / 5) + Math.cos(i / 13);
  return {time: 1000 + i, open: close, close, high: close, low: close, volume: 1};
});

it('uses the chart model at each historical cutoff, before the anchor, on disjoint horizons', () => {
  const bars = candles(560), steps = 21;
  const checks = [...projectionTrials(bars, steps)];
  expect(checks.length).toBe(Math.floor((bars.length - 1 - requiredBars(steps)) / steps));
  expect(checks[0]?.end).toBe(bars.at(-2)!.time);
  for (const [index, trial] of checks.entries()) {
    const end = bars.length - 2 - index * steps, start = end - steps;
    const expected = projectPrices(bars.slice(0, start + 1), bars.slice(start + 1, end + 1).map(b => b.time));
    if (!expected) { expect(trial).toBeNull(); continue; }
    expect(trial!.start).toBe(bars[start].time);
    expect(trial!.end).toBe(bars[end].time);
    expect(trial!.predicted).toBeCloseTo((expected.points[steps].median / bars[start].close - 1) * 100);
    expect(trial!.realized).toBeCloseTo((bars[end].close / bars[start].close - 1) * 100);
    if (checks[index + 1]) expect(checks[index + 1]!.end).toBe(trial!.start);
  }
  const score = projectionSkill(checks);
  expect(score.count).toBeGreaterThan(minTrials);
  expect(score.end).toBe(bars.at(-2)!.time);
  expect(score.start).toBeLessThan(score.end!);
});

it('cannot use changes at the selected candle or in the outcome to improve a past forecast', () => {
  const bars = candles(390);
  const original = [...projectionTrials(bars, 5)];
  bars.at(-1)!.close *= 20;
  expect([...projectionTrials(bars, 5)]).toEqual(original);
  bars.at(-2)!.close *= 2;
  const changed = [...projectionTrials(bars, 5)];
  expect(changed[0]!.predicted).toBe(original[0]!.predicted);
  expect(changed[0]!.realized).not.toBe(original[0]!.realized);
  expect(changed.slice(1)).toEqual(original.slice(1));
});

it('reports signed error reduction versus no change and counts direction and interval hits separately', () => {
  const trial = {start: 1, end: 2, predicted: 4, realized: 5, inside: true};
  const results = Array.from({length:minTrials}, () => trial);
  const better = projectionSkill(results);
  expect(better.skill).toBeCloseTo(80);
  expect(better).toMatchObject({modelError:1, flatError:5, correct:minTrials, inside:minTrials});
  expect(projectionSkill(results.map(t => ({...t, predicted:-4}))).skill).toBeCloseTo(-80);
  expect(projectionSkill(results.map(t => ({...t, predicted:0}))).skill).toBe(0);
  const mixed = projectionSkill([null, trial, {...trial, realized:-1, inside:false}, {...trial, realized:0}, {...trial, predicted:0}]);
  expect(mixed).toMatchObject({count:4, skipped:1, correct:1, directional:2, inside:3, modelError:3.75, flatError:2.75});
});

it('withholds the score when history is short, the model abstains or the baseline has no error', () => {
  expect([...projectionTrials(candles(requiredBars(5) + 5), 5)]).toHaveLength(0);
  expect([...projectionTrials(candles(500), 0)]).toHaveLength(0);
  const flat = candles(400).map(b => ({...b, close:1}));
  const missing = projectionSkill([...projectionTrials(flat, 5)]);
  expect(missing).toMatchObject({count:0, skill:null, flatError:null, modelError:null});
  expect(missing.skipped).toBeGreaterThan(0);
  const noMove = Array.from({length:minTrials}, () => ({start:1, end:2, predicted:1, realized:0, inside:false}));
  expect(projectionSkill(noMove).skill).toBeNull();
  expect(projectionSkill(noMove.slice(1).map(t => ({...t, realized:1}))).skill).toBeNull();
  expect([...projectionTrials(candles(400), 1)]).toHaveLength(maxTrials);
});
