const QUANTITY_SCALE = 1_000_000_000n;

class DomainValidationError extends Error {
  readonly path = 'quantity';
  constructor(readonly code: string) {
    super(`quantity: ${code}`);
    this.name = 'DomainValidationError';
  }
}

/** Exact rational value of the number's shortest decimal representation, including exponents. */
function decimal(value: number): { numerator: bigint; denominator: bigint } {
  const [mantissa, exponent = '0'] = value.toString().toLowerCase().split('e');
  const [whole, fraction = ''] = mantissa.split('.');
  const scale = fraction.length - Number(exponent);
  const digits = BigInt(whole + fraction);
  return scale >= 0 ? { numerator: digits, denominator: 10n ** BigInt(scale) }
    : { numerator: digits * 10n ** BigInt(-scale), denominator: 1n };
}

/** Validate and convert together so fractional inventory is never rounded up. */
function checkedUnits(value: unknown, allowZero: boolean): bigint {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new DomainValidationError('expected_finite_number');
  if (value < 0 || (!allowZero && value === 0)) throw new DomainValidationError('invalid_quantity');
  const { numerator, denominator } = decimal(value);
  const scaled = numerator * QUANTITY_SCALE;
  if (scaled % denominator !== 0n || scaled / denominator > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new DomainValidationError('unsupported_quantity_precision');
  }
  return scaled / denominator;
}

export function validateQuantity(value: unknown, allowZero = false): asserts value is number {
  checkedUnits(value, allowZero);
}

export function quantityUnits(value: number): bigint {
  return checkedUnits(value, true);
}
