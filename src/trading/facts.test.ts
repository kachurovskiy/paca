import { expect, it } from 'vitest';
import type { Order } from '../core/types';
import { observeOrder } from './facts';

const order: Order = { id:'order',symbol:'SPY',side:'buy',qty:5,filledQty:0,type:'limit',status:'new',
  submittedAt:'2026-09-17T13:30:00Z',updatedAt:'2026-09-17T14:00:00Z' };

it.each([
  ['2026-09-17T14:00:00Z','2026-09-17T14:00:00.001Z'],
  ['2026-09-17T14:00:00.1234Z','2026-09-17T14:00:00.1234001Z'],
  ['2026-09-17T16:00:00+02:00','2026-09-17T14:01:00Z'],
])('accepts a cancellation when the broker clock advances from %s to %s', (earlier, later) => {
  const working = {...order, updatedAt:earlier};
  const canceled = {...order, updatedAt:later, status:'canceled'};
  expect(observeOrder([working], canceled)).toEqual([canceled]);
  expect(observeOrder([canceled], working)).toEqual([canceled]);
  expect(() => observeOrder([canceled], {...working,updatedAt:'2026-09-18T00:00:00Z'})).toThrow('regress');
});
