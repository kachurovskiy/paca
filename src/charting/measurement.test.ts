import { expect, test } from 'vitest';
import { measurement, priceChange, timeChange } from './measurement';

test('price change uses the first endpoint as the base in both directions', () => {
  expect(priceChange(80,100)).toBe('+20.00 (+25.00%)');
  expect(priceChange(100,80)).toBe('-20.00 (-20.00%)');
  expect(priceChange(.1,.1005)).toBe('+0.0005 (+0.50%)');
  expect(priceChange(20,20)).toBe('0.00 (0.00%)');
});

test('one bar across a weekend spans three days even when the exchange switches clocks', () => {
  const friday = Date.parse('2026-03-06T05:00Z') / 1000, monday = Date.parse('2026-03-09T04:00Z') / 1000;
  const times = [friday,monday];
  expect(measurement({time:monday,price:100},{time:friday,price:105},times,86400)).toEqual({
    price:'+5.00 (+5.00%)',span:'1 bar · 3d'
  });
});

test('intraday spans include session gaps and use logical positions beyond loaded bars', () => {
  const times = [0,300,600,90000];
  expect(timeChange(0,90000,times,300)).toBe('3 bars · 1d 1h');
  expect(timeChange(600,0,times,300)).toBe('2 bars · 10m');
  expect(timeChange(90000,90900,times,300)).toBe('3 bars · 15m');
  expect(timeChange(300,300,times,300)).toBe('0 bars · 0m');
});
