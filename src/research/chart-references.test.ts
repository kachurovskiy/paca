import { describe, expect, it } from 'vitest';
import { parseChartReferences } from './chart-references';

const dates = new Set(['2026-09-15', '2026-09-16']);
const reference = {label: 'Swing high', price: 102.5, date: '2026-09-15'};
describe('structured chart references', () => {
  it('accepts price levels, exact historical price/date points and date-only events', () => {
    const values = [reference, {...reference, date: null}, {...reference, price: null}];
    expect(parseChartReferences(values, dates)).toEqual(values);
    expect(parseChartReferences([], dates)).toEqual([]);
  });
  it('keeps old saved opinions readable but requires references on fresh responses', () => {
    expect(parseChartReferences(undefined)).toBeUndefined();
    expect(() => parseChartReferences(undefined, dates)).toThrow('invalid chart references');
  });
  it.each([{date: '2026-09-17'}, {date: '2026-02-30'}, {date: '2026-9-15'}, {date: 'last Tuesday'},
    {price: NaN}, {price: -1}, {price: 1e30}, {price: '100'}, {price: null, date: null}, {label: ''}])('rejects malformed or unavailable references: %j', patch => {
    expect(() => parseChartReferences([{...reference, ...patch}], dates)).toThrow('invalid chart references');
  });
  it('bounds annotations and validates restored calendar dates without a candle context', () => {
    expect(() => parseChartReferences(Array(13).fill(reference))).toThrow();
    expect(() => parseChartReferences([{...reference, date: '2026-02-30'}])).toThrow();
  });
});
