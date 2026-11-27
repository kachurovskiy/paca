import { describe, expect, it } from 'vitest';
import type { Order, Position } from '../core/types';
import { hasOrderConflict, stopsForFullClose } from './order-conflicts';
import type { ManualOrder } from './manual-order';

function fixture(short = false) {
  const position: Position = { symbol: 'SPY', side: short ? 'short' : 'long', qty: short ? -10 : 10,
    avgEntryPrice: 100, currentPrice: 100, marketValue: short ? -1000 : 1000, unrealizedPl: 0, unrealizedPlpc: 0 };
  const draft: ManualOrder = { symbol: 'SPY', side: short ? 'sell' : 'buy', intent: short ? 'open_short' : 'open_long',
    type: 'market', quantity: 2, timeInForce: 'day', extendedHours: false };
  const stop: Order = { id: 'stop', parentOrderId: 'entry', symbol: 'SPY', side: short ? 'buy' : 'sell', type: 'stop',
    qty: 10, filledQty: 0, status: 'new', stopPrice: short ? 105 : 95, timeInForce: 'day', submittedAt: '2026-09-17T14:00:00Z' };
  const parent: Order = { ...stop, id: 'entry', parentOrderId: undefined, side: draft.side, type: 'market', orderClass: 'oto',
    stopPrice: undefined, status: 'filled', filledQty: 10, legs: [stop] };
  return { position, draft, stop, parent, blocked: (orders: Order[]) => hasOrderConflict(draft, position, orders, 100) };
}

describe('adding to a protected position', () => {
  it.each([false, true])('allows same-direction entries with a confirmed attached stop (short: %s)', short => {
    const h = fixture(short);
    expect(h.blocked([h.parent, h.stop])).toBe(false);
    expect(h.blocked([h.parent, { ...h.stop, parentOrderId: undefined }])).toBe(false);
    expect(h.blocked([h.parent])).toBe(false);
    expect(h.blocked([])).toBe(false);
    expect(hasOrderConflict({ ...h.draft, type: 'limit' }, h.position, [h.parent], 100)).toBe(false);
    expect(hasOrderConflict({ ...h.draft, intent: 'close', side: h.stop.side }, h.position, [h.parent], 100)).toBe(true);
  });
  it.each(['new', 'partially_filled', 'pending_cancel', 'rejected', 'canceled'])('requires the original entry to be fully filled, not %s', status => {
    const h = fixture(); expect(h.blocked([{ ...h.parent, status }])).toBe(true);
  });
  it.each(['held', 'pending_new', 'pending_cancel', 'pending_replace', 'partially_filled', 'stopped', 'suspended', 'unknown'])('blocks a stop in %s state', status => {
    const h = fixture(); expect(h.blocked([{ ...h.parent, legs: [{ ...h.stop, status }] }])).toBe(true);
  });
  it('blocks ordinary entries, standalone stops, profit limits and opposite-direction trades', () => {
    const h = fixture();
    expect(h.blocked([h.stop])).toBe(true);
    expect(h.blocked([h.parent, { ...h.parent, id: 'pending', status: 'new', filledQty: 0, legs: undefined }])).toBe(true);
    expect(h.blocked([h.parent, { ...h.stop, id: 'profit', type: 'limit', limitPrice: 110 }])).toBe(true);
    expect(hasOrderConflict({ ...h.draft, intent: 'open_short', side: 'sell' }, h.position, [h.parent], 100)).toBe(true);
  });
  it('requires confirmed inventory and enough shares for every distinct stop', () => {
    const h = fixture();
    for (const position of [undefined, { ...h.position, qty: 0 }, { ...h.position, qty: 5 }, { ...h.position, qty: NaN }]) {
      expect(hasOrderConflict(h.draft, position, [h.parent], 100)).toBe(true);
    }
    const second = { ...h.parent, id: 'entry-2', legs: [{ ...h.stop, id: 'stop-2', parentOrderId: 'entry-2' }] };
    expect(h.blocked([h.parent, second])).toBe(true);
    expect(hasOrderConflict(h.draft, { ...h.position, qty: 20 }, [h.parent, h.stop, second, second.legs[0]], 100)).toBe(false);
  });
  it.each([false, true])('blocks missing prices and a stop whose trigger has been reached (short: %s)', short => {
    const h = fixture(short);
    for (const price of [null, undefined, NaN, 0, h.stop.stopPrice!, short ? 106 : 94]) {
      expect(hasOrderConflict(h.draft, h.position, [h.parent], price)).toBe(true);
    }
  });
  it('rejects inconsistent flat and nested stop observations', () => {
    const h = fixture();
    for (const patch of [
      { filledQty: 1 }, { filledQty: null }, { qty: null }, { qty: 20 }, { side: 'buy' as const },
      { stopPrice: 96 }, { stopPrice: NaN }, { parentOrderId: 'unrelated' }, { type: 'market' }, { status: 'pending_cancel' },
      { status: 'filled', filledQty: 10 }, { status: 'canceled' }, { symbol: 'QQQ' },
    ]) expect(h.blocked([h.parent, { ...h.stop, ...patch }])).toBe(true);
  });
  it('can cancel a partly filled attached stop for a full close without permitting another entry', () => {
    const h = fixture(), stop = { ...h.stop, status: 'partially_filled', filledQty: 3.000000001 };
    const parent = { ...h.parent, legs: [stop] }, position = { ...h.position, qty: 6.999999999 };
    expect(stopsForFullClose('SPY', position, [parent, stop])).toEqual([stop]);
    expect(hasOrderConflict(h.draft, position, [parent, stop], 90)).toBe(true);
    expect(stopsForFullClose('SPY', position, [{ ...parent, legs: [{ ...stop, status: 'pending_replace' }] }])).toBeNull();
  });
});
