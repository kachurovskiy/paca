import { describe, expect, it } from 'vitest';
import { parsePositionPlan } from './position-plan';

const plan = {stop: 95, target: 110, horizonSessions: 20, reviewAfterSessions: 5};
const long = {side: 'long' as const, lastClose: 100}, short = {side: 'short' as const, lastClose: 100};
describe('numeric position plans', () => {
  it('validates long/short geometry, supports abstention and keeps legacy archives readable', () => {
    expect(parsePositionPlan(plan, [], long)).toEqual(plan);
    expect(parsePositionPlan({...plan, stop: 110, target: 95}, [], short)).toEqual({...plan, stop: 110, target: 95});
    expect(parsePositionPlan({stop: null, target: null, horizonSessions: null, reviewAfterSessions: null}, [], long)).toBeDefined();
    expect(parsePositionPlan(undefined)).toBeUndefined();
    expect(() => parsePositionPlan(undefined, [], long)).toThrow('invalid position plan');
    expect(() => parsePositionPlan(plan, [], short)).toThrow();
  });
  it.each([{stop: 100}, {stop: -1}, {stop: '95'}, {target: NaN}, {target: 90}, {horizonSessions: 0},
    {horizonSessions: 61}, {horizonSessions: 2.5}, {horizonSessions: null}, {reviewAfterSessions: 21},
    {reviewAfterSessions: 0}, {reviewAfterSessions: null}])('rejects invalid numbers and contradictory timelines %j', patch => {
    expect(() => parsePositionPlan({...plan, ...patch}, [], long)).toThrow();
  });
  it('rejects actions that disagree with the displayed plan', () => {
    expect(() => parsePositionPlan(plan, [{type: 'set_stop', price: 96, fraction: null, reason: 'Different level.'}], long)).toThrow();
    expect(() => parsePositionPlan(plan, [{type: 'take_profit', price: 111, fraction: .5, reason: 'Different target.'}], long)).toThrow();
  });
});
