/**
 * 追蹤鏡頭的姿態計算。純函式，不依賴 Cesium，方便測試。
 * 檢視器每一幀呼叫 CameraFollower.update()，再把結果交給 Cesium 的 camera.setView。
 */

export interface GeoTarget {
  lat: number;
  lng: number;
  /** 地面高度（橢球高）；取不到時用車手回報的海拔或 0 */
  heightM: number;
  /** 行進方向；null 表示未知（沿用上一個方向） */
  headingDeg: number | null;
}

export interface CameraPose {
  lat: number;
  lng: number;
  heightM: number;
  /** 鏡頭朝向，0 = 北 */
  headingDeg: number;
  /** 負值往下看 */
  pitchDeg: number;
}

export interface FollowOptions {
  /** 鏡頭到目標的直線距離 */
  rangeM: number;
  /** 俯角，負值；-30 表示從後上方 30° 往下看 */
  pitchDeg: number;
}

export const DEFAULT_FOLLOW: FollowOptions = { rangeM: 900, pitchDeg: -28 };

export const DEFAULT_ZOOM_FACTOR = 1;
export const MIN_ZOOM_FACTOR = 0.2;
export const MAX_ZOOM_FACTOR = 8;
/** 滾輪每格（約 100px / 3 行）縮放倍率 */
export const WHEEL_ZOOM_STEP = 1.15;
/** 縮放按鈕（＋／－）每次點擊的倍率 */
export const BUTTON_ZOOM_STEP = 1.5;
/** 2D 正交模式最小／預設最大水平可視寬度（公尺） */
export const MIN_2D_HEIGHT_M = 120;
export const MAX_2D_HEIGHT_M = 400_000;
/** 3D 自由觀看按鈕縮放最小距地高度與預設最大高度（公尺） */
export const MIN_FREE_3D_HEIGHT_M = 60;
export const MAX_FREE_3D_HEIGHT_M = 10_000_000;
/** 縮放距離的平滑時間常數（秒） */
const ZOOM_SMOOTH_S = 0.25;

const M_PER_DEG_LAT = 111_320;
const toRad = (d: number) => (d * Math.PI) / 180;

export type ZoomDirection = 'in' | 'out';

/** 縮放按鈕換算新的追蹤縮放倍率（拉近 ÷ step、拉遠 × step），並夾在允許範圍 */
export function zoomByStep(
  currentFactor: number,
  direction: ZoomDirection,
  step = BUTTON_ZOOM_STEP,
): number {
  const base = clampZoomFactor(currentFactor);
  if (!Number.isFinite(step) || step <= 1) return base;
  return clampZoomFactor(direction === 'in' ? base / step : base * step);
}

/** 自由觀看按下縮放按鈕後的新高度（夾在 [minM, maxM]） */
export function nextFreeZoomHeight(
  currentHeightM: number,
  direction: ZoomDirection,
  minM: number,
  maxM: number,
  step = BUTTON_ZOOM_STEP,
): number {
  const hi = Math.max(minM, maxM);
  if (!Number.isFinite(currentHeightM)) return minM;
  const clamped = Math.min(hi, Math.max(minM, currentHeightM));
  if (!Number.isFinite(step) || step <= 1) return clamped;
  const next = direction === 'in' ? clamped / step : clamped * step;
  return Math.min(hi, Math.max(minM, next));
}

/** 3D 自由觀看按鈕縮放的沿視線移動量（正值交給 zoomIn / zoomOut，避免穿地或超界） */
export function free3DZoomMoveAmount(
  heightAboveGroundM: number,
  direction: ZoomDirection,
  minAboveGroundM = MIN_FREE_3D_HEIGHT_M,
  maxHeightM = MAX_FREE_3D_HEIGHT_M,
  step = BUTTON_ZOOM_STEP,
): number {
  if (!Number.isFinite(heightAboveGroundM)) return 0;
  const hi = Math.max(minAboveGroundM, maxHeightM);
  const current = Math.min(hi, Math.max(minAboveGroundM, heightAboveGroundM));
  const target = nextFreeZoomHeight(current, direction, minAboveGroundM, hi, step);
  return direction === 'in' ? Math.max(0, current - target) : Math.max(0, target - current);
}

/** 把 2D 正交模式的視距高度夾在上下限內；NaN 回到 minM */
export function clamp2DHeight(heightM: number, minM = MIN_2D_HEIGHT_M, maxM = MAX_2D_HEIGHT_M): number {
  const hi = Math.max(minM, maxM);
  if (!Number.isFinite(heightM)) return minM;
  return Math.min(hi, Math.max(minM, heightM));
}

/** 2D 俯視姿態：正對目標中心、正北朝上、垂直往下看（不傾斜） */
export function topDownPose(
  target: Pick<GeoTarget, 'lat' | 'lng'>,
  spanM: number,
  minM = MIN_2D_HEIGHT_M,
  maxM = MAX_2D_HEIGHT_M,
): CameraPose {
  return {
    lat: target.lat,
    lng: target.lng,
    heightM: clamp2DHeight(spanM, minM, maxM),
    headingDeg: 0,
    pitchDeg: -90,
  };
}

/** 把使用者縮放倍率夾在允許範圍（0.2–8）；NaN 回到 1 */
export function clampZoomFactor(factor: number): number {
  if (Number.isNaN(factor)) return DEFAULT_ZOOM_FACTOR;
  return Math.min(MAX_ZOOM_FACTOR, Math.max(MIN_ZOOM_FACTOR, factor));
}

/**
 * 滑鼠滾輪換算新的縮放倍率。
 * deltaY < 0（往上滾）拉近（倍率變小、÷1.15）；deltaY > 0（往下滾）拉遠（倍率變大、×1.15）。
 */
export function zoomFromWheel(currentFactor: number, deltaY: number, deltaMode = 0): number {
  const base = clampZoomFactor(currentFactor);
  if (!Number.isFinite(deltaY) || deltaY === 0) return base;
  const rawSteps = deltaMode === 1 ? deltaY / 3 : deltaMode === 2 ? deltaY : deltaY / 100;
  const steps = Math.max(-3, Math.min(3, rawSteps));
  return clampZoomFactor(base * Math.pow(WHEEL_ZOOM_STEP, steps));
}

/**
 * 雙指捏合換算新的縮放倍率。
 * 兩指張開（currentDistPx > startDistPx）拉近（倍率變小）；兩指收攏拉遠（倍率變大）。
 */
export function zoomFromPinch(startFactor: number, startDistPx: number, currentDistPx: number): number {
  const base = clampZoomFactor(startFactor);
  if (!Number.isFinite(startDistPx) || !Number.isFinite(currentDistPx) || startDistPx <= 0 || currentDistPx <= 0) {
    return base;
  }
  return clampZoomFactor(base * (startDistPx / currentDistPx));
}

export function normalizeDeg(d: number): number {
  return ((d % 360) + 360) % 360;
}

/** b 相對 a 的最短轉角，-180..180 */
export function angleDiffDeg(a: number, b: number): number {
  let d = normalizeDeg(b) - normalizeDeg(a);
  if (d > 180) d -= 360;
  if (d < -180) d += 360;
  return d;
}

/** 在局部平面把經緯度往某方位移動 */
export function offsetLatLng(lat: number, lng: number, bearingDeg: number, distanceM: number) {
  const b = toRad(bearingDeg);
  const dLat = (distanceM * Math.cos(b)) / M_PER_DEG_LAT;
  const dLng = (distanceM * Math.sin(b)) / (M_PER_DEG_LAT * Math.cos(toRad(lat)));
  return { lat: lat + dLat, lng: lng + dLng };
}

/**
 * 方位平滑：指數逼近加上最大角速度限制。
 * 髮夾彎時目標方位一下轉 180°，鏡頭最多以 maxRateDegPerS 慢慢轉過去。
 */
export function smoothHeading(
  currentDeg: number,
  targetDeg: number,
  dtS: number,
  timeConstantS = 1.6,
  maxRateDegPerS = 35,
): number {
  if (dtS <= 0) return normalizeDeg(currentDeg);
  const diff = angleDiffDeg(currentDeg, targetDeg);
  const alpha = 1 - Math.exp(-dtS / timeConstantS);
  const maxStep = maxRateDegPerS * dtS;
  const step = Math.max(-maxStep, Math.min(maxStep, diff * alpha));
  return normalizeDeg(currentDeg + step);
}

/** 純量平滑（目標位置、距離用） */
export function smoothValue(current: number, target: number, dtS: number, timeConstantS: number): number {
  if (dtS <= 0 || timeConstantS <= 0) return dtS <= 0 ? current : target;
  return current + (target - current) * (1 - Math.exp(-dtS / timeConstantS));
}

/** 目標的後上方：沿行進方向的反方向退 range·cos(pitch)，往上升 range·sin(-pitch) */
export function followPose(target: GeoTarget, headingDeg: number, opts: FollowOptions = DEFAULT_FOLLOW): CameraPose {
  const pitch = Math.min(-5, Math.max(-89, opts.pitchDeg));
  const horiz = opts.rangeM * Math.cos(toRad(-pitch));
  const vert = opts.rangeM * Math.sin(toRad(-pitch));
  const back = offsetLatLng(target.lat, target.lng, headingDeg + 180, horiz);
  return { lat: back.lat, lng: back.lng, heightM: target.heightM + vert, headingDeg: normalizeDeg(headingDeg), pitchDeg: pitch };
}

/**
 * 鏡頭不可鑽到地形底下：若鏡頭位置的地面加上淨空高過鏡頭，就把鏡頭抬高，
 * 並把俯角加大，讓目標仍留在畫面中。
 */
export function keepAboveGround(
  pose: CameraPose,
  target: GeoTarget,
  groundHeightM: number | null,
  clearanceM = 60,
): CameraPose {
  if (groundHeightM === null || !Number.isFinite(groundHeightM)) return pose;
  const minHeight = groundHeightM + clearanceM;
  if (pose.heightM >= minHeight) return pose;
  const dLat = (pose.lat - target.lat) * M_PER_DEG_LAT;
  const dLng = (pose.lng - target.lng) * M_PER_DEG_LAT * Math.cos(toRad(target.lat));
  const horiz = Math.hypot(dLat, dLng);
  const vert = minHeight - target.heightM;
  const pitchDeg = horiz > 1 ? -Math.max(5, Math.min(89, (Math.atan2(vert, horiz) * 180) / Math.PI)) : -89;
  return { ...pose, heightM: minHeight, pitchDeg };
}

/**
 * 兩個姿態的混合（「回到追蹤」時從使用者的視角平滑飛回）。
 * arcM > 0 時中途多抬高最多 arcM 公尺（拋物線），遠距離換目標時從空中飛過去，不貼著山頭橫移。
 */
export function blendPose(a: CameraPose, b: CameraPose, t: number, arcM = 0): CameraPose {
  const k = Math.min(1, Math.max(0, t));
  const e = k * k * (3 - 2 * k); // smoothstep
  return {
    lat: a.lat + (b.lat - a.lat) * e,
    lng: a.lng + (b.lng - a.lng) * e,
    heightM: a.heightM + (b.heightM - a.heightM) * e + arcM * 4 * e * (1 - e),
    headingDeg: normalizeDeg(a.headingDeg + angleDiffDeg(a.headingDeg, b.headingDeg) * e),
    pitchDeg: a.pitchDeg + (b.pitchDeg - a.pitchDeg) * e,
  };
}

/** 兩個姿態在局部平面的水平距離 */
export function horizontalDistM(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const dy = (b.lat - a.lat) * M_PER_DEG_LAT;
  const dx = (b.lng - a.lng) * M_PER_DEG_LAT * Math.cos(toRad((a.lat + b.lat) / 2));
  return Math.hypot(dx, dy);
}

/** 方位的圓形平均；沒有任何已知方位時回 null */
export function circularMeanDeg(degs: readonly (number | null)[]): number | null {
  let x = 0;
  let y = 0;
  let n = 0;
  for (const d of degs) {
    if (d === null || !Number.isFinite(d)) continue;
    x += Math.cos(toRad(d));
    y += Math.sin(toRad(d));
    n++;
  }
  if (n === 0 || Math.hypot(x, y) < 1e-9) return null;
  return normalizeDeg((Math.atan2(y, x) * 180) / Math.PI);
}

/**
 * 一組目標的追蹤框：中心、平均方位與需要的鏡頭距離。
 * 單一目標時就是它自己；多個時距離隨散布範圍放大，讓整群都在畫面裡。
 */
export function frameTargets(
  targets: readonly GeoTarget[],
  baseRangeM = DEFAULT_FOLLOW.rangeM,
  maxRangeM = 20_000,
): { center: GeoTarget; rangeM: number } | null {
  if (targets.length === 0) return null;
  let lat = 0;
  let lng = 0;
  let h = 0;
  for (const t of targets) {
    lat += t.lat;
    lng += t.lng;
    h += t.heightM;
  }
  lat /= targets.length;
  lng /= targets.length;
  h /= targets.length;
  let radius = 0;
  for (const t of targets) {
    const dy = (t.lat - lat) * M_PER_DEG_LAT;
    const dx = (t.lng - lng) * M_PER_DEG_LAT * Math.cos(toRad(lat));
    radius = Math.max(radius, Math.hypot(dx, dy));
  }
  const rangeM = Math.min(maxRangeM, Math.max(baseRangeM, radius * 2.6));
  return { center: { lat, lng, heightM: h, headingDeg: circularMeanDeg(targets.map((t) => t.headingDeg)) }, rangeM };
}

/**
 * 有狀態的追蹤器：把每一幀的目標轉成平滑的鏡頭姿態。
 * 目標位置本身已由光點內插過，這裡只平滑方位與距離，並保證鏡頭在地面之上。
 */
export class CameraFollower {
  private heading: number | null = null;
  private range: number | null = null;
  private _zoomFactor = DEFAULT_ZOOM_FACTOR;
  private smoothedZoom: number | null = null;
  private resumeFrom: CameraPose | null = null;
  private resumeT = 1;
  private transitionS: number;
  private arc = false;
  /** 2D 俯視模式：鏡頭保持正北朝上垂直俯視，以平移＋縮放追蹤目標 */
  public topDown = false;
  /** 2D 模式最大可視高度上限（有國家邊界時對齊國家範圍） */
  public maxHeightM = MAX_2D_HEIGHT_M;

  constructor(
    public options: FollowOptions = DEFAULT_FOLLOW,
    private readonly resumeDurationS = 1.4,
  ) {
    this.transitionS = resumeDurationS;
  }

  get zoomFactor(): number {
    return this._zoomFactor;
  }

  set zoomFactor(factor: number) {
    this._zoomFactor = clampZoomFactor(factor);
  }

  /** 從使用者目前的視角平滑飛回追蹤位置 */
  resumeFromPose(pose: CameraPose): void {
    this.resumeFrom = pose;
    this.resumeT = 0;
    this.transitionS = this.resumeDurationS;
    this.arc = false;
  }

  /**
   * 換追蹤目標時的過場（觀戰室導播切集團）：重設平滑狀態，從目前鏡頭飛到新目標，
   * 距離遠時沿弧線從高空過去。保留使用者縮放倍率。
   */
  retargetFromPose(pose: CameraPose, durationS = 2.4): void {
    this.reset();
    this.resumeFrom = pose;
    this.resumeT = 0;
    this.transitionS = durationS;
    this.arc = true;
  }

  /** 過場中（觀戰室用來暫緩下一次切換） */
  get transitioning(): boolean {
    return this.resumeFrom !== null && this.resumeT < 1;
  }

  /** 換目標或跳轉時重設平滑狀態，避免鏡頭從舊位置慢慢轉過來；保留使用者縮放倍率 */
  reset(): void {
    this.heading = null;
    this.range = null;
    this.smoothedZoom = null;
    this.resumeFrom = null;
    this.resumeT = 1;
  }

  update(
    targets: readonly GeoTarget[],
    dtS: number,
    groundHeightAt?: (lat: number, lng: number) => number | null,
  ): CameraPose | null {
    const frame = frameTargets(targets, this.options.rangeM);
    if (!frame) return null;
    const wantHeading = frame.center.headingDeg ?? this.heading ?? 0;
    this.heading = this.heading === null ? wantHeading : smoothHeading(this.heading, wantHeading, dtS);
    this.range = this.range === null ? frame.rangeM : smoothValue(this.range, frame.rangeM, dtS, 1.2);
    this.smoothedZoom =
      this.smoothedZoom === null
        ? this._zoomFactor
        : smoothValue(this.smoothedZoom, this._zoomFactor, dtS, ZOOM_SMOOTH_S);
    if (this.topDown) {
      let pose = topDownPose(frame.center, this.range * this.smoothedZoom, MIN_2D_HEIGHT_M, this.maxHeightM);
      if (this.resumeFrom && this.resumeT < 1) {
        this.resumeT = Math.min(1, this.resumeT + dtS / this.transitionS);
        const blended = blendPose(this.resumeFrom, pose, this.resumeT, 0);
        pose = {
          ...blended,
          heightM: clamp2DHeight(blended.heightM, MIN_2D_HEIGHT_M, this.maxHeightM),
          headingDeg: 0,
          pitchDeg: -90,
        };
        if (this.resumeT >= 1) this.resumeFrom = null;
      }
      return pose;
    }
    let pose = followPose(frame.center, this.heading, { ...this.options, rangeM: this.range * this.smoothedZoom });
    pose = keepAboveGround(pose, frame.center, groundHeightAt?.(pose.lat, pose.lng) ?? null);
    if (this.resumeFrom && this.resumeT < 1) {
      this.resumeT = Math.min(1, this.resumeT + dtS / this.transitionS);
      const from = this.resumeFrom;
      const arcM = this.arc ? Math.min(4000, horizontalDistM(from, pose) * 0.35) : 0;
      pose = blendPose(from, pose, this.resumeT, arcM);
      // 過場途中也不可低於地面
      const g = groundHeightAt?.(pose.lat, pose.lng) ?? null;
      if (g !== null && Number.isFinite(g) && pose.heightM < g + 60) pose = { ...pose, heightM: g + 60 };
      if (this.resumeT >= 1) this.resumeFrom = null;
    }
    return pose;
  }
}

export interface OrbitOptions {
  /** 鏡頭到中心的直線距離 */
  rangeM: number;
  pitchDeg: number;
  /** 轉一圈的秒數 */
  periodS: number;
}

export const DEFAULT_ORBIT: OrbitOptions = { rangeM: 1200, pitchDeg: -32, periodS: 40 };

/**
 * 繞著一個點轉圈的空拍鏡頭（觀戰室活動結束後繞終點）。鏡頭一直朝向中心，方位每秒轉 360/periodS 度。
 * 開始時從目前鏡頭平滑飛過去；全程不低於地面。
 */
export class OrbitCamera {
  private angle: number | null = null;
  private _zoomFactor = DEFAULT_ZOOM_FACTOR;
  private smoothedZoom: number | null = null;
  private from: CameraPose | null = null;
  private t = 1;
  /** 2D 俯視模式：固定正北俯視終點，不旋轉、不傾斜 */
  public topDown = false;
  public maxHeightM = MAX_2D_HEIGHT_M;

  constructor(public options: OrbitOptions = DEFAULT_ORBIT) {}

  get zoomFactor(): number {
    return this._zoomFactor;
  }

  set zoomFactor(factor: number) {
    this._zoomFactor = clampZoomFactor(factor);
  }

  /** 從目前鏡頭開始（angleDeg 為起始方位，通常取目前鏡頭的方位，轉起來才不會先甩一下） */
  start(from: CameraPose | null, angleDeg: number): void {
    this.angle = normalizeDeg(angleDeg);
    this.smoothedZoom = null;
    this.from = from;
    this.t = from ? 0 : 1;
  }

  update(center: GeoTarget, dtS: number, groundHeightAt?: (lat: number, lng: number) => number | null): CameraPose {
    if (this.angle === null) this.angle = 0;
    this.angle = normalizeDeg(this.angle + (360 * dtS) / Math.max(1, this.options.periodS));
    this.smoothedZoom =
      this.smoothedZoom === null
        ? this._zoomFactor
        : smoothValue(this.smoothedZoom, this._zoomFactor, dtS, ZOOM_SMOOTH_S);
    if (this.topDown) {
      let pose = topDownPose(center, this.options.rangeM * this.smoothedZoom, MIN_2D_HEIGHT_M, this.maxHeightM);
      if (this.from && this.t < 1) {
        this.t = Math.min(1, this.t + dtS / 2);
        const blended = blendPose(this.from, pose, this.t, 0);
        pose = {
          ...blended,
          heightM: clamp2DHeight(blended.heightM, MIN_2D_HEIGHT_M, this.maxHeightM),
          headingDeg: 0,
          pitchDeg: -90,
        };
        if (this.t >= 1) this.from = null;
      }
      return pose;
    }
    let pose = followPose(center, this.angle, { ...this.options, rangeM: this.options.rangeM * this.smoothedZoom });
    pose = keepAboveGround(pose, center, groundHeightAt?.(pose.lat, pose.lng) ?? null);
    if (this.from && this.t < 1) {
      this.t = Math.min(1, this.t + dtS / 3);
      pose = blendPose(this.from, pose, this.t, Math.min(4000, horizontalDistM(this.from, pose) * 0.35));
      const g = groundHeightAt?.(pose.lat, pose.lng) ?? null;
      if (g !== null && Number.isFinite(g) && pose.heightM < g + 60) pose = { ...pose, heightM: g + 60 };
      if (this.t >= 1) this.from = null;
    }
    return pose;
  }
}
