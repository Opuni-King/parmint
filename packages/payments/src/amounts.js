import { invalid } from './errors.js';

// Amounts are decimal strings, never floats. Default scale is 6, matching
// major USD stablecoins (USDC/USDT use 6 decimals on most chains).
export const DEFAULT_DECIMALS = 6;

export function parseAmount(value, decimals = DEFAULT_DECIMALS) {
  if (typeof value !== 'string') throw invalid('amount must be a decimal string');
  if (!/^(0|[1-9]\d*)(\.\d+)?$/.test(value)) throw invalid(`invalid amount: ${value}`);
  const [whole, frac = ''] = value.split('.');
  if (frac.length > decimals) throw invalid(`amount has more than ${decimals} decimal places`);
  const minor = BigInt(whole) * 10n ** BigInt(decimals) + BigInt(frac.padEnd(decimals, '0') || '0');
  if (minor <= 0n) throw invalid('amount must be greater than zero');
  return minor;
}

export function formatAmount(minor, decimals = DEFAULT_DECIMALS) {
  if (typeof minor !== 'bigint' || minor < 0n) throw invalid('minor amount must be a non-negative bigint');
  const base = 10n ** BigInt(decimals);
  const whole = minor / base;
  const frac = (minor % base).toString().padStart(decimals, '0').replace(/0+$/, '');
  return frac ? `${whole}.${frac}` : `${whole}`;
}

export function normalizeAmount(value, decimals = DEFAULT_DECIMALS) {
  return formatAmount(parseAmount(value, decimals), decimals);
}
