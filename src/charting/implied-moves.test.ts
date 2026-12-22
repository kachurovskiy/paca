import { describe, expect, it } from 'vitest';
import { impliedMoves, impliedPeriods, type ImpliedInputs } from './implied-moves';
import { optionSnapshot, type OptionSnapshot } from '../core/option-snapshot';

const now = Date.parse('2026-09-17T14:00:00Z');
const pair = (expiration:string, strike=100, iv=.2):OptionSnapshot[] => (['call','put'] as const)
  .map(type => ({symbol:type, expiration, strike, iv, type, quoteTime:now}));
const inputs = (options=pair('2026-09-18')):ImpliedInputs => ({price:100, priceTime:now, fetchedAt:now, options});

describe('option-implied ranges', () => {
  it('uses the nearest strike at the first qualifying expiry for each calendar-day horizon', () => {
    const data = inputs([...pair('2026-09-18'), ...pair('2026-09-25', 100, .3),
      ...pair('2026-10-23', 100, .4), ...pair('2026-12-18', 100, .5),
      ...pair('2026-09-18', 105, .9), ...pair('2026-09-19', 100, .9)]);
    const ranges = impliedMoves(data, impliedPeriods);
    expect(ranges.map(r => [r.expiration, r.strike, r.iv])).toEqual([
      ['2026-09-18', 100, .2], ['2026-09-25', 100, .3], ['2026-10-23', 100, .4], ['2026-12-18', 100, .5],
    ]);
    for (const [i, days] of [1, 7, 30, 90].entries()) {
      const move = 100 * (.2 + i * .1) * Math.sqrt(days / 365);
      expect(ranges[i].move).toBeCloseTo(move, 10);
      expect(ranges[i].low).toBeCloseTo(100 - move, 10);
      expect(ranges[i].high).toBeCloseTo(100 + move, 10);
    }
  });
  it('averages a matched call and put and never mixes strikes or expirations', () => {
    const options = pair('2026-09-18'); options[1].iv = .4; options[1].quoteTime -= 1000;
    const result = impliedMoves(inputs(options), ['1D'])[0];
    expect(result.iv).toBeCloseTo(.3);
    expect(result.quoteTime).toBe(now - 1000);
    expect(impliedMoves(inputs([options[0], {...options[1], strike:101}]), ['1D'])).toEqual([]);
    expect(impliedMoves(inputs([options[0], {...options[1], expiration:'2026-09-19'}]), ['1D'])).toEqual([]);
  });
  it('rejects expired, distant, stale, future-dated and far out-of-the-money inputs', () => {
    for (const options of [pair('2026-09-17'), pair('2026-12-18'), pair('2026-09-18', 130),
      pair('2026-09-18').map(p => ({...p, quoteTime:now - 8 * 86400000})),
      pair('2026-09-18').map(p => ({...p, quoteTime:now + 120000}))]) {
      expect(impliedMoves(inputs(options), ['1D'])).toEqual([]);
    }
    for (const price of [0, -1, NaN, Infinity]) expect(impliedMoves({...inputs(), price}, ['1D'])).toEqual([]);
    expect(impliedMoves({...inputs(), priceTime:now - 8 * 86400000}, ['1D'])).toEqual([]);
    expect(impliedMoves(inputs(), ['3M'])).toEqual([]);
  });
  it('uses New York calendar dates across UTC midnight and clips extreme lower bounds', () => {
    const fetchedAt = Date.parse('2026-09-18T00:30:00Z');
    expect(impliedMoves({...inputs(), fetchedAt}, ['1D'])[0].expiration).toBe('2026-09-18');
    expect(impliedMoves(inputs(pair('2026-12-18', 100, 4)), ['3M'])[0].low).toBe(0);
  });
});

describe('option snapshot validation', () => {
  const raw = {impliedVolatility:.25, latestQuote:{bp:1, ap:1.2, t:new Date(now).toISOString()}};
  it('decodes standard OCC prices and validates IV, two-sided quotes and dates', () => {
    expect(optionSnapshot('SPY', 'SPY260918C00100500', raw)).toMatchObject({expiration:'2026-09-18', strike:100.5, type:'call', iv:.25});
    for (const symbol of ['QQQ260918C00100500', 'SPY1260918C00100500', 'SPY260231C00100500', 'SPY260918C00000000'])
      expect(optionSnapshot('SPY', symbol, raw)).toBeUndefined();
    for (const iv of [0, -1, NaN, Infinity, '.25', null])
      expect(optionSnapshot('SPY', 'SPY260918C00100500', {...raw, impliedVolatility:iv})).toBeUndefined();
    for (const quote of [{bp:0, ap:1, t:new Date(now).toISOString()}, {bp:2, ap:1, t:new Date(now).toISOString()}, {bp:1, ap:2, t:'bad'}])
      expect(optionSnapshot('SPY', 'SPY260918C00100500', {...raw, latestQuote:quote})).toBeUndefined();
  });
});
