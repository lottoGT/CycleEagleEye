import { describe, expect, it } from 'vitest';
import {
  help, isInOfflineWindow, options, parseOfflineWindow, parseSupportInvite,
} from './options.js';

describe('fake-support options', () => {
  it('解析補給車邀請連結（fragment 與 path 格式）並拒絕無效連結', () => {
    expect(parseSupportInvite('http://127.0.0.1:3905/support#tok_123-A')).toEqual({
      origin: 'http://127.0.0.1:3905',
      inviteToken: 'tok_123-A',
    });
    expect(parseSupportInvite('https://race.invalid/support/tok_456')).toEqual({
      origin: 'https://race.invalid',
      inviteToken: 'tok_456',
    });
    for (const bad of ['http://127.0.0.1:3905/support', 'http://127.0.0.1:3905/join/abc', 'file:///support#abc', 'http://u:p@127.0.0.1:3905/support#abc']) {
      expect(() => parseSupportInvite(bad)).toThrow();
    }
  });

  it('支援 --invite 與 --server/--event 兩種模式與完整選項', () => {
    const byInvite = options([
      '--role', 'front',
      '--invite', 'http://127.0.0.1:3905/support#inv-1',
      '--host-cookie', '/tmp/c.txt',
      '--offline-test', '10:00-10:20',
      '--after-end-probe',
    ]);
    expect(byInvite.role).toBe('front');
    expect(byInvite.inviteToken).toBe('inv-1');
    expect(byInvite.name).toBe('前方補給車');
    expect(byInvite.pollMs).toBe(30_000);
    expect(byInvite.offlineTest?.raw).toBe('10:00-10:20');
    expect(byInvite.afterEndProbe).toBe(true);

    const byEvent = options([
      '--role', 'sweep',
      '--server', 'http://127.0.0.1:3905',
      '--event', 'evt-1',
      '--name', '收容車 B',
    ]);
    expect(byEvent.role).toBe('sweep');
    expect(byEvent.origin).toBe('http://127.0.0.1:3905');
    expect(byEvent.eventId).toBe('evt-1');
    expect(byEvent.name).toBe('收容車 B');
  });

  it('驗證 --offline-test 格式與跨午夜時段判斷', () => {
    const day = parseOfflineWindow('10:00-10:20');
    expect(isInOfflineWindow(day, new Date(2026, 11, 17, 9, 59, 59).getTime())).toBe(false);
    expect(isInOfflineWindow(day, new Date(2026, 11, 17, 10, 0, 0).getTime())).toBe(true);
    expect(isInOfflineWindow(day, new Date(2026, 11, 17, 10, 19, 59).getTime())).toBe(true);
    expect(isInOfflineWindow(day, new Date(2026, 11, 17, 10, 20, 0).getTime())).toBe(false);

    const overnight = parseOfflineWindow('23:55-00:05');
    expect(isInOfflineWindow(overnight, new Date(2026, 11, 17, 23, 54, 59).getTime())).toBe(false);
    expect(isInOfflineWindow(overnight, new Date(2026, 11, 17, 23, 55, 0).getTime())).toBe(true);
    expect(isInOfflineWindow(overnight, new Date(2026, 11, 18, 0, 4, 59).getTime())).toBe(true);
    expect(isInOfflineWindow(overnight, new Date(2026, 11, 18, 0, 5, 0).getTime())).toBe(false);

    for (const bad of ['10:00-10:00', '24:00-01:00', '10:60-11:00', 'abc']) {
      expect(() => parseOfflineWindow(bad)).toThrow();
    }
  });

  it('缺少必要參數時拋出錯誤，help 包含主要旗標', () => {
    expect(() => options(['--invite', 'http://127.0.0.1:3905/support#tok'])).toThrow();
    expect(() => options(['--role', 'front'])).toThrow();
    for (const flag of ['--role', '--invite', '--host-cookie', '--offline-test', '--after-end-probe']) {
      expect(help).toContain(flag);
    }
  });
});
