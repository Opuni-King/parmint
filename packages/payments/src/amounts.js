import { invalid } from './errors.js';

// Amounts are decimal strings, never floats. Default scale is 6, matching
// major USD stablecoins (USDC/USDT use 6 decimals on most chains).
export const DEFAULT_DECIMALS = 6;

function validateDecimals(decimals) {
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 36) {
    throw invalid('decimals must be an integer between 0 and 36');
  }
}

export function parseAmount(value, decimals = DEFAULT_DECIMALS) {
  validateDecimals(decimals);
  if (typeof value !== 'string') throw invalid('amount must be a decimal string');
  // Cap length before BigInt conversion: a megabyte of digits is a DoS,
  // not an amount. 64 chars is far beyond any stablecoin supply.
  if (value.length > 64) throw invalid('amount is too large');
  if (!/^(0|[1-9]\d*)(\.\d+)?$/.test(value)) throw invalid(`invalid amount: ${value}`);
  const [whole, frac = ''] = value.split('.');
  if (frac.length > decimals) throw invalid(`amount has more than ${decimals} decimal places`);
  const minor = BigInt(whole) * 10n ** BigInt(decimals) + BigInt(frac.padEnd(decimals, '0') || '0');
  if (minor <= 0n) throw invalid('amount must be greater than zero');
  return minor;
}

export function formatAmount(minor, decimals = DEFAULT_DECIMALS) {
  validateDecimals(decimals);
  if (typeof minor !== 'bigint' || minor < 0n) throw invalid('minor amount must be a non-negative bigint');
  const base = 10n ** BigInt(decimals);
  const whole = minor / base;
  const frac = (minor % base).toString().padStart(decimals, '0').replace(/0+$/, '');
  return frac ? `${whole}.${frac}` : `${whole}`;
}

export function normalizeAmount(value, decimals = DEFAULT_DECIMALS) {
  return formatAmount(parseAmount(value, decimals), decimals);
}
