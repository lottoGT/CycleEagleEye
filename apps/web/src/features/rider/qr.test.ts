import { describe, expect, it } from 'vitest';
import { qrMatrix } from './qr.js';

describe('qrMatrix', () => {
  it('picks the smallest version and draws the three finder patterns', () => {
    const m = qrMatrix('HELLO');
    expect(m).toHaveLength(21);
    for (const [x, y] of [[0, 0], [14, 0], [0, 14]] as const) {
      expect(m[y]![x]).toBe(true);
      expect(m[y + 1]![x + 1]).toBe(false);
      expect(m[y + 3]![x + 3]).toBe(true);
    }
  });

  it('grows with content and rejects what cannot fit', () => {
    const url = `org.traccar.client://config?url=${'a'.repeat(150)}`;
    expect(qrMatrix(url).length).toBeGreaterThan(53);
    expect(() => qrMatrix('x'.repeat(500))).toThrow();
  });
});
