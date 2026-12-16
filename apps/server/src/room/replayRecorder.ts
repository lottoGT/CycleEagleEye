import { REPLAY_SAMPLE_MS, RIDER_OFFLINE_AFTER_MS, type ReplayPoint } from '@cgel/shared';
import type { ReplayStore } from '../replay/store.js';
import type { TrackingPosition } from './leaderTracking.js';

interface ReplayFix {
  id: string;
  ts: number;
  aliveAt: number;
  point: ReplayPoint | null; // 暫停追蹤也留時間戳，避免晚到的舊點重新公開位置。
}

export function replayFix(id: string, ts: number, pos: TrackingPosition | null, aliveAt = ts): ReplayFix {
  return {
    id,
    ts,
    aliveAt,
    point: pos && [
      id,
      Math.round(pos.lat * 1e6) / 1e6,
      Math.round(pos.lng * 1e6) / 1e6,
      pos.routeDistM === null ? null : Math.round(pos.routeDistM),
    ],
  };
}

interface Frame {
  t: number;
  fixes: Map<string, ReplayFix>;
}

/** 一個房間一條取樣時間軸。共用影格中的每位車手都保有自己的定位時間。 */
export class ReplayRecorder {
  private readonly frames: Frame[];

  constructor(private readonly store: ReplayStore, private readonly eventId: string) {
    // 重啟後仍可合併既有影格。舊格式只有影格時間，視為當時觀測到的位置。
    this.frames = store.load(eventId).frames.map(({ t, p }) => ({
      t,
      fixes: new Map(p.map(point => [point[0], { id: point[0], ts: t, aliveAt: t, point }])),
    }));
  }

  private lowerBound(t: number): number {
    let lo = 0;
    let hi = this.frames.length;
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2);
      if (this.frames[mid]!.t < t) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  fixAt(id: string, t: number): ReplayFix | undefined {
    const i = this.lowerBound(t);
    const frame = this.frames[i]?.t === t ? this.frames[i] : this.frames[i - 1];
    return frame?.fixes.get(id);
  }

  record(fix: ReplayFix, currentFixes: () => Iterable<ReplayFix>): boolean {
    const { id, ts } = fix;
    const i = this.lowerBound(ts);
    const prev = this.frames[i - 1];
    const next = this.frames[i];
    let changed = false;
    if ((!prev || ts - prev.t >= REPLAY_SAMPLE_MS) && (!next || next.t - ts >= REPLAY_SAMPLE_MS)) {
      const fixes = new Map<string, ReplayFix>();
      // 只有插入舊區間時才沿用前一格的其他車手，並依實際定位時間判斷離線。
      if (next && prev) {
        for (const [peer, old] of prev.fixes) {
          if (ts - old.aliveAt <= RIDER_OFFLINE_AFTER_MS) fixes.set(peer, old);
        }
      }
      for (const live of currentFixes()) {
        const lastSeen = live.aliveAt <= ts ? live.aliveAt : live.ts;
        if (live.ts <= ts && ts - lastSeen <= RIDER_OFFLINE_AFTER_MS && live.ts >= (fixes.get(live.id)?.ts ?? 0)) {
          fixes.set(live.id, { ...live, aliveAt: lastSeen });
        }
      }
      fixes.set(id, fix);
      if ([...fixes.values()].some(f => f.point)) {
        const frame = { t: ts, fixes };
        this.save(frame);
        this.frames.splice(i, 0, frame);
        changed = true;
      }
    }

    // 同一區間已有其他人觸發的影格時，更新該車手，直到下一筆較新的定位或離線。
    for (let j = i; j < this.frames.length; j++) {
      const frame = this.frames[j]!;
      if (frame.t - ts > RIDER_OFFLINE_AFTER_MS) break;
      const old = frame.fixes.get(id);
      if (old && old.ts > ts) break;
      if (old?.ts === ts) continue;
      const fixes = new Map(frame.fixes).set(id, fix);
      this.save({ t: frame.t, fixes });
      frame.fixes = fixes;
      changed = true;
    }
    return changed;
  }

  private save(frame: Frame): void {
    const points: ReplayPoint[] = [];
    for (const fix of frame.fixes.values()) if (fix.point) points.push(fix.point);
    this.store.append(this.eventId, { t: frame.t, p: points });
  }
}
