// 6-decimal amount parsing/formatting. Bigint only — floats never touch money.

export const DECIMALS = 6;
const SCALE = 10n ** BigInt(DECIMALS);
const PATTERN = /^(0|[1-9]\d*)(\.\d{1,6})?$/;

/**
 * Parse a human decimal string like "12.34" into base units (12340000n).
 * Rejects floats, exponents, signs, separators, and excess precision.
 */
export function parseAmount(value) {
  if (typeof value !== 'string' || !PATTERN.test(value)) {
    throw new TypeError(`invalid amount: ${JSON.stringify(value)}`);
  }
  const [whole, frac = ''] = value.split('.');
  return BigInt(whole) * SCALE + BigInt(frac.padEnd(DECIMALS, '0') || '0');
}

/** Format base units (12340000n) as a decimal string ("12.34"). */
export function formatAmount(baseUnits) {
  if (typeof baseUnits !== 'bigint') {
    throw new TypeError('baseUnits must be a bigint');
  }
  if (baseUnits < 0n) throw new RangeError('baseUnits must not be negative');
  const whole = baseUnits / SCALE;
  const frac = (baseUnits % SCALE).toString().padStart(DECIMALS, '0').replace(/0+$/, '');
  return frac ? `${whole}.${frac}` : whole.toString();
}
