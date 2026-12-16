/**
 * 手繪版宗教場所名牌版面（純函式，不依賴 React／DOM）：
 * - 無名宗教場所不顯示名牌（只畫 3D 模型）。
 * - 有名字者沿用 `shared/hudLayout` 與車手名牌的避讓規則，不蓋住 HUD、地名大字、車手本人與車手名牌。
 */
import type { RecapSceneFeature } from '@cgel/shared';
import { projectToScreen, type DroneCameraFrame } from '../shared/droneCamera.js';
import { HUD_SIDE_PX, inflateRect, rectsOverlap, riderLabelRect, statsRect, type Rect } from '../shared/hudLayout.js';
import { sampleTerrainHeight } from '../toon/routeMath.js';
import type { AdaptedPaintedScene } from './sceneAdapter.js';

export type WorshipPlaceKind = 'temple' | 'church' | 'place_of_worship';

export function isWorshipPlaceKind(kind: string): kind is WorshipPlaceKind {
  return kind === 'temple' || kind === 'church' || kind === 'place_of_worship';
}

export interface WorshipPlaceLabel {
  key: string;
  name: string;
  kind: WorshipPlaceKind;
  x: number;
  y: number;
  box: Rect;
  opacity: number;
  camDist: number;
}

export const MAX_WORSHIP_LABELS = 2;
const WORSHIP_LABEL_FONT_PX = 28;
const WORSHIP_LABEL_MAX_TEXT_WIDTH_PX = 250;
const WORSHIP_LABEL_MAX_DIST_M = 240;
const WORSHIP_LABEL_FADE_START_M = 170;

function estTextWidthPx(text: string, fontPx: number): number {
  let w = 0;
  for (const ch of text) w += ch.charCodeAt(0) > 0x2e80 ? fontPx : fontPx * 0.6;
  return w;
}

export function truncateWorshipName(text: string, fontPx = WORSHIP_LABEL_FONT_PX, maxW = WORSHIP_LABEL_MAX_TEXT_WIDTH_PX): string {
  if (estTextWidthPx(text, fontPx) <= maxW) return text;
  const ellW = estTextWidthPx('…', fontPx);
  const limit = Math.max(0, maxW - ellW);
  let out = '';
  let w = 0;
  for (const ch of text) {
    const cw = ch.charCodeAt(0) > 0x2e80 ? fontPx : fontPx * 0.6;
    if (out.length > 0 && w + cw > limit) break;
    out += ch;
    w += cw;
  }
  return out.length === text.length ? text : `${out}…`;
}

/** 建立手繪版畫面不可遮擋的 HUD 與避讓矩形清單（沿用 hudLayout 座標幾何） */
export function paintedHudObstacles(width: number, height: number, hasActivePlaceTitle: boolean): Rect[] {
  const obstacles: Rect[] = [
    statsRect(width),
    // Painted 上方標題列與海拔進度卡
    { x0: HUD_SIDE_PX, y0: 34, x1: width - HUD_SIDE_PX, y1: 315 },
    // Painted 右下金色彗星小地圖
    { x0: width - 370, y0: height - 390, x1: width, y1: height },
  ];
  if (hasActivePlaceTitle) {
    obstacles.push({ x0: 0, y0: height * 0.3, x1: width, y1: height * 0.56 });
  }
  return obstacles;
}

export interface WorshipLabelLayoutOpts {
  width: number;
  height: number;
  globalOpacity: number;
  hasActivePlaceTitle: boolean;
  /** 已放置的車手名牌佔用框 */
  riderLabelBoxes: readonly Rect[];
  /** 畫面上活躍車手的世界座標（防止蓋住車手與頭頂預留空間） */
  activeRiderPositions: ReadonlyArray<{ worldX: number; worldY: number; worldZ: number }>;
  /** 可選：若場地有建物高度可傳入，預設取地形高＋7 m */
  anchorHeightAt?: (x: number, z: number) => number;
}

/** 計算目前畫面上要顯示的宗教場所名牌（只收有名字的，且嚴格避讓 HUD 與車手名牌） */
export function layoutWorshipPlaceLabels(
  adapted: Pick<AdaptedPaintedScene, 'features' | 'originLat' | 'originLng' | 'metersPerDegLat' | 'metersPerDegLng' | 'nearTerrain'>,
  camPose: Pick<DroneCameraFrame, 'position' | 'target' | 'fov'>,
  opts: WorshipLabelLayoutOpts,
): WorshipPlaceLabel[] {
  const { width, height, globalOpacity } = opts;
  if (globalOpacity <= 0.01) return [];

  const obstacles: Rect[] = [
    ...paintedHudObstacles(width, height, opts.hasActivePlaceTitle),
    ...opts.riderLabelBoxes.map((b) => inflateRect(b, 14)),
  ];

  // 預留每個活躍車手身體與頭頂安全框（沿用 hudLayout.riderLabelRect）
  for (const r of opts.activeRiderPositions) {
    const p = projectToScreen(camPose, [r.worldX, r.worldY + 1.5, r.worldZ], width, height);
    if (p.depth > 1) {
      obstacles.push(riderLabelRect(p.x, p.y, 120, 95));
    }
  }

  // 只收有名稱且種類屬於宗教場所的物件，依名稱去重（60 m 內同名只取一個）
  const named: Array<{ f: RecapSceneFeature; kind: WorshipPlaceKind; name: string; x: number; z: number }> = [];
  for (const f of adapted.features) {
    if (!isWorshipPlaceKind(f.kind)) continue;
    const name = f.name?.trim() ?? '';
    if (!name) continue;
    if (Math.abs(f.sideM) > 180) continue;
    const x = (f.lng - adapted.originLng) * adapted.metersPerDegLng;
    const z = -(f.lat - adapted.originLat) * adapted.metersPerDegLat;
    if (named.some((p) => p.name === name && Math.hypot(p.x - x, p.z - z) < 60)) continue;
    named.push({ f, kind: f.kind, name, x, z });
  }

  if (named.length === 0) return [];

  const candidates: Array<{
    key: string;
    name: string;
    kind: WorshipPlaceKind;
    sx: number;
    sy: number;
    camDist: number;
    opacity: number;
    w: number;
    h: number;
  }> = [];

  for (const item of named) {
    const dxT = item.x - camPose.target[0];
    const dzT = item.z - camPose.target[2];
    if (Math.hypot(dxT, dzT) > WORSHIP_LABEL_MAX_DIST_M) continue;

    const y = opts.anchorHeightAt
      ? opts.anchorHeightAt(item.x, item.z)
      : sampleTerrainHeight(adapted.nearTerrain, item.x, item.z) + (item.f.heightM ?? 7) + 4.5;
    const proj = projectToScreen(camPose, [item.x, y, item.z], width, height);
    if (proj.depth <= 1 || proj.depth > WORSHIP_LABEL_MAX_DIST_M + 80) continue;

    const displayName = truncateWorshipName(item.name);
    const w = estTextWidthPx(displayName, WORSHIP_LABEL_FONT_PX) + 34;
    const h = WORSHIP_LABEL_FONT_PX + 18;
    if (proj.x < 24 || proj.x > width - 24 || proj.y - h < 280 || proj.y > height - 90) continue;
    const sx = Math.max(24 + w / 2, Math.min(width - 24 - w / 2, proj.x));

    const fade =
      proj.depth <= WORSHIP_LABEL_FADE_START_M
        ? 1
        : Math.max(0, 1 - (proj.depth - WORSHIP_LABEL_FADE_START_M) / (WORSHIP_LABEL_MAX_DIST_M + 80 - WORSHIP_LABEL_FADE_START_M));
    const opacity = globalOpacity * fade;
    if (opacity <= 0.05) continue;

    candidates.push({
      key: `${item.kind}:${item.name}:${Math.round(item.f.distM)}`,
      name: displayName,
      kind: item.kind,
      sx,
      sy: proj.y,
      camDist: proj.depth,
      opacity,
      w,
      h,
    });
  }

  candidates.sort((a, b) => a.camDist - b.camDist || a.key.localeCompare(b.key));

  const placed: WorshipPlaceLabel[] = [];
  for (const c of candidates) {
    if (placed.length >= MAX_WORSHIP_LABELS) break;
    const box: Rect = { x0: c.sx - c.w / 2, y0: c.sy - c.h, x1: c.sx + c.w / 2, y1: c.sy };
    const blockedByObstacle = obstacles.some((o) => rectsOverlap(box, o));
    const blockedBySelf = placed.some((p) => rectsOverlap(box, inflateRect(p.box, 14)));
    if (blockedByObstacle || blockedBySelf) continue;

    placed.push({
      key: c.key,
      name: c.name,
      kind: c.kind,
      x: c.sx,
      y: c.sy,
      box,
      opacity: c.opacity,
      camDist: c.camDist,
    });
  }
  return placed;
}
