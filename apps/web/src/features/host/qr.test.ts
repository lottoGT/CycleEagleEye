import { describe, expect, it } from 'vitest';
import { encodeQr, qrPath } from './qr.js';

describe('encodeQr', () => {
  it('picks the smallest version that fits at error level M', () => {
    // 位元組模式在等級 M 的容量：v1 14、v2 26、v5 84、v10 213 bytes
    expect(encodeQr('a'.repeat(14)).version).toBe(1);
    expect(encodeQr('a'.repeat(15)).version).toBe(2);
    expect(encodeQr('a'.repeat(26)).version).toBe(2);
    expect(encodeQr('a'.repeat(84)).version).toBe(5);
    expect(encodeQr('a'.repeat(85)).version).toBe(6);
    expect(encodeQr('a'.repeat(213)).version).toBe(10);
    expect(encodeQr('a'.repeat(214)).version).toBe(11);
  });

  it('counts UTF-8 bytes, not characters', () => {
    expect(encodeQr('台'.repeat(5)).version).toBe(2); // 15 bytes
  });

  it('draws finder patterns, timing lines and the dark module', () => {
    const qr = encodeQr('https://example.ts.net/join/abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG');
    const { size, modules } = qr;
    expect(size).toBe(qr.version * 4 + 17);
    const at = (x: number, y: number) => modules[y]![x];
    for (const [ox, oy] of [[0, 0], [size - 7, 0], [0, size - 7]] as const) {
      expect(at(ox, oy)).toBe(true);
      expect(at(ox + 1, oy + 1)).toBe(false);
      expect(at(ox + 3, oy + 3)).toBe(true);
    }
    for (let i = 8; i < size - 8; i++) {
      expect(at(i, 6)).toBe(i % 2 === 0);
      expect(at(6, i)).toBe(i % 2 === 0);
    }
    expect(at(8, size - 8)).toBe(true);
  });

  it('is deterministic and renders a path inside the quiet zone', () => {
    const a = encodeQr('hello');
    expect(encodeQr('hello').modules).toEqual(a.modules);
    expect(qrPath(a)).toMatch(/^M4,4h1v1h-1z/);
  });
});
