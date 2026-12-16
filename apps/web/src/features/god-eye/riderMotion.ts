/**
 * 車手光點的平滑移動。每次收到新位置時，從「目前畫面上的位置」內插到新位置，
 * 內插時間取最近幾次更新間隔的平均，所以光點會連續移動而不是瞬移。
 * 不依賴 Cesium；檢視器每一幀用 sample() 取得要畫的位置。
 */
import type { formatRiderLabel } from '../spectator/board.js';
import { angleDiffDeg, normalizeDeg } from './cameraPose.js';

/** 檢視器的光點輸入。預覽傳一個，觀戰室傳多個 */
export interface ViewerRider {
  id: string;
  /** CSS 顏色，例如 #f97316 */
  color: string;
  lat: number;
  lng: number;
  /** 沒有海拔時為 null；顯示時光點仍貼地 */
  eleM: number | null;
  /** 不知道方向時為 null */
  headingDeg: number | null;
  label?: string;
  spectatorLabel?: ReturnType<typeof formatRiderLabel>;
  /** false 時光點變暗（觀戰室的離線車手） */
  online?: boolean;
}

export interface MotionSample {
  lat: number;
  lng: number;
  eleM: number | null;
  headingDeg: number | null;
}

interface Track {
  from: MotionSample;
  to: MotionSample;
  startMs: number;
  durationMs: number;
  lastUpdateMs: number;
  avgIntervalMs: number | null;
}

/** 超過這個距離視為跳轉（例如拖動進度條），直接就位不內插 */
const TELEPORT_M = 3000;
const M_PER_DEG = 111_320;

function approxDistM(a: MotionSample, b: MotionSample): number {
  const dy = (b.lat - a.lat) * M_PER_DEG;
  const dx = (b.lng - a.lng) * M_PER_DEG * Math.cos((a.lat * Math.PI) / 180);
  return Math.hypot(dx, dy);
}

function lerpSample(a: MotionSample, b: MotionSample, t: number): MotionSample {
  const eleM = a.eleM !== null && b.eleM !== null ? a.eleM + (b.eleM - a.eleM) * t : b.eleM;
  let headingDeg: number | null = b.headingDeg;
  if (a.headingDeg !== null && b.headingDeg !== null) {
    headingDeg = normalizeDeg(a.headingDeg + angleDiffDeg(a.headingDeg, b.headingDeg) * t);
  }
  return { lat: a.lat + (b.lat - a.lat) * t, lng: a.lng + (b.lng - a.lng) * t, eleM, headingDeg };
}

export class RiderMotion {
  private tracks = new Map<string, Track>();

  constructor(
    private readonly minDurationMs = 50,
    private readonly maxDurationMs = 5000,
  ) {}

  /** 套用一批新位置；不在清單裡的車手會被移除 */
  update(riders: readonly ViewerRider[], nowMs: number): void {
    const seen = new Set<string>();
    for (const r of riders) {
      seen.add(r.id);
      const next: MotionSample = { lat: r.lat, lng: r.lng, eleM: r.eleM, headingDeg: r.headingDeg };
      const t = this.tracks.get(r.id);
      if (!t) {
        this.tracks.set(r.id, { from: next, to: next, startMs: nowMs, durationMs: 0, lastUpdateMs: nowMs, avgIntervalMs: null });
        continue;
      }
      if (t.to.lat === next.lat && t.to.lng === next.lng && t.to.eleM === next.eleM && t.to.headingDeg === next.headingDeg) {
        continue;
      }
      const interval = nowMs - t.lastUpdateMs;
      const avg = t.avgIntervalMs === null ? interval : t.avgIntervalMs * 0.7 + interval * 0.3;
      const current = this.sampleTrack(t, nowMs);
      const teleport = approxDistM(current, next) > TELEPORT_M;
      this.tracks.set(r.id, {
        from: teleport ? next : current,
        to: next,
        startMs: nowMs,
        durationMs: teleport ? 0 : Math.min(this.maxDurationMs, Math.max(this.minDurationMs, avg)),
        lastUpdateMs: nowMs,
        avgIntervalMs: avg,
      });
    }
    for (const id of [...this.tracks.keys()]) if (!seen.has(id)) this.tracks.delete(id);
  }

  /** 立即把某位車手放到目前的目標位置（跳轉進度時用） */
  snap(id: string): void {
    const t = this.tracks.get(id);
    if (t) t.from = t.to;
  }

  sample(id: string, nowMs: number): MotionSample | null {
    const t = this.tracks.get(id);
    return t ? this.sampleTrack(t, nowMs) : null;
  }

  ids(): string[] {
    return [...this.tracks.keys()];
  }

  private sampleTrack(t: Track, nowMs: number): MotionSample {
    if (t.durationMs <= 0) return t.to;
    const k = Math.min(1, Math.max(0, (nowMs - t.startMs) / t.durationMs));
    return lerpSample(t.from, t.to, k);
  }
}
