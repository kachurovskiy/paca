import { describe, expect, it } from 'vitest';
import { quantityUnits, validateQuantity } from './precision';

describe('share quantities used in execution and stored orders', () => {
  it('converts whole and fractional quantities to exact billionths of a share', () => {
    expect(quantityUnits(73.75)).toBe(73_750_000_000n);
    expect(quantityUnits(1e-9)).toBe(1n);
    expect(quantityUnits(0.000000123)).toBe(123n);
    expect(quantityUnits(0.3) - quantityUnits(0.2)).toBe(quantityUnits(0.1));
  });

  it('allows zero filled shares but rejects a zero submission', () => {
    expect(quantityUnits(0)).toBe(0n);
    expect(() => validateQuantity(0)).toThrow('invalid_quantity');
    expect(() => validateQuantity(1e-9)).not.toThrow();
  });

  it.each([NaN, Infinity, -Infinity, '10', null, undefined])('rejects invalid quantities such as %s', value => {
    expect(() => validateQuantity(value)).toThrow('expected_finite_number');
  });

  it('rejects negative, overprecise and unsafe values without rounding', () => {
    expect(() => quantityUnits(-1)).toThrow('invalid_quantity');
    for (const value of [1e-10, 0.0000000015, 0.1 + 0.2, 9_007_200, Number.MAX_VALUE]) {
      expect(() => quantityUnits(value)).toThrow('unsupported_quantity_precision');
      expect(() => validateQuantity(value)).toThrow('unsupported_quantity_precision');
    }
    expect(quantityUnits(9_007_199)).toBe(9_007_199_000_000_000n);
  });
});
