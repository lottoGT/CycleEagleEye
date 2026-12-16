import { describe, expect, it } from 'vitest';
import type { RideEvent, Rider } from '@cgel/shared';
import { forgetRider, loadJoinRider, loadRider, memoryStore, saveRider, storageKey, updateRider, type StoredRider } from './storage.js';

const rider: Rider = {
  id: 'r1', eventId: 'ev1', name: 'Luo', avatarId: 'letter', color: '#38bdf8',
  heightCm: null, weightKg: 68, ftpW: 255, shareHeartRate: false, sharePower: false, shareMetrics: false, joinedAt: 1,
};
const event: RideEvent = {
  id: 'ev1', title: 't', description: '', rules: [], meetingPoint: '', startsAt: 1, endsAt: 2,
  routeId: null, region: 'TW', maxRiders: 200, status: 'scheduled', createdAt: 0,
};
const stored: StoredRider = {
  version: 1, eventId: 'ev1', inviteToken: 'inv', riderToken: 'tok', pairingCode: '123456', rider, event, savedAt: 3,
};

describe('rider storage', () => {
  it('saves and loads by event id', () => {
    const s = memoryStore();
    expect(saveRider(stored, s)).toBe(true);
    expect(s.data.has(storageKey('ev1'))).toBe(true);
    expect(loadRider('ev1', s)).toEqual(stored);
    expect(loadRider('ev2', s)).toBeNull();
  });

  it('ignores corrupt or mismatched data', () => {
    const s = memoryStore();
    s.setItem(storageKey('ev1'), '{oops');
    expect(loadRider('ev1', s)).toBeNull();
    s.setItem(storageKey('ev1'), JSON.stringify({ ...stored, eventId: 'other' }));
    expect(loadRider('ev1', s)).toBeNull();
  });

  it('updates and forgets', () => {
    const s = memoryStore();
    saveRider(stored, s);
    updateRider('ev1', { rider: { ...rider, shareMetrics: true }, hasRecoveryPassword: true }, s);
    const loaded = loadRider('ev1', s);
    expect(loaded?.rider.shareMetrics).toBe(true);
    expect(loaded?.hasRecoveryPassword).toBe(true);
    forgetRider('ev1', s);
    expect(loadRider('ev1', s)).toBeNull();
  });

  it('survives storage that throws', () => {
    const broken = {
      getItem: () => { throw new Error('denied'); },
      setItem: () => { throw new Error('quota'); },
      removeItem: () => { throw new Error('denied'); },
    };
    expect(saveRider(stored, broken)).toBe(false);
    expect(loadRider('ev1', broken)).toBeNull();
    expect(() => forgetRider('ev1', broken)).not.toThrow();
  });
});

it('resumes an unfinished join without enabling riding or pairing after a reload', () => {
  const store = memoryStore();
  saveRider({ ...stored, privacyStep: 'pending' }, store);
  expect(loadRider('ev1', store)).toBeNull();
  expect(loadJoinRider('ev1', store)?.privacyStep).toBe('pending');
  saveRider({ ...stored, privacyStep: 'done' }, store);
  expect(loadRider('ev1', store)?.rider.id).toBe(rider.id);
});
