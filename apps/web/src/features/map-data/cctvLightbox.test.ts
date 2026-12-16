import { describe, expect, it } from 'vitest';
import {
  adjacentLightboxCamera,
  initialLightboxMode,
  streamSrcForAttempt,
  type CctvLightboxCamera,
} from './CctvLightbox.js';

describe('CctvLightbox helper', () => {
  it('有 streamUrl 時預設進即時模式，沒有時退回每 5 秒單張更新', () => {
    expect(initialLightboxMode('/api/cctv/fwy-1/stream?exp=100&sig=abc')).toEqual({
      kind: 'live',
      attempt: 1,
      loaded: false,
    });
    expect(initialLightboxMode(null)).toEqual({
      kind: 'snapshot',
      reason: 'no_stream',
      attempt: 0,
    });
  });

  it('重試時附加不影響簽章驗證的參數', () => {
    const signed = '/api/cctv/fwy-1/stream?exp=100&sig=abc';
    expect(streamSrcForAttempt(signed, 1)).toBe(signed);
    expect(streamSrcForAttempt(signed, 2)).toBe(`${signed}&_r=2`);
    expect(streamSrcForAttempt('/api/cctv/fwy-1/stream', 3)).toBe('/api/cctv/fwy-1/stream?_r=3');
  });

  it('adjacentLightboxCamera 可循環左右切換多支攝影機', () => {
    const cams: CctvLightboxCamera[] = [
      { id: 'c1', name: 'Cam 1', road: '台21線', snapshotUrl: '/s1', streamUrl: null },
      { id: 'c2', name: 'Cam 2', road: '台21線', snapshotUrl: '/s2', streamUrl: null },
      { id: 'c3', name: 'Cam 3', road: '台21線', snapshotUrl: '/s3', streamUrl: null },
    ];
    expect(adjacentLightboxCamera(cams, 'c1', 1)?.id).toBe('c2');
    expect(adjacentLightboxCamera(cams, 'c3', 1)?.id).toBe('c1');
    expect(adjacentLightboxCamera(cams, 'c1', -1)?.id).toBe('c3');
    expect(adjacentLightboxCamera([cams[0]!], 'c1', 1)).toBeNull();
  });
});
