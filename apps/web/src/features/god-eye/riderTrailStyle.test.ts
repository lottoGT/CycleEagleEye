import { describe, expect, it } from 'vitest';
import { trailSegmentSignature, trailVisualStyle } from './riderTrailStyle.js';

describe('riderTrailStyle', () => {
  it('makes focused trails thicker, more opaque, and higher zIndex than normal and dimmed trails', () => {
    const focused = trailVisualStyle('focused');
    const normal = trailVisualStyle('normal');
    const dimmed = trailVisualStyle('dimmed');

    expect(focused.width).toBeGreaterThan(normal.width);
    expect(normal.width).toBeGreaterThan(dimmed.width);

    expect(focused.alpha).toBeGreaterThan(normal.alpha);
    expect(normal.alpha).toBeGreaterThan(dimmed.alpha);

    expect(focused.zIndex).toBeGreaterThan(normal.zIndex);
    expect(normal.zIndex).toBeGreaterThan(dimmed.zIndex);

    expect(focused.casingWidth).toBeGreaterThan(focused.width);
    expect(normal.casingWidth).toBeNull();
    expect(dimmed.casingWidth).toBeNull();
  });

  it('produces distinct signatures when points grow or change', () => {
    const a = [
      { lat: 25.0, lng: 121.5 },
      { lat: 25.001, lng: 121.5 },
    ];
    const b = [...a, { lat: 25.002, lng: 121.5 }];
    expect(trailSegmentSignature(a)).not.toBe(trailSegmentSignature(b));
    expect(trailSegmentSignature(a)).toBe(trailSegmentSignature([...a]));
  });
});
