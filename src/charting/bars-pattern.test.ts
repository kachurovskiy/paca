import { expect, it } from 'vitest';
import { translatePrice } from './bars-pattern';

it('copies each OHLC ratio onto a new log price and keeps the grabbed bar under the cursor', () => {
  const shape = [10, 12, 9, 11, 11, 18, 8, 15];
  const raised = shape.map(p => translatePrice(p, 10, 200, true));
  expect(raised).toEqual([200, 240, 180, 220, 220, 360, 160, 300]);
  const anchor = translatePrice(200, 300, 30, true);
  expect(shape.map(p => translatePrice(p, 10, anchor, true))).toEqual(raised.map(p => p / 10));
});

it('preserves absolute price moves on a regular chart', () => {
  expect([10, 12, 9, 11].map(p => translatePrice(p, 10, 200, false))).toEqual([200,202,199,201]);
});
