import { describe, expect, it } from 'vitest';
import { compareSemver, UpdateManifest, updateDmgName } from './update.js';

const valid = {
  schemaVersion: 1,
  appId: 'com.cycleeagleeye.desktop',
  version: '0.1.1',
  arch: 'arm64',
  minMacOS: '12.0',
  dmgName: 'CycleEagleEye-0.1.1-arm64.dmg',
  size: 100,
  sha256: 'a'.repeat(64),
  publishedAt: '2026-12-25T00:00:00.000Z',
  notes: '修正',
};

describe('compareSemver', () => {
  it('依主、次、修訂與預發行版排序', () => {
    expect(compareSemver('0.1.1', '0.1.0')).toBe(1);
    expect(compareSemver('0.1.0', '0.1.0')).toBe(0);
    expect(compareSemver('0.9.0', '0.10.0')).toBe(-1);
    expect(compareSemver('0.1.0', '0.1.0-test')).toBe(1);
    expect(compareSemver('0.1.0-test', '0.1.0')).toBe(-1);
    expect(compareSemver('0.1.1-test', '0.1.0')).toBe(1);
    expect(compareSemver('1.0.0-rc.2', '1.0.0-rc.10')).toBe(-1);
  });
  it('認不得的版本字串回 null，不猜', () => {
    for (const bad of ['1.0', 'v1.0.0', '1.0.0/..', '1.0.0 ', '01.0.0', '']) expect(compareSemver(bad, '1.0.0')).toBeNull();
  });
});

describe('UpdateManifest', () => {
  it('接受合法清單', () => expect(UpdateManifest.safeParse(valid).success).toBe(true));
  it.each([
    ['路徑穿越', { dmgName: '../CycleEagleEye-0.1.1-arm64.dmg' }],
    ['完整網址', { dmgName: 'https://evil.example/x.dmg' }],
    ['檔名版本不符', { dmgName: 'CycleEagleEye-9.9.9-arm64.dmg' }],
    ['版本夾帶路徑', { version: '0.1.1/../..', dmgName: 'CycleEagleEye-0.1.1/../..-arm64.dmg' }],
    ['SHA 格式錯', { sha256: 'xyz' }],
    ['大小不是正整數', { size: -1 }],
    ['未知的 schema', { schemaVersion: 2 }],
    ['說明過長', { notes: 'a'.repeat(5000) }],
  ])('拒絕：%s', (_name, patch) => {
    expect(UpdateManifest.safeParse({ ...valid, ...patch }).success).toBe(false);
  });
  it('檔名固定格式', () => expect(updateDmgName('0.1.1', 'arm64')).toBe('CycleEagleEye-0.1.1-arm64.dmg'));
});
