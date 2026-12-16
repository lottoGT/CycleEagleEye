import { describe, expect, it } from 'vitest';
import type { Rider, RiderState, RoomSnapshot } from '@cgel/shared';
import type { RideStatus } from './rideSession.js';
import {
  agoText,
  FINISH_CONFIRM_MESSAGE,
  isRiderMapOverlayMode,
  leaveConfirmMessage,
  RIDER_MOBILE_MAX_WIDTH_PX,
  riderRows,
  statusLabel,
  validateProfileDraft,
  validateRecoveryPassword,
} from './view.js';

const rider = (id: string, name: string): Rider => ({
  id, eventId: 'e', name, avatarId: 'letter', color: '#fff', heightCm: null, weightKg: 68, ftpW: 250,
  shareHeartRate: false, sharePower: false, shareMetrics: false, joinedAt: 0,
});
const state = (riderId: string, rank: number | null): RiderState => ({
  riderId, lat: 0, lng: 0, eleM: null, headingDeg: null, speedKph: null, routeDistM: rank == null ? null : 1000 / rank,
  riddenM: rank == null ? null : 1000 / rank,
  hrBpm: null, powerW: null, powerEstimated: false, wPerKg: null, rank, gapToLeaderM: null, gapToLeaderS: null,
  groupId: rank == null ? null : 'g1', source: 'phone', lastSeenAt: 0, online: true,
});

describe('riderRows', () => {
  it('sorts by rank, then reported, then name, and marks self and group', () => {
    const snap: RoomSnapshot = {
      eventId: 'e', status: 'live', serverTime: 0, endsAt: 1,
      riders: [rider('a', '阿明'), rider('b', 'Bob'), rider('c', 'Cat'), rider('d', 'Dan')],
      states: [state('a', 2), state('c', 1), state('d', null)],
      groups: [{ id: 'g1', label: '領先集團', riderIds: ['a', 'c'], leadRouteDistM: 1000, gapToAheadM: 0 }],
      rankingMode: 'route',
    };
    const rows = riderRows(snap, 'a');
    expect(rows.map((r) => r.rider.id)).toEqual(['c', 'a', 'd', 'b']);
    expect(rows[1]).toMatchObject({ isSelf: true, groupLabel: '領先集團' });
    expect(rows[3]!.state).toBeNull();
  });
});

const base: RideStatus = {
  phase: 'open', endsAt: 0, endReason: null, finished: false, fatal: null, link: 'ws', snapshot: null,
};

describe('statusLabel', () => {
  it('shows the selected tracker and preserves waiting, finished and ended states', () => {
    expect(statusLabel(base, 'web', true).text).toBe('網頁定位已停用');
    expect(statusLabel(base, 'traccar', true).text).toBe('Traccar 回報中');
    expect(statusLabel(base, 'karoo', false).text).toBe('等待 Karoo 位置');
    expect(statusLabel({ ...base, phase: 'waiting' }, 'garmin', false).text).toBe('等待開始');
    expect(statusLabel({ ...base, finished: true }, 'traccar', true).text).toBe('已完成約騎');
    expect(statusLabel({ ...base, phase: 'ended', finished: true }, 'traccar', true).text).toBe('已結束');
  });
});

describe('agoText', () => {
  it('formats elapsed time', () => {
    expect(agoText(null, 0)).toBe('—');
    expect(agoText(0, 1000)).toBe('剛剛');
    expect(agoText(0, 42_000)).toBe('42 秒前');
    expect(agoText(0, 5 * 60_000)).toBe('5 分前');
  });
});

describe('validateProfileDraft', () => {
  it('trims name, allows blank height as null, and rejects blank/overlong name or invalid body numbers', () => {
    const ok = validateProfileDraft({ name: '  小明  ', height: '', weight: '66.5', ftp: '260' });
    expect(ok).toEqual({
      ok: true,
      patch: { name: '小明', heightCm: null, weightKg: 66.5, ftpW: 260 },
      problems: [],
      nameBad: false,
      heightBad: false,
      weightBad: false,
      ftpBad: false,
    });

    expect(validateProfileDraft({ name: '   ', height: '175', weight: '68', ftp: '250' })).toMatchObject({
      ok: false,
      nameBad: true,
      problems: ['填名字'],
    });
    expect(validateProfileDraft({ name: '一'.repeat(25), height: '175', weight: '68', ftp: '250' })).toMatchObject({
      ok: false,
      nameBad: true,
      problems: ['名字最多 24 字'],
    });
    expect(validateProfileDraft({ name: 'A', height: '90', weight: '20', ftp: '250.5' })).toMatchObject({
      ok: false,
      heightBad: true,
      weightBad: true,
      ftpBad: true,
    });
  });
});

describe('leaveConfirmMessage & FINISH_CONFIRM_MESSAGE', () => {
  it('states clearly that leaving deletes location records and results, and adds Karoo/Traccar notice for external devices', () => {
    expect(FINISH_CONFIRM_MESSAGE).toContain('完成後停止回報位置');
    expect(FINISH_CONFIRM_MESSAGE).toContain('繼續騎');
    expect(leaveConfirmMessage('web')).toContain('會刪除你的位置紀錄與成績');
    expect(leaveConfirmMessage('web')).not.toContain('Karoo／Traccar');
    expect(leaveConfirmMessage('karoo')).toContain('Karoo／Traccar 也會停止上傳（需要的話重新配對）');
    expect(leaveConfirmMessage('traccar')).toContain('Karoo／Traccar 也會停止上傳（需要的話重新配對）');
  });
});

describe('mobile overlay mode', () => {
  it('enables overlay mode on <= 600px portrait mobile or when fullscreen is active', () => {
    expect(RIDER_MOBILE_MAX_WIDTH_PX).toBe(600);
    expect(isRiderMapOverlayMode(390, false)).toBe(true);
    expect(isRiderMapOverlayMode(600, false)).toBe(true);
    expect(isRiderMapOverlayMode(601, false)).toBe(false);
    expect(isRiderMapOverlayMode(1280, false)).toBe(false);
    expect(isRiderMapOverlayMode(1280, true)).toBe(true);
  });
});

describe('validateRecoveryPassword', () => {
  it('requires 4 to 64 characters without trimming', () => {
    expect(validateRecoveryPassword('')).toBe('取回密碼至少要 4 個字');
    expect(validateRecoveryPassword('123')).toBe('取回密碼至少要 4 個字');
    expect(validateRecoveryPassword('1234')).toBeNull();
    expect(validateRecoveryPassword('a'.repeat(64))).toBeNull();
    expect(validateRecoveryPassword('a'.repeat(65))).toBe('取回密碼最多 64 字');
  });
});
