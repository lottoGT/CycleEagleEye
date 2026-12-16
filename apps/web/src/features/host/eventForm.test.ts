import { describe, expect, it } from 'vitest';
import {
  DEFAULT_MAX_RIDERS,
  MAX_RIDERS_LIMIT,
  PRIVACY_ENDPOINT_DEFAULT_M,
  RECAP_PHOTOS_PER_RIDER_LIMIT,
  RECAP_PHOTOS_PER_RIDER_MAX,
  type RideEvent,
} from '@cgel/shared';
import {
  PRIVACY_ENDPOINT_MAX_M,
  defaultFormValues,
  formValuesFromEvent,
  shiftStart,
  validateEventForm,
} from './eventForm.js';

const base = {
  ...defaultFormValues(Date.parse('2026-11-16T12:00:00Z')),
  title: '週末北宜',
  meetingPoint: '新店捷運站 2 號出口',
};

describe('event form', () => {
  it('defaults to 07:00–12:00 Taipei time tomorrow, region TW, 8 photos per rider, and 300 m privacy endpoint', () => {
    expect(base.startsAt).toBe('2026-11-17T07:00');
    expect(base.endsAt).toBe('2026-11-17T12:00');
    expect(base.region).toBe('TW');
    expect(base.maxRiders).toBe(String(DEFAULT_MAX_RIDERS));
    expect(base.recapPhotosPerRider).toBe(String(RECAP_PHOTOS_PER_RIDER_MAX));
    expect(base.privacyEndpointM).toBe(String(PRIVACY_ENDPOINT_DEFAULT_M));
  });

  it('keeps the duration when the start moves', () => {
    expect(shiftStart(base, '2026-11-21T06:30')).toMatchObject({ startsAt: '2026-11-21T06:30', endsAt: '2026-11-21T11:30' });
  });

  it('builds a request with epoch ms and trimmed, non-empty rules', () => {
    const r = validateEventForm({
      ...base,
      title: ' 北宜 ',
      meetingPoint: ' 新店捷運站 2 號出口 ',
      rules: [' 戴安全帽 ', '', '  '],
      routeId: 'r1',
    });
    expect(r).toEqual({
      ok: true,
      request: {
        title: '北宜',
        description: '',
        meetingPoint: '新店捷運站 2 號出口',
        startsAt: Date.parse('2026-11-16T23:00:00Z'),
        endsAt: Date.parse('2026-11-17T04:00:00Z'),
        rules: ['戴安全帽'],
        routeId: 'r1',
        region: 'TW',
        maxRiders: DEFAULT_MAX_RIDERS,
        recapPhotosPerRider: RECAP_PHOTOS_PER_RIDER_MAX,
        privacyEndpointM: PRIVACY_ENDPOINT_DEFAULT_M,
        leaderRiderId: null,
        leaderTrackingRadiusKm: null,
      },
    });
  });

  it('defaults to full tracking (leaderTrackingRadiusKm null) and validates custom radius 1..200 km', () => {
    expect(base.leaderTrackingMode).toBe('all');
    const custom = validateEventForm({
      ...base,
      leaderRiderId: 'r-lead',
      leaderTrackingMode: 'radius',
      leaderTrackingRadiusKm: '3.5',
    });
    expect(custom.ok && custom.request.leaderRiderId).toBe('r-lead');
    expect(custom.ok && custom.request.leaderTrackingRadiusKm).toBe(3.5);

    for (const bad of ['', '0', '0.5', '201', 'abc']) {
      const res = validateEventForm({ ...base, leaderTrackingMode: 'radius', leaderTrackingRadiusKm: bad });
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.errors.leaderTrackingRadiusKm).toBeTruthy();
    }
  });

  it('submits selected region (e.g. JP) in request', () => {
    const r = validateEventForm({ ...base, title: '沖繩環島', region: 'JP' });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.request.region).toBe('JP');
  });

  it('preserves region and recapPhotosPerRider when loading form values from an existing event', () => {
    const ev: RideEvent = {
      id: 'ev1',
      title: '富士山約騎',
      description: '五合目',
      meetingPoint: '河口湖',
      startsAt: Date.parse('2026-11-16T23:00:00Z'),
      endsAt: Date.parse('2026-11-17T04:00:00Z'),
      rules: ['注意安全'],
      routeId: 'r-fuji',
      region: 'JP',
      maxRiders: 200,
      status: 'scheduled',
      createdAt: Date.parse('2026-11-16T00:00:00Z'),
    };
    expect(formValuesFromEvent(ev).region).toBe('JP');
    expect(formValuesFromEvent(ev).recapPhotosPerRider).toBe(String(RECAP_PHOTOS_PER_RIDER_MAX));
    expect(formValuesFromEvent({ ...ev, region: 'KR', recapPhotosPerRider: 0 })).toMatchObject({
      region: 'KR',
      recapPhotosPerRider: '0',
    });
    expect(formValuesFromEvent({ ...ev, recapPhotosPerRider: 20 }).recapPhotosPerRider).toBe('20');
    expect(formValuesFromEvent({ ...ev, maxRiders: 45 }).maxRiders).toBe('45');
  });

  it('validates maxRiders range (1..1000 integer)', () => {
    const min = validateEventForm({ ...base, maxRiders: '1' });
    expect(min.ok && min.request.maxRiders).toBe(1);
    const max = validateEventForm({ ...base, maxRiders: String(MAX_RIDERS_LIMIT) });
    expect(max.ok && max.request.maxRiders).toBe(MAX_RIDERS_LIMIT);

    for (const bad of ['', ' ', '0', '-1', String(MAX_RIDERS_LIMIT + 1), '10.5', 'abc']) {
      const res = validateEventForm({ ...base, maxRiders: bad });
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.errors.maxRiders).toBeTruthy();
    }
  });

  it('validates recapPhotosPerRider range (0..30 integer)', () => {
    const zero = validateEventForm({ ...base, recapPhotosPerRider: '0' });
    expect(zero.ok && zero.request.recapPhotosPerRider).toBe(0);
    const max = validateEventForm({ ...base, recapPhotosPerRider: String(RECAP_PHOTOS_PER_RIDER_LIMIT) });
    expect(max.ok && max.request.recapPhotosPerRider).toBe(RECAP_PHOTOS_PER_RIDER_LIMIT);

    for (const bad of ['', ' ', '-1', String(RECAP_PHOTOS_PER_RIDER_LIMIT + 1), '3.5', 'abc']) {
      const res = validateEventForm({ ...base, recapPhotosPerRider: bad });
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.errors.recapPhotosPerRider).toBeTruthy();
    }
  });

  it('validates privacyEndpointM range (0..2000 integer) and loads from event', () => {
    const zero = validateEventForm({ ...base, privacyEndpointM: '0' });
    expect(zero.ok && zero.request.privacyEndpointM).toBe(0);
    const max = validateEventForm({ ...base, privacyEndpointM: String(PRIVACY_ENDPOINT_MAX_M) });
    expect(max.ok && max.request.privacyEndpointM).toBe(PRIVACY_ENDPOINT_MAX_M);

    for (const bad of ['', ' ', '-10', String(PRIVACY_ENDPOINT_MAX_M + 1), '300.5', 'abc']) {
      const res = validateEventForm({ ...base, privacyEndpointM: bad });
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.errors.privacyEndpointM).toBeTruthy();
    }

    const ev: RideEvent = {
      id: 'ev2',
      title: '隱私距離',
      description: '',
      meetingPoint: '',
      startsAt: Date.parse('2026-11-16T23:00:00Z'),
      endsAt: Date.parse('2026-11-17T04:00:00Z'),
      rules: [],
      routeId: null,
      region: 'TW',
      maxRiders: 200,
      status: 'scheduled',
      createdAt: Date.parse('2026-11-16T00:00:00Z'),
    };
    expect(formValuesFromEvent(ev).privacyEndpointM).toBe(String(PRIVACY_ENDPOINT_DEFAULT_M));
    expect(formValuesFromEvent({ ...ev, privacyEndpointM: 0 }).privacyEndpointM).toBe('0');
    expect(formValuesFromEvent({ ...ev, privacyEndpointM: 500 }).privacyEndpointM).toBe('500');
  });

  it('requires a title and an end after the start', () => {
    const r = validateEventForm({ ...base, title: ' ', endsAt: base.startsAt });
    expect(r).toEqual({ ok: false, errors: { title: '請輸入標題', endsAt: '結束時間必須晚於開始時間' } });
    expect(validateEventForm({ ...base, startsAt: '' })).toMatchObject({ ok: false, errors: { startsAt: '請選擇開始時間' } });
  });

  it('requires a non-empty meetingPoint (1..120 chars after trim) and loads legacy empty meetingPoint safely', () => {
    const expectedMsg = '請填集合點，例如捷運站出口或口頭約定的地點';
    expect(validateEventForm({ ...base, meetingPoint: '' })).toEqual({
      ok: false,
      errors: { meetingPoint: expectedMsg },
    });
    expect(validateEventForm({ ...base, meetingPoint: '   \t\n  ' })).toEqual({
      ok: false,
      errors: { meetingPoint: expectedMsg },
    });
    expect(validateEventForm({ ...base, meetingPoint: '站'.repeat(121) })).toEqual({
      ok: false,
      errors: { meetingPoint: '集合點最多 120 字' },
    });

    const maxValid = validateEventForm({ ...base, meetingPoint: `  ${'站'.repeat(120)}  ` });
    expect(maxValid.ok).toBe(true);
    if (maxValid.ok) expect(maxValid.request.meetingPoint).toBe('站'.repeat(120));

    const legacyEv: RideEvent = {
      id: 'ev-legacy',
      title: '舊活動',
      description: '',
      meetingPoint: '',
      startsAt: Date.parse('2026-11-16T23:00:00Z'),
      endsAt: Date.parse('2026-11-17T04:00:00Z'),
      rules: [],
      routeId: null,
      region: 'TW',
      maxRiders: 200,
      status: 'scheduled',
      createdAt: Date.parse('2026-11-16T00:00:00Z'),
    };
    expect(formValuesFromEvent(legacyEv).meetingPoint).toBe('');
  });
});
