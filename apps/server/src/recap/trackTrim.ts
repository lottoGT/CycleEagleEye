/**
 * 回顧與紀念影片的車手出發前樣本裁剪純函式（建立於隱私過濾 publicFrames / publicSamples 之上）。
 *
 * 解決兩個真實外騎問題：
 * 1. 車手提早在家開定位，室內 GPS 隨機飄移（每筆幾公尺來回跳）雖可能因長時間累積跨過起點隱私門檻，
 *    但實際尚未出發（淨直線位移小、方向效率低、平均速度低）——裁剪掉「真正開始連續移動」之前的樣本。
 * 2. 環狀或折返路線的終點靠近住家／集合前路段時，車手出發前或前往起點途中的點位可能被投影到路線尾端
 *    （例如 36.6 km 處），接著才進入路線起點（0 km 處）順向騎乘——偵測並剔除進入起點前的尾端誤吸附區間，
 *    避免影片開場瞬間跳躍 36 km 或在開場第 1 秒就把整條路線的照片全部觸發。
 */
import { haversineM } from '@cgel/shared';

/** 判定「開始連續移動」的前瞻時間窗（毫秒） */
export const MOVEMENT_CONFIRM_WINDOW_MS = 60_000;
/** 前瞻時間窗內需達到的最小淨直線位移（公尺） */
export const MOVEMENT_MIN_NET_DISP_M = 45;
/** 淨直線位移 ÷ 累積路徑長的最小方向效率（排除室內來回隨機飄移） */
export const MOVEMENT_MIN_EFFICIENCY = 0.55;
/** 開始移動的最低時速門檻（km/h） */
export const MOVEMENT_MIN_SPEED_KPH = 4.5;
/** 環狀／折返路線判定「出發前誤吸附到路線後段」的最小里程回跳量（公尺） */
export const LOOP_FALSE_SNAP_MIN_DROP_M = 800;

export interface TrimmableTrackPoint {
  t: number;
  lat: number;
  lng: number;
  distM: number | null;
}

/**
 * 找出序列中「真正開始連續移動」的第一筆索引；若整段都未實際移動（例如全程在室內微幅飄移）則回傳 -1。
 */
export function findMovementStartIndex<T extends Pick<TrimmableTrackPoint, 't' | 'lat' | 'lng'>>(
  points: readonly T[],
): number {
  const n = points.length;
  if (n < 2) return -1;

  for (let i = 0; i < n - 1; i++) {
    const start = points[i]!;
    const next = points[i + 1]!;
    const stepDtS = (next.t - start.t) / 1000;
    if (stepDtS <= 0) continue;

    const stepDistM = haversineM(start, next);
    const stepSpeedKph = (stepDistM / stepDtS) * 3.6;
    // 第一步本身就必須已經開始動，避免把「停在原地 5 分鐘後才走」的等待起點當成移動起點
    if (stepSpeedKph < MOVEMENT_MIN_SPEED_KPH) continue;
    if (stepDtS <= 60 && stepDistM < 4) continue;

    // 粗採樣（例如測試中兩筆間隔 > 60s 但一步就推進 >= 45m）直接成立
    if (stepDistM >= MOVEMENT_MIN_NET_DISP_M && stepSpeedKph >= MOVEMENT_MIN_SPEED_KPH) {
      return i;
    }

    const cosLat = Math.cos((start.lat * Math.PI) / 180);
    const stepNorth = next.lat - start.lat;
    const stepEast = (next.lng - start.lng) * cosLat;
    const stepVecLen = Math.hypot(stepNorth, stepEast);

    let pathLenM = 0;
    let confirmed = false;
    for (let j = i + 1; j < n; j++) {
      const prev = points[j - 1]!;
      const cur = points[j]!;
      pathLenM += haversineM(prev, cur);
      const spanS = (cur.t - start.t) / 1000;
      const netDispM = haversineM(start, cur);
      const efficiency = pathLenM > 0 ? netDispM / pathLenM : 1;
      const avgSpeedKph = spanS > 0 ? (netDispM / spanS) * 3.6 : 0;

      // 起步後 18 秒內必須維持穩定方向與最低速度，排除「提前幾十秒偶發單步跳動、在原地晃完才真正出發」
      if (spanS >= 18 && (netDispM < 18 || efficiency < MOVEMENT_MIN_EFFICIENCY || avgSpeedKph < MOVEMENT_MIN_SPEED_KPH)) {
        break;
      }

      if (netDispM >= MOVEMENT_MIN_NET_DISP_M && spanS > 0) {
        const netNorth = cur.lat - start.lat;
        const netEast = (cur.lng - start.lng) * cosLat;
        const netVecLen = Math.hypot(netNorth, netEast);
        const dirCos =
          stepVecLen > 1e-12 && netVecLen > 1e-12
            ? (stepNorth * netNorth + stepEast * netEast) / (stepVecLen * netVecLen)
            : 1;
        if (avgSpeedKph >= MOVEMENT_MIN_SPEED_KPH && efficiency >= MOVEMENT_MIN_EFFICIENCY && dirCos >= 0.6) {
          confirmed = true;
          break;
        }
      }
      if (cur.t - start.t > MOVEMENT_CONFIRM_WINDOW_MS) break;
    }

    if (confirmed) return i;
  }

  // 相容極短合成測試軌跡（總長 15–44 m，但全程直線等速前進、非雜訊飄移）
  const first = points[0]!;
  const last = points[n - 1]!;
  const totalDtS = (last.t - first.t) / 1000;
  const totalNetM = haversineM(first, last);
  if (totalDtS > 0 && totalNetM >= 15) {
    let totalPathM = 0;
    for (let i = 1; i < n; i++) totalPathM += haversineM(points[i - 1]!, points[i]!);
    const efficiency = totalPathM > 0 ? totalNetM / totalPathM : 1;
    const avgKph = (totalNetM / totalDtS) * 3.6;
    if (efficiency >= 0.78 && avgKph >= 6) return 0;
  }

  return -1;
}

/**
 * 若活動有路線，檢查車手是否在真正進入路線起點順向騎乘前，先在住家／集合途中誤吸附到環狀路線後段：
 * 例如前段出現 distM ≈ 36.5 km，隨後進入 distM ≈ 0 km 並持續往終點推進。
 * 找到該「順向進入路線」索引時回傳該索引，否則回傳 0。
 */
export function findTrueRouteEntryIndex<T extends Pick<TrimmableTrackPoint, 'distM'>>(
  points: readonly T[],
  routeLengthM: number | null | undefined,
): number {
  const n = points.length;
  if (n < 2 || !routeLengthM || routeLengthM < 1000) return 0;

  const minDropM = Math.max(LOOP_FALSE_SNAP_MIN_DROP_M, routeLengthM * 0.15);

  // 找順向騎乘段的真正起點：某點 entryIdx 處於路線前段，其前曾出現大幅偏大的尾端投影，且其後順向推進
  let maxPriorDistM = -Infinity;
  for (let i = 0; i < n; i++) {
    const d = points[i]!.distM;
    if (d === null) continue;

    if (maxPriorDistM - d >= minDropM && d <= routeLengthM * 0.35) {
      // 確認從 i 之後確實順向往前推進（而非單點跳動）
      let maxForwardAdvanceM = 0;
      for (let j = i + 1; j < n && j <= i + 40; j++) {
        const dj = points[j]!.distM;
        if (dj !== null && dj - d > maxForwardAdvanceM) {
          maxForwardAdvanceM = dj - d;
        }
      }
      if (maxForwardAdvanceM >= 80 || i === n - 1) {
        return i;
      }
    }

    if (d > maxPriorDistM) maxPriorDistM = d;
  }

  return 0;
}

/**
 * 供紀念影片場景與站點榜使用：
 * 1. 若有路線且前段有環狀尾端誤吸附／離線前往起點段，切齊至真正順向進入路線處；
 * 2. 再裁掉尚未開始連續移動的靜止／GPS 飄移樣本。
 */
export function trimRiderTrackForScene<T extends TrimmableTrackPoint>(
  points: readonly T[],
  routeLengthM?: number | null,
): T[] {
  if (points.length === 0) return [];

  const routeEntryIdx = findTrueRouteEntryIndex(points, routeLengthM);
  let slice = routeEntryIdx > 0 ? points.slice(routeEntryIdx) : points;

  // 若有路線且車手後來有上路線（起點附近），剔除一開始尚未上路線的 distM === null 前導段
  if (routeLengthM && routeLengthM >= 1000) {
    const firstOnRouteIdx = slice.findIndex((p) => p.distM !== null);
    if (firstOnRouteIdx > 0 && slice[firstOnRouteIdx]!.distM! <= routeLengthM * 0.25) {
      slice = slice.slice(firstOnRouteIdx);
    }
  }

  const moveIdx = findMovementStartIndex(slice);
  if (moveIdx < 0) return [];
  return slice.slice(moveIdx);
}
