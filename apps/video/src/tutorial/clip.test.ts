import { describe, expect, it } from 'vitest';
import { clipPlayback } from './clip.js';

describe('外部影片片段播放', () => {
  const spec = { src: 'clips/S01.mp4', pending: 'x' };

  it('片段夠長時照常播', () => {
    expect(clipPlayback(30, 30, spec, 10)).toEqual({ trimBefore: 0, playableFrames: 299, freezeAt: null });
  });

  it('片段不夠長時停在最後一格', () => {
    const p = clipPlayback(200, 30, spec, 5);
    expect(p.playableFrames).toBe(149);
    expect(p.freezeAt).toBe(148);
    expect(clipPlayback(148, 30, spec, 5).freezeAt).toBeNull();
    expect(clipPlayback(149, 30, spec, 5).freezeAt).toBe(148);
  });

  it('裁切起點與長度', () => {
    const p = clipPlayback(10, 30, { ...spec, trimStartSec: 2, lengthSec: 3 }, 10);
    expect(p.trimBefore).toBe(60);
    expect(p.playableFrames).toBe(89);
    // 起點之後剩下的比設定長度短時，以剩下的為準
    expect(clipPlayback(0, 30, { ...spec, trimStartSec: 8, lengthSec: 5 }, 10).playableFrames).toBe(59);
  });

  it('不知道片段長度時不凍結', () => {
    expect(clipPlayback(9999, 30, spec, undefined)).toEqual({ trimBefore: 0, playableFrames: null, freezeAt: null });
  });
});
