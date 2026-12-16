/**
 * 終點後拉遠看全程（T-30-04 C；只有 3D 地圖版用）：算出最後停留的鏡頭姿態，讓整條騎過的軌跡都落在安全框內。
 *
 * - 軌跡只用場景裡的 tracks（server 已套用隱私過濾），這裡不另外讀原始資料。
 * - 朝向：沿軌跡的主軸（主成分）擺成垂直方向；主軸有兩個方向，取離目前朝向近的那個，所以最多轉 90 度，
 *   加上 easeInOutCubic，轉速不會超過 droneCamera 的轉速上限。
 * - 鏡高：用 `fitMinHeight` 二分搜尋，最小的、讓所有點都落在安全框內且避開 HUD 的高度。
 * - 近乎垂直俯瞰（88 度），避免 lookAt 在正上方退化。
 */
import { DRONE_FIT_BOX, pointsInSafeBox, type DroneHud } from './droneCamera.js';

export type Vec3 = [number, number, number];

/** 全程俯瞰的俯角（度） */
export const OVERVIEW_PITCH_DEG = 88;
/** 北邊朝畫面上方的鏡頭朝向（弧度，atan2(x, z)；local 座標 +X 東、−Z 北，鏡頭朝 −Z） */
export const NORTH_UP_YAW = Math.PI;
/** 全程構圖時軌跡中心落在畫面的垂直 NDC（略往下，避開頂部排行榜與小地圖） */
export const OVERVIEW_NDC_Y = -0.08;
/** 俯瞰高度權重：鏡頭離地低於 FROM 為 0、高於 TO 為 1（世界地名、車手名牌與近景特效依它淡出） */
export const OVERVIEW_WEIGHT_FROM_M = 1500;
export const OVERVIEW_WEIGHT_TO_M = 4500;
/** 俯瞰的鏡高上限（公尺）：夠放下 600 km 級的軌跡 */
export const OVERVIEW_MAX_HEIGHT_M = 3_000_000;

const wrap = (a: number) => {
  let x = a;
  while (x > Math.PI) x -= 2 * Math.PI;
  while (x < -Math.PI) x += 2 * Math.PI;
  return x;
};

export function overviewWeight(heightAboveGroundM: number): number {
  const t = (heightAboveGroundM - OVERVIEW_WEIGHT_FROM_M) / (OVERVIEW_WEIGHT_TO_M - OVERVIEW_WEIGHT_FROM_M);
  const c = Math.max(0, Math.min(1, t));
  return c * c * (3 - 2 * c);
}

/** 抽稀：保留各軸極值，其餘等距取樣，總數不超過 maxPoints */
export function decimateTrackPoints<T extends { x: number; z: number }>(points: readonly T[], maxPoints: number): T[] {
  if (points.length <= maxPoints) return [...points];
  const keep = new Set<number>();
  let minX = 0;
  let maxX = 0;
  let minZ = 0;
  let maxZ = 0;
  points.forEach((p, i) => {
    if (p.x < points[minX]!.x) minX = i;
    if (p.x > points[maxX]!.x) maxX = i;
    if (p.z < points[minZ]!.z) minZ = i;
    if (p.z > points[maxZ]!.z) maxZ = i;
  });
  [minX, maxX, minZ, maxZ, 0, points.length - 1].forEach((i) => keep.add(i));
  const step = points.length / Math.max(1, maxPoints - keep.size);
  for (let k = 0; k < maxPoints - keep.size; k++) keep.add(Math.min(points.length - 1, Math.floor(k * step)));
  return [...keep].sort((a, b) => a - b).map((i) => points[i]!);
}

/** 軌跡的主軸方向（弧度，atan2(x, z) 慣例）與長短比 */
export function principalAxis(points: ReadonlyArray<{ x: number; z: number }>): { yaw: number; elongation: number } {
  let mx = 0;
  let mz = 0;
  for (const p of points) {
    mx += p.x;
    mz += p.z;
  }
  mx /= Math.max(1, points.length);
  mz /= Math.max(1, points.length);
  let sxx = 0;
  let szz = 0;
  let sxz = 0;
  for (const p of points) {
    const dx = p.x - mx;
    const dz = p.z - mz;
    sxx += dx * dx;
    szz += dz * dz;
    sxz += dx * dz;
  }
  // 主軸方向：對稱矩陣 [[sxx, sxz], [sxz, szz]] 的主特徵向量
  const theta = 0.5 * Math.atan2(2 * sxz, sxx - szz); // 與 x 軸的夾角
  const trace = sxx + szz;
  const det = sxx * szz - sxz * sxz;
  const disc = Math.sqrt(Math.max(0, (trace * trace) / 4 - det));
  const l1 = trace / 2 + disc;
  const l2 = trace / 2 - disc;
  const ex = Math.cos(theta);
  const ez = Math.sin(theta);
  return { yaw: Math.atan2(ex, ez), elongation: l1 > 0 ? Math.sqrt(Math.max(0, l2) / l1) : 1 };
}

/**
 * 近乎垂直俯瞰時的視線目標：水平朝向嚴格是 yaw，俯角由「錨點要落在畫面 ndcY」反推。
 * 不能用 `reprojectTargetAfterTerrainClamp`：它把俯角夾在 62° 以內，垂直俯瞰時錨點會被甩出畫面。
 */
export function overviewTarget(camPos: Vec3, anchor: Vec3, yaw: number, fovDeg: number, ndcY: number): Vec3 {
  const hx = Math.sin(yaw);
  const hz = Math.cos(yaw);
  const dx = anchor[0] - camPos[0];
  const dz = anchor[2] - camPos[2];
  const forward = Math.max(1e-3, dx * hx + dz * hz);
  const alphaSub = Math.atan2(anchor[1] - camPos[1], forward);
  const tanHalf = Math.tan((fovDeg * Math.PI) / 360);
  const pitch = Math.max(-1.55, Math.min(0.09, alphaSub - Math.atan(ndcY * tanHalf)));
  const dist = Math.max(8, Math.hypot(anchor[0] - camPos[0], anchor[1] - camPos[1], anchor[2] - camPos[2]));
  const horiz = dist * Math.cos(pitch);
  return [camPos[0] + hx * horiz, camPos[1] + dist * Math.sin(pitch), camPos[2] + hz * horiz];
}

/** 以 anchor 為構圖錨點、朝 yaw、俯角 pitchDeg、鏡高 heightM 的俯瞰姿態 */
export function overviewPose(anchor: Vec3, yaw: number, heightM: number, pitchDeg: number, fovDeg: number, ndcY: number): { position: Vec3; target: Vec3; fov: number } {
  const back = heightM / Math.tan((pitchDeg * Math.PI) / 180);
  const position: Vec3 = [anchor[0] - Math.sin(yaw) * back, anchor[1] + heightM, anchor[2] - Math.cos(yaw) * back];
  return { position, target: overviewTarget(position, anchor, yaw, fovDeg, ndcY), fov: fovDeg };
}

/**
 * 折線上離 center 水平距離 ≤ r 的部分：落在圓內的頂點，加上折線穿過圓周的交點。
 * 用折線而不是離散頂點，圓半徑連續成長時，需要框進來的範圍也連續成長，鏡高不會因為「下一個點剛好進圈」而突跳。
 */
export function pointsWithin(tracks: ReadonlyArray<ReadonlyArray<Vec3>>, center: Vec3, r: number): Vec3[] {
  const out: Vec3[] = [];
  const d = (p: Vec3) => Math.hypot(p[0] - center[0], p[2] - center[2]);
  for (const t of tracks) {
    for (let i = 0; i < t.length; i++) {
      const a = t[i]!;
      const da = d(a);
      if (da <= r) out.push(a);
      const b = t[i + 1];
      if (!b) continue;
      const db = d(b);
      if (da <= r === db <= r) {
        if (da > r && db > r) {
          // 兩端都在圈外：線段仍可能穿過圓，取離圓心最近的點
          const vx = b[0] - a[0];
          const vz = b[2] - a[2];
          const len2 = vx * vx + vz * vz;
          const u = len2 > 0 ? Math.max(0, Math.min(1, ((center[0] - a[0]) * vx + (center[2] - a[2]) * vz) / len2)) : 0;
          const q: Vec3 = [a[0] + vx * u, a[1] + (b[1] - a[1]) * u, a[2] + vz * u];
          if (d(q) <= r) out.push(q);
        }
        continue;
      }
      // 一端在圈內、一端在圈外：二分找圓周上的點
      let lo = 0;
      let hi = 1;
      const inside = da <= r;
      for (let k = 0; k < 30; k++) {
        const mid = (lo + hi) / 2;
        const q: Vec3 = [a[0] + (b[0] - a[0]) * mid, a[1] + (b[1] - a[1]) * mid, a[2] + (b[2] - a[2]) * mid];
        if (d(q) <= r === inside) lo = mid;
        else hi = mid;
      }
      const m = (lo + hi) / 2;
      out.push([a[0] + (b[0] - a[0]) * m, a[1] + (b[1] - a[1]) * m, a[2] + (b[2] - a[2]) * m]);
    }
  }
  return out;
}

export interface FinishZoomFrame {
  anchor: Vec3;
  yaw: number;
  heightM: number;
  pitchDeg: number;
  ndcY: number;
}

export interface FinishZoomPlan {
  frames: FinishZoomFrame[];
  /** 最後一格（全程入鏡）的鏡高；放不下時為上限 */
  finalHeightM: number;
  /** 最後一格是否把所有軌跡點都放進安全框（false = 連上限都放不下） */
  fits: boolean;
  /** 軌跡主軸的長短半徑比（0..1，越小越細長）；除錯用 */
  elongation: number;
}

const easeInOutCubic = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

/**
 * 抵達後的拉遠：從跟拍姿態一路拉遠到整條軌跡入鏡，之後停留（呼叫端用最後一格補滿停留格數）。
 *
 * 每一格都只框「離被跟拍對象 r(e) 以內的軌跡點」加上被跟拍對象，r 隨緩動從 0 長到整條軌跡的最遠點，
 * 所以終點的車手在整個拉遠過程中一直在畫面內（不是先拉高再漸漸看到軌跡）。
 * 鏡高取每一格的最小入鏡高度，再取累積最大值（只升不降）。
 */
export function planFinishZoom(opts: {
  /** 每位車手的軌跡折線（世界座標，y 為地表高度，依時間排序） */
  tracks: ReadonlyArray<ReadonlyArray<Vec3>>;
  /** 每一格的構圖錨點（被跟拍對象的位置，抵達後大致不動） */
  subjectAnchors: ReadonlyArray<Vec3>;
  /** 被跟拍對象目前的頭頂位置：拉遠從這一點開始，一直框著它 */
  subjectHead: Vec3;
  lastFollow: { yaw: number; heightM: number; pitchDeg: number; ndcY: number };
  fovDeg: number;
  hud?: DroneHud;
  maxH?: number;
  /**
   * 最後的朝向：true = 北邊朝畫面上方（local 座標 −Z 是北，鏡頭朝向 yaw = π），從目前朝向取最短的轉法（最多 180 度）；
   * 沒給或 false = 沿軌跡主軸擺（最多轉 90 度）。使用者（2026-12-01）：終點在台灣南端時，南端朝畫面上方感覺很奇怪。
   */
  northUp?: boolean;
}): FinishZoomPlan | null {
  const tracks = opts.tracks.filter((t) => t.length > 0);
  const pts: Vec3[] = tracks.flat();
  const n = opts.subjectAnchors.length;
  if (pts.length === 0 || n === 0) return null;
  const maxH = opts.maxH ?? OVERVIEW_MAX_HEIGHT_M;
  const axis = principalAxis(pts.map((p) => ({ x: p[0], z: p[2] })));
  const yawStart = opts.lastFollow.yaw;
  // 北向上：直接轉到 yaw = π（取最短的轉法）。否則主軸有兩個方向，取離目前朝向近的，最多轉 90 度
  const d0 = wrap(axis.yaw - yawStart);
  const dYaw = opts.northUp ? wrap(NORTH_UP_YAW - yawStart) : Math.abs(d0) <= Math.PI / 2 ? d0 : wrap(axis.yaw + Math.PI - yawStart);
  const end = opts.subjectHead;
  let rMax = 1;
  for (const p of pts) rMax = Math.max(rMax, Math.hypot(p[0] - end[0], p[2] - end[2]));
  const headroom = (m: number) => new Array<number>(m).fill(0);

  const fitAt = (set: Vec3[], anchor: Vec3, yaw: number, pitchDeg: number, ndcY: number, minH: number): { h: number; fits: boolean } => {
    const ok = (h: number) => pointsInSafeBox(overviewPose(anchor, yaw, h, pitchDeg, opts.fovDeg, ndcY), set, DRONE_FIT_BOX, undefined, undefined, opts.hud, headroom(set.length));
    if (ok(minH)) return { h: minH, fits: true };
    if (!ok(maxH)) return { h: maxH, fits: false };
    let lo = minH;
    let hi = maxH;
    for (let k = 0; k < 36; k++) {
      const mid = Math.sqrt(lo * hi);
      if (ok(mid)) hi = mid;
      else lo = mid;
    }
    return { h: hi, fits: true };
  };

  const raw: Array<{ anchor: Vec3; yaw: number; pitchDeg: number; ndcY: number; h: number; fits: boolean; set: Vec3[] }> = [];
  for (let i = 0; i < n; i++) {
    const u = n <= 1 ? 1 : i / (n - 1);
    const e = easeInOutCubic(u);
    // 半徑等比成長：鏡高約與半徑成正比，所以拉遠的「倍率」在整個過程中穩定，不會一開始猛衝
    const r0 = Math.min(rMax, opts.lastFollow.heightM * 0.15);
    const r = e >= 1 ? rMax : r0 * Math.pow(rMax / r0, e);
    const set: Vec3[] = e >= 1 ? [end, ...pts] : [end, ...pointsWithin(tracks, end, r)];
    let x0 = Infinity;
    let x1 = -Infinity;
    let z0 = Infinity;
    let z1 = -Infinity;
    let yMin = Infinity;
    for (const p of set) {
      x0 = Math.min(x0, p[0]);
      x1 = Math.max(x1, p[0]);
      z0 = Math.min(z0, p[2]);
      z1 = Math.max(z1, p[2]);
      yMin = Math.min(yMin, p[1]);
    }
    const c: Vec3 = [(x0 + x1) / 2, yMin, (z0 + z1) / 2];
    const a = opts.subjectAnchors[i]!;
    const anchor: Vec3 = [lerp(a[0], c[0], e), lerp(a[1], c[1], e), lerp(a[2], c[2], e)];
    const yaw = yawStart + dYaw * (u * u * (3 - 2 * u)); // 朝向用 smoothstep：峰值角速度只有平均的 1.5 倍（easeInOutCubic 是 3 倍）
    const pitchDeg = lerp(opts.lastFollow.pitchDeg, OVERVIEW_PITCH_DEG, e);
    const ndcY = lerp(opts.lastFollow.ndcY, OVERVIEW_NDC_Y, e);
    const f = fitAt(set, anchor, yaw, pitchDeg, ndcY, opts.lastFollow.heightM);
    raw.push({ anchor, yaw, pitchDeg, ndcY, h: f.h, fits: f.fits, set });
  }
  // 只升不降（對數域的累積最大值）；半徑等比成長，所需高度本來就平滑，不另外做平滑，避免第一格被後面的高度拉高而跳動
  let run = Math.log(opts.lastFollow.heightM);
  const frames: FinishZoomFrame[] = raw.map((r) => {
    run = Math.max(run, Math.log(r.h));
    return { anchor: r.anchor, yaw: r.yaw, pitchDeg: r.pitchDeg, ndcY: r.ndcY, heightM: Math.min(maxH, Math.exp(run)) };
  });
  const last = raw[n - 1]!;
  return { frames, finalHeightM: frames[n - 1]!.heightM, fits: last.fits, elongation: axis.elongation };
}
