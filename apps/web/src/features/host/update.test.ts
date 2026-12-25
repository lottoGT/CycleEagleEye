import { describe, expect, it } from 'vitest';
import type { DesktopUpdateStatus, UpdateStatusResponse } from '@cgel/shared';
import { latestGreeting, UPDATE_FRESH_MS, UPDATE_GREETING_MS, updatePollMs, updateView, versionBadge } from './update.js';

const status: DesktopUpdateStatus = {
  currentVersion: '0.1.0',
  autoCheck: true,
  phase: 'idle',
  available: { version: '0.1.1', notes: 'n', publishedAt: '2026-12-25T00:00:00.000Z', size: 200 },
  lastCheckedAt: 1,
  progress: null,
  error: null,
  manualInstall: null,
};
const resp = (patch: Partial<DesktopUpdateStatus> = {}, installBlocked: UpdateStatusResponse['installBlocked'] = null) =>
  ({ supported: true, status: { ...status, ...patch }, installBlocked }) satisfies UpdateStatusResponse;

describe('updateView', () => {
  it('不支援或還沒讀到：沒有任何介面', () => {
    expect(updateView(null)).toBeNull();
    expect(updateView({ supported: false, status: null, installBlocked: null })).toBeNull();
  });
  it('有新版可安裝', () => {
    expect(updateView(resp())).toMatchObject({ statusText: '有新版 0.1.1', canInstall: true, blockedText: null, progressPercent: null });
  });
  it('有進行中的活動或影片工作：按鈕停用並說明', () => {
    expect(updateView(resp({}, 'live_event'))).toMatchObject({ canInstall: false, blockedText: expect.stringContaining('活動') });
    expect(updateView(resp({}, 'video_rendering'))?.blockedText).toContain('影片');
  });
  it('下載中顯示百分比、可取消', () => {
    const v = updateView(resp({ phase: 'downloading', progress: { receivedBytes: 50, totalBytes: 200 } }));
    expect(v).toMatchObject({ statusText: '下載中 25%', progressPercent: 25, canInstall: false, canCancel: true });
    expect(updateView(resp({ phase: 'installing' }))).toMatchObject({ canCancel: false, canInstall: false });
  });
  it('其他狀態文字', () => {
    expect(updateView(resp({ available: null }))?.statusText).toBe('目前已是最新版本');
    expect(updateView(resp({ available: null, lastCheckedAt: null }))?.statusText).toBe('還沒有檢查過');
    expect(updateView(resp({ error: { message: '壞了', next: '重試' } }))?.statusText).toBe('壞了');
  });
});

describe('updatePollMs', () => {
  it('忙的時候快、閒的時候慢、不支援就不輪詢', () => {
    expect(updatePollMs(resp({ phase: 'downloading' }))).toBe(1000);
    expect(updatePollMs(resp())).toBe(5000);
    expect(updatePollMs({ supported: false, status: null, installBlocked: null })).toBeNull();
  });
});

describe('版本標示與進入時的提示', () => {
  const now = 10 * UPDATE_FRESH_MS;
  const latest = (patch: Partial<DesktopUpdateStatus> = {}) => updateView(resp({ available: null, lastCheckedAt: now - 1000, ...patch }))!;
  it('剛檢查過而且沒有新版：說已是最新，並給一次提示', () => {
    expect(versionBadge(latest(), now)).toEqual({ kind: 'latest', text: '版本 0.1.0・已是最新' });
    expect(latestGreeting(latest(), now)).toBe('目前版本 0.1.0，已是最新版本');
  });
  it('有新版：標示新版，不說已是最新', () => {
    const view = updateView(resp({ lastCheckedAt: now }))!;
    expect(versionBadge(view, now)).toEqual({ kind: 'available', text: '有新版 0.1.1' });
    expect(latestGreeting(view, now)).toBeNull();
  });
  it.each([
    ['從沒檢查過', { lastCheckedAt: null }],
    ['太久沒檢查', { lastCheckedAt: now - UPDATE_FRESH_MS }],
    ['新版這台裝不了', { error: { message: '新版需要 macOS 14 以上', next: '' } }],
  ])('%s：只顯示版本號，不說已是最新', (_name, patch) => {
    expect(versionBadge(latest(patch), now)).toEqual({ kind: 'unknown', text: '版本 0.1.0' });
    expect(latestGreeting(latest(patch), now)).toBeNull();
  });
  it('這次開啟還沒檢查完：先不提示', () => {
    expect(latestGreeting(latest({ lastCheckedAt: now - UPDATE_GREETING_MS - 1 }), now)).toBeNull();
    expect(latestGreeting(latest({ phase: 'checking' }), now)).toBeNull();
  });
});
