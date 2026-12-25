import { describe, expect, it } from 'vitest';
import { parsePositionActions } from './position-actions';

const stop = {type: 'set_stop', price: 95, fraction: null, reason: 'Below the range low.'};
const profit = {type: 'take_profit', price: 110, fraction: .5, reason: 'Prior resistance.'};
const reduce = {type: 'reduce', price: null, fraction: .25, reason: 'Thesis is weakening.'};
const hold = {type: 'hold', price: null, fraction: null, reason: 'No change is supported.'};
const long = {side: 'long' as const, lastClose: 100}, short = {side: 'short' as const, lastClose: 100};

describe('position action proposals', () => {
  it('accepts bounded reductions, directionally valid levels and explicit abstention', () => {
    expect(parsePositionActions([stop, profit, reduce], long)).toEqual([stop, profit, reduce]);
    expect(parsePositionActions([{...stop, price: 105}, {...profit, price: 90, fraction: 1}], short)).toHaveLength(2);
    expect(parsePositionActions([hold], long)).toEqual([hold]);
    expect(parsePositionActions([{...reduce, fraction: 1}], short)).toEqual([{...reduce, fraction: 1}]);
  });
  it('accepts legacy archives but requires actions on new responses, and strips extra fields', () => {
    expect(parsePositionActions(undefined)).toBeUndefined();
    expect(() => parsePositionActions(undefined, long)).toThrow('invalid position actions');
    expect(parsePositionActions([{...stop, execute: true, symbol: 'WRONG'}], long)).toEqual([stop]);
  });
  it.each([[], [hold, stop], [stop, stop], [stop, profit, reduce, hold], [null], ['sell'],
    [{...stop, type: 'buy'}], [{...stop, price: '95'}], [{...stop, price: NaN}], [{...stop, price: Infinity}],
    [{...stop, price: -1}], [{...stop, price: 95.123}], [{...stop, fraction: 1}], [{...stop, reason: ''}],
    [{...stop, reason: 'x'.repeat(801)}], [{...profit, fraction: 0}], [{...profit, fraction: 1.5}],
    [{...reduce, fraction: NaN}], [{...reduce, fraction: '0.5'}], [{...reduce, price: 100}], [{...hold, price: 100}],
    [{...hold, fraction: 1}]].map(actions => ({actions})))('rejects malformed or contradictory proposals: %j', ({actions}) => {
    expect(() => parsePositionActions(actions, long)).toThrow('invalid position actions');
  });
  it.each([95, 100])('rejects short stops at or below the daily close (%s)', price => {
    expect(() => parsePositionActions([{...stop, price}], short)).toThrow();
  });
  it.each([100, 105])('rejects long stops at or above the daily close (%s)', price => {
    expect(() => parsePositionActions([{...stop, price}], long)).toThrow();
  });
  it('rejects targets on the wrong side of the daily close and missing market context', () => {
    expect(() => parsePositionActions([profit], short)).toThrow();
    expect(() => parsePositionActions([{...profit, price: 90}], long)).toThrow();
    expect(() => parsePositionActions([stop], {...long, lastClose: NaN})).toThrow();
  });
});
