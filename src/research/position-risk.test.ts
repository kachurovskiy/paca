import { describe, expect, it } from 'vitest';
import type { Candle } from '../core/types';
import { historicalTouches } from './position-risk';

const bars: Candle[] = [[200, 1], [104, 99], [110, 95], [106, 99], [100, 94]]
  .map(([high, low], i) => ({time: i + 1, open: 100, close: 100, high, low, volume: 1000}));

describe('descriptive historical level touches', () => {
  it('starts after each reference close, counts boundary equality and both touches, and uses only complete horizons', () => {
    expect(historicalTouches(bars, 'long', 95, 110, [1, 2])).toEqual([
      {sessions: 1, samples: 4, stopTouches: 2, targetTouches: 1, medianTargetSessions: 1},
      {sessions: 2, samples: 3, stopTouches: 3, targetTouches: 2, medianTargetSessions: 1.5},
    ]);
  });
  it('reverses adverse and favorable directions for shorts without assuming which barrier hit first', () => {
    expect(historicalTouches(bars, 'short', 110, 95, [2])).toEqual([
      {sessions: 2, samples: 3, stopTouches: 2, targetTouches: 3, medianTargetSessions: 2},
    ]);
  });
  it('normalizes levels to the final close and is invariant to price units', () => {
    const scaled = bars.map(b => ({...b, open: b.open * 2, high: b.high * 2, low: b.low * 2, close: b.close * 2}));
    expect(historicalTouches(scaled, 'long', 190, 220)).toEqual(historicalTouches(bars, 'long', 95, 110));
    const changing = [bars[0], {...bars[1], open: 100, high: 110, low: 99, close: 110}, {...bars[2], open: 200, high: 220, low: 200, close: 200}];
    expect(historicalTouches(changing, 'long', null, 220, [1])[0]).toMatchObject({samples: 2, targetTouches: 2});
  });
  it('keeps missing or invalid levels unavailable and never invents rates for empty samples', () => {
    expect(historicalTouches(bars, 'long', null, 100, [20])[0]).toEqual({sessions: 20, samples: 0, stopTouches: null, targetTouches: null, medianTargetSessions: null});
    expect(historicalTouches(bars, 'long', 105, 500, [2])[0]).toMatchObject({stopTouches: null, targetTouches: 0, medianTargetSessions: null});
    expect(historicalTouches([], 'long', 95, 110)).toEqual([]);
    expect(historicalTouches([...bars, bars[0]], 'long', 95, 110)).toEqual([]);
    expect(historicalTouches([{...bars[0], close: NaN}], 'long', 95, 110)).toEqual([]);
  });
});
