/** 測試用的快照工廠（只給 *.test.ts 用） */
import type { Rider, RiderGroup, RiderState, RoomSnapshot } from '@cgel/shared';

export function rider(id: string, over: Partial<Rider> = {}): Rider {
  const shareHeartRate = over.shareHeartRate ?? over.shareMetrics ?? true;
  const sharePower = over.sharePower ?? over.shareMetrics ?? true;
  return {
    id,
    eventId: 'e1',
    name: id.toUpperCase(),
    avatarId: 'letter',
    color: '#38bdf8',
    heightCm: null,
    weightKg: 68,
    ftpW: 250,
    shareHeartRate,
    sharePower,
    shareMetrics: shareHeartRate && sharePower,
    joinedAt: 0,
    ...over,
  };
}

export function state(riderId: string, over: Partial<RiderState> = {}): RiderState {
  return {
    riderId,
    lat: 24,
    lng: 121,
    eleM: null,
    headingDeg: null,
    speedKph: null,
    routeDistM: null,
    riddenM: null,
    hrBpm: null,
    powerW: null,
    powerEstimated: false,
    wPerKg: null,
    rank: null,
    gapToLeaderM: null,
    gapToLeaderS: null,
    groupId: null,
    source: 'simulator',
    lastSeenAt: 0,
    online: true,
    ...over,
  };
}

export function group(id: string, riderIds: string[], over: Partial<RiderGroup> = {}): RiderGroup {
  return { id, label: id, riderIds, leadRouteDistM: 0, gapToAheadM: 0, ...over };
}

export function snapshot(over: Partial<RoomSnapshot> = {}): RoomSnapshot {
  return { eventId: 'e1', status: 'live', serverTime: 0, endsAt: 1e12, riders: [], states: [], groups: [], rankingMode: 'route', ...over };
}
