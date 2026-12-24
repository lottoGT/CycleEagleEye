/**
 * 3D 鏡頭視線淨空索引與逐格主角可見比例量測（純計算模組，與 Three.js 渲染共用完全一致的過濾邏輯）：
 * 1. `buildSightlineIndex`：涵蓋片頭降落（2 秒起）、所有騎乘特寫／進場、與終點拉升團體段（跳過轉場雲層），
 *    對每格建立「鏡頭 → 車手（輪胎至頭頂）」3D 視線射線，快速判定任何樹冠、灌木、花台、擋土牆或藤蔓是否遮擋視線。
 * 2. `selectPaintedTileTrees`：由 `PaintedMapLayer` 與可見度測試共用，確保渲染與測試檢核完全同一批 OSM 林地樹。
 * 3. `evaluateSceneVisibility`：對特寫與團體段逐格在車手＋單車輪廓上取 20 個 3D 採樣點，向鏡頭做完整遮擋射線測試
 *    （林地樹、行道樹、花台、山路擋土牆／護欄／灌木／樹叢、OSM 建物、動態車流與地形），計算每格可見比例並輸出 CSV。
 */
import { MAP3D_TILE_SIZE_M } from '../map3d/constants.js';
import {
  generateTileTrees,
  tileId,
  tilesAround,
  type MapWorldIndex,
} from '../map3d/world.js';
import {
  evaluateMap3dRidersAtVideoMs,
  type EvaluateMap3dRidersOptions,
} from '../map3d/riderStates.js';
import {
  PAINTED_ALPINE_ELEVATION_M,
  PAINTED_ROAD_ELEVATION_OFFSET_M,
  PAINTED_ROAD_HALF_WIDTH_M,
} from './constants.js';
import { distSqPointToSegment2D } from './buildingOcclusion.js';
import type { LowpolyPropPlacement } from './lowpolyProps.js';
import type { MountainRoadPlan } from './mountainRoad.js';
import type { PaintedCameraFrame } from './paintedDirector.js';
import { filterPowerSpansForScene, indexObstacles, placePowerLines, streetObstacles } from './powerLines.js';
import { alignPaintedRiders } from './riderMotion.js';
import { indexBuildingConflicts, type RoadsidePlan } from './roadsideAssets.js';
import { indexStreetPlaces } from './streetPlaces.js';
import type { AdaptedPaintedScene, PaintedRiderState } from './sceneAdapter.js';
import { buildTrafficPlan, evaluateTrafficAtTime } from './traffic.js';
import { buildShotVignettes, evaluateVignettesAtFrame } from './trafficVignettes.js';
import type { PaintedTimeline } from './types.js';
import type { VergeItem } from './verge.js';

export const PAINTED_NEAR_TILE_MAX_TREES = 450;
export const PAINTED_FAR_TILE_MAX_TREES = 70;
export const PAINTED_MAX_TILES = 12;
export const PAINTED_FULL_TEXTURE_RADIUS_M = 620;

// Bound active map tiles uniformly across routes so dual-tab Chromium/ANGLE Metal
// never hits VRAM/compositor tile-repeat spikes on mid-ride tile loads or cold start.
export function paintedTileLimit(_riderCount?: number, _buildingCount?: number) {
  return 8;
}

export interface SightlineRay {
  frame: number;
  ax: number;
  ay: number;
  az: number;
  bx: number;
  /** 車輪低點 Y */
  byLow: number;
  /** 頭頂高點 Y */
  byHigh: number;
  bz: number;
  segLenSqXZ: number;
}

export interface SightlineIndex {
  rays: SightlineRay[];
  /**
   * 檢查位於 (x, yBase..yBase+height)、水平半徑 radius 的 3D 障礙物，
   * 是否落在任一鏡頭→車手的 3D 視線射線之間（不含車手後方）。
   */
  occludes: (x: number, yBase: number, z: number, radius: number, height: number) => boolean;
  /** 簡易 2D 相容介面（預設以 4.5 m 半徑、9 m 樹高檢測） */
  inShot: (x: number, z: number) => boolean;
}

const CELL_M = 32;
const bucket = (v: number) => Math.floor(v / CELL_M);

/**
 * 針對整支影片建立 3D 視線淨空索引：
 * - 片頭段（frame >= 2s 且鏡頭高度 < 240 m）：保護全部可見車手，避免開場落點被樹團包住；
 * - 騎乘段（含特寫與轉場進場）：特寫保護主角、團體保護所有可見車手；
 * - 升空拉遠段（overview < 0.30 且高度 < 240 m）：保護全部可見車手，避免拉升時只剩名牌看不到人；
 * - 轉場雲層不計（clock.cloud > 0.35）。
 */
export function buildSightlineIndex(
  adapted: AdaptedPaintedScene,
  timeline: PaintedTimeline,
  cameraTrack: readonly PaintedCameraFrame[],
  fps: number,
  riderEvalOpts?: EvaluateMap3dRidersOptions,
): SightlineIndex {
  const rays: SightlineRay[] = [];
  const cells = new Map<string, SightlineRay[]>();

  const introStartProtect = Math.round(fps * 1.8);
  const maxCheckFrame = Math.min(cameraTrack.length - 1, timeline.finishEndFrame);

  for (let f = introStartProtect; f <= maxCheckFrame; f++) {
    const cam = cameraTrack[f]!;
    if (cam.clock.cloud > 0.35) continue;
    if ((cam.overview ?? 0) >= 0.30) continue;
    if (cam.segment === 'intro' && cam.heightM > 320) continue;

    const videoMs = (f / fps) * 1000;
    const riders =
      cam.sceneRiders ?? cam.trackingRiders ??
      alignPaintedRiders(
        adapted,
        evaluateMap3dRidersAtVideoMs(adapted, timeline, videoMs, cam.introRiderAlpha, riderEvalOpts),
        riderEvalOpts?.localTrailsById,
      );

    const visible = riders.filter((r) => r.active && r.opacity > 0.15);
    if (!visible.length) continue;

    // 特寫段重點保護主角；坡頂特寫保護該槽位全體入鏡車手；片頭與拉升團體段保護所有可見車手
    const targets: PaintedRiderState[] = cam.summitSpotlight
      ? (() => {
          const ids = new Set(cam.summitSpotlight.riders.map((r) => r.riderId));
          const list = visible.filter((r) => ids.has(r.id));
          return list.length ? list : visible;
        })()
      : cam.clock.tracking && cam.subjectId
        ? (() => {
            const sub = visible.find((r) => r.id === cam.subjectId);
            return sub ? [sub] : visible;
          })()
        : visible;

    const [ax, ay, az] = cam.position;
    for (const r of targets) {
      const bx = r.worldX;
      const bz = r.worldZ;
      const segLenSqXZ = (bx - ax) ** 2 + (bz - az) ** 2;
      if (segLenSqXZ < 1) continue;
      const ray: SightlineRay = {
        frame: f,
        ax,
        ay,
        az,
        bx,
        byLow: r.worldY + 0.18,
        byHigh: r.worldY + 2.05,
        bz,
        segLenSqXZ,
      };
      rays.push(ray);
      const pad = 8;
      const gx0 = bucket(Math.min(ax, bx) - pad);
      const gx1 = bucket(Math.max(ax, bx) + pad);
      const gz0 = bucket(Math.min(az, bz) - pad);
      const gz1 = bucket(Math.max(az, bz) + pad);
      for (let gx = gx0; gx <= gx1; gx++) {
        for (let gz = gz0; gz <= gz1; gz++) {
          const k = `${gx},${gz}`;
          const list = cells.get(k) ?? [];
          list.push(ray);
          cells.set(k, list);
        }
      }
    }
  }

  const occludes = (x: number, yBase: number, z: number, radius: number, height: number): boolean => {
    const pad = Math.max(radius + 1.6, 2.5);
    const gx0 = bucket(x - pad);
    const gx1 = bucket(x + pad);
    const gz0 = bucket(z - pad);
    const gz1 = bucket(z + pad);
    const yTop = yBase + height;

    for (let gx = gx0; gx <= gx1; gx++) {
      for (let gz = gz0; gz <= gz1; gz++) {
        const list = cells.get(`${gx},${gz}`);
        if (!list) continue;
        for (const r of list) {
          const dx = r.bx - r.ax;
          const dz = r.bz - r.az;
          const a = r.segLenSqXZ;
          const hitR = radius + 1.5;
          const fx = r.ax - x;
          const fz = r.az - z;
          const b = 2 * (fx * dx + fz * dz);
          const cc = fx * fx + fz * fz - hitR * hitR;
          const disc = b * b - 4 * a * cc;
          if (disc < 0) continue;
          const sqrtD = Math.sqrt(disc);
          const t0 = Math.max(0.005, (-b - sqrtD) / (2 * a));
          const t1 = Math.min(0.995, (-b + sqrtD) / (2 * a));
          if (t1 < t0) continue;
          // 涵蓋斜射線穿過圓柱體 [t0, t1] 區間的最高與最低高度
          const yLow0 = r.ay + (r.byLow - r.ay) * t0;
          const yLow1 = r.ay + (r.byLow - r.ay) * t1;
          const yHigh0 = r.ay + (r.byHigh - r.ay) * t0;
          const yHigh1 = r.ay + (r.byHigh - r.ay) * t1;
          const rayMinY = Math.min(yLow0, yLow1) - 0.65;
          const rayMaxY = Math.max(yHigh0, yHigh1) + 0.65;
          if (yTop > rayMinY && yBase < rayMaxY) {
            return true;
          }
        }
      }
    }
    return false;
  };

  const inShot = (x: number, z: number): boolean => {
    const list = cells.get(`${bucket(x)},${bucket(z)}`);
    if (!list) return false;
    for (const r of list) {
      const dx = r.bx - r.ax;
      const dz = r.bz - r.az;
      const t = ((x - r.ax) * dx + (z - r.az) * dz) / r.segLenSqXZ;
      if (t < 0.01 || t > 0.95) continue;
      if (distSqPointToSegment2D(x, z, r.ax, r.az, r.bx, r.bz) < 7.5 * 7.5) return true;
    }
    return false;
  };

  return { rays, occludes, inShot };
}

export interface PaintedTreeInstance {
  x: number;
  y: number;
  z: number;
  kind: 0 | 1;
  tint: number;
  wScale: number;
  hScale: number;
  canopyRadius: number;
  canopyMinY: number;
  canopyMaxY: number;
}

/**
 * 確定性選取並計算單一圖塊的 OSM 林地／公園樹實例（`PaintedMapLayer` 與可見度測試共用）：
 * - 套用路線淨空、建物避讓、山路下坡視野保留與 3D 鏡頭視線淨空；
 * - 超過上限時確定性均勻抽稀，避免大片山林造成 ANGLE GPU 壞格。
 */
export function selectPaintedTileTrees(
  index: MapWorldIndex,
  ix: number,
  iz: number,
  carvedAt: (x: number, z: number) => number,
  distToRouteSq: (x: number, z: number) => number,
  isNearTile: boolean,
  opts: {
    occupied: (x: number, z: number) => boolean;
    sightline?: SightlineIndex;
    inShot?: (x: number, z: number) => boolean;
    clearForMountainSky?: (x: number, z: number) => boolean;
    clearForVergeTree?: (x: number, z: number) => boolean;
    /** 場景起點海拔（公尺），用於林線以上（>= 2800 m）自動隱藏闊葉大樹 */
    originEleM?: number;
    maxTreeElevationM?: number;
  },
): PaintedTreeInstance[] {
  const maxTrees = isNearTile ? PAINTED_NEAR_TILE_MAX_TREES : PAINTED_FAR_TILE_MAX_TREES;
  const maxEleM = opts.maxTreeElevationM ?? PAINTED_ALPINE_ELEVATION_M;
  const raw = generateTileTrees(index, ix, iz);
  const filtered: PaintedTreeInstance[] = [];

  for (const t of raw) {
    if (distToRouteSq(t.x, t.z) <= 8.5 * 8.5) continue;
    if (opts.occupied(t.x, t.z)) continue;
    if (opts.clearForMountainSky?.(t.x, t.z)) continue;
    if (opts.clearForVergeTree && !opts.clearForVergeTree(t.x, t.z)) continue;

    const hFrac =
      ((Math.imul(Math.round(t.x * 3), 374761393) ^ Math.imul(Math.round(t.z * 3), 668265263)) >>> 0) /
      4294967295;
    const wScale = t.scale * (0.92 + t.tint * 0.38);
    const hScale = t.scale * (0.62 + hFrac * 0.74);
    const y = carvedAt(t.x, t.z) - 0.25;
    if (opts.originEleM !== undefined && opts.originEleM + y >= maxEleM) continue;
    const canopyRadius = (t.kind === 0 ? 4.35 : 4.15) * wScale;
    const canopyMinY = y + (t.kind === 0 ? 1.5 : 0.4) * hScale;
    const canopyMaxY = y + (t.kind === 0 ? 7.2 : 4.8) * hScale;

    if (opts.sightline) {
      if (opts.sightline.occludes(t.x, y, t.z, canopyRadius, canopyMaxY - y)) continue;
    } else if (opts.inShot?.(t.x, t.z)) {
      continue;
    }

    filtered.push({
      x: t.x,
      y,
      z: t.z,
      kind: t.kind,
      tint: t.tint,
      wScale,
      hScale,
      canopyRadius,
      canopyMinY,
      canopyMaxY,
    });
  }

  if (filtered.length <= maxTrees) return filtered;
  return filtered.filter(
    (_, idx) => Math.floor(((idx + 1) * maxTrees) / filtered.length) > Math.floor((idx * maxTrees) / filtered.length),
  );
}

// ───────────────────────── 逐格 3D 可見比例量測 ─────────────────────────

interface CylinderOccluder {
  kind: string;
  x: number;
  z: number;
  r: number;
  minY: number;
  maxY: number;
}

interface WallSegmentOccluder {
  kind: 'retaining_wall' | 'guardrail';
  ax: number;
  az: number;
  bx: number;
  bz: number;
  halfThick: number;
  minY: number;
  maxY: number;
}

export interface FrameVisibilityRow {
  frame: number;
  timeSec: number;
  segment: string;
  mode: 'closeup' | 'group' | 'intro';
  subjectId: string;
  visibleRatio: number;
  visiblePoints: number;
  totalPoints: number;
  blockers: string[];
}

export interface VisibilityReport {
  rows: FrameVisibilityRow[];
  totalEvaluated: number;
  minVisibleRatio: number;
  avgVisibleRatio: number;
  below85Count: number;
  worstRows: FrameVisibilityRow[];
  csv: string;
}

/** 射線 A->B 與垂直圓柱體 (cx, cz, r, minY..maxY) 相交測試（t ∈ [0.02, 0.96]） */
function rayHitsCylinder(
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  c: CylinderOccluder,
): boolean {
  const dx = bx - ax;
  const dz = bz - az;
  const a = dx * dx + dz * dz;
  if (a < 1e-6) return false;
  const fx = ax - c.x;
  const fz = az - c.z;
  const b = 2 * (fx * dx + fz * dz);
  const cc = fx * fx + fz * fz - c.r * c.r;
  const disc = b * b - 4 * a * cc;
  if (disc < 0) return false;
  const sqrtD = Math.sqrt(disc);
  const t0 = Math.max(0.01, (-b - sqrtD) / (2 * a));
  const t1 = Math.min(0.99, (-b + sqrtD) / (2 * a));
  if (t1 < t0) return false;
  const y0 = ay + (by - ay) * t0;
  const y1 = ay + (by - ay) * t1;
  const segMinY = Math.min(y0, y1);
  const segMaxY = Math.max(y0, y1);
  return segMaxY >= c.minY && segMinY <= c.maxY;
}

/** 射線 A->B 與牆段（具厚度之 2D 線段 + 高度區間）相交測試 */
function rayHitsWall(
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  w: WallSegmentOccluder,
): boolean {
  // 2D 線段相交或距離 < halfThick
  const dx = bx - ax;
  const dz = bz - az;
  const wx = w.bx - w.ax;
  const wz = w.bz - w.az;
  const denom = dx * wz - dz * wx;
  let tHit: number | null = null;
  if (Math.abs(denom) > 1e-6) {
    const qx = w.ax - ax;
    const qz = w.az - az;
    const t = (qx * wz - qz * wx) / denom;
    const u = (qx * dz - qz * dx) / denom;
    if (t >= 0.02 && t <= 0.96 && u >= -0.05 && u <= 1.05) {
      tHit = t;
    }
  }
  if (tHit === null) {
    // 檢查牆段中點是否在射線厚度內（處理幾乎平行的角度）
    const mx = (w.ax + w.bx) * 0.5;
    const mz = (w.az + w.bz) * 0.5;
    const segLenSq = dx * dx + dz * dz;
    if (segLenSq < 1e-6) return false;
    const t = ((mx - ax) * dx + (mz - az) * dz) / segLenSq;
    if (t < 0.02 || t > 0.96) return false;
    const px = ax + dx * t;
    const pz = az + dz * t;
    if ((mx - px) ** 2 + (mz - pz) ** 2 > (w.halfThick + 0.35) ** 2) return false;
    tHit = t;
  }
  const yHit = ay + (by - ay) * tHit;
  return yHit >= w.minY && yHit <= w.maxY;
}

/** 2D 點在多邊形內（用於 OSM 建物阻擋測試） */
function pointInRingXZ(x: number, z: number, ring: Float32Array): boolean {
  let inside = false;
  const n = ring.length / 2;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = ring[i * 2]!, zi = ring[i * 2 + 1]!;
    const xj = ring[j * 2]!, zj = ring[j * 2 + 1]!;
    const intersect = zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

export interface EvaluateVisibilityParams {
  adapted: AdaptedPaintedScene;
  timeline: PaintedTimeline;
  cameraTrack: readonly PaintedCameraFrame[];
  fps: number;
  mapIndex: MapWorldIndex | null;
  roadside: RoadsidePlan;
  sightline: SightlineIndex;
  mountainRoad: MountainRoadPlan;
  vergeItems: Map<string, VergeItem[]> | null;
  vergeClearForTree?: (x: number, z: number) => boolean;
  streetProps?: Map<string, LowpolyPropPlacement[]>;
  frameRange?: readonly [number, number];
  riderEvalOpts?: EvaluateMap3dRidersOptions;
}

/**
 * 逐格計算主角身體與單車（20 個 3D 採樣點）的可見比例：
 * 涵蓋所有特寫與團體段（含開場落點 visible 後段、騎乘段、升空團體段），轉場雲層（cloud > 0.15）不計。
 */
export function evaluateSceneVisibility(params: EvaluateVisibilityParams): VisibilityReport {
  const {
    adapted,
    timeline,
    cameraTrack,
    fps,
    mapIndex,
    roadside,
    sightline,
    mountainRoad,
    vergeItems,
    vergeClearForTree,
    streetProps,
    riderEvalOpts,
  } = params;

  const { heights } = roadside;
  const carvedAt = heights.carvedAt;

  // 建立靜態空間桶（按 32 m 索引）
  const cylCells = new Map<string, CylinderOccluder[]>();
  const addCyl = (c: CylinderOccluder) => {
    const gx0 = bucket(c.x - c.r);
    const gx1 = bucket(c.x + c.r);
    const gz0 = bucket(c.z - c.r);
    const gz1 = bucket(c.z + c.r);
    for (let gx = gx0; gx <= gx1; gx++) {
      for (let gz = gz0; gz <= gz1; gz++) {
        const k = `${gx},${gz}`;
        const list = cylCells.get(k) ?? [];
        list.push(c);
        cylCells.set(k, list);
      }
    }
  };

  // 1. Verge 行道樹與路燈（含燈桿，納入主角遮擋檢核）
  if (vergeItems) {
    for (const list of vergeItems.values()) {
      for (const v of list) {
        if (v.kind === 'shade') {
          addCyl({
            kind: 'verge_tree',
            x: v.x,
            z: v.z,
            r: 4.5 * v.scale,
            minY: v.y + 3.2 * v.scale,
            maxY: v.y + 10.6 * v.scale,
          });
        } else if (v.kind === 'lamp') {
          addCyl({
            kind: 'verge_lamp',
            x: v.x,
            z: v.z,
            r: 0.42,
            minY: v.y,
            maxY: v.y + 6.4,
          });
        }
      }
    }
  }

  // 1b. 電線桿與電線（使用與 PaintedMapLayer 完全一致的過濾邏輯，納入主角遮擋檢核）
  if (mapIndex && adapted.zones.some((z) => z.zone === 'urban' || z.zone === 'plain')) {
    const conflicts = indexBuildingConflicts(roadside.buildings, mapIndex.buildings);
    const places = indexStreetPlaces(
      mapIndex,
      adapted.features,
      [],
      carvedAt,
      conflicts,
      new Set(roadside.buildings.map((b) => b.feature)),
      heights.distToRouteSq,
    );
    const blocked = indexObstacles([
      ...streetObstacles(roadside.buildings, places.values()),
      ...mapIndex.buildings.filter((b) => !conflicts.has(b.id)),
    ]);
    const spans = filterPowerSpansForScene(
      placePowerLines(adapted, heights, (a, b, pad) =>
        roadside.occupied(a.x, a.z) || roadside.occupied(b.x, b.z) || blocked(a, b, pad),
      ),
      mountainRoad.weightAtDist,
      sightline,
    );
    const addedPoles = new Set<string>();
    for (const span of spans) {
      for (const pole of [span.a, span.b]) {
        const pk = `${Math.round(pole.x * 10)},${Math.round(pole.z * 10)}`;
        if (addedPoles.has(pk)) continue;
        addedPoles.add(pk);
        addCyl({
          kind: 'power_pole',
          x: pole.x,
          z: pole.z,
          r: 0.45,
          minY: pole.y,
          maxY: pole.y + 9.6,
        });
      }
      for (const wire of span.wires) {
        for (const pt of wire) {
          addCyl({
            kind: 'power_wire',
            x: pt.x,
            z: pt.z,
            r: 0.35,
            minY: pt.y - 0.35,
            maxY: pt.y + 0.35,
          });
        }
      }
    }
  }

  // 2. 低多邊形人行道花台
  if (streetProps) {
    for (const list of streetProps.values()) {
      for (const p of list) {
        if (p.kind === 'planter') {
          addCyl({
            kind: 'planter',
            x: p.x,
            z: p.z,
            r: 1.8 * p.scale,
            minY: p.y,
            maxY: p.y + 1.85 * p.scale,
          });
        }
      }
    }
  }

  // 3. 山路裝飾與擋土牆／護欄
  const wallCells = new Map<string, WallSegmentOccluder[]>();
  const addWall = (w: WallSegmentOccluder) => {
    const gx0 = bucket(Math.min(w.ax, w.bx) - 2);
    const gx1 = bucket(Math.max(w.ax, w.bx) + 2);
    const gz0 = bucket(Math.min(w.az, w.bz) - 2);
    const gz1 = bucket(Math.max(w.az, w.bz) + 2);
    for (let gx = gx0; gx <= gx1; gx++) {
      for (let gz = gz0; gz <= gz1; gz++) {
        const k = `${gx},${gz}`;
        const list = wallCells.get(k) ?? [];
        list.push(w);
        wallCells.set(k, list);
      }
    }
  };

  if (mountainRoad.hasMountain) {
    for (const d of mountainRoad.decor) {
      if (d.kind === 'hill_tree') {
        addCyl({ kind: 'hill_tree', x: d.x, z: d.z, r: 4.0 * d.scale, minY: d.y + 1.5 * d.scale, maxY: d.y + 8.0 * d.scale });
      } else if (d.kind === 'bush_mound') {
        addCyl({ kind: 'bush_mound', x: d.x, z: d.z, r: 1.75 * d.scale, minY: d.y, maxY: d.y + 1.65 * d.scale });
      } else if (d.kind === 'wall_vine') {
        addCyl({ kind: 'wall_vine', x: d.x, z: d.z, r: 1.35 * d.scale, minY: d.y - 1.1 * d.scale, maxY: d.y + 1.15 * d.scale });
      }
    }

    const wallOff = PAINTED_ROAD_HALF_WIDTH_M + 1.15;
    const railOff = PAINTED_ROAD_HALF_WIDTH_M + 0.72;
    for (let i = 0; i < mountainRoad.samples.length - 1; i++) {
      const a = mountainRoad.samples[i]!;
      const b = mountainRoad.samples[i + 1]!;
      if (a.mountainWeight < 0.42 || b.mountainWeight < 0.42) continue;
      if (a.uphillSide === b.uphillSide) {
        const s = a.uphillSide;
        const h = (a.uphillBankM + b.uphillBankM) * 0.5;
        const baseY = Math.min(a.y, b.y) + PAINTED_ROAD_ELEVATION_OFFSET_M;
        addWall({
          kind: 'retaining_wall',
          ax: a.x + a.rx * s * (wallOff + 0.42),
          az: a.z + a.rz * s * (wallOff + 0.42),
          bx: b.x + b.rx * s * (wallOff + 0.42),
          bz: b.z + b.rz * s * (wallOff + 0.42),
          halfThick: 0.55,
          minY: baseY,
          maxY: Math.max(a.y, b.y) + PAINTED_ROAD_ELEVATION_OFFSET_M + h,
        });
      }
      if (a.downhillSide === b.downhillSide) {
        const s = a.downhillSide;
        const baseY = Math.min(a.y, b.y) + PAINTED_ROAD_ELEVATION_OFFSET_M;
        addWall({
          kind: 'guardrail',
          ax: a.x + a.rx * s * railOff,
          az: a.z + a.rz * s * railOff,
          bx: b.x + b.rx * s * railOff,
          bz: b.z + b.rz * s * railOff,
          halfThick: 0.14,
          minY: baseY + 0.55,
          maxY: Math.max(a.y, b.y) + PAINTED_ROAD_ELEVATION_OFFSET_M + 0.90,
        });
      }
    }
  }

  // 4. OSM 林地樹快取（按圖塊 key 快取，與 PaintedMapLayer 完全一致）
  const tileTreeCache = new Map<string, CylinderOccluder[]>();
  const getTileTreeOccluders = (ix: number, iz: number, isNear: boolean): CylinderOccluder[] => {
    const key = `${ix},${iz}@${isNear ? 1 : 0}`;
    let cached = tileTreeCache.get(key);
    if (cached) return cached;
    if (!mapIndex) {
      cached = [];
      tileTreeCache.set(key, cached);
      return cached;
    }
    const list = selectPaintedTileTrees(mapIndex, ix, iz, carvedAt, heights.distToRouteSq, isNear, {
      occupied: roadside.occupied,
      sightline,
      clearForMountainSky: mountainRoad.hasMountain ? mountainRoad.clearForMountainSky : undefined,
      clearForVergeTree: vergeClearForTree,
      originEleM: adapted.originEleM,
    });
    cached = list.map((t) => ({
      kind: 'osm_tree',
      x: t.x,
      z: t.z,
      r: t.canopyRadius,
      minY: t.canopyMinY,
      maxY: t.canopyMaxY,
    }));
    tileTreeCache.set(key, cached);
    return cached;
  };

  // 5. 動態車流計畫與特寫違規情境
  const trafficPlan = mapIndex?.roads.length ? buildTrafficPlan(mapIndex, adapted) : null;
  const vignettes = mapIndex?.roads.length && !mountainRoad.isAlpine
    ? buildShotVignettes(adapted, cameraTrack, fps, mountainRoad.hasMountain, mapIndex, carvedAt)
    : [];

  const rideSeg = timeline.segments.find((s) => s.kind === 'ride')!;
  const finishSeg = timeline.segments.find((s) => s.kind === 'finish')!;
  // 評估範圍：片頭降落車手完全現身起（約 3.0s，introRiderAlpha >= 0.9）到 finish 開始前（涵蓋開場落點、所有特寫與團體拉升段）
  const startEvalFrame = params.frameRange?.[0] ?? Math.max(Math.round(fps * 3.0), rideSeg.startFrame - Math.round(fps * 2.6));
  const endEvalFrame = params.frameRange?.[1] ?? Math.min(cameraTrack.length - 1, finishSeg.startFrame - 1);

  const rows: FrameVisibilityRow[] = [];

  for (let f = startEvalFrame; f <= endEvalFrame; f++) {
    const cam = cameraTrack[f]!;
    // 鏡頭轉場雲層不計
    if (cam.clock.cloud > 0.15) continue;
    // 升空進入高空全覽（overview >= 0.25）後已非近距團體段
    if ((cam.overview ?? 0) >= 0.25) continue;
    if (cam.segment === 'intro' && cam.introRiderAlpha < 0.85) continue;

    const videoMs = (f / fps) * 1000;
    const riders =
      cam.sceneRiders ?? cam.trackingRiders ??
      alignPaintedRiders(
        adapted,
        evaluateMap3dRidersAtVideoMs(adapted, timeline, videoMs, cam.introRiderAlpha, riderEvalOpts),
        riderEvalOpts?.localTrailsById,
      );
    const visible = riders.filter((r) => r.active && r.opacity > 0.25);
    if (!visible.length) continue;

    const subject =
      (cam.subjectId ? visible.find((r) => r.id === cam.subjectId) : null) ?? visible[0]!;
    const mode: FrameVisibilityRow['mode'] =
      cam.segment === 'intro' ? 'intro' : cam.clock.tracking ? 'closeup' : 'group';

    const [ax, ay, az] = cam.position;
    const tx = cam.target[0];
    const tz = cam.target[2];

    // 騎乘段（含特寫與進場對焦）量測主角；坡頂特寫量測該槽位全體車手；片頭落點與升空團體段逐一量測每位可見車手並取最低可見比例
    const ridersToCheck: PaintedRiderState[] = cam.summitSpotlight
      ? (() => {
          const ids = new Set(cam.summitSpotlight.riders.map((r) => r.riderId));
          const list = visible.filter((r) => ids.has(r.id));
          return list.length ? list : [subject];
        })()
      : cam.segment === 'ride'
        ? [subject]
        : visible;
    // 收集此格附近活躍圖塊的 OSM 樹與 OSM 建物（涵蓋所有待檢車手）
    const activeTrees: CylinderOccluder[] = [];
    const activeBuildings: NonNullable<MapWorldIndex['buildings']> = [];
    if (mapIndex) {
      const aboveGround = Math.max(30, ay - carvedAt(ax, az));
      const radius = Math.max(850, Math.min(1800, aboveGround * 3.2 + 520));
      const tiles = tilesAround(tx, tz, radius).slice(0, paintedTileLimit(adapted.riders.length, mapIndex.buildings.length));
      let minX = ax;
      let maxX = ax;
      let minZ = az;
      let maxZ = az;
      for (const r of ridersToCheck) {
        if (r.worldX < minX) minX = r.worldX;
        if (r.worldX > maxX) maxX = r.worldX;
        if (r.worldZ < minZ) minZ = r.worldZ;
        if (r.worldZ > maxZ) maxZ = r.worldZ;
      }
      minX -= 10;
      maxX += 10;
      minZ -= 10;
      maxZ += 10;
      for (const tile of tiles) {
        const tMinX = tile.ix * MAP3D_TILE_SIZE_M;
        const tMaxX = tMinX + MAP3D_TILE_SIZE_M;
        const tMinZ = tile.iz * MAP3D_TILE_SIZE_M;
        const tMaxZ = tMinZ + MAP3D_TILE_SIZE_M;
        if (tMaxX < minX || tMinX > maxX || tMaxZ < minZ || tMinZ > maxZ) continue;
        const cx = tMinX + MAP3D_TILE_SIZE_M * 0.5;
        const cz = tMinZ + MAP3D_TILE_SIZE_M * 0.5;
        const isNear = Math.hypot(cx - tx, cz - tz) < PAINTED_FULL_TEXTURE_RADIUS_M + MAP3D_TILE_SIZE_M * 0.5;
        for (const oc of getTileTreeOccluders(tile.ix, tile.iz, isNear)) {
          if (oc.x + oc.r >= minX && oc.x - oc.r <= maxX && oc.z + oc.r >= minZ && oc.z - oc.r <= maxZ) {
            activeTrees.push(oc);
          }
        }
        const refs = mapIndex.tiles.get(tileId(tile.ix, tile.iz));
        if (refs) {
          for (const bi of refs.buildings) {
            const b = mapIndex.buildings[bi]!;
            if (b.maxX >= minX && b.minX <= maxX && b.maxZ >= minZ && b.minZ <= maxZ) {
              activeBuildings.push(b);
            }
          }
        }
      }
    }

    // 收集此格的動態車流與違規情境車輛
    const vehicleOccluders: CylinderOccluder[] = [];
    if ((cam.overview ?? 0) <= 0.35) {
      const riderPts = visible.map((r) => ({ x: r.worldX, z: r.worldZ }));
      const subPos: [number, number, number] = [subject.worldX, subject.worldY + 2.0, subject.worldZ];
      const vigVehs = vignettes.length
        ? evaluateVignettesAtFrame(vignettes, adapted, carvedAt, f, fps, riderPts, {
            mapIndex,
            waterBlocked: trafficPlan?.waterBlocked,
            cameraPos: cam.position,
            subjectPos: subPos,
          }).vehicles
        : [];
      const ambVehs = trafficPlan
        ? evaluateTrafficAtTime(trafficPlan, f / fps, carvedAt, riderPts, {
            focusXZ: [tx, tz],
            maxRadiusM: 185,
            maxVehicles: 44,
            cameraPos: cam.position,
            subjectPos: subPos,
          })
        : [];
      for (const v of [...vigVehs, ...ambVehs]) {
        const vh = v.kind === 'bus' ? 3.2 : v.kind === 'truck' ? 2.4 : v.kind === 'scooter' ? 1.5 : 1.65;
        vehicleOccluders.push({
          kind: `traffic_${v.kind}`,
          x: v.x,
          z: v.z,
          r: Math.max(v.widthM, v.lengthM * 0.45) * 0.65,
          minY: v.y,
          maxY: v.y + vh,
        });
      }
    }

    // 特寫段量測主角；片頭落點與團體段逐一量測每位可見車手並取最低可見比例（最嚴格）
    let worstRatio = 1;
    let worstVisible = 20;
    let worstTotal = 20;
    let worstId = subject.id;
    const worstBlockers = new Set<string>();

    for (const targetRider of ridersToCheck) {
      const headingSin = Math.sin(targetRider.sample.yaw);
      const headingCos = Math.cos(targetRider.sample.yaw);
      const alongSteps = [-0.62, -0.20, 0.20, 0.62];
      const heightSteps = [0.35, 0.72, 1.12, 1.50, 1.82];
      const totalPoints = alongSteps.length * heightSteps.length;
      let visiblePoints = 0;
      const blockers = new Set<string>();

      // 收集射線可能經過的格子
      const rayCyls: CylinderOccluder[] = [...activeTrees, ...vehicleOccluders];
      const rayWalls: WallSegmentOccluder[] = [];
      const seenCyl = new Set<CylinderOccluder>();
      const seenWall = new Set<WallSegmentOccluder>();
      const gx0 = bucket(Math.min(ax, targetRider.worldX) - 6);
      const gx1 = bucket(Math.max(ax, targetRider.worldX) + 6);
      const gz0 = bucket(Math.min(az, targetRider.worldZ) - 6);
      const gz1 = bucket(Math.max(az, targetRider.worldZ) + 6);
      for (let gx = gx0; gx <= gx1; gx++) {
        for (let gz = gz0; gz <= gz1; gz++) {
          const k = `${gx},${gz}`;
          for (const c of cylCells.get(k) ?? []) {
            if (!seenCyl.has(c)) {
              seenCyl.add(c);
              rayCyls.push(c);
            }
          }
          for (const w of wallCells.get(k) ?? []) {
            if (!seenWall.has(w)) {
              seenWall.add(w);
              rayWalls.push(w);
            }
          }
        }
      }

      for (const along of alongSteps) {
        const sx = targetRider.worldX + headingSin * along;
        const sz = targetRider.worldZ + headingCos * along;
        for (const h of heightSteps) {
          const sy = targetRider.worldY + h;
          let hitKind: string | null = null;

          for (const c of rayCyls) {
            if (rayHitsCylinder(ax, ay, az, sx, sy, sz, c)) {
              hitKind = c.kind;
              break;
            }
          }
          if (!hitKind) {
            for (const w of rayWalls) {
              if (rayHitsWall(ax, ay, az, sx, sy, sz, w)) {
                hitKind = w.kind;
                break;
              }
            }
          }
          // 地形阻擋檢查（沿射線抽樣 6 點）
          if (!hitKind) {
            for (const u of [0.15, 0.3, 0.45, 0.6, 0.75, 0.88]) {
              const px = ax + (sx - ax) * u;
              const py = ay + (sy - ay) * u;
              const pz = az + (sz - az) * u;
              if (carvedAt(px, pz) - 0.15 > py) {
                hitKind = 'terrain';
                break;
              }
            }
          }
          // OSM 建物
          if (!hitKind && activeBuildings.length > 0) {
            for (const u of [0.2, 0.4, 0.6, 0.8]) {
              const px = ax + (sx - ax) * u;
              const py = ay + (sy - ay) * u;
              const pz = az + (sz - az) * u;
              for (const b of activeBuildings) {
                if (px < b.minX || px > b.maxX || pz < b.minZ || pz > b.maxZ) continue;
                if (pointInRingXZ(px, pz, b.ring)) {
                  const topY = carvedAt(b.cx, b.cz) + b.heightM;
                  if (py < topY) {
                    hitKind = 'osm_building';
                    break;
                  }
                }
              }
              if (hitKind) break;
            }
          }

          if (hitKind) blockers.add(hitKind);
          else visiblePoints++;
        }
      }

      const ratio = visiblePoints / totalPoints;
      if (ratio < worstRatio || targetRider === ridersToCheck[0]) {
        worstRatio = ratio;
        worstVisible = visiblePoints;
        worstTotal = totalPoints;
        worstId = targetRider.id;
        worstBlockers.clear();
        for (const b of blockers) worstBlockers.add(b);
      }
    }

    rows.push({
      frame: f - (params.frameRange?.[0] ?? 0),
      timeSec: Number(((f - (params.frameRange?.[0] ?? 0)) / fps).toFixed(2)),
      segment: cam.segment,
      mode,
      subjectId: worstId,
      visibleRatio: Number(worstRatio.toFixed(4)),
      visiblePoints: worstVisible,
      totalPoints: worstTotal,
      blockers: [...worstBlockers].sort(),
    });
  }

  let minVisibleRatio = 1;
  let sumRatio = 0;
  let below85Count = 0;
  for (const r of rows) {
    if (r.visibleRatio < minVisibleRatio) minVisibleRatio = r.visibleRatio;
    sumRatio += r.visibleRatio;
    if (r.visibleRatio < 0.85) below85Count++;
  }
  const avgVisibleRatio = rows.length ? sumRatio / rows.length : 1;
  const worstRows = [...rows].sort((a, b) => a.visibleRatio - b.visibleRatio).slice(0, 15);

  const csvLines = [
    'frame,timeSec,segment,mode,subjectId,visibleRatio,visiblePoints,totalPoints,blockers',
    ...rows.map(
      (r) =>
        `${r.frame},${r.timeSec.toFixed(2)},${r.segment},${r.mode},${r.subjectId},${r.visibleRatio.toFixed(4)},${r.visiblePoints},${r.totalPoints},"${r.blockers.join(';')}"`,
    ),
  ];

  return {
    rows,
    totalEvaluated: rows.length,
    minVisibleRatio: Number(minVisibleRatio.toFixed(4)),
    avgVisibleRatio: Number(avgVisibleRatio.toFixed(4)),
    below85Count,
    worstRows,
    csv: csvLines.join('\n') + '\n',
  };
}
