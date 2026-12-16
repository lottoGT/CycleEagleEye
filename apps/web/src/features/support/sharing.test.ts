import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { POSITION_MAX_AGE_MS } from '../../../../../packages/shared/src/liveSnapshot.js';
import { rider, snapshot, state } from '../spectator/fixtures.js';
import { nearbyRiders } from './riders.js';
import { sharingView } from './sharing.js';

it('補給車頁與分享流程不再使用瀏覽器定位、螢幕常亮或網頁位置上傳', () => {
  for (const file of ['SupportPage.tsx', 'sharing.ts', 'SupportMap.tsx']) {
    const source = readFileSync(new URL(file, import.meta.url), 'utf8');
    expect(source).not.toMatch(/geolocation|wakeLock|API[.]supportPosition|螢幕常亮/i);
  }
});

it('下線不取位置，分享時只用自己的快照位置，逾時即使斷線也移除', () => {
  const position = { ts: 1000, lat: 1, lng: 2 };
  const car = { ...position, id: 'car', name: 'A', sharing: true, color: '#fff', speedMps: null, headingDeg: null };
  const snap = snapshot({ supportVehicles: [{ ...car, id: 'other', lat: 3 }, car] });
  expect(sharingView(snap, 'car', null, 0, 1000)).toEqual({ phase: 'offline' });
  expect(sharingView(snap, 'car', 0, 1000, 2000)).toEqual({ phase: 'sharing', position, seconds: 1 });
  expect(sharingView(snap, 'car', 0, 46000, 47000)).toEqual({ phase: 'stale' });
  expect(sharingView(snap, 'missing', 0, POSITION_MAX_AGE_MS, 0)).toEqual({ phase: 'waiting' });
  expect(sharingView(null, 'car', 0, POSITION_MAX_AGE_MS + 1, 0)).toEqual({ phase: 'stale' });
});

it('依直線距離排序，僅雙方有路線里程時標前後，缺少位置時不推測', () => {
  const snap = snapshot({
    riders: ['a', 'b', 'c', 'd'].map(id => rider(id)),
    states: [
      state('a', { lat: 0, lng: 0.002, routeDistM: 200 }),
      state('b', { lat: 0, lng: 0.006, routeDistM: 600 }),
      state('c', { lat: 0, lng: 0.007 }),
    ],
  });
  const points = [0, 1000].map(distM => ({ distM, lat: 0, lng: distM / 100000, eleM: null, gradePct: 0 }));
  const pos = { ts: 1, lat: 0, lng: 0.005 };
  const rows = nearbyRiders(snap, points, pos);
  expect(rows.map(r => [r.rider.id, r.direction])).toEqual([['b', '前方'], ['c', ''], ['a', '後方'], ['d', '']]);
  expect(rows[0]!.distance).toBeCloseTo(111, 0);
  expect(rows[3]!.distance).toBeNull();
  expect(nearbyRiders(snap, points).every(r => r.distance === null)).toBe(true);
  expect(nearbyRiders(snap, [], pos).every(r => !r.direction)).toBe(true);
});
