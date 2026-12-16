import { describe, expect, it } from 'vitest';
import { safeEqual } from './safeEqual.js';

describe('safeEqual', () => {
  it('returns true for identical strings including empty strings and unicode', () => {
    expect(safeEqual('secret-token-123', 'secret-token-123')).toBe(true);
    expect(safeEqual('', '')).toBe(true);
    expect(safeEqual('單車-token-🚴', '單車-token-🚴')).toBe(true);
  });

  it('returns false for different strings of equal or different byte lengths', () => {
    expect(safeEqual('secret-token-123', 'secret-token-124')).toBe(false);
    expect(safeEqual('short', 'much-longer-secret')).toBe(false);
    expect(safeEqual('much-longer-secret', 'short')).toBe(false);
    expect(safeEqual('', 'non-empty')).toBe(false);
    expect(safeEqual('non-empty', '')).toBe(false);
    // Same character length (2), different UTF-8 byte length (2 vs 6)
    expect(safeEqual('ab', '單車')).toBe(false);
  });

  it('returns false when either input is undefined or null', () => {
    expect(safeEqual(undefined, 'token')).toBe(false);
    expect(safeEqual('token', undefined)).toBe(false);
    expect(safeEqual(undefined, undefined)).toBe(false);
    expect(safeEqual(null, 'token')).toBe(false);
    expect(safeEqual('token', null)).toBe(false);
    expect(safeEqual(null, null)).toBe(false);
    expect(safeEqual(undefined, null)).toBe(false);
    expect(safeEqual(null, '')).toBe(false);
    expect(safeEqual('', undefined)).toBe(false);
  });
});
