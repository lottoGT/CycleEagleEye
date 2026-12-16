/**
 * 3D 地圖版的文字標籤版面（純函式，沒有 React、沒有 three）：
 * 1. 車手名牌（名字＋瓦數）：1080×1920 直式輸出時名字字高 ≥ 44 px、瓦數 ≥ 36 px；
 *    多位車手靠近時錯開，放不下就只留名字、再放不下往上下錯開；被跟拍對象永遠優先、永遠有瓦數。
 * 2. 沿線地名（RecapMapLabel）與場景地名（scene.places）：標在 3D 世界裡，錨在地面、拉一條細線到名字。
 *    同時最多 MAX_WORLD_LABELS 個、依種類／面積／離路線距離排優先、不互相重疊、不蓋住車手名牌與 HUD。
 * 3. 路名牌（RecapScene.roads）：貼在 3D 路線上的道路編號小牌子（台26、縣139…），與地名共用同一個排程。
 *
 * 停留時間（T-30-05，使用者：「出現又消失得太快，幾乎一閃即逝」）：每個顯示的標籤完整可讀（不透明）至少
 * WORLD_LABEL_MIN_READABLE_S 秒，淡入淡出各 WORLD_LABEL_FADE_S 秒。做法是整段預先排程：先算每個候選
 * 在每一格「放得下嗎」（在顯示範圍內、離邊緣夠遠、不蓋 HUD／車手名牌），只挑連續放得下 ≥ 最短時間的區段，
 * 再依優先序排進去（同時數量與互不重疊都以逐格的實際位置檢查）。放不滿的寧可不顯示，不閃。
 *
 * Remotion 逐格獨立渲染，所以「哪一格顯示哪些地名」要整段預先算好（planWorldLabels），不能靠上一格的狀態。
 */
import type { RecapMapLabel, RecapMapLabelKind, RecapScene } from '@cgel/shared';
import type { AdaptedPaintedScene, PaintedRiderState } from '../painted/sceneAdapter.js';
import { projectToScreen, type DroneCameraFrame } from '../shared/droneCamera.js';
import { BOARD_MAX_ROWS, DISTRICT_STRIP_GAP_PX, DISTRICT_STRIP_MAX_HEIGHT_PX, FINISH_BANNER_RECT, MINI_MAP_SIZE_PX, MINI_MAP_TOP_PX, hudRects, rectsOverlap, type Rect } from '../shared/hudLayout.js';
import { latLngToLocal } from './world.js';

export { FINISH_BANNER_RECT, hudRects, type Rect };

// ───────────────────────── 常數 ─────────────────────────

/** 車手名牌字級（px，1080×1920）：相對原版放大 ~1.4 倍，最小瓦數 50 px（720 寬下約 33 px） */
export const RIDER_NAME_FONT_PX = 62;
export const SUBJECT_NAME_FONT_PX = 68;
export const RIDER_POWER_FONT_PX = 50;
export const SUBJECT_POWER_FONT_PX = 56;
/** 車手名牌文字最大寬度（px，超過截斷加「…」） */
export const RIDER_NAME_MAX_TEXT_WIDTH_PX = 360;
/** 世界地名字級 */
export const WORLD_LABEL_FONT_PX = 60;
/** 世界地名文字最大寬度（px，超過截斷加「…」） */
export const WORLD_LABEL_MAX_TEXT_WIDTH_PX = 600;
/** 同時顯示的世界地名上限（景點多了不能擠滿畫面）、路名牌上限，以及兩者合計上限 */
export const MAX_WORLD_LABELS = 3;
export const MAX_ROAD_SIGNS = 2;
export const MAX_WORLD_ITEMS = 5;
/** 停留規格（秒）：完整可讀（不透明）至少這麼久，淡入、淡出各這麼久 */
export const WORLD_LABEL_MIN_READABLE_S = 2.5;
export const WORLD_LABEL_FADE_S = 0.4;
/** 單一標籤最長顯示多久（秒）：太長會佔著位子不讓別的出現 */
export const WORLD_LABEL_MAX_SHOW_S = 7;
/** 30 fps 下的格數（測試與舊程式用；實際排程用 labelFrames(fps)） */
export const WORLD_LABEL_FADE_FRAMES = 12;
export const WORLD_LABEL_MIN_RUN_FRAMES = 75 + 2 * WORLD_LABEL_FADE_FRAMES;
/** 錨點離顯示範圍邊緣的淡出係數至少要這麼高才算「放得下」（離邊太近的字會半透明，不算可讀） */
export const WORLD_LABEL_EDGE_MIN = 0.8;
/** 候選離鏡頭目標超過這個水平距離（公尺）就不必試著投影 */
const WORLD_LABEL_REACH_M = 7000;

export function labelFrames(fps: number): { fade: number; readable: number; minRun: number; maxRun: number } {
  const fade = Math.max(1, Math.round(WORLD_LABEL_FADE_S * fps));
  const readable = Math.ceil(WORLD_LABEL_MIN_READABLE_S * fps);
  return { fade, readable, minRun: readable + 2 * fade, maxRun: Math.round(WORLD_LABEL_MAX_SHOW_S * fps) };
}
/** 名字到地面錨點的細線長度（px） */
export const WORLD_LABEL_LEADER_PX = 56;

const overlaps = rectsOverlap;
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const smoothstep = (t: number) => {
  const c = clamp(t, 0, 1);
  return c * c * (3 - 2 * c);
};

/** 文字寬度估計：全形字約一個字級寬，半形約 0.62 */
export function textWidthPx(text: string, fontPx: number): number {
  let w = 0;
  for (const ch of text) w += ch.charCodeAt(0) > 0x2e80 ? fontPx : fontPx * 0.62;
  return w;
}

/** 寬度不夠時從字尾截斷並加「…」，至少保留 1 個字元 */
export function truncateTextToWidth(text: string, fontPx: number, maxWidthPx: number): string {
  if (textWidthPx(text, fontPx) <= maxWidthPx) return text;
  const ellW = textWidthPx('…', fontPx);
  const limit = Math.max(0, maxWidthPx - ellW);
  let out = '';
  let w = 0;
  for (const ch of text) {
    const cw = ch.charCodeAt(0) > 0x2e80 ? fontPx : fontPx * 0.62;
    if (out.length > 0 && w + cw > limit) break;
    out += ch;
    w += cw;
  }
  return out.length === text.length ? text : `${out}…`;
}

// ───────────────────────── 車手名牌 ─────────────────────────

export interface RiderLabelLayout {
  id: string;
  isSubject: boolean;
  /** 截斷後的顯示名字（不超出畫面） */
  displayName: string;
  /** 名牌中心下緣（車手頭上）的畫面座標 */
  x: number;
  y: number;
  showPower: boolean;
  nameFontPx: number;
  powerFontPx: number;
  box: Rect;
  opacity: number;
}

export interface RiderLabelOptions {
  width: number;
  height: number;
  /** 不能被名牌蓋住的 HUD（排行榜、小地圖、數據列、剖面）：非追蹤對象的名牌碰到就讓位（追蹤對象由鏡頭安全框保證不會在 HUD 底下） */
  obstacles?: readonly Rect[];
}

function riderBox(x: number, y: number, name: string, nameFontPx: number, power: string | null, powerFontPx: number): Rect {
  const w = Math.max(textWidthPx(name, nameFontPx), power ? textWidthPx(power, powerFontPx) : 0) + 52;
  const h = nameFontPx + 24 + (power ? powerFontPx + 8 : 0);
  return { x0: x - w / 2, x1: x + w / 2, y0: y - h, y1: y };
}

export function powerText(r: Pick<PaintedRiderState, 'powerW' | 'powerEstimated'>): string | null {
  return r.powerW !== null ? `⚡ ${Math.round(r.powerW)}W${r.powerEstimated ? ' 估' : ''}` : null;
}

/**
 * 車手名牌版面。被跟拍對象先排（名字＋瓦數）；其他人依離鏡頭由近到遠：
 * 先試名字＋瓦數 → 只有名字 → 名字往上錯開 → 往下錯開；都放不下就不畫名牌（車手的光點仍在）。
 */
export function layoutRiderLabels(
  riders: readonly PaintedRiderState[],
  cam: Pick<DroneCameraFrame, 'position' | 'target' | 'fov'>,
  subjectId: string | null,
  opts: RiderLabelOptions,
): RiderLabelLayout[] {
  const { width, height } = opts;
  const projected = riders
    .filter((r) => r.active && r.opacity >= 0.05)
    .map((r) => {
      const p = projectToScreen(cam, [r.worldX, r.worldY + 8, r.worldZ], width, height);
      return { r, p };
    });
  // 距離淡出（其他車手）從 2000 m 起、1200 m 內淡到 0.45；鏡頭俯角平、鏡頭離被跟拍對象較遠時（T-20261201-03：34° 時鏡高 1400 m 約 2500 m），
  // 起點跟著被跟拍對象的距離往後移（≥ 它的 1.15 倍），被跟拍對象本身不淡出也不會被距離上限濾掉
  const subjectDepth = projected.find(({ r }) => r.id === subjectId)?.p.depth ?? 0;
  const fadeFrom = Math.max(2000, subjectDepth * 1.15);
  const items = projected
    .filter(({ r, p }) => p.depth > 1 && (r.id === subjectId || p.depth < fadeFrom + 1200) && p.x > 60 && p.x < width - 60 && p.y > 300 && p.y < height - 340)
    .sort((a, b) => Number(b.r.id === subjectId) - Number(a.r.id === subjectId) || a.p.depth - b.p.depth || (a.r.id < b.r.id ? -1 : 1));

  const placed: RiderLabelLayout[] = [];
  const hits = (box: Rect) => placed.some((l) => overlaps(l.box, box));
  for (const { r, p } of items) {
    const isSubject = r.id === subjectId;
    const nameFont = isSubject ? SUBJECT_NAME_FONT_PX : RIDER_NAME_FONT_PX;
    const powerFont = isSubject ? SUBJECT_POWER_FONT_PX : RIDER_POWER_FONT_PX;
    const displayName = truncateTextToWidth(r.name, nameFont, RIDER_NAME_MAX_TEXT_WIDTH_PX);
    const power = powerText(r);
    const maxW = Math.max(textWidthPx(displayName, nameFont), power ? textWidthPx(power, powerFont) : 0) + 52;
    const marginX = Math.min(width / 2 - 24, maxW / 2 + 24);
    const x = clamp(p.x, marginX, width - marginX);
    const y0 = p.y - 30;
    const opacity = clamp(r.opacity * (isSubject ? 1 : clamp(1 - (p.depth - fadeFrom) / 1200, 0.45, 1)), 0, 1);
    const attempts: Array<{ dy: number; withPower: boolean }> = isSubject
      ? [{ dy: 0, withPower: true }]
      : [
          { dy: 0, withPower: true },
          { dy: 0, withPower: false },
          { dy: -(nameFont + 34), withPower: false },
          { dy: nameFont + 44, withPower: false },
        ];
    for (const a of attempts) {
      const showPower = a.withPower && power !== null;
      const box = riderBox(x, y0 + a.dy, displayName, nameFont, showPower ? power : null, powerFont);
      if (!isSubject && (hits(box) || (opts.obstacles ?? []).some((o) => overlaps(o, box)))) continue;
      placed.push({ id: r.id, isSubject, displayName, x, y: y0 + a.dy, showPower, nameFontPx: nameFont, powerFontPx: powerFont, box, opacity });
      break;
    }
  }
  return placed;
}

// ───────────────────────── 世界地名 ─────────────────────────

export type WorldLabelKind = RecapMapLabelKind | 'place';

export interface WorldLabelCandidate {
  key: string;
  name: string;
  kind: WorldLabelKind;
  /** 場景局部座標（公尺） */
  x: number;
  z: number;
  distM: number;
  priority: number;
}

const KIND_WEIGHT: Record<WorldLabelKind, number> = {
  place: 6,
  airport: 5.5,
  peak: 5,
  school: 4.5,
  government: 4.5,
  park: 4,
  greenway: 4,
  station: 3,
  hospital: 3,
  temple: 2.5,
  // 景點（T-30-05）：使用者要沿途看到景點（小南灣、白沙灣…），優先於學校與醫院這類，略低於場景地名
  attraction: 4.9,
  beach: 5.2,
  bay: 5.2,
  // 橋（T-20261202-01）：路線正在過的橋（server 只收路線真的走在橋上的，離路線 ≤ 30 m，所以沒有離路線距離的扣分）。
  // 5.4：高於山峰 5、海灘與海灣 5.2、景點 4.9，低於場景地名 6。使用者明確要求路過的橋要標；4.9 時 589 km（300 秒、
  // 名額很少）一座橋都沒被選上。景點常離路線數百公尺、被扣最多 1.5 分，橋離路線 ≤ 30 m 只扣約 0.1。
  bridge: 5.4,
};

/** 名稱的種類顏色（小圖示與細線） */
export const WORLD_LABEL_COLOR: Record<WorldLabelKind, string> = {
  place: '#ffffff',
  airport: '#8fd3ff',
  peak: '#ffc58a',
  school: '#ffe36e',
  government: '#ff9aa8',
  park: '#9cf0a0',
  greenway: '#6ff2cf',
  station: '#d3b8ff',
  hospital: '#ff8f8f',
  temple: '#ffcf7a',
  attraction: '#ffb3e6',
  beach: '#ffe9b0',
  bay: '#7fe0ff',
  // 橋：鋼藍灰，與白色的場景地名、淡黃的海灘、青色的海灣、粉色的景點都分得出來
  bridge: '#c9d6e3',
};

/** 優先順序：種類為主，面積（取對數）與離路線距離為輔 */
export function labelPriority(kind: WorldLabelKind, areaM2: number | null, offRouteM: number): number {
  const area = areaM2 !== null && areaM2 > 0 ? Math.min(1.2, Math.log10(areaM2 + 1) / 6) : 0;
  return KIND_WEIGHT[kind] + area - Math.min(1.5, offRouteM / 300);
}

/** 沿線地名＋場景地名（同名只留一個，場景地名優先）轉成候選 */
export function buildLabelCandidates(
  scene: Pick<RecapScene, 'places'>,
  labels: readonly RecapMapLabel[] | undefined,
  frame: Parameters<typeof latLngToLocal>[0],
): WorldLabelCandidate[] {
  const out: WorldLabelCandidate[] = [];
  const seen = new Set<string>();
  for (const pl of scene.places) {
    if (seen.has(pl.name)) continue;
    seen.add(pl.name);
    const loc = latLngToLocal(frame, pl.lat, pl.lng);
    out.push({ key: `p:${pl.name}:${Math.round(pl.distM)}`, name: pl.name, kind: 'place', x: loc.x, z: loc.z, distM: pl.distM, priority: KIND_WEIGHT.place + pl.priority / 100 });
  }
  for (const l of labels ?? []) {
    if (seen.has(l.name)) continue;
    seen.add(l.name);
    const loc = latLngToLocal(frame, l.lat, l.lng);
    out.push({ key: `m:${l.name}:${l.distM}`, name: l.name, kind: l.kind, x: loc.x, z: loc.z, distM: l.distM, priority: labelPriority(l.kind, l.areaM2, l.offRouteM) });
  }
  return out;
}

export interface WorldLabelPlacement {
  /** 地面錨點的畫面座標 */
  anchorX: number;
  anchorY: number;
  /** 名字方塊 */
  box: Rect;
  /** 畫面邊緣淡出係數 0–1 */
  edge: number;
  /**
   * 錨點在顯示範圍外（前方還沒到、或偏在左右）時，名字方塊「釘」在範圍邊緣等它進來，不畫細線與圓點，改畫朝向箭頭；
   * 影片裡鏡頭前進很快（長途 600–1900 m/s），錨點在範圍內只有 1–2 秒，不釘的話名字來不及讀完（T-30-05：每個標籤完整可讀 ≥ 2.5 秒）。
   * null = 錨點在範圍內，方塊跟著錨點走。
   */
  pinned: 'up' | 'left' | 'right' | null;
  /** 截斷後的顯示名稱 */
  displayName?: string;
}

/** 釘在邊緣的錨點最多可以偏離顯示範圍左右各這麼多 px（再遠就是真的不在畫面附近，不顯示） */
const PIN_SIDE_SLACK_PX = 380;
/** 釘住的方塊上緣比顯示範圍上緣再低這麼多 px（1080×1920：方塊上緣連同 PinArrow 箭頭都在兩行行政區條之下） */
const PIN_BOX_TOP_BELOW_ZONE_PX = MINI_MAP_TOP_PX + MINI_MAP_SIZE_PX + DISTRICT_STRIP_GAP_PX + DISTRICT_STRIP_MAX_HEIGHT_PX + 36 - 420;
/** 前方釘住的最大距離（公尺，沿視線深度） */
const PIN_MAX_DEPTH_M = 6500;
/**
 * 前方釘住的最大距離隨鏡頭到視線目標的距離放大（T-20261201-03）：俯角 34°、鏡高 1400 m 的長途鏡頭，離車手約 2500 m，
 * 前方 3–6 km 的地名離鏡頭 6.5–9 km；固定 6500 m 時 589 km 的地名從 16 個掉到 3 個、路名牌從 47 個掉到 2 個（量測）。
 * 短途（鏡頭離目標 < 1750 m）維持 6500 m。
 */
export const PIN_MAX_DEPTH_RATIO = 3.7;
export function pinMaxDepthM(cam: Pick<DroneCameraFrame, 'position' | 'target'>): number {
  const d = Math.hypot(cam.target[0] - cam.position[0], cam.target[1] - cam.position[1], cam.target[2] - cam.position[2]);
  return Math.max(PIN_MAX_DEPTH_M, d * PIN_MAX_DEPTH_RATIO);
}

/**
 * 把投影點放進顯示範圍：回傳方塊錨點（可能被夾到範圍邊緣）、是否釘住與邊緣淡出。
 * 方塊必須整個落在範圍內才算「不釘」，所以上緣的夾位置要加上方塊高度與引線。
 */
function pinIntoZone(
  p: { x: number; y: number; depth: number },
  zone: Rect,
  boxH: number,
  leaderPx: number,
  maxDepth: number,
): { x: number; y: number; pinned: WorldLabelPlacement['pinned']; edge: number } | null {
  if (p.depth <= 20 || p.depth > maxDepth) return null;
  if (p.y > zone.y1) return null; // 已經過了（往下方離開）：不釘，直接結束
  if (p.x < zone.x0 - PIN_SIDE_SLACK_PX || p.x > zone.x1 + PIN_SIDE_SLACK_PX) return null;
  // 釘住的方塊要放在左上排行榜與右上小地圖之下（HUD 最低到 y≈636），否則排程會因為壓到 HUD 而整段不顯示
  const minY = zone.y0 + PIN_BOX_TOP_BELOW_ZONE_PX + boxH + leaderPx;
  const y = Math.max(p.y, minY);
  const x = clamp(p.x, zone.x0, zone.x1);
  const pinned: WorldLabelPlacement['pinned'] = p.y < minY ? 'up' : p.x < zone.x0 ? 'left' : p.x > zone.x1 ? 'right' : null;
  // 只有下緣淡出（往下離開時）；上緣與左右是釘住，不需要淡出
  const edge = smoothstep((zone.y1 - p.y) / 70);
  return { x, y, pinned, edge };
}

/** 地名顯示範圍：錨點需落在這個框內（不含 HUD 與下方過橋名牌） */
export function worldLabelZone(width: number, height: number): Rect {
  return { x0: 110, x1: width - 110, y0: 420, y1: height - 468 };
}

/** 候選在這一格的畫面位置；不在顯示範圍內或在鏡頭後面回 null */
export function placeWorldLabel(
  c: WorldLabelCandidate,
  groundY: number,
  cam: Pick<DroneCameraFrame, 'position' | 'target' | 'fov'>,
  width: number,
  height: number,
): WorldLabelPlacement | null {
  const p = projectToScreen(cam, [c.x, groundY + 4, c.z], width, height);
  const displayName = truncateTextToWidth(c.name, WORLD_LABEL_FONT_PX, Math.min(WORLD_LABEL_MAX_TEXT_WIDTH_PX, width - 84));
  const w = textWidthPx(displayName, WORLD_LABEL_FONT_PX) + 40;
  const h = WORLD_LABEL_FONT_PX + 22;
  const q = pinIntoZone(p, worldLabelZone(width, height), h, WORLD_LABEL_LEADER_PX, pinMaxDepthM(cam));
  if (!q) return null;
  const x0 = clamp(q.x - w / 2, 24, width - 24 - w);
  const y1 = q.y - WORLD_LABEL_LEADER_PX;
  return { anchorX: q.x, anchorY: q.y, box: { x0, x1: x0 + w, y0: y1 - h, y1 }, edge: q.edge, pinned: q.pinned, displayName };
}

export interface PlannedWorldLabel {
  index: number;
  alpha: number;
}

// ───────────────────────── 路名牌 ─────────────────────────

export type RoadSignClass = 'national' | 'provincial' | 'county' | 'local';

export interface RoadSignCandidate {
  key: string;
  /** 牌子上的大字（道路編號縮寫，例如「台26」「縣139」「國3」）；沒有編號為 null（改用路名） */
  shield: string | null;
  /** 路名（OSM 原文）；沒有為 null。有編號時當作牌子上的小字，沒有編號時就是牌子的字 */
  name: string | null;
  roadClass: RoadSignClass;
  /** 場景局部座標（公尺）：路線上的一點 */
  x: number;
  z: number;
  distM: number;
  priority: number;
}

/** 路名牌顏色（依 roadClass）：國道綠、省道紅、縣道藍、其他灰藍 */
export const ROAD_SIGN_COLOR: Record<RoadSignClass, string> = {
  national: '#1f9d55',
  provincial: '#d6453d',
  county: '#2f6fd6',
  local: '#5b6a85',
};
export const ROAD_SIGN_SHIELD_FONT_PX = 76;
export const ROAD_SIGN_NAME_FONT_PX = 58;
/** 路名牌最大寬度（含編號與路名，超過截斷路名） */
export const ROAD_SIGN_MAX_BOX_WIDTH_PX = 760;
/** 牌子到路線錨點的細線長度（px，已含縮放前的基準） */
export const ROAD_SIGN_STEM_PX = 44;

/** 道路編號縮寫：「台26線」→「台26」、「國道3號」→「國3」、「縣道139」→「縣139」、「屏166」不變 */
export function shortRoadRef(ref: string | null): string | null {
  if (!ref) return null;
  let t = ref.trim();
  if (!t) return null;
  t = t.replace(/^國道/, '國').replace(/^縣道/, '縣').replace(/^鄉道/, '鄉').replace(/^省道/, '台');
  t = t.replace(/[線号號]$/u, '');
  return t.length > 0 ? t : null;
}

/** 牌子（含名字）的畫面大小（px），scale 是依距離的透視縮放 */
export function roadSignSize(c: Pick<RoadSignCandidate, 'shield' | 'name'>, scale: number): { w: number; h: number; shieldW: number } {
  const shieldW = c.shield ? textWidthPx(c.shield, ROAD_SIGN_SHIELD_FONT_PX * scale) + 36 * scale : 0;
  const nameFont = (c.shield ? ROAD_SIGN_NAME_FONT_PX : ROAD_SIGN_NAME_FONT_PX + 4) * scale;
  const nameW = c.name ? textWidthPx(c.name, nameFont) + 32 * scale : 0;
  const fontH = (c.shield ? ROAD_SIGN_SHIELD_FONT_PX : ROAD_SIGN_NAME_FONT_PX + 4) * scale;
  return { w: shieldW + nameW + 12 * scale, h: fontH + 24 * scale, shieldW };
}

/** 透視縮放：近大遠小，限制在 0.75–1.15（最遠字級仍 ≥ 43 px ≈ 720 寬下 29 px） */
export function roadSignScale(depthM: number): number {
  return clamp(1800 / Math.max(1, depthM), 0.75, 1.15);
}

export interface RoadSignPlacement extends WorldLabelPlacement {
  scale: number;
  shieldW: number;
  displayRoadName: string | null;
}

/** 路名牌在這一格的畫面位置（錨在路線上的點，牌子在錨點上方）；不在顯示範圍內回 null */
export function placeRoadSign(
  c: RoadSignCandidate,
  groundY: number,
  cam: Pick<DroneCameraFrame, 'position' | 'target' | 'fov'>,
  width: number,
  height: number,
): RoadSignPlacement | null {
  const p = projectToScreen(cam, [c.x, groundY + 1.5, c.z], width, height);
  // 釘住時用固定縮放（不跟深度變），否則牌子在邊緣會一邊釘住一邊忽大忽小
  const scale = roadSignScale(Math.min(p.depth, PIN_MAX_DEPTH_M));
  const shieldW = c.shield ? textWidthPx(c.shield, ROAD_SIGN_SHIELD_FONT_PX * scale) + 36 * scale : 0;
  const nameFont = (c.shield ? ROAD_SIGN_NAME_FONT_PX : ROAD_SIGN_NAME_FONT_PX + 4) * scale;
  const maxTotalW = Math.min(width - 48, ROAD_SIGN_MAX_BOX_WIDTH_PX * scale);
  const maxNameTextW = Math.max(nameFont * 2, maxTotalW - shieldW - 44 * scale);
  const displayRoadName = c.name ? truncateTextToWidth(c.name, nameFont, maxNameTextW) : null;
  const { w, h } = roadSignSize({ shield: c.shield, name: displayRoadName }, scale);
  const q = pinIntoZone(p, worldLabelZone(width, height), h, ROAD_SIGN_STEM_PX * scale, pinMaxDepthM(cam));
  if (!q) return null;
  const x0 = clamp(q.x - w / 2, 24, width - 24 - w);
  const y1 = q.y - ROAD_SIGN_STEM_PX * scale;
  return { anchorX: q.x, anchorY: q.y, box: { x0, x1: x0 + w, y0: y1 - h, y1 }, edge: q.edge, pinned: q.pinned, scale, shieldW, displayRoadName };
}

/**
 * 路線上的路名牌候選：每一段路在起點後一小段放一個（換路時出現），之後每隔 repeatEveryM 再放一個（同一條路重複提示）。
 * 沒有名字也沒有編號的段不會有（server 只輸出有名字或編號的路段，OSM 沒有就沒有，不猜）。
 */
export function buildRoadSignCandidates(
  roads: readonly { startDistM: number; endDistM: number; name: string | null; ref: string | null; roadClass: RoadSignClass }[] | undefined,
  locate: (distM: number) => { x: number; z: number },
  repeatEveryM: number,
): RoadSignCandidate[] {
  const out: RoadSignCandidate[] = [];
  for (const r of roads ?? []) {
    const shield = shortRoadRef(r.ref);
    const name = r.name?.trim() || null;
    if (!shield && !name) continue;
    const len = r.endDistM - r.startDistM;
    if (len < 120) continue; // 太短的路段（路口、橋）標了也來不及看
    const first = r.startDistM + Math.min(250, len * 0.25);
    for (let d = first, k = 0; d < r.endDistM - 80; d += Math.max(1500, repeatEveryM), k++) {
      const loc = locate(d);
      out.push({
        key: `r:${Math.round(r.startDistM)}:${k}`,
        shield,
        name,
        roadClass: r.roadClass,
        x: loc.x,
        z: loc.z,
        distM: d,
        // 換路的第一塊最優先；同一條路的重複牌子次之
        priority: k === 0 ? 10 : 8,
      });
    }
  }
  return out;
}

// ───────────────────────── 排程 ─────────────────────────

export interface PlanWorldLabelsInput {
  candidates: readonly WorldLabelCandidate[];
  /** 路名牌候選（與地名一起排程，互不重疊） */
  roadSigns?: readonly RoadSignCandidate[];
  /** 場景段的鏡頭（索引 = 影片格） */
  cameras: readonly Pick<DroneCameraFrame, 'position' | 'target' | 'fov'>[];
  /** 要規劃的格範圍 [fromFrame, toFrame) */
  fromFrame: number;
  toFrame: number;
  /** 這一格在場的車手（用來避開名牌與車手本人） */
  ridersAt: (frame: number) => { riders: readonly PaintedRiderState[]; subjectId: string | null };
  heightAt: (x: number, z: number) => number;
  width: number;
  height: number;
  fps?: number;
  /** 同時顯示的地名／路名牌／合計上限 */
  maxSimultaneous?: number;
  maxRoadSigns?: number;
  maxItems?: number;
  /** 排行榜的列數（決定左上要避開多大的範圍）；預設 BOARD_MAX_ROWS */
  boardRows?: number;
  /** 這一格行政區條的高度（px，0 = 沒有行政區條）；未提供時以兩行最大高度計算 */
  districtHeightAt?: (frame: number) => number;
  /** 這一格額外要避開的畫面範圍（例如終點橫幅） */
  extraObstacles?: (frame: number) => readonly Rect[];
}

export interface WorldOverlayPlan {
  /** 地名：每一格顯示哪些（index 是 candidates 的索引）與透明度 */
  labels: PlannedWorldLabel[][];
  /** 路名牌：同上（index 是 roadSigns 的索引） */
  roads: PlannedWorldLabel[][];
}

interface SchedItem {
  group: 'label' | 'road';
  priority: number;
  x: number;
  z: number;
  /** 在這一格的畫面方塊與邊緣係數；放不下回 null */
  place: (cam: Pick<DroneCameraFrame, 'position' | 'target' | 'fov'>) => { box: Rect; edge: number } | null;
}

/**
 * 整段預先排程：每一格顯示哪些地名與路名牌、透明度。
 * 1. 逐格算「放得下」：在顯示範圍內、離邊緣夠遠（edge ≥ WORLD_LABEL_EDGE_MIN）、不蓋 HUD／車手名牌／車手光點／額外障礙。
 * 2. 每個候選連續放得下的區段 ≥ minRun（完整可讀 2.5 s 加淡入淡出各 0.4 s）才可能顯示。
 * 3. 依優先序（地名與路名牌各自有同時數量上限，合計也有上限）排進去，同一格的方塊兩兩不重疊；
 *    排不進去（被擠掉、或剩下的連續區段不夠長）就不顯示：寧可少，不要閃。
 */
export function planWorldOverlays(input: PlanWorldLabelsInput): WorldOverlayPlan {
  const { candidates, cameras, fromFrame, toFrame, ridersAt, heightAt, width, height } = input;
  const fps = input.fps ?? 30;
  const { fade, minRun, maxRun } = labelFrames(fps);
  const capLabel = input.maxSimultaneous ?? MAX_WORLD_LABELS;
  const capRoad = input.maxRoadSigns ?? MAX_ROAD_SIGNS;
  const capAll = input.maxItems ?? MAX_WORLD_ITEMS;
  const boardRows = input.boardRows ?? BOARD_MAX_ROWS;
  const n = Math.max(0, toFrame - fromFrame);

  const items: SchedItem[] = [];
  const itemOfLabel: number[] = [];
  const itemOfRoad: number[] = [];
  candidates.forEach((c, i) => {
    const gy = heightAt(c.x, c.z);
    itemOfLabel[i] = items.length;
    items.push({
      group: 'label',
      priority: c.priority,
      x: c.x,
      z: c.z,
      place: (cam) => {
        const pl = placeWorldLabel(c, gy, cam, width, height);
        return pl ? { box: pl.box, edge: pl.edge } : null;
      },
    });
  });
  (input.roadSigns ?? []).forEach((c, i) => {
    const gy = heightAt(c.x, c.z);
    itemOfRoad[i] = items.length;
    items.push({
      group: 'road',
      priority: c.priority,
      x: c.x,
      z: c.z,
      place: (cam) => {
        const pl = placeRoadSign(c, gy, cam, width, height);
        return pl ? { box: pl.box, edge: pl.edge } : null;
      },
    });
  });

  // 1. 逐格放得下的方塊（只留 edge 夠高、沒被障礙擋住的）
  const boxes: Array<Map<number, Rect>> = items.map(() => new Map());
  for (let f = fromFrame; f < toFrame; f++) {
    const cam = cameras[Math.min(cameras.length - 1, Math.max(0, f))]!;
    const { riders, subjectId } = ridersAt(f);
    const hud = input.districtHeightAt ? hudRects(width, height, boardRows, input.districtHeightAt(f)) : hudRects(width, height, boardRows);
    const obstacles: Rect[] = [...hud, ...(input.extraObstacles?.(f) ?? []), ...layoutRiderLabels(riders, cam, subjectId, { width, height, obstacles: hud }).map((l) => l.box)];
    for (const r of riders) {
      if (!r.active) continue;
      const p = projectToScreen(cam, [r.worldX, r.worldY + 2, r.worldZ], width, height);
      if (p.depth > 1) obstacles.push({ x0: p.x - 40, x1: p.x + 40, y0: p.y - 40, y1: p.y + 40 });
    }
    const tx = cam.target[0];
    const tz = cam.target[2];
    for (let k = 0; k < items.length; k++) {
      const it = items[k]!;
      if (Math.abs(it.x - tx) > WORLD_LABEL_REACH_M || Math.abs(it.z - tz) > WORLD_LABEL_REACH_M) continue;
      const pl = it.place(cam);
      if (!pl || pl.edge < WORLD_LABEL_EDGE_MIN) continue;
      if (obstacles.some((o) => overlaps(o, pl.box))) continue;
      boxes[k]!.set(f - fromFrame, pl.box);
    }
  }

  // 2.–3. 排程
  const order = items.map((_, k) => k).sort((a, b) => items[b]!.priority - items[a]!.priority || a - b);
  const shown: Array<Array<{ k: number; box: Rect }>> = Array.from({ length: n }, () => []);
  const sched: Array<{ k: number; start: number; end: number }> = [];
  for (const k of order) {
    const it = items[k]!;
    const cap = it.group === 'label' ? capLabel : capRoad;
    const frames = [...boxes[k]!.keys()].sort((a, b) => a - b);
    if (frames.length < minRun) continue;
    // 連續放得下的區段
    const runs: Array<[number, number]> = [];
    let rs = frames[0]!;
    let prevF = rs;
    for (let j = 1; j <= frames.length; j++) {
      const f = frames[j];
      if (f !== undefined && f === prevF + 1) {
        prevF = f;
        continue;
      }
      runs.push([rs, prevF]);
      if (f !== undefined) {
        rs = f;
        prevF = f;
      }
    }
    for (const [a, b] of runs) {
      if (b - a + 1 < minRun) continue;
      // 這一段裡，與已排好的不衝突（數量上限、方塊重疊）的最長連續區段
      let best: [number, number] | null = null;
      let curStart = -1;
      const last = Math.min(b, a + maxRun * 4);
      for (let f = a; f <= last + 1; f++) {
        let ok = false;
        if (f <= last) {
          const box = boxes[k]!.get(f)!;
          const here = shown[f]!;
          const sameGroup = here.filter((h) => items[h.k]!.group === it.group).length;
          ok = sameGroup < cap && here.length < capAll && !here.some((h) => overlaps(h.box, box));
        }
        if (ok) {
          if (curStart < 0) curStart = f;
        } else if (curStart >= 0) {
          if (!best || f - 1 - curStart > best[1] - best[0]) best = [curStart, f - 1];
          curStart = -1;
        }
      }
      if (!best || best[1] - best[0] + 1 < minRun) continue;
      const start = best[0];
      const end = Math.min(best[1], start + maxRun - 1);
      for (let f = start; f <= end; f++) shown[f]!.push({ k, box: boxes[k]!.get(f)! });
      sched.push({ k, start, end });
      break; // 一個候選只顯示一次
    }
  }

  const labels: PlannedWorldLabel[][] = Array.from({ length: n }, () => []);
  const roads: PlannedWorldLabel[][] = Array.from({ length: n }, () => []);
  for (const { k, start, end } of sched) {
    const it = items[k]!;
    const target = it.group === 'label' ? labels : roads;
    const index = it.group === 'label' ? itemOfLabel.indexOf(k) : itemOfRoad.indexOf(k);
    for (let f = start; f <= end; f++) {
      const alpha = clamp(Math.min((f - start + 1) / fade, (end - f + 1) / fade, 1), 0, 1);
      if (alpha > 0.01) target[f]!.push({ index, alpha });
    }
  }
  return { labels, roads };
}

/** 只有地名的規劃（舊介面） */
export function planWorldLabels(input: PlanWorldLabelsInput): PlannedWorldLabel[][] {
  return planWorldOverlays(input).labels;
}

export interface LabelDwellStats {
  /** 顯示過的標籤（每個連續顯示區段算一個） */
  count: number;
  /** 每個區段的總顯示秒數（含淡入淡出）與完整可讀秒數（alpha ≥ 0.95）的中位數、最小值 */
  totalMedianS: number;
  totalMinS: number;
  readableMedianS: number;
  readableMinS: number;
  /** 完整可讀不到 minReadableS 的區段數（規格要 0） */
  shortCount: number;
}

/** 量測用：從規劃結果算每個標籤的停留秒數 */
export function labelDwellStats(plan: readonly (readonly PlannedWorldLabel[])[], fps: number, minReadableS = WORLD_LABEL_MIN_READABLE_S): LabelDwellStats {
  const runs = new Map<number, Array<{ total: number; readable: number; last: number }>>();
  plan.forEach((frame, i) => {
    for (const l of frame) {
      const list = runs.get(l.index) ?? [];
      const cur = list[list.length - 1];
      if (cur && cur.last === i - 1) {
        cur.total++;
        cur.last = i;
        if (l.alpha >= 0.95) cur.readable++;
      } else list.push({ total: 1, readable: l.alpha >= 0.95 ? 1 : 0, last: i });
      runs.set(l.index, list);
    }
  });
  const all = [...runs.values()].flat();
  const med = (v: number[]) => {
    if (v.length === 0) return 0;
    const s = [...v].sort((a, b) => a - b);
    const m = s.length >> 1;
    return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
  };
  const tot = all.map((r) => r.total / fps);
  const rd = all.map((r) => r.readable / fps);
  return {
    count: all.length,
    totalMedianS: med(tot),
    totalMinS: tot.length ? Math.min(...tot) : 0,
    readableMedianS: med(rd),
    readableMinS: rd.length ? Math.min(...rd) : 0,
    shortCount: rd.filter((r) => r < minReadableS - 1e-9).length,
  };
}
