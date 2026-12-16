import { expect, it } from 'vitest';
import { ClientMessage, RoomSnapshot, SupportPosition, SupportVehicle, buildSnapshot } from './index.js';

const pos = { ts: 100, lat: 1, lng: 2, speedMps: 0, headingDeg: 90 };
const vehicle = { id: 'v', name: '補給車', color: '#abcdef', sharing: true, ...pos };

it('補給車 hello 和純定位回報，拒收生理數據與無效座標', () => {
  expect(ClientMessage.safeParse({ type: 'hello', role: 'support', eventId: 'e', token: 't' }).success).toBe(true);
  expect(SupportPosition.parse(pos)).toEqual(pos);
  for (const invalid of [{ lat: 91 }, { headingDeg: -1 }, { powerW: 150 }, { hrBpm: 90 }]) {
    expect(SupportPosition.safeParse({ ...pos, ...invalid }).success).toBe(false);
  }
});

it('下線時清空定位，快照只接受有位置且分享中的車', () => {
  const offline = { ...vehicle, sharing: false, lat: null, lng: null, ts: null, speedMps: null, headingDeg: null };
  expect(SupportVehicle.parse(offline)).toEqual(offline);
  expect(SupportVehicle.safeParse({ ...vehicle, sharing: false }).success).toBe(false);
  const snap = buildSnapshot({ eventId: 'e', startsAt: 0, endsAt: 200, riders: [], latest: [], now: 100 });
  expect(RoomSnapshot.parse({ ...snap, supportVehicles: undefined }).supportVehicles).toEqual([]);
  expect(RoomSnapshot.safeParse({ ...snap, supportVehicles: [offline] }).success).toBe(false);
  expect(RoomSnapshot.parse({ ...snap, supportVehicles: [vehicle] }).supportVehicles).toEqual([vehicle]);
});
