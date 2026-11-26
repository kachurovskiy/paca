import { describe, expect, it } from 'vitest';
import { updatesTradePrice } from './trade-conditions';

describe('trade price eligibility', () => {
  it('honors tape-dependent meanings and the strictest condition on a trade', () => {
    expect(updatesTradePrice('sip', 'B', [' ', 'B'])).toBe(false);
    expect(updatesTradePrice('sip', 'C', ['@', 'B'])).toBe(true);
    expect(updatesTradePrice('sip', 'C', ['@', 'F', 'I'])).toBe(false);
    expect(updatesTradePrice('sip', 'A', [' ', 'F'])).toBe(true);
    expect(updatesTradePrice('sip', 'B', [' ', 'T'])).toBe(true);
    expect(updatesTradePrice('sip', 'C', ['@', 'T'])).toBe(true);
  });
  it.each(['C', 'G', 'H', 'I', 'M', 'N', 'P', 'Q', 'R', 'U', 'V', 'W', 'Z', '4', '7', '9'])(
    'excludes %s from last price and minute candles', condition => {
      for (const tape of ['A', 'B', 'C', 'O']) expect(updatesTradePrice('sip', tape, [condition])).toBe(false);
    });
  it('ignores missing, malformed, unknown, or tape-incompatible metadata', () => {
    for (const conditions of [undefined, null, '', '@', [], [null], [1], ['@', 'unknown'], ['@', {}]]) {
      expect(updatesTradePrice('sip', 'C', conditions)).toBe(false);
    }
    for (const tape of [undefined, null, '', 'unknown', 'constructor', '__proto__']) {
      expect(updatesTradePrice('sip', tape, ['@'])).toBe(false);
    }
    expect(updatesTradePrice('sip', 'A', ['@'])).toBe(false);
    expect(updatesTradePrice('sip', 'C', [' '])).toBe(false);
  });
  it('keeps unflagged overnight trades separate from SIP rules', () => {
    expect(updatesTradePrice('boats', 'N', [])).toBe(true);
    expect(updatesTradePrice('sip', 'N', [])).toBe(false);
    expect(updatesTradePrice('boats', 'N', ['I'])).toBe(false);
    expect(updatesTradePrice('boats', 'N', undefined)).toBe(false);
    expect(updatesTradePrice('boats', 'B', [' '])).toBe(false);
  });
});
