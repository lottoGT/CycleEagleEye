/**
 * 已知台灣地標與 apps/video 素材庫（T-30-01 BUILDING_ASSETS）的 assetId 對應表。
 *
 * - 若路線經過地標 250 m（RECAP_FEATURE_MAX_FROM_ROUTE_M）內：
 *   1. 已由 Overpass 查到的同位置物件會掛上對應 assetId；
 *   2. 若 Overpass 沒查到該地標（例如武嶺是 natural=saddle、地理中心碑是 historic=memorial），
 *      會由這張表直接補進 features，確保專屬 3D 素材不會缺席。
 * - 不放品牌商標或字樣（最高小七僅用「最高小七」地名，素材 id 為 highest-convenience-store）。
 */
import {
  RECAP_FEATURE_MAX_FROM_ROUTE_M,
  RECAP_SALT_PILE_MAX_FROM_ROUTE_M,
  haversineM,
  type FeatureCandidate,
  type RecapFeatureKind,
  type RouteSideIndex,
} from '@cgel/shared';

export interface LandmarkAssetDef {
  assetId: string;
  name: string;
  kind: RecapFeatureKind;
  lat: number;
  lng: number;
  eleM: number | null;
  heightM: number | null;
  /** 與 Overpass 物件配對成同一個地標的最大距離（公尺） */
  matchRadiusM: number;
  /** 可配對的 Overpass 物件種類 */
  matchKinds: readonly RecapFeatureKind[];
  /** 距離路線多遠內自動補上（預設 RECAP_FEATURE_MAX_FROM_ROUTE_M） */
  maxFromRouteM?: number;
  source: string;
}

export const LANDMARK_ASSETS: readonly LandmarkAssetDef[] = [
  {
    assetId: 'highest-convenience-store',
    name: '最高小七',
    kind: 'convenience_store',
    lat: 24.06672,
    lng: 121.16784,
    eleM: 2050,
    heightM: 7.5,
    matchRadiusM: 120,
    matchKinds: ['convenience_store', 'house', 'apartment', 'landmark'],
    source: 'OSM w372425171 / n12558834354（清境最高便利商店，ele 2050–2052 m）',
  },
  {
    assetId: 'wuling-monument',
    name: '武嶺',
    kind: 'landmark',
    lat: 24.13711,
    lng: 121.27614,
    eleM: 3275,
    heightM: 4,
    matchRadiusM: 150,
    matchKinds: ['landmark', 'viewpoint'],
    source: 'OSM n4178258752 natural=saddle ele=3275',
  },
  {
    assetId: 'geographic-center-monument',
    name: '地理中心碑',
    kind: 'landmark',
    lat: 23.9741,
    lng: 120.97991,
    eleM: 455,
    heightM: 8,
    matchRadiusM: 150,
    matchKinds: ['landmark', 'viewpoint', 'tower'],
    source: 'OSM n769654072 historic=memorial（台灣地理中心碑）',
  },
  {
    assetId: 'tropic-of-cancer-marker',
    name: '北回歸線標誌',
    kind: 'landmark',
    lat: 23.45369,
    lng: 120.41662,
    eleM: 28,
    heightM: 23.5,
    matchRadiusM: 200,
    matchKinds: ['landmark', 'tower', 'viewpoint'],
    source: '嘉義水上北回歸線標誌（23.453688, 120.416622）',
  },
  {
    assetId: 'qigu-salt-mountain',
    name: '七股鹽山',
    kind: 'salt_pile',
    lat: 23.15413,
    lng: 120.09999,
    eleM: 2,
    heightM: 20,
    matchRadiusM: 300,
    matchKinds: ['salt_pile', 'landmark', 'viewpoint'],
    maxFromRouteM: RECAP_SALT_PILE_MAX_FROM_ROUTE_M,
    source: '臺南七股鹽山（七股區鹽埕里66號，23.154125, 120.099990，高約 20 m）',
  },
];

/**
 * 將既有候選物件掛上專屬 assetId，並補齊路線經過但 Overpass 沒查到的專屬地標。
 * 同一 assetId 只會出現一次。
 */
export function applyLandmarkAssets(
  candidates: readonly FeatureCandidate[],
  sideIndex: RouteSideIndex,
  defs: readonly LandmarkAssetDef[] = LANDMARK_ASSETS,
): FeatureCandidate[] {
  const out = candidates.map((c) => ({ ...c }));
  const matched = new Set<string>();

  for (const def of defs) {
    // 找距離最近且種類相容的既有物件
    let bestIdx = -1;
    let bestDist = Infinity;
    for (let i = 0; i < out.length; i++) {
      const c = out[i]!;
      if (c.assetId) continue;
      if (!def.matchKinds.includes(c.kind)) continue;
      const d = haversineM(def, c);
      if (d <= def.matchRadiusM && d < bestDist) {
        bestDist = d;
        bestIdx = i;
      }
    }
    if (bestIdx >= 0) {
      const target = out[bestIdx]!;
      target.assetId = def.assetId;
      target.kind = def.kind;
      target.name = def.name;
      if (target.eleM === null && def.eleM !== null) target.eleM = def.eleM;
      if (target.heightM === null && def.heightM !== null) target.heightM = def.heightM;
      matched.add(def.assetId);
      continue;
    }

    // Overpass 沒查到時，只要路線經過允許距離內就直接補上
    const hit = sideIndex.locate(def, def.maxFromRouteM ?? RECAP_FEATURE_MAX_FROM_ROUTE_M);
    if (!hit) continue;
    matched.add(def.assetId);
    out.push({
      kind: def.kind,
      lat: def.lat,
      lng: def.lng,
      distM: Math.round(hit.distM),
      sideM: Math.round(hit.sideM * 10) / 10,
      name: def.name,
      heightM: def.heightM,
      eleM: def.eleM,
      assetId: def.assetId,
    });
  }
  return out;
}
