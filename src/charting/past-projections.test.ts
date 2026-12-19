import { expect, it } from 'vitest';
import { pastProjections } from './past-projections';
import { forecast, projectPrices, projectionOptions } from './projection';

const candle = (time: number, i: number) => {
  const close = 100 + 3 * Math.sin(i / 5) + Math.cos(i / 13);
  return {time, open: close, close, high: close, low: close, volume: 1};
};
const end = Date.parse('2026-08-31T05:00:00Z') / 1000;
const daily = Array.from({length: 1600}, (_, i) => candle(end - (1599 - i) * 86400, i));
const options = projectionOptions('1Day', 'auto');

it('selects the longest supported horizon with enough distinct patterns and honors manual choices', () => {
  const times = (steps: number) => ({times: Array.from({length:steps}, (_, i) => end + (i + 1) * 86400), estimated:false});
  for (const [bars, expected] of [[1600,'6M'],[400,'3M'],[230,'1M'],[140,'5D'],[95,undefined]] as const) {
    expect(forecast(daily.slice(-bars), options, undefined, times)?.horizon).toBe(expected);
  }
  expect(forecast(daily.slice(-230), projectionOptions('1Day','6M'), undefined, times)).toBeUndefined();
  expect(forecast(daily.map(b => ({...b, close:100})), options, undefined, times)).toBeUndefined();
  expect(projectionOptions('1Month','auto').map(o => o.steps)).toEqual([6,3,1]);
  expect(projectionOptions('1Week','auto').map(o => o.steps)).toEqual([26,13,4,1]);
});

it('steps back six calendar months, clamps month ends and uses only prices known at each start', () => {
  const past = [...pastProjections(daily, '2026-08-31', options)];
  expect(past.slice(0, 3).map(p => [p.months, new Date(p.anchor * 1000).toISOString().slice(0,10)])).toEqual([
    [6,'2026-02-28'], [12,'2025-08-31'], [18,'2025-02-28']
  ]);
  const p = past[0];
  expect(p.horizon).toBe('6M');
  expect(p.comparison.actual).toHaveLength(126);
  const known = daily.filter(b => b.time <= p.anchor);
  const times = p.comparison.actual.map(b => b.time);
  expect(p.points).toEqual(projectPrices(known, times)!.points);
  const raw = pastProjections(daily, '2026-08-31', projectionOptions('1Day', 'auto', false)).next().value!;
  expect(raw.samples).toEqual(p.samples);
  expect(raw.points).toEqual(projectPrices(known, times, false)!.points);
  expect(raw.points).not.toEqual(p.points);
  const changed = daily.map(b => b.time > p.anchor ? {...b, close: b.close * 2} : b);
  const revised = pastProjections(changed, '2026-08-31', options).next().value!;
  expect(revised.points).toEqual(p.points);
  expect(revised.comparison.meanError).not.toEqual(p.comparison.meanError);
  expect(pastProjections(daily.slice(-100), '2026-08-31', options).next().done).toBe(true);
});

it('clips a partial past forecast without shortening its training horizon or including the live bar', () => {
  const bars = Array.from({length: 240}, (_, i) => candle(Date.UTC(2006, 8 + i, 1, 5) / 1000, i));
  const results = [...pastProjections(bars, '2026-08-01', projectionOptions('1Month','auto'))];
  const p = results[0];
  expect(p.steps).toBe(6);
  expect(p.comparison.actual).toEqual(bars.slice(-6,-1));
  expect(p.points.at(-1)?.time).toBe(bars.at(-2)?.time);
  expect(results[1].comparison.actual).toHaveLength(6);
  expect(results[1].points.at(-1)?.time).toBe(p.anchor);
});

it('aligns intraday overlays to displayed closes and keeps older daily results off the time scale', () => {
  const intraday = daily.slice(-230).flatMap(b => [b, {...b,time:b.time+3600,close:b.close+1}]);
  const past = [...pastProjections(daily, '2026-08-31', projectionOptions('5Min','auto'), intraday)];
  expect(past[0].onChart).toBe(true);
  expect(past[0].points.every(p => intraday.some(b => b.time === p.time))).toBe(true);
  expect(past[0].points[0].median).toBe(intraday.find(b => b.time === past[0].anchor)!.close);
  expect(past[1].onChart).toBe(false);
  expect(past[1].points).toEqual([...pastProjections(daily,'2026-08-31',options)][1].points);
});
