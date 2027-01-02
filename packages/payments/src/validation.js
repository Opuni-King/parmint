import { invalid } from './errors.js';

// Shared input validation for the payments surface. Internal module: these
// helpers throw PaymentError('validation_error') so API/CLI layers can map
// them to 400 / exit 1 instead of leaking TypeError/RangeError as 500s.

const CONTROL_RE = /[\u0000-\u001f\u007f]/;

export function validateNow(now, field = 'now') {
  if (!(now instanceof Date) || Number.isNaN(now.getTime())) {
    throw invalid(`${field} must be a valid Date`);
  }
  return now;
}

export function validateId(id, field = 'id') {
  if (typeof id !== 'string' || id.length === 0 || id.length > 128 || /\s/.test(id) || CONTROL_RE.test(id)) {
    throw invalid(`${field} must be a string of 1-128 characters without whitespace`);
  }
  return id;
}

export function validateOptionalText(value, field, maxLength, { allowEmpty = true } = {}) {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || value.length > maxLength || CONTROL_RE.test(value)
      || (!allowEmpty && value.trim().length === 0)) {
    throw invalid(`${field} must be a string of at most ${maxLength} characters`);
  }
  return value;
}

// Metadata is a flat string map (Stripe-style): bounded key count, key and
// value lengths, no nested objects, and no prototype-polluting keys. This
// keeps stored objects small and JSON round-trips predictable.
const RESERVED_METADATA_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export function validateMetadata(metadata) {
  if (metadata === undefined) return Object.freeze({});
  if (typeof metadata !== 'object' || metadata === null || Array.isArray(metadata)) {
    throw invalid('metadata must be an object');
  }
  const entries = Object.entries(metadata);
  if (entries.length > 20) throw invalid('metadata must have at most 20 keys');
  const clean = {};
  for (const [key, value] of entries) {
    if (key.length === 0 || key.length > 64 || CONTROL_RE.test(key) || RESERVED_METADATA_KEYS.has(key)) {
      throw invalid(`metadata key must be 1-64 characters and not reserved: ${key}`);
    }
    if (typeof value !== 'string' || value.length > 500) {
      throw invalid(`metadata value for "${key}" must be a string of at most 500 characters`);
    }
    clean[key] = value;
  }
  return Object.freeze(clean);
}
