/**
 * 紀念影片手繪風：路人加油團擺放、停留點偵測、舉牌選字與低多邊形幾何（純函式）。
 *
 * 規則：
 * - 加油團只出現在真實發生的位置：起點、終點，以及車手實際在同一位置停留超過 3 分鐘的地方；
 *   絕不在沒事發生的路段隨機擺放。
 * - 每處 3–8 位路人（依參加人數調整），站於路面外路旁（距路線中心 ≥ 6.2 m），絕不擋住車手。
 * - 舉牌文字採固定種子可重現，車手名字牌優先放在該車手停留或經過的位置；
 *   不含車手以外的真實人名或品牌商標。
 */
import * as THREE from 'three';
import { createRng } from '../toon/prng.js';
import { sampleRouteAtDistance, sampleTerrainHeight } from '../toon/routeMath.js';
import { FONT_SANS, PAINTED_ROAD_HALF_WIDTH_M, PAINTED_ROUTE_TANGENT_WINDOW_M } from './constants.js';
import type { AdaptedPaintedScene, AdaptedRiderTrack } from './sceneAdapter.js';
import { mergeColoredParts } from './streetFurniture.js';

/** 判定車手實際停留的最小時間（3 分鐘） */
export const CHEER_STOP_MIN_DURATION_MS = 3 * 60_000;
/** 同一停留點允許的 GPS 飄移半徑（公尺） */
export const CHEER_STOP_MAX_RADIUS_M = 35;
/** 連續兩筆軌跡若間隔超過此時間（60 分鐘）視為資料斷線，不計入連續停留 */
export const CHEER_STOP_MAX_POINT_GAP_MS = 60 * 60_000;
/** 與起點／終點距離小於此值（公尺）的停留點併回起終點，不重複放加油團 */
export const CHEER_STOP_ENDPOINT_EXCLUSION_M = 80;
/** 相距小於此值（公尺）的多筆停留合併成同一處加油團 */
export const CHEER_STOP_MERGE_DIST_M = 80;
/** 路人站立距路線中心的最小橫向距離（公尺），確保完全在路面柏油與路肩之外 */
export const CHEER_MIN_SIDE_OFFSET_M = PAINTED_ROAD_HALF_WIDTH_M + 1.8;

/** 使用者指定與同風格趣味舉牌標語（不含真實人名與品牌商標） */
export const CHEER_SLOGAN_POOL: readonly string[] = [
  'Allez!',
  '齁～',
  'Taiwan No.1',
  'KissMe',
  '加油！',
  '衝啊～',
  '腿還在嗎',
  '前面有雞排',
  '別下車！',
  '再撐一下',
  '帥爆了！',
  // 車友常見騙人用語（使用者 2026-12-22 指定前兩句）
  '轉個彎就到了',
  '後面沒坡了',
  '快到了快到了',
  '最後一個坡',
  '前面都平的',
];

export type CheerSpotKind = 'start' | 'stop' | 'finish';
export type CheerActionKind = 'sign' | 'flag' | 'wave' | 'jump';

export interface CheerCrowdSpot {
  id: string;
  kind: CheerSpotKind;
  distM: number;
  /** 實際在此停留超過 3 分鐘的車手 ID（僅 stop 會有） */
  stoppedRiderIds: string[];
  /** 軌跡有經過此處的車手 ID（用於優先配對車手名字牌） */
  passingRiderIds: string[];
}

export interface CheerSpectatorPlacement {
  id: string;
  spotId: string;
  spotKind: CheerSpotKind;
  x: number;
  y: number;
  z: number;
  distM: number;
  sideM: number;
  facingYaw: number;
  scale: number;
  action: CheerActionKind;
  shirtColor: string;
  flagColor: string;
  phase: number;
  signText: string | null;
  signStyleIdx: number;
}

const SHIRT_PALETTE = [
  '#f97316', // 暖橘
  '#ef4444', // 珊瑚紅
  '#eab308', // 陽光黃
  '#10b981', // 薄荷綠
  '#0ea5e9', // 天空藍
  '#8b5cf6', // 薰衣草紫
  '#ec4899', // 莓果粉
  '#14b8a6', // 海青
] as const;

const FLAG_PALETTE = ['#fbbf24', '#fb7185', '#38bdf8', '#4ade80', '#f97316', '#f472b6'] as const;

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function hashString(input: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h || 1;
}

/** 計算單處加油團路人數（3–8 人，隨參加人數調整） */
export function cheerCrowdSizeForRiders(riderCount: number, kind: CheerSpotKind): number {
  const base = Math.round(3 + Math.max(1, riderCount) * 0.65);
  const bonus = kind === 'finish' ? 1 : 0;
  return clamp(base + bonus, 3, 8);
}

/**
 * 從車手實際軌跡偵測「同一位置停留超過 3 分鐘」的停留點，並結合起點與終點產出加油團位置。
 * 不會在沒有停留的中間路段隨機產生加油團。
 */
export function detectCheerCrowdSpots(
  adapted: Pick<AdaptedPaintedScene, 'totalRouteDistM' | 'riders'>,
): CheerCrowdSpot[] {
  const totalDistM = adapted.totalRouteDistM;
  if (totalDistM < 20) return [];

  const rawStops: Array<{ distM: number; riderId: string; durationMs: number }> = [];

  for (const rider of adapted.riders) {
    const pts = rider.points;
    if (pts.length < 2) continue;

    let i = 0;
    while (i < pts.length - 1) {
      const anchor = pts[i]!;
      let j = i + 1;
      let sumDist = anchor.distM;
      let count = 1;

      while (j < pts.length) {
        const prev = pts[j - 1]!;
        const cur = pts[j]!;
        if (cur.t - prev.t > CHEER_STOP_MAX_POINT_GAP_MS) break;
        const moveM = Math.hypot(cur.x - anchor.x, cur.z - anchor.z);
        if (moveM > CHEER_STOP_MAX_RADIUS_M) break;
        sumDist += cur.distM;
        count++;
        j++;
      }

      const endPt = pts[j - 1]!;
      const durationMs = endPt.t - anchor.t;
      if (durationMs >= CHEER_STOP_MIN_DURATION_MS) {
        const avgDistM = clamp(sumDist / count, 0, totalDistM);
        rawStops.push({ distM: avgDistM, riderId: rider.riderId, durationMs });
        i = j;
      } else {
        i++;
      }
    }
  }

  // 排除靠近起終點的停留，並將相距 ≤ CHEER_STOP_MERGE_DIST_M 的停留合併為同一處加油團
  const midStops = rawStops
    .filter(
      (s) =>
        s.distM >= CHEER_STOP_ENDPOINT_EXCLUSION_M &&
        s.distM <= totalDistM - CHEER_STOP_ENDPOINT_EXCLUSION_M,
    )
    .sort((a, b) => a.distM - b.distM);

  const mergedStops: Array<{ distM: number; weight: number; stoppedRiderIds: Set<string> }> = [];
  for (const s of midStops) {
    const last = mergedStops[mergedStops.length - 1];
    if (last && Math.abs(s.distM - last.distM) <= CHEER_STOP_MERGE_DIST_M) {
      last.distM = (last.distM * last.weight + s.distM) / (last.weight + 1);
      last.weight++;
      last.stoppedRiderIds.add(s.riderId);
    } else {
      mergedStops.push({ distM: s.distM, weight: 1, stoppedRiderIds: new Set([s.riderId]) });
    }
  }

  const riderPassesDist = (rider: AdaptedRiderTrack, distM: number, kind: CheerSpotKind): boolean => {
    if (rider.points.length === 0) return false;
    const minD = Math.min(...rider.points.map((p) => p.distM));
    const maxD = Math.max(...rider.points.map((p) => p.distM));
    if (kind === 'start') return minD <= Math.max(200, distM + 120);
    if (kind === 'finish') return maxD >= Math.max(0, totalDistM - 250);
    return minD <= distM + 60 && maxD >= distM - 60;
  };

  const spots: CheerCrowdSpot[] = [];

  const startDistM = Math.min(22, totalDistM * 0.05);
  spots.push({
    id: 'cheer-start',
    kind: 'start',
    distM: startDistM,
    stoppedRiderIds: [],
    passingRiderIds: adapted.riders
      .filter((r) => riderPassesDist(r, startDistM, 'start'))
      .map((r) => r.riderId),
  });

  mergedStops.forEach((st, idx) => {
    const d = Math.round(st.distM * 10) / 10;
    spots.push({
      id: `cheer-stop-${idx}`,
      kind: 'stop',
      distM: d,
      stoppedRiderIds: [...st.stoppedRiderIds],
      passingRiderIds: adapted.riders
        .filter((r) => st.stoppedRiderIds.has(r.riderId) || riderPassesDist(r, d, 'stop'))
        .map((r) => r.riderId),
    });
  });

  const finishDistM = Math.max(0, totalDistM - 12);
  spots.push({
    id: 'cheer-finish',
    kind: 'finish',
    distM: finishDistM,
    stoppedRiderIds: [],
    passingRiderIds: adapted.riders
      .filter((r) => riderPassesDist(r, finishDistM, 'finish'))
      .map((r) => r.riderId),
  });

  return spots;
}

/** 格式化車手名字加油牌（保留原名，短名補上「加油！」讓字面更飽滿） */
export function formatRiderCheerSign(riderName: string): string {
  const clean = riderName.trim().slice(0, 10);
  if (!clean) return '加油！';
  return clean.length <= 4 ? `${clean} 加油！` : `${clean}!`;
}

/**
 * 為單一加油點以固定種子挑選出不重複的舉牌文字。
 * - 優先放入在此處停留或經過的車手名字牌（每點 1–2 張），其餘從指定惡搞趣味標語池抽取。
 */
export function pickCheerSignTexts(
  spot: Pick<CheerCrowdSpot, 'id' | 'kind' | 'stoppedRiderIds' | 'passingRiderIds'>,
  riders: ReadonlyArray<{ riderId: string; name: string }>,
  signCount: number,
  seed: number,
): string[] {
  if (signCount <= 0) return [];
  const rng = createRng(seed ^ hashString(spot.id));
  const riderById = new Map(riders.map((r) => [r.riderId, r.name.trim()]));

  // 候選車手優先順序：在此停留者 > 經過此處者
  const prioritizedIds: string[] = [];
  for (const id of spot.stoppedRiderIds) {
    if (riderById.get(id) && !prioritizedIds.includes(id)) prioritizedIds.push(id);
  }
  const passingRest = spot.passingRiderIds.filter(
    (id) => Boolean(riderById.get(id)) && !prioritizedIds.includes(id),
  );
  // 對經過者做固定種子洗牌，讓不同站點舉起不同隊友的名字
  for (let i = passingRest.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [passingRest[i], passingRest[j]] = [passingRest[j]!, passingRest[i]!];
  }
  prioritizedIds.push(...passingRest);

  const out: string[] = [];
  const maxRiderSigns = signCount >= 3 ? Math.min(2, prioritizedIds.length) : Math.min(1, prioritizedIds.length);
  for (let i = 0; i < maxRiderSigns && out.length < signCount; i++) {
    const name = riderById.get(prioritizedIds[i]!)!;
    const label = formatRiderCheerSign(name);
    if (!out.includes(label)) out.push(label);
  }

  // 標語池固定種子洗牌後補齊剩餘牌數
  const pool = [...CHEER_SLOGAN_POOL];
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [pool[i], pool[j]] = [pool[j]!, pool[i]!];
  }
  for (const slogan of pool) {
    if (out.length >= signCount) break;
    if (!out.includes(slogan)) out.push(slogan);
  }

  return out;
}

/** 產出整條路線的所有路人加油團擺放位置（固定種子可重現） */
export function buildCheerCrowdPlacements(
  adapted: Pick<AdaptedPaintedScene, 'route' | 'totalRouteDistM' | 'riders' | 'nearTerrain'>,
  baseSeed = 20261222,
): { spots: CheerCrowdSpot[]; spectators: CheerSpectatorPlacement[] } {
  const spots = detectCheerCrowdSpots(adapted);
  if (spots.length === 0 || adapted.route.length < 2) {
    return { spots: [], spectators: [] };
  }

  const spectators: CheerSpectatorPlacement[] = [];
  const riderList = adapted.riders.map((r) => ({ riderId: r.riderId, name: r.name }));

  for (let sIdx = 0; sIdx < spots.length; sIdx++) {
    const spot = spots[sIdx]!;
    const spotSeed = baseSeed ^ hashString(`${spot.id}:${Math.round(spot.distM)}`);
    const rng = createRng(spotSeed);
    const count = cheerCrowdSizeForRiders(adapted.riders.length, spot.kind);

    // 動作配置：確保每處至少有 2–3 張舉牌，其餘搭配搖旗、揮手、跳躍
    const signCount = Math.min(count >= 6 ? 3 : 2, count);
    const signTexts = pickCheerSignTexts(spot, riderList, signCount, spotSeed + 7919);

    const actions: CheerActionKind[] = [];
    for (let i = 0; i < signCount; i++) actions.push('sign');
    const restPool: CheerActionKind[] = ['flag', 'wave', 'jump', 'flag', 'wave'];
    for (let i = signCount; i < count; i++) {
      actions.push(restPool[(i - signCount) % restPool.length]!);
    }

    // 兩側交錯排布，前排舉牌（較靠近路肩但仍在路面外），讓鏡頭經過時容易看清牌子
    let signCursor = 0;
    for (let i = 0; i < count; i++) {
      const action = actions[i]!;
      const sideSign = i % 2 === 0 ? 1 : -1;
      const alongOffset = (i - (count - 1) / 2) * 5.2 + (rng() - 0.5) * 1.0;
      const distM = clamp(spot.distM + alongOffset, 1, Math.max(1, adapted.totalRouteDistM - 1));
      const sample = sampleRouteAtDistance(adapted.route, distM, PAINTED_ROUTE_TANGENT_WINDOW_M);

      // 舉牌者站路旁偏外側（7.6..8.6 m）避開路面車手名牌，其餘站 6.6..9.0 m
      const radialM =
        action === 'sign'
          ? CHEER_MIN_SIDE_OFFSET_M + 1.4 + rng() * 1.0
          : CHEER_MIN_SIDE_OFFSET_M + 0.45 + rng() * 2.4;
      const sideM = sideSign * radialM;

      const x = sample.x + sample.rx * sideM;
      const z = sample.z + sample.rz * sideM;
      const groundY = sampleTerrainHeight(adapted.nearTerrain, x, z);
      // 貼合路面微高度，不陷地也不懸空
      const y = Math.max(groundY, sample.y - 0.6);

      // 面向道路中心（+Z 為路人正面方向）
      const toRoadX = -sample.rx * sideSign;
      const toRoadZ = -sample.rz * sideSign;
      const facingYaw = Math.atan2(toRoadX, toRoadZ) + (rng() - 0.5) * 0.25;

      const shirtColor = SHIRT_PALETTE[Math.floor(rng() * SHIRT_PALETTE.length)]!;
      const flagColor = FLAG_PALETTE[Math.floor(rng() * FLAG_PALETTE.length)]!;
      const scale = 2.25 + rng() * 0.35;
      const phase = rng() * Math.PI * 2;
      const signText = action === 'sign' ? (signTexts[signCursor++] ?? '加油！') : null;
      const signStyleIdx = Math.floor(rng() * 5);

      spectators.push({
        id: `${spot.id}-p${i}`,
        spotId: spot.id,
        spotKind: spot.kind,
        x,
        y,
        z,
        distM,
        sideM,
        facingYaw,
        scale,
        action,
        shirtColor,
        flagColor,
        phase,
        signText,
        signStyleIdx,
      });
    }
  }

  return { spots, spectators };
}

// ───────────────────────── 低多邊形路人幾何與舉牌貼圖 ─────────────────────────

/** 路人基礎部件（雙腿、鞋、頭、髮帽），不含可變色上衣；原點在腳底，身高約 1.72 m */
export function createSpectatorBaseGeometry(): THREE.BufferGeometry {
  return mergeColoredParts([
    // 左鞋、右鞋
    { geo: new THREE.BoxGeometry(0.18, 0.1, 0.28), color: '#f3f1ea', position: [-0.13, 0.05, 0.04] },
    { geo: new THREE.BoxGeometry(0.18, 0.1, 0.28), color: '#f3f1ea', position: [0.13, 0.05, 0.04] },
    // 雙腿（深牛仔藍）
    { geo: new THREE.CylinderGeometry(0.085, 0.075, 0.72, 6), color: '#2b3a55', position: [-0.13, 0.44, 0] },
    { geo: new THREE.CylinderGeometry(0.085, 0.075, 0.72, 6), color: '#2b3a55', position: [0.13, 0.44, 0] },
    // 脖子與圓頭（暖膚色）
    { geo: new THREE.CylinderGeometry(0.065, 0.07, 0.12, 6), color: '#f0be96', position: [0, 1.38, 0] },
    { geo: new THREE.SphereGeometry(0.19, 8, 7), color: '#f0be96', position: [0, 1.56, 0] },
    // 頭髮與鴨舌帽頂
    {
      geo: new THREE.SphereGeometry(0.205, 8, 6, 0, Math.PI * 2, 0, Math.PI * 0.56),
      color: '#3a2d28',
      position: [0, 1.58, -0.015],
    },
    {
      geo: new THREE.BoxGeometry(0.26, 0.045, 0.18),
      color: '#3a2d28',
      position: [0, 1.62, 0.14],
      rotation: [0.12, 0, 0],
    },
  ]);
}

/** 路人上衣（白色頂點色，搭配 InstancedMesh.setColorAt 呈現繽紛手繪服色） */
export function createSpectatorShirtGeometry(): THREE.BufferGeometry {
  return mergeColoredParts([
    { geo: new THREE.CylinderGeometry(0.21, 0.24, 0.62, 8), color: '#ffffff', position: [0, 1.07, 0] },
    { geo: new THREE.SphereGeometry(0.1, 6, 5), color: '#ffffff', position: [-0.24, 1.29, 0] },
    { geo: new THREE.SphereGeometry(0.1, 6, 5), color: '#ffffff', position: [0.24, 1.29, 0] },
  ]);
}

/** 單隻手臂（原點在肩膀關節，朝 +Y 舉高，方便套用揮動旋轉） */
export function createSpectatorArmGeometry(): THREE.BufferGeometry {
  return mergeColoredParts([
    { geo: new THREE.CylinderGeometry(0.055, 0.068, 0.48, 6), color: '#f0be96', position: [0, 0.24, 0] },
    { geo: new THREE.SphereGeometry(0.072, 6, 5), color: '#f0be96', position: [0, 0.5, 0] },
  ]);
}

/** 搖旗用的旗桿（原點在握把底部） */
export function createCheerFlagPoleGeometry(): THREE.BufferGeometry {
  return mergeColoredParts([
    { geo: new THREE.CylinderGeometry(0.025, 0.03, 1.25, 5), color: '#8c5a3c', position: [0, 0.62, 0] },
    { geo: new THREE.SphereGeometry(0.045, 5, 4), color: '#f5c451', position: [0, 1.26, 0] },
  ]);
}

/** 三角彩旗面（白色頂點色，靠 instanceColor 上色） */
export function createCheerFlagPennantGeometry(): THREE.BufferGeometry {
  const positions = new Float32Array([
    0, 1.22, 0,
    0, 0.68, 0,
    0.85, 0.96, 0.06,
    // 雙面
    0, 0.68, 0,
    0, 1.22, 0,
    0.85, 0.96, 0.06,
  ]);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.computeVertexNormals();
  return geo;
}

const SIGN_STYLES: ReadonlyArray<{ bg: string; border: string; ink: string; accent: string }> = [
  { bg: '#fff8e7', border: '#e11d48', ink: '#1e1b18', accent: '#fbbf24' },
  { bg: '#fef08a', border: '#c2410c', ink: '#291508', accent: '#f97316' },
  { bg: '#ffe4e6', border: '#be123c', ink: '#3b0a18', accent: '#f43f5e' },
  { bg: '#e0f2fe', border: '#0369a1', ink: '#0c2740', accent: '#38bdf8' },
  { bg: '#dcfce7', border: '#15803d', ink: '#0d2d18', accent: '#22c55e' },
];

/**
 * 繪製手繪風加油舉牌 CanvasTexture（512×256，確保繁體中文如「齁～」「加油！」「前面有雞排」清楚銳利）。
 */
export function createCheerSignTexture(text: string, styleIdx = 0): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 256;
  const ctx = canvas.getContext('2d')!;
  const style = SIGN_STYLES[Math.abs(styleIdx) % SIGN_STYLES.length]!;

  ctx.clearRect(0, 0, 512, 256);

  // 牌底（暖色圓角紙板）
  ctx.beginPath();
  ctx.roundRect(14, 14, 484, 228, 28);
  ctx.fillStyle = style.bg;
  ctx.fill();

  // 粗手繪外框
  ctx.lineWidth = 14;
  ctx.strokeStyle = style.border;
  ctx.stroke();

  // 內細虛線裝飾框
  ctx.save();
  ctx.beginPath();
  ctx.roundRect(30, 30, 452, 196, 18);
  ctx.lineWidth = 4;
  ctx.strokeStyle = style.accent;
  ctx.setLineDash([12, 8]);
  ctx.stroke();
  ctx.restore();

  // 角落手繪小星點
  const dots: readonly [number, number][] = [
    [54, 54],
    [458, 54],
    [54, 202],
    [458, 202],
  ];
  ctx.fillStyle = style.accent;
  for (const [dx, dy] of dots) {
    ctx.beginPath();
    ctx.arc(dx, dy, 8, 0, Math.PI * 2);
    ctx.fill();
  }

  // 自動縮放字級，確保所有標語與車手名字清晰撐滿版面
  let fontPx = 96;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  while (fontPx > 40) {
    ctx.font = `900 ${fontPx}px ${FONT_SANS}`;
    if (ctx.measureText(text).width <= 410) break;
    fontPx -= 6;
  }

  // 白色描邊襯字＋深色筆墨，遠看也極清晰
  ctx.lineJoin = 'round';
  ctx.lineWidth = Math.max(8, Math.round(fontPx * 0.14));
  ctx.strokeStyle = '#ffffff';
  ctx.strokeText(text, 256, 132);
  ctx.fillStyle = style.ink;
  ctx.fillText(text, 256, 132);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

/** 低飛時把擋在鏡頭與車友間的舉牌、旗子和持牌人一起縮回地面。
 * 距離以有限視線段計算，車友背後的加油團仍可入鏡。 */
export function cheerVisibility(
  spectator: Pick<CheerSpectatorPlacement, 'x' | 'y' | 'z'>,
  camera: readonly [number, number, number],
  subject: readonly [number, number, number] | null,
): number {
  if (!subject) return 1;
  const dx = subject[0] - camera[0], dz = subject[2] - camera[2];
  const x = spectator.x - camera[0], z = spectator.z - camera[2];
  const t = Math.max(0, Math.min(1, (x * dx + z * dz) / Math.max(0.01, dx * dx + dz * dz)));
  const above = camera[1] + t * (subject[1] - camera[1]) - spectator.y;
  const clearance = Math.hypot(x - dx * t, z - dz * t, Math.max(0, above - 8));
  const u = Math.max(0, Math.min(1, (clearance - 4.1) / 2.6));
  return u * u * (3 - 2 * u);
}
