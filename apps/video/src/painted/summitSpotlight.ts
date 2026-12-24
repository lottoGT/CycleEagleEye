/**
 * 手繪影片「坡頂逐人特寫」純計算模組（無副作用、無 Math.random）：
 * 1. 坡頂選擇：直接使用 `@cgel/shared` 的 `detectClimbs`，再依具名門檻排除短小起伏，
 *    優先挑選附近有專屬地標的坡頂，再選爬升最多者，每支影片最多 2 個，終點 300 m 內合併不重複拍；
 * 2. 通過時刻：僅從車手真實軌跡（且未中斷、未跨隱私區缺口、未截斷）計算，絕不推測或補造；
 * 3. 逐人排程：依實際通過時間排序，每人約 2 秒；單坡上限 16 秒，人多時先縮短每人時間（最低 1.2 秒），
 *    仍超過上限再改為小組同框，1／3／8／20 人皆不漏人且不超時。
 */
import { haversineM, detectClimbs, type DetectedClimb, type RecapScene, type RecapSceneFeature, type RoutePoint } from '@cgel/shared';
import type { LocalRiderTrail } from '../map3d/cometTrails.js';
import { getAsset } from './assets/registry.js';
import { sampleRouteElevationAtDist, type AdaptedPaintedScene, type AdaptedRiderTrack } from './sceneAdapter.js';
import type {
  ScheduledSummitSpotlight,
  SummitRiderPassing,
  SummitSpotlightSlot,
} from './types.js';

// ───────────────────────── 坡頂篩選與排程常數（含理由說明） ─────────────────────────

/**
 * 最低單坡爬升門檻（120 m）：
 * `detectClimbs` 的 50 m 底線會抓到河濱高架引道、橋坡或短丘；120 m 以上對應真實單車爬坡
 * （如劍南路 ~135 m、陽明山 ~180 m、武嶺段 ~179 m、風櫃嘴 ~256 m），避免在緩起伏路段突兀插播。
 */
export const SUMMIT_MIN_GAIN_M = 120;

/** 最低單坡長度（1000 m）：排除極短陡坡或短橋引道，確保為值得特寫的爬坡段 */
export const SUMMIT_MIN_LENGTH_M = 1000;

/** 最低平均坡度（3.5%）：略高於 detectClimbs 的 3.0%，避免長距離緩升假坡被誤判為坡頂 */
export const SUMMIT_MIN_AVG_GRADE_PCT = 3.5;

/**
 * 連續長坡合併最大間距（1500 m）：
 * `detectClimbs` 遇到 >= 20 m 的下坑就會切段；同一座山中途經過台地、聚落鞍部或短下坡
 * 通常在數百公尺至 1.5 km 以內，超過 1.5 km（前段坡頂至後段起點）則視為跨越獨立谷地的另一座山。
 */
export const SUMMIT_MERGE_MAX_GAP_M = 1500;

/**
 * 連續長坡合併允許的最大中途下降量（55 m）：
 * 吸收山路常見 20–50 m 級短下坑（大於 detectClimbs 的 20 m 切段門檻），
 * 同時避免把落差 60 m 以上、真正分開的兩座山頭誤併為同一坡。
 */
export const SUMMIT_MERGE_MAX_DIP_M = 55;

/**
 * 連續長坡合併允許的最大下降比例（累積爬升的 25%）：
 * 即使下坑 <= 55 m，相對已累積的爬升量也必須很小（例如累積爬升 180 m 僅下切 25–35 m 屬同座山；
 * 兩座各 80 m 的小丘中間下切 40 m 達 50%，應保持分開）。
 */
export const SUMMIT_MERGE_MAX_DIP_RATIO = 0.25;

/** 合併後的整段最低平均坡度（3.0%，對齊 detectClimbs 底線），避免跨越長平路併出緩假坡 */
export const SUMMIT_MERGE_MIN_AVG_GRADE_PCT = 3.0;

/** 每支影片最多挑選的坡頂數 */
export const SUMMIT_MAX_COUNT = 2;

/**
 * 終點與坡頂合併半徑（300 m）：
 * 坡頂距路線終點 <= 300 m（或兩個候選坡頂相距 <= 300 m）時合併為一個段落，不重複拍攝。
 */
export const SUMMIT_FINISH_MERGE_RADIUS_M = 300;

/**
 * 坡頂配對專屬地標的最大里程差（350 m）：
 * 實測 SRTM DEM 最高點常略早於公路觀景台／牌樓（例如台14甲線武嶺 DEM 最高點在 1929 m、
 * 武嶺牌樓在 2149 m，相距 220 m），350 m 可穩定對齊真實地標而不誤抓遠處地標。
 */
export const SUMMIT_LANDMARK_MATCH_RADIUS_M = 350;

/** 尋找坡頂真實地名（scene.places）的里程搜尋半徑（800 m，涵蓋如風櫃嘴涼亭與坡頂路段） */
export const SUMMIT_PLACE_NAME_RADIUS_M = 800;

/** 尋找坡頂鄰近具名山峰／觀景點（scene.features）的備援搜尋半徑（400 m） */
export const SUMMIT_PEAK_NAME_RADIUS_M = 400;

/** 判定車手真實通過坡頂時，相鄰兩筆軌跡允許的最大時間間隔（30 秒；超過視為斷訊／暫停／隱私區，絕不跨缺口內插） */
export const SUMMIT_PASS_MAX_GAP_MS = 30_000;

/**
 * 判定車手真實通過坡頂時，相鄰兩筆軌跡允許的最大里程跨距（120 m）：
 * 隱私區最小半徑 100 m（直徑 >= 200 m），若坡頂被隱私區遮蔽會留下 >= 200 m 的空間缺口，
 * 設為 120 m 可確保被隱私區遮蔽的車手絕不會被跨區內插。
 */
export const SUMMIT_PASS_MAX_SPAN_M = 120;

/**
 * 坡頂即為終點時的微小 GPS 端點誤差容許（15 m）：
 * 僅供真實騎抵終點線的車手吸收數公尺 GPS 誤差；遠小於隱私端點遮罩（>= 100 m，預設 300 m），
 * 因此開啟終點隱私隱藏的車手絕不會被納入。
 */
export const SUMMIT_END_SNAP_TOL_M = 15;

/** 單一坡頂段落總長硬上限（秒） */
export const SUMMIT_MAX_DURATION_S = 16;

/** 單人特寫理想秒數 */
export const SUMMIT_IDEAL_SOLO_S = 2.0;

/** 單一鏡頭槽位最短秒數（確保車手完整入鏡、名牌可讀） */
export const SUMMIT_MIN_SLOT_S = 1.2;

/** 兩位車手真實通過時間差在此門檻內（3.5 秒，約 10–15 m），可視為同批抵達而自然同框不重播 */
export const SUMMIT_NATURAL_GROUP_GAP_MS = 3_500;

/** 人多合併小組同框時，每個小組槽位理想秒數（讓 2–3 人名牌都有餘裕辨識） */
export const SUMMIT_TARGET_SQUAD_SLOT_S = 1.6;

/** 主線特寫避開坡頂重複畫面的里程保護半徑（公尺） */
export const SUMMIT_MAIN_CLOSEUP_AVOID_DIST_M = 85;

// ───────────────────────── 1. 坡頂選擇 ─────────────────────────

export interface SelectedSummit {
  climb: DetectedClimb;
  summitDistM: number;
  anchorDistM: number;
  isFinishMerged: boolean;
  landmark: RecapSceneFeature | null;
  name: string | null;
  eleM: number | null;
}

function isDedicatedLandmark(f: RecapSceneFeature): boolean {
  return Boolean(f.assetId && getAsset(f.assetId)?.kind === 'landmark');
}

function toRoutePoints(route: NonNullable<RecapScene['route']>): RoutePoint[] {
  return route.map((p, idx) => {
    let gradePct = 0;
    if (idx > 0) {
      const prev = route[idx - 1]!;
      const dd = p.distM - prev.distM;
      if (dd > 1 && p.eleM !== null && prev.eleM !== null) {
        gradePct = ((p.eleM - prev.eleM) / dd) * 100;
      }
    }
    return {
      lat: p.lat,
      lng: p.lng,
      eleM: p.eleM,
      distM: p.distM,
      gradePct,
    };
  });
}

function resolveSummitName(
  scene: RecapScene,
  anchorDistM: number,
  landmark: RecapSceneFeature | null,
): string | null {
  const lmName = landmark?.name?.trim();
  if (lmName) return lmName;

  // 優先取 scene.places（真實地標優先於鄉鎮名，里程最近者優先）
  let bestPlace: { name: string; kindRank: number; diff: number } | null = null;
  for (const p of scene.places ?? []) {
    const trimmed = p.name?.trim();
    if (!trimmed) continue;
    const diff = Math.abs(p.distM - anchorDistM);
    if (diff > SUMMIT_PLACE_NAME_RADIUS_M) continue;
    const kindRank = p.kind === 'landmark' ? 0 : 1;
    if (
      !bestPlace ||
      kindRank < bestPlace.kindRank ||
      (kindRank === bestPlace.kindRank && diff < bestPlace.diff)
    ) {
      bestPlace = { name: trimmed, kindRank, diff };
    }
  }
  if (bestPlace) return bestPlace.name;

  // 備援：鄰近具名山峰或觀景點（僅真實 feature，不造假）
  let bestFeat: { name: string; diff: number } | null = null;
  for (const f of scene.features ?? []) {
    if (f.kind !== 'peak' && f.kind !== 'viewpoint' && f.kind !== 'landmark') continue;
    const trimmed = f.name?.trim();
    if (!trimmed) continue;
    const diff = Math.abs(f.distM - anchorDistM);
    if (diff > SUMMIT_PEAK_NAME_RADIUS_M || Math.abs(f.sideM) > 500) continue;
    if (!bestFeat || diff < bestFeat.diff) {
      bestFeat = { name: trimmed, diff };
    }
  }
  return bestFeat ? bestFeat.name : null;
}

const CLIMB_CATEGORIES = [
  [80_000, 'HC'],
  [64_000, '1'],
  [32_000, '2'],
  [16_000, '3'],
  [0, '4'],
] as const;

function classifyClimbCategory(score: number): DetectedClimb['category'] {
  return CLIMB_CATEGORIES.find(([threshold]) => score >= threshold)![1];
}

/**
 * 將被短下坑切碎的連續爬坡段合併為同一座山（純函式，不修改輸入）：
 * 僅在同時滿足下列通則時，將相鄰兩段 `acc` 與 `next` 合併：
 * 1. 兩段之間無海拔缺口（`eleM === null` 絕不跨缺口合併）；
 * 2. 後段坡頂嚴格高於前段坡頂（確保合併後坡頂朝向整段最高點延伸）；
 * 3. 前段坡頂到後段起點間距 <= `SUMMIT_MERGE_MAX_GAP_M`（1500 m）；
 * 4. 兩坡頂之間谷底仍高於前段起點，且下降量 <= `SUMMIT_MERGE_MAX_DIP_M`（55 m）
 *    且 <= 前段累積爬升的 `SUMMIT_MERGE_MAX_DIP_RATIO`（25%）；
 * 5. 合併後的整體平均坡度仍 >= `SUMMIT_MERGE_MIN_AVG_GRADE_PCT`（3.0%）。
 * 合併後的坡頂固定為整段最高點，並重新計算 lengthM、gainM、averageGradePct、score 與 category。
 */
export function mergeContinuousClimbs(
  climbs: readonly DetectedClimb[],
  route: readonly RoutePoint[],
): DetectedClimb[] {
  if (climbs.length <= 1) return [...climbs];

  const merged: DetectedClimb[] = [];
  let acc = climbs[0]!;

  for (let i = 1; i < climbs.length; i++) {
    const next = climbs[i]!;
    const accStart = route[acc.startIndex];
    const accSummit = route[acc.summitIndex];
    const nextStart = route[next.startIndex];
    const nextSummit = route[next.summitIndex];

    let canMerge = false;
    if (
      accStart &&
      accSummit &&
      nextStart &&
      nextSummit &&
      next.startIndex >= acc.summitIndex &&
      accStart.eleM !== null &&
      accSummit.eleM !== null &&
      nextStart.eleM !== null &&
      nextSummit.eleM !== null &&
      nextSummit.eleM > accSummit.eleM
    ) {
      const gapM = nextStart.distM - accSummit.distM;
      if (gapM >= 0 && gapM <= SUMMIT_MERGE_MAX_GAP_M) {
        let valleyMinEle = accSummit.eleM;
        let hasNullEle = false;
        for (let j = acc.summitIndex; j <= next.startIndex; j++) {
          const e = route[j]?.eleM ?? null;
          if (e === null) {
            hasNullEle = true;
            break;
          }
          if (e < valleyMinEle) valleyMinEle = e;
        }
        const dipM = accSummit.eleM - valleyMinEle;
        const accGainRef = Math.max(acc.gainM, accSummit.eleM - accStart.eleM);
        const mergedLengthM = nextSummit.distM - accStart.distM;
        const mergedGainM = nextSummit.eleM - accStart.eleM;
        const mergedAvgGradePct = mergedLengthM > 0 ? (mergedGainM / mergedLengthM) * 100 : 0;

        if (
          !hasNullEle &&
          valleyMinEle > accStart.eleM &&
          dipM <= SUMMIT_MERGE_MAX_DIP_M &&
          accGainRef > 0 &&
          dipM / accGainRef <= SUMMIT_MERGE_MAX_DIP_RATIO &&
          mergedLengthM > 0 &&
          mergedAvgGradePct >= SUMMIT_MERGE_MIN_AVG_GRADE_PCT
        ) {
          canMerge = true;
          const score = mergedLengthM * mergedAvgGradePct;
          acc = {
            startIndex: acc.startIndex,
            summitIndex: next.summitIndex,
            startKm: accStart.distM / 1000,
            summitKm: nextSummit.distM / 1000,
            lengthM: mergedLengthM,
            gainM: mergedGainM,
            averageGradePct: mergedAvgGradePct,
            maxGradePct: Math.max(acc.maxGradePct, next.maxGradePct, mergedAvgGradePct),
            summit: next.summit,
            score,
            category: classifyClimbCategory(score),
          };
        }
      }
    }

    if (!canMerge) {
      merged.push(acc);
      acc = next;
    }
  }

  merged.push(acc);
  return merged;
}

/**
 * 依規格挑選本支手繪影片要拍攝的坡頂清單（0..2 個，按路線里程由前到後排序）：
 * - 先使用 `detectClimbs` 偵測，再經 `mergeContinuousClimbs` 合併被短下坑切開的連續長坡，
 *   最後套用 `SUMMIT_MIN_GAIN_M / SUMMIT_MIN_LENGTH_M / SUMMIT_MIN_AVG_GRADE_PCT`；
 * - 鄰近 350 m 內有專屬地標時對齊地標里程並優先入選；
 * - 相距 <= 300 m 的坡頂（及終點 300 m 內的坡頂）合併為一個，不重複拍；
 * - 最多 2 個（先有專屬地標，再依爬升 `gainM` 由大到小）。
 */
export function selectSummitCandidates(
  scene: RecapScene,
  adapted: Pick<AdaptedPaintedScene, 'hasElevation' | 'elevationProfile' | 'totalRouteDistM'>,
): SelectedSummit[] {
  if (!scene.route || scene.route.length < 2 || !adapted.hasElevation) return [];
  const totalRouteDistM = adapted.totalRouteDistM;
  if (totalRouteDistM < SUMMIT_MIN_LENGTH_M) return [];

  const routePts = toRoutePoints(scene.route);
  const { climbs } = detectClimbs(routePts);
  const consolidatedClimbs = mergeContinuousClimbs(climbs, routePts);
  const qualified = consolidatedClimbs.filter(
    (c) =>
      c.gainM >= SUMMIT_MIN_GAIN_M &&
      c.lengthM >= SUMMIT_MIN_LENGTH_M &&
      c.averageGradePct >= SUMMIT_MIN_AVG_GRADE_PCT,
  );
  if (qualified.length === 0) return [];

  const landmarks = (scene.features ?? []).filter(isDedicatedLandmark);

  const raw: SelectedSummit[] = qualified.map((climb) => {
    const summitDistM = climb.summit.distM;
    let matchedLandmark: RecapSceneFeature | null = null;
    let bestLmDiff = Infinity;
    for (const lm of landmarks) {
      const diff = Math.abs(lm.distM - summitDistM);
      if (diff <= SUMMIT_LANDMARK_MATCH_RADIUS_M && diff < bestLmDiff) {
        bestLmDiff = diff;
        matchedLandmark = lm;
      }
    }
    const anchorDistM = matchedLandmark
      ? Math.max(0, Math.min(totalRouteDistM, matchedLandmark.distM))
      : summitDistM;
    const isFinishMerged =
      totalRouteDistM - anchorDistM <= SUMMIT_FINISH_MERGE_RADIUS_M ||
      totalRouteDistM - summitDistM <= SUMMIT_FINISH_MERGE_RADIUS_M;
    const eleAtAnchor = sampleRouteElevationAtDist(adapted, anchorDistM);
    const eleM = eleAtAnchor ?? climb.summit.eleM ?? null;
    const name = resolveSummitName(scene, anchorDistM, matchedLandmark);
    return {
      climb,
      summitDistM,
      anchorDistM,
      isFinishMerged,
      landmark: matchedLandmark,
      name,
      eleM,
    };
  });

  // 合併相距 <= 300 m 的重複坡頂（或同落於終點 300 m 內的坡頂），保留有地標或爬升較大者
  const rankBetter = (a: SelectedSummit, b: SelectedSummit): number => {
    const lmDiff = Number(Boolean(b.landmark)) - Number(Boolean(a.landmark));
    if (lmDiff !== 0) return lmDiff;
    const gainDiff = b.climb.gainM - a.climb.gainM;
    if (Math.abs(gainDiff) > 1e-6) return gainDiff;
    return a.anchorDistM - b.anchorDistM;
  };

  const merged: SelectedSummit[] = [];
  for (const cand of [...raw].sort(rankBetter)) {
    const dup = merged.some(
      (m) =>
        Math.abs(m.anchorDistM - cand.anchorDistM) <= SUMMIT_FINISH_MERGE_RADIUS_M ||
        (m.isFinishMerged && cand.isFinishMerged) ||
        // A return leg may reach the same crest many kilometres later.
        // Require a matching height too, so stacked roads remain distinct.
        (m.eleM !== null && cand.eleM !== null && Math.abs(m.eleM - cand.eleM) < 10 &&
          haversineM(m.climb.summit, cand.climb.summit) < 35),
    );
    if (!dup) merged.push(cand);
  }

  return merged
    .sort(rankBetter)
    .slice(0, SUMMIT_MAX_COUNT)
    .sort((a, b) => a.anchorDistM - b.anchorDistM);
}

// ───────────────────────── 2. 車手真實通過時刻（嚴格禁造假／隱私保護） ─────────────────────────

interface CrossingPoint {
  t: number;
  distM: number;
}

function findCrossingInSegment(
  points: readonly CrossingPoint[],
  anchorDistM: number,
  totalRouteDistM: number,
  trackEndsAt: number | null,
  maxGapMs: number,
): { passMs: number; speedMps: number; trackFirstMs: number; trackLastMs: number; trackEndDistM: number } | null {
  if (points.length < 2) return null;
  const first = points[0]!;
  const last = points[points.length - 1]!;
  const trackFirstMs = first.t;
  const trackLastMs = last.t;
  const trackEndDistM = last.distM;

  // 若第一筆紀錄已經大幅超過坡頂（例如起點隱私遮罩或中途加入），不算有紀錄通過坡頂
  if (first.distM > anchorDistM + SUMMIT_END_SNAP_TOL_M) return null;

  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!;
    const b = points[i]!;
    if (trackEndsAt !== null && b.t > trackEndsAt) break;

    if (a.distM <= anchorDistM && b.distM >= anchorDistM) {
      const dt = b.t - a.t;
      const dd = b.distM - a.distM;
      // 跨過時間缺口或空間缺口（隱私區、暫停、斷訊）：絕不內插補造
      if (dt < 0 || dt > maxGapMs || dd > SUMMIT_PASS_MAX_SPAN_M) continue;
      const passMs =
        dd > 1e-6 ? Math.round(a.t + ((anchorDistM - a.distM) / dd) * dt) : b.t;
      if (trackEndsAt !== null && passMs > trackEndsAt) continue;
      const speedMps = dt > 0 ? Math.max(0.5, dd / (dt / 1000)) : 3.5;
      return { passMs, speedMps, trackFirstMs, trackLastMs, trackEndDistM };
    }
  }

  // 僅當坡頂就在終點（<= 15 m）且車手最後一筆真實紀錄已抵終點線 15 m 內（遠小於任何隱私區 >= 100 m）才接受端點吸附
  if (
    anchorDistM >= totalRouteDistM - SUMMIT_END_SNAP_TOL_M &&
    last.distM >= anchorDistM - SUMMIT_END_SNAP_TOL_M &&
    last.distM <= anchorDistM + SUMMIT_END_SNAP_TOL_M
  ) {
    if (trackEndsAt !== null && last.t >= trackEndsAt) return null;
    const prev = points[points.length - 2]!;
    const dt = last.t - prev.t;
    const dd = Math.max(0, last.distM - prev.distM);
    if (dt < 0 || dt > maxGapMs || dd > SUMMIT_PASS_MAX_SPAN_M) return null;
    const speedMps = dt > 0 ? Math.max(0.5, dd / (dt / 1000)) : 3.5;
    return { passMs: last.t, speedMps, trackFirstMs, trackLastMs, trackEndDistM };
  }

  return null;
}

/**
 * 找出每位「有真實軌跡通過坡頂」的車手及其實際通過時刻（依 passMs 由早到晚排序）：
 * - 未抵達坡頂者排除；
 * - 軌跡於坡頂前截斷（trackEndsAt）或斷訊缺口跨過坡頂者排除；
 * - 被隱私端點遮蔽（hideEnd／hideStart）或自訂隱私區挖空坡頂者排除（絕不外推或跨區內插）。
 */
export function findRiderSummitPassings(
  adapted: Pick<AdaptedPaintedScene, 'riders' | 'totalRouteDistM'>,
  anchorDistM: number,
  opts?: {
    localTrailsById?: ReadonlyMap<string, LocalRiderTrail>;
    /** 若有額外傳入起終點隱私遮罩（公尺），用於驗證未被預先裁切時的端點保護 */
    privacyMaskedRiderIds?: ReadonlySet<string>;
  },
): SummitRiderPassing[] {
  const passings: SummitRiderPassing[] = [];

  for (const track of adapted.riders) {
    if (opts?.privacyMaskedRiderIds?.has(track.riderId)) continue;
    const maxGapMs = Math.min(track.pauseGapThresholdMs ?? SUMMIT_PASS_MAX_GAP_MS, SUMMIT_PASS_MAX_GAP_MS);
    const localTrail = opts?.localTrailsById?.get(track.riderId);

    let hit: ReturnType<typeof findCrossingInSegment> = null;
    if (localTrail) {
      // 自由騎乘／已分段遮罩軌跡：各段獨立檢查，絕不跨段內插
      for (const seg of localTrail.segments) {
        hit = findCrossingInSegment(seg, anchorDistM, adapted.totalRouteDistM, track.trackEndsAt, maxGapMs);
        if (hit) break;
      }
    } else {
      hit = findCrossingInSegment(track.points, anchorDistM, adapted.totalRouteDistM, track.trackEndsAt, maxGapMs);
    }

    if (!hit) continue;
    passings.push({
      riderId: track.riderId,
      name: track.name,
      color: track.color,
      passMs: hit.passMs,
      speedMps: hit.speedMps,
      trackFirstMs: hit.trackFirstMs,
      trackLastMs: hit.trackLastMs,
      trackEndDistM: hit.trackEndDistM,
    });
  }

  return passings.sort((a, b) => a.passMs - b.passMs || a.riderId.localeCompare(b.riderId));
}

// ───────────────────────── 3. 逐人與小組同框排程 ─────────────────────────

/**
 * 依通過順序排定坡頂特寫槽位（純函式）：
 * - 每位車手理想 2.0 秒；若連續車手實際通過差距 <= 3.5 秒則自然同框不重播；
 * - 總長嚴格不超過 `SUMMIT_MAX_DURATION_S`（16 秒）：
 *   1. 先等比例縮短每格時間（最低 1.2 秒）；
 *   2. 仍超過上限（例如 14–20+ 人）時，依相鄰時間差最小且隊數平衡原則合併為小組同框，
 *      確保 1／3／8／20 人皆不漏人、每槽 >= 1.2 秒、總長 <= 16 秒。
 */
export function scheduleSummitSlots(
  passings: readonly SummitRiderPassing[],
  fps: number,
  outputStartFrame = 0,
): { slots: SummitSpotlightSlot[]; durationFrames: number } {
  if (passings.length === 0) return { slots: [], durationFrames: 0 };

  const maxTotalFrames = Math.round(SUMMIT_MAX_DURATION_S * fps);
  const idealSoloFrames = Math.round(SUMMIT_IDEAL_SOLO_S * fps);
  const minSlotFrames = Math.round(SUMMIT_MIN_SLOT_S * fps);
  const maxSlots = Math.max(1, Math.floor(maxTotalFrames / minSlotFrames));

  // Step 1: 先將實際通過時間極接近（<= 3.5 秒）的連續車手自然歸為同鏡頭（每群最多 3 人）
  const groups: SummitRiderPassing[][] = [];
  for (const p of passings) {
    const lastGroup = groups[groups.length - 1];
    if (
      lastGroup &&
      lastGroup.length < 3 &&
      p.passMs - lastGroup[lastGroup.length - 1]!.passMs <= SUMMIT_NATURAL_GROUP_GAP_MS &&
      p.passMs - lastGroup[0]!.passMs <= SUMMIT_NATURAL_GROUP_GAP_MS * 1.6
    ) {
      lastGroup.push(p);
    } else {
      groups.push([p]);
    }
  }

  // Step 2: 僅當槽位數超過單坡上限（即使縮到 1.2 秒仍塞不下）時，才合併成小組同框
  if (groups.length > maxSlots) {
    // 讓合併後的每個小組有 ~1.6 秒餘裕（如 20 人 -> 10 組各 2 人 × 1.6 秒 = 16 秒）
    const targetSquadSlots = Math.min(
      maxSlots,
      Math.max(1, Math.floor(maxTotalFrames / Math.round(SUMMIT_TARGET_SQUAD_SLOT_S * fps))),
    );
    while (groups.length > targetSquadSlots) {
      // 優先合併後人數最精簡（保持各組平衡），同大小時優先合併實際通過時間差最小的相鄰兩組
      let bestIdx = 0;
      let bestSize = Infinity;
      let bestGap = Infinity;
      for (let i = 0; i < groups.length - 1; i++) {
        const a = groups[i]!;
        const b = groups[i + 1]!;
        const combinedSize = a.length + b.length;
        const gap = b[0]!.passMs - a[a.length - 1]!.passMs;
        if (combinedSize < bestSize || (combinedSize === bestSize && gap < bestGap)) {
          bestSize = combinedSize;
          bestGap = gap;
          bestIdx = i;
        }
      }
      groups.splice(bestIdx, 2, [...groups[bestIdx]!, ...groups[bestIdx + 1]!]);
    }
  }

  // Step 3: 計算每槽格數（理想 2.0 s；多人同框適度加長，總和超過 16 s 時按比例縮至 >= 1.2 s）
  const desired = groups.map((g) =>
    g.length === 1
      ? idealSoloFrames
      : Math.min(Math.round(3.0 * fps), idealSoloFrames + Math.round(0.45 * fps) * (g.length - 1)),
  );
  const totalDesired = desired.reduce((a, b) => a + b, 0);

  let durations: number[];
  if (totalDesired <= maxTotalFrames) {
    durations = desired;
  } else {
    const spare = Math.max(0, maxTotalFrames - groups.length * minSlotFrames);
    const weights = groups.map((g) => (g.length === 1 ? 1 : 1 + 0.35 * (g.length - 1)));
    const weightSum = weights.reduce((a, b) => a + b, 0);
    durations = weights.map((w) => minSlotFrames + Math.floor((spare * w) / weightSum));
    let rem = maxTotalFrames - durations.reduce((a, b) => a + b, 0);
    // 餘數優先分配給人數較多的組，再按順序分配
    const order = groups
      .map((g, i) => ({ i, size: g.length }))
      .sort((a, b) => b.size - a.size || a.i - b.i);
    for (let k = 0; rem > 0 && order.length > 0; k++) {
      durations[order[k % order.length]!.i]! += 1;
      rem--;
    }
  }

  let cursor = outputStartFrame;
  const slots: SummitSpotlightSlot[] = groups.map((riders, index) => {
    const durationFrames = durations[index]!;
    const spanMs = riders[riders.length - 1]!.passMs - riders[0]!.passMs;
    const mode: SummitSpotlightSlot['mode'] =
      riders.length === 1
        ? 'solo'
        : spanMs <= SUMMIT_NATURAL_GROUP_GAP_MS * 2
          ? 'natural_group'
          : 'staggered_group';
    const slot: SummitSpotlightSlot = {
      index,
      startFrame: cursor,
      endFrame: cursor + durationFrames,
      durationFrames,
      mode,
      riders,
    };
    cursor += durationFrames;
    return slot;
  });

  return { slots, durationFrames: cursor - outputStartFrame };
}

/** 檢驗車手軌跡是否為單一連續爬坡過頂（提供給 timeline.ts 建置完整排程） */
export function buildSummitSpotlights(
  scene: RecapScene,
  adapted: AdaptedPaintedScene,
  base: {
    fps: number;
    rideStartFrame: number;
    arrivalFrame: number;
    videoMsAtRouteDist: (distM: number) => number;
  },
  opts?: {
    localTrailsById?: ReadonlyMap<string, LocalRiderTrail>;
    privacyMaskedRiderIds?: ReadonlySet<string>;
  },
): ScheduledSummitSpotlight[] {
  const candidates = selectSummitCandidates(scene, adapted);
  if (candidates.length === 0) return [];

  const minInsertFrame = base.rideStartFrame + Math.round(base.fps * 1.0);
  const maxInsertFrame = Math.max(minInsertFrame, base.arrivalFrame);
  const built: ScheduledSummitSpotlight[] = [];
  let accumulatedShift = 0;

  for (const cand of candidates) {
    const passings = findRiderSummitPassings(adapted, cand.anchorDistM, opts);
    if (passings.length === 0) continue;

    const rawBaseMs = base.videoMsAtRouteDist(cand.anchorDistM);
    const rawBaseFrame = Math.round((rawBaseMs / 1000) * base.fps);
    let baseInsertFrame = Math.max(minInsertFrame, Math.min(maxInsertFrame, rawBaseFrame));
    const prev = built[built.length - 1];
    if (prev && baseInsertFrame <= prev.baseInsertFrame) {
      baseInsertFrame = Math.min(maxInsertFrame, prev.baseInsertFrame + 1);
    }

    const outputStartFrame = baseInsertFrame + accumulatedShift;
    const { slots, durationFrames } = scheduleSummitSlots(passings, base.fps, outputStartFrame);
    if (durationFrames <= 0 || slots.length === 0) continue;

    built.push({
      index: built.length,
      climbGainM: cand.climb.gainM,
      climbLengthM: cand.climb.lengthM,
      climbAvgGradePct: cand.climb.averageGradePct,
      climbCategory: cand.climb.category,
      summitDistM: cand.summitDistM,
      anchorDistM: cand.anchorDistM,
      isFinishMerged: cand.isFinishMerged,
      landmarkAssetId: cand.landmark?.assetId ?? null,
      landmarkLat: cand.landmark?.lat ?? null,
      landmarkLng: cand.landmark?.lng ?? null,
      landmarkSideM: cand.landmark?.sideM ?? null,
      name: cand.name,
      eleM: cand.eleM,
      baseInsertFrame,
      outputStartFrame,
      outputEndFrame: outputStartFrame + durationFrames,
      durationFrames,
      slots,
    });
    accumulatedShift += durationFrames;
  }

  return built;
}

/** 輔助：計算單一車手軌跡上在坡頂特寫槽位內取樣時不越界、不靜止的活動時間窗（epoch ms） */
export function computeRiderSummitWindowMs(
  passing: SummitRiderPassing,
  durationMs: number,
  rate: number,
  totalRouteDistM: number,
  anchorDistM: number,
  postRatioOverride?: number,
): { startMs: number; endMs: number; rate: number } {
  const activeSpanMs = Math.max(500, durationMs * rate);
  const nearTrackEnd =
    passing.trackEndDistM - anchorDistM < 25 || totalRouteDistM - anchorDistM < 25;
  // 若坡頂即為終點／軌跡尾端：改由坡頂前爬升進場，在鏡頭尾聲壓線登頂，避免過線後原地靜止
  const postRatio = postRatioOverride ?? (nearTrackEnd ? 0.04 : 0.42);
  let endMs = Math.min(passing.trackLastMs, passing.passMs + activeSpanMs * postRatio);
  let startMs = Math.max(passing.trackFirstMs, endMs - activeSpanMs);
  if (endMs - startMs < activeSpanMs && endMs < passing.trackLastMs) {
    endMs = Math.min(passing.trackLastMs, startMs + activeSpanMs);
  }
  const actualRate = durationMs > 0 ? Math.max(0.5, (endMs - startMs) / durationMs) : rate;
  return { startMs, endMs, rate: actualRate };
}

/** 檢查某個車手軌跡是否為 AdaptedRiderTrack（供型別相容） */
export type SummitTrackLike = Pick<AdaptedRiderTrack, 'riderId' | 'name' | 'color' | 'points' | 'trackEndsAt'>;
