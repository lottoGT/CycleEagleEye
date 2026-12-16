import { describe, expect, it } from 'vitest';
import type { Rider, RiderState, TelemetryReport } from '@cgel/shared';
import type { MapConfig } from '../god-eye/mapConfig.js';
import { SPECTATOR_MAP_LAYER_KEY, loadMapLayer, saveMapLayer } from '../god-eye/mapLayer.js';
import {
  RIDER_DEFAULT_MAP_LAYER,
  RIDER_INITIAL_SELF_ZOOM,
  RIDER_MAP_LAYER_KEY,
  loadRiderMapLayer,
  markerRows,
  peerTrailSnapshot,
  resolveRider3DFollow,
  resolveRiderMapLayer,
  riderMapLayerOptions,
  saveRiderMapLayer,
  toRiderViewerRiders,
} from './riderMapLayer.js';
import type { RiderRow } from './view.js';

const cfg = (google: boolean, ion: boolean): MapConfig => ({
  googleMapsApiKey: google ? 'g-key' : '',
  cesiumIonToken: ion ? 'ion-token' : '',
});

function memStorage() {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
  };
}

function makeRider(id: string, name: string, color: string): Rider {
  return {
    id,
    eventId: 'ev-1',
    name,
    avatarId: 'letter',
    color,
    heightCm: 172,
    weightKg: 65,
    ftpW: 220,
    shareHeartRate: true,
    sharePower: true,
    shareMetrics: true,
    joinedAt: 1000,
  };
}

function makeState(riderId: string, lat: number, lng: number, overrides: Partial<RiderState> = {}): RiderState {
  return {
    riderId,
    lat,
    lng,
    eleM: 50,
    headingDeg: 90,
    speedKph: 28,
    routeDistM: null,
    riddenM: 1200,
    hrBpm: null,
    powerW: null,
    powerEstimated: false,
    wPerKg: null,
    rank: 1,
    gapToLeaderM: 0,
    gapToLeaderS: 0,
    groupId: null,
    source: 'phone',
    lastSeenAt: 2000,
    online: true,
    ...overrides,
  };
}

describe('riderMapLayerOptions & resolveRiderMapLayer', () => {
  it('預設縮放層級為 14，預設圖層為 2D CyclOSM', () => {
    expect(RIDER_INITIAL_SELF_ZOOM).toBe(14);
    expect(RIDER_DEFAULT_MAP_LAYER).toEqual({ kind: '2d', basemap: 'cyclosm' });
  });

  it('車手頁選單將三種 2D 底圖排在前面，後面依金鑰列出可用 3D 模式', () => {
    expect(riderMapLayerOptions(cfg(false, false)).map((o) => o.id)).toEqual([
      '2d:cyclosm',
      '2d:osm',
      '2d:topo',
      '3d:flat',
    ]);
    expect(riderMapLayerOptions(cfg(true, true)).map((o) => o.id)).toEqual([
      '2d:cyclosm',
      '2d:osm',
      '2d:topo',
      '3d:google',
      '3d:ion',
    ]);
  });

  it('未存過或存的 3D 金鑰已移除時退回 2D CyclOSM，合法選項則保留', () => {
    expect(resolveRiderMapLayer(null, cfg(true, true))).toEqual({ kind: '2d', basemap: 'cyclosm' });
    expect(resolveRiderMapLayer({ kind: '2d', basemap: 'osm' }, cfg(false, false))).toEqual({
      kind: '2d',
      basemap: 'osm',
    });
    expect(resolveRiderMapLayer({ kind: '3d', mode: 'flat' }, cfg(false, false))).toEqual({
      kind: '3d',
      mode: 'flat',
    });
    expect(resolveRiderMapLayer({ kind: '3d', mode: 'google' }, cfg(true, false))).toEqual({
      kind: '3d',
      mode: 'google',
    });
    expect(resolveRiderMapLayer({ kind: '3d', mode: 'google' }, cfg(false, false))).toEqual({
      kind: '2d',
      basemap: 'cyclosm',
    });
  });

  it('與觀戰室使用不同的 localStorage 鍵互不干擾', () => {
    expect(RIDER_MAP_LAYER_KEY).not.toBe(SPECTATOR_MAP_LAYER_KEY);
    const store = memStorage();
    saveMapLayer({ kind: '3d', mode: 'flat' }, SPECTATOR_MAP_LAYER_KEY, store);
    expect(loadRiderMapLayer(store)).toBeNull();

    saveRiderMapLayer({ kind: '2d', basemap: 'osm' }, store);
    expect(loadRiderMapLayer(store)).toEqual({ kind: '2d', basemap: 'osm' });
    expect(loadMapLayer(SPECTATOR_MAP_LAYER_KEY, store)).toEqual({ kind: '3d', mode: 'flat' });
  });
});

describe('toRiderViewerRiders & resolveRider3DFollow', () => {
  const me = makeRider('r-me', '阿哲', '#38bdf8');
  const friend = makeRider('r-friend', '小美', '#f97316');

  it('手機定位存在時「我」優先用最新 selfFix 座標；無 selfFix（Karoo／Traccar）時退回快照座標', () => {
    const rows: RiderRow[] = [
      { rider: me, state: makeState('r-me', 25.01, 121.51), groupLabel: null, isSelf: true },
      { rider: friend, state: makeState('r-friend', 25.02, 121.52, { online: false }), groupLabel: null, isSelf: false },
    ];
    const fix: TelemetryReport = { ts: 3000, lat: 25.015, lng: 121.515, source: 'phone' };

    const withFix = toRiderViewerRiders(rows, fix, { id: me.id, color: me.color }, null);
    expect(withFix).toHaveLength(2);
    expect(withFix[0]).toMatchObject({ id: 'r-me', lat: 25.015, lng: 121.515, label: '我', online: true });
    expect(withFix[1]).toMatchObject({ id: 'r-friend', lat: 25.02, lng: 121.52, label: '', online: false });

    const followingFriend = toRiderViewerRiders(rows, fix, { id: me.id, color: me.color }, null, 'r-friend');
    expect(followingFriend[1]).toMatchObject({ id: 'r-friend', label: '小美' });

    const karooOnly = toRiderViewerRiders(rows, null, { id: me.id, color: me.color }, null);
    expect(karooOnly[0]).toMatchObject({ id: 'r-me', lat: 25.01, lng: 121.51, label: '我' });
  });

  it('3D 跟隨規則：預設跟隨自己時不顯示「回到我」；改跟車友、看全部或拖動成自由視角時顯示「回到我」', () => {
    const rows: RiderRow[] = [
      { rider: me, state: makeState('r-me', 25.01, 121.51), groupLabel: null, isSelf: true },
      { rider: friend, state: makeState('r-friend', 25.02, 121.52), groupLabel: null, isSelf: false },
    ];
    const riders = toRiderViewerRiders(rows, null, { id: me.id, color: me.color }, null);

    expect(resolveRider3DFollow({ kind: 'self' }, riders, rows, 'r-me')).toEqual({
      followIds: ['r-me'],
      tracking: true,
      followingSelf: true,
      showReturnToSelf: false,
      followingCaption: null,
    });

    expect(resolveRider3DFollow({ kind: 'rider', riderId: 'r-friend' }, riders, rows, 'r-me')).toEqual({
      followIds: ['r-friend'],
      tracking: true,
      followingSelf: false,
      showReturnToSelf: true,
      followingCaption: '跟隨・小美',
    });

    expect(resolveRider3DFollow({ kind: 'free' }, riders, rows, 'r-me')).toEqual({
      followIds: [],
      tracking: false,
      followingSelf: false,
      showReturnToSelf: true,
      followingCaption: null,
    });

    expect(resolveRider3DFollow({ kind: 'all' }, riders, rows, 'r-me')).toEqual({
      followIds: ['r-friend', 'r-me'],
      tracking: true,
      followingSelf: false,
      showReturnToSelf: true,
      followingCaption: null,
    });
  });
});

describe('peerTrailSnapshot', () => {
  it('排除本人未遮罩的位置與歷史名單，保留車友的公開快照，原始光點資料不變', () => {
    const self = makeRider('me', '我', '#fff');
    const friend = makeRider('peer', '車友', '#123');
    const snapshot = {
      eventId: 'ev-1', status: 'live' as const, serverTime: 2000, endsAt: 9000, groups: [],
      rankingMode: 'route' as const, riders: [self, friend],
      states: [makeState('me', 25, 121), makeState('peer', 25.01, 121, { trackingPaused: true })],
    };
    const peers = peerTrailSnapshot(snapshot, self.id)!;
    expect(peers.riders).toEqual([friend]);
    expect(peers.states).toEqual([snapshot.states[1]]);
    expect(peers.rankingMode).toBe('route');
    expect(snapshot.states).toHaveLength(2);
    expect(peerTrailSnapshot(null, self.id)).toBeNull();
  });
});

it('車友地圖和觀戰室使用相同的公開顯示座標，原始定位、訊號中斷與結束時不外推', () => {
  const rider = makeRider('peer', '測試', '#38bdf8');
  const state = { ...makeState(rider.id, 25, 121, { speedKph: 36 }),
    displayPosition: { lat: 25, lng: 121.001, routeDistM: null } };
  const rows = [{ rider, state, groupLabel: null, isSelf: false }];
  expect(markerRows(rows, false)[0]?.state?.lng).toBe(121.001);
  expect(rows[0]?.state.lng).toBe(121);
  expect(markerRows(rows, true)[0]?.state?.lng).toBe(121);
  expect(markerRows([{ ...rows[0]!, state: { ...state, speedKph: null } }], false)[0]?.state?.lng).toBe(121);
});
