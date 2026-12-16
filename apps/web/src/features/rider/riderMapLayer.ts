/**
 * 車手騎乘頁的地圖圖層選項、獨立 localStorage 儲存、3D 光點／跟隨狀態純函式。
 * 圖層清單與序列化重用 god-eye/mapLayer.ts，不重複維護金鑰判斷邏輯。
 */
import { smoothedHeadingAt, type RoomSnapshot, type RoutePoint, type TelemetryReport } from '@cgel/shared';
import { liveMarkerState } from '../../../../../packages/shared/src/liveSnapshot.js';
import type { MapConfig } from '../god-eye/mapConfig.js';
import {
  availableMapLayers,
  loadMapLayer,
  resolveMapLayer,
  saveMapLayer,
  type MapLayerChoice,
  type MapLayerOption,
} from '../god-eye/mapLayer.js';
import type { ViewerRider } from '../god-eye/riderMotion.js';
import type { RiderRow } from './view.js';

/** 與觀戰室（SPECTATOR_MAP_LAYER_KEY）分開儲存 */
export const RIDER_MAP_LAYER_KEY = 'cgel.rider.mapLayer';

export const RIDER_DEFAULT_MAP_LAYER: MapLayerChoice = { kind: '2d', basemap: 'cyclosm' };
export const EMPTY_MAP_CONFIG: MapConfig = { googleMapsApiKey: '', cesiumIonToken: '' };

/** 車手頁第一次定位到自己時的預設縮放層級（較原本 15 拉遠一格，看得到更大範圍） */
export const RIDER_INITIAL_SELF_ZOOM = 14;

/** 車手頁圖層清單：2D（CyclOSM、OSM 標準、地形）在前，3D 依伺服器金鑰列在後 */
export function riderMapLayerOptions(config: MapConfig): MapLayerOption[] {
  const all = availableMapLayers(config);
  return [...all.filter((o) => o.group === '2d'), ...all.filter((o) => o.group === '3d')];
}

/** 車手頁實際使用的圖層：沒存過或存的 3D 模式缺少對應金鑰時，退回預設 2D CyclOSM */
export function resolveRiderMapLayer(stored: MapLayerChoice | null, config: MapConfig): MapLayerChoice {
  return resolveMapLayer(stored, config, RIDER_DEFAULT_MAP_LAYER);
}

export function loadRiderMapLayer(storage?: Pick<Storage, 'getItem'> | null): MapLayerChoice | null {
  return storage === undefined ? loadMapLayer(RIDER_MAP_LAYER_KEY) : loadMapLayer(RIDER_MAP_LAYER_KEY, storage);
}

export function saveRiderMapLayer(choice: MapLayerChoice, storage?: Pick<Storage, 'setItem'> | null): void {
  if (storage === undefined) saveMapLayer(choice, RIDER_MAP_LAYER_KEY);
  else saveMapLayer(choice, RIDER_MAP_LAYER_KEY, storage);
}


export type RiderFollowTarget =
  | { kind: 'self' }
  | { kind: 'rider'; riderId: string }
  | { kind: 'all' }
  | { kind: 'free' };

/** 車手快照對本人回傳未遮罩的位置。車友軌跡只採用其他人的公開快照與名單。 */
export function peerTrailSnapshot(snapshot: RoomSnapshot | null, selfId: string): RoomSnapshot | null {
  if (!snapshot) return null;
  return {
    ...snapshot,
    riders: snapshot.riders.filter((r) => r.id !== selfId),
    states: snapshot.states.filter((s) => s.riderId !== selfId),
  };
}

/** 2D 與 3D 地圖共用，車友軌跡仍從 peerTrailSnapshot 取得原始定位。 */
export function markerRows(rows: RiderRow[], ended: boolean): RiderRow[] {
  return rows.map(row => {
    if (!row.state || row.rider.finishedAt != null) return row;
    const state = liveMarkerState(row.state, ended);
    return state === row.state ? row : { ...row, state };
  });
}

export interface SelfMeta {
  id: string;
  color: string;
}

/**
 * 將騎乘頁的車友列表與本機即時定位轉成 GodEyeViewer 光點。
 * - 自己優先使用手機最新定位（selfFix），Karoo／Traccar 或尚未取得本機定位時退回快照位置（row.state）。
 * - 即使快照尚未送達，只要 selfFix 已有座標就會畫出「我」。
 * - 3D 標籤只標「我」與目前跟隨的車友，避免集團內多位車友名字疊成一團。
 * - 有路線里程時優先採用路線平滑方位，避免手機 GPS 方向抖動導致 3D 鏡頭亂轉。
 */
export function toRiderViewerRiders(
  rows: readonly RiderRow[],
  selfFix: TelemetryReport | null,
  selfMeta: SelfMeta,
  routePoints: readonly RoutePoint[] | null,
  followedRiderId: string | null = null,
): ViewerRider[] {
  const out: ViewerRider[] = [];
  let addedSelf = false;
  const routeOk = Boolean(routePoints && routePoints.length >= 2);

  for (const row of rows) {
    const routeHeading =
      routeOk && row.state?.routeDistM != null ? smoothedHeadingAt(routePoints!, row.state.routeDistM) : null;
    if (row.isSelf) {
      if (selfFix) {
        out.push({
          id: row.rider.id,
          color: row.rider.color,
          lat: selfFix.lat,
          lng: selfFix.lng,
          eleM: selfFix.eleM ?? row.state?.eleM ?? null,
          headingDeg: routeHeading ?? selfFix.headingDeg ?? row.state?.headingDeg ?? null,
          label: row.signal ? `我 · ${row.signal}` : '我',
          online: true,
        });
        addedSelf = true;
      } else if (row.state) {
        out.push({
          id: row.rider.id,
          color: row.rider.color,
          lat: row.state.lat,
          lng: row.state.lng,
          eleM: row.state.eleM,
          headingDeg: routeHeading ?? row.state.headingDeg,
          label: row.signal ? `我 · ${row.signal}` : '我',
          online: row.state.online,
        });
        addedSelf = true;
      }
      continue;
    }
    if (!row.state) continue;
    out.push({
      id: row.rider.id,
      color: row.rider.color,
      lat: row.state.lat,
      lng: row.state.lng,
      eleM: row.state.eleM,
      headingDeg: routeHeading ?? row.state.headingDeg,
      label: row.signal ? `${row.rider.name} · ${row.signal}` : followedRiderId === row.rider.id ? row.rider.name : '',
      online: row.state.online,
    });
  }

  if (!addedSelf && selfFix) {
    out.push({
      id: selfMeta.id,
      color: selfMeta.color,
      lat: selfFix.lat,
      lng: selfFix.lng,
      eleM: selfFix.eleM ?? null,
      headingDeg: selfFix.headingDeg ?? null,
      label: '我',
      online: true,
    });
  }

  return out;
}

export interface Rider3DFollowPlan {
  followIds: string[];
  tracking: boolean;
  followingSelf: boolean;
  /** 3D 模式下是否顯示「回到我」（拖動解除跟隨、看全部或改跟車友時才顯示） */
  showReturnToSelf: boolean;
  /** 跟隨其他車友時的畫面提示文字 */
  followingCaption: string | null;
}

export function resolveRider3DFollow(
  target: RiderFollowTarget,
  riders: readonly ViewerRider[],
  rows: readonly RiderRow[],
  selfId: string,
): Rider3DFollowPlan {
  const positioned = new Set(riders.map((r) => r.id));
  const hasSelf = positioned.has(selfId);

  if (target.kind === 'self' || (target.kind === 'rider' && target.riderId === selfId)) {
    return {
      followIds: hasSelf ? [selfId] : [],
      tracking: true,
      followingSelf: hasSelf,
      showReturnToSelf: false,
      followingCaption: null,
    };
  }

  if (target.kind === 'rider') {
    const exists = positioned.has(target.riderId);
    const name = rows.find((r) => r.rider.id === target.riderId)?.rider.name ?? '車友';
    return {
      followIds: exists ? [target.riderId] : [],
      tracking: exists,
      followingSelf: false,
      showReturnToSelf: hasSelf,
      followingCaption: exists ? `跟隨・${name}` : null,
    };
  }

  if (target.kind === 'all') {
    const allIds = riders.map((r) => r.id).sort();
    return {
      followIds: allIds,
      tracking: allIds.length > 0,
      followingSelf: false,
      showReturnToSelf: hasSelf,
      followingCaption: null,
    };
  }

  return {
    followIds: [],
    tracking: false,
    followingSelf: false,
    showReturnToSelf: hasSelf,
    followingCaption: null,
  };
}
