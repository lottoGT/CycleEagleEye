import { describe, expect, it } from 'vitest';
import {
  compareVersions,
  isAppVersionCompatible,
  isSafeRelativePath,
  VideoPackState,
  videoPackFileName,
  videoPackReleaseTag,
} from './videoPack.js';

describe('video pack contract helpers', () => {
  it('compares versions', () => {
    expect(compareVersions('0.1.0', '0.1.0')).toBe(0);
    expect(compareVersions('0.2.0', '0.1.9')).toBe(1);
    expect(compareVersions('1.0.0', '1.0.1')).toBe(-1);
    expect(compareVersions('abc', '1.0.0')).toBeNull();
  });
  it('checks app version ranges and treats unknown versions as incompatible', () => {
    const r = { appVersionMin: '0.1.0', appVersionMax: '0.3.0' };
    expect(isAppVersionCompatible(r, '0.1.0')).toBe(true);
    expect(isAppVersionCompatible(r, '0.3.0')).toBe(true);
    expect(isAppVersionCompatible(r, '0.3.1')).toBe(false);
    expect(isAppVersionCompatible(r, '0.0.9')).toBe(false);
    expect(isAppVersionCompatible({ appVersionMin: '0.1.0', appVersionMax: null }, '9.0.0')).toBe(true);
    expect(isAppVersionCompatible(r, 'dev')).toBe(false);
  });
  it('validates relative paths', () => {
    expect(isSafeRelativePath('site/index.html')).toBe(true);
    for (const bad of ['', '/x', '../x', 'a/../b', 'a\\b', 'a//b', './a']) expect(isSafeRelativePath(bad)).toBe(false);
  });
  it('names the release asset and tag', () => {
    expect(videoPackFileName('1.2.3')).toBe('CycleEagleEye-video-pack-1.2.3-arm64.zip');
    expect(videoPackReleaseTag('1.2.3')).toBe('video-pack-v1.2.3');
  });
  it('parses every status variant', () => {
    for (const s of [
      { state: 'not_installed' },
      { state: 'downloading', receivedBytes: 1, totalBytes: null, percent: null },
      { state: 'verifying', step: 'extract' },
      { state: 'installed', packVersion: '1.0.0', remotionVersion: '4', templateHash: 'x', installedBytes: 1 },
      { state: 'incompatible', packVersion: null, reason: 'r', next: 'n' },
      { state: 'error', message: 'm', next: 'n' },
    ])
      expect(VideoPackState.safeParse(s).success).toBe(true);
  });
});
