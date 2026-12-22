import type { RoomSnapshot } from '@cgel/shared';
import type { SupportRole } from './options.js';

export const FRONT_AHEAD_MIN_M = 5_000;
export const FRONT_AHEAD_MAX_M = 15_000;
export const FRONT_DWELL_MIN_MS = 10 * 60_000;
export const FRONT_DWELL_MAX_MS = 20 * 60_000;
export const SWEEP_TRAIL_MIN_M = 500;
export const SWEEP_TRAIL_MAX_M = 2_000;
/** 最後一名尚未回報速度時的保守跟車速度上限（20 km/h） */
const SWEEP_UNKNOWN_SPEED_FALLBACK_MPS = 20 / 3.6;

export interface PackSummary {
  leadDistM: number;
  tailDistM: number;
  tailSpeedMps: number | null;
  riderCount: number;
}

export type SupportPhase = 'waiting_start' | 'driving' | 'dwelling' | 'following' | 'finished';

export interface SupportStep {
  distanceM: number;
  targetDistM: number;
  speedMps: number;
  parked: boolean;
  finished: boolean;
  phase: SupportPhase;
  dwellUntilMs: number | null;
}

const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max, n));

/** 從房間快照萃取全隊第一名與最後一名的路線距離與速度。 */
export function extractPackSummary(snapshot: Pick<RoomSnapshot, 'riders' | 'states'>): PackSummary | null {
  const positioned = snapshot.states.filter(
    (s): s is typeof s & { routeDistM: number } =>
      s.routeDistM !== null && Number.isFinite(s.routeDistM) && s.routeDistM >= 0,
  );
  if (positioned.length === 0) return null;

  const finishedIds = new Set(snapshot.riders.filter(r => r.finishedAt != null).map(r => r.id));
  let leadDistM = -Infinity;
  for (const s of positioned) {
    if (s.routeDistM > leadDistM) leadDistM = s.routeDistM;
  }

  const active = positioned.filter(s => !finishedIds.has(s.riderId));
  const tailPool = active.length > 0 ? active : positioned;
  let tail = tailPool[0]!;
  for (const s of tailPool) {
    if (s.routeDistM < tail.routeDistM) tail = s;
  }

  const tailSpeedMps =
    tail.speedKph !== null && Number.isFinite(tail.speedKph) && tail.speedKph >= 0
      ? tail.speedKph / 3.6
      : null;

  return {
    leadDistM,
    tailDistM: tail.routeDistM,
    tailSpeedMps,
    riderCount: positioned.length,
  };
}

/** 前方補給車單輪目標距離：第一名 + 5~15 km，不回頭且不超過路線全長。 */
export function computeFrontTargetDistM(
  leadDistM: number,
  currentDistM: number,
  routeLengthM: number,
  random: () => number,
): number {
  const aheadM = FRONT_AHEAD_MIN_M + random() * (FRONT_AHEAD_MAX_M - FRONT_AHEAD_MIN_M);
  return clamp(Math.max(currentDistM, leadDistM + aheadM), 0, routeLengthM);
}

/** 隊尾收容車目標距離：最後一名 - 0.5~2 km，介於 [0, routeLengthM]。 */
export function computeSweepTargetDistM(
  tailDistM: number,
  routeLengthM: number,
  trailGapM: number,
): number {
  const gap = clamp(trailGapM, SWEEP_TRAIL_MIN_M, SWEEP_TRAIL_MAX_M);
  return clamp(tailDistM - gap, 0, routeLengthM);
}

export interface SweepStepInput {
  currentDistM: number;
  tailDistM: number;
  tailSpeedMps: number | null;
  trailGapM: number;
  routeLengthM: number;
  maxSpeedMps: number;
  dtS: number;
}

/**
 * 計算隊尾收容車單步位移：
 * - 目標永遠落在 [0, min(tailDistM - gap, routeLengthM)]
 * - 距離最後一名 2 km 內時，車速不超過最後一名速度
 * - 永遠不超越最後一名，也不超過路線全長
 */
export function computeSweepStep(input: SweepStepInput): {
  nextDistM: number;
  speedMps: number;
  targetDistM: number;
} {
  const { currentDistM, tailDistM, tailSpeedMps, trailGapM, routeLengthM, maxSpeedMps, dtS } = input;
  const targetDistM = computeSweepTargetDistM(tailDistM, routeLengthM, trailGapM);
  if (currentDistM >= routeLengthM - 1e-6) {
    return { nextDistM: routeLengthM, speedMps: 0, targetDistM };
  }

  const ceilingDistM = Math.min(targetDistM, tailDistM, routeLengthM);
  if (currentDistM >= ceilingDistM - 1e-6 || dtS <= 0) {
    return { nextDistM: Math.min(currentDistM, routeLengthM), speedMps: 0, targetDistM };
  }

  const gapToTailM = tailDistM - currentDistM;
  let allowedSpeedMps: number;
  if (tailSpeedMps !== null) {
    if (gapToTailM <= SWEEP_TRAIL_MAX_M) {
      // 在收容跟車區間內：車速絕不超過最後一名
      allowedSpeedMps = Math.min(maxSpeedMps, Math.max(0, tailSpeedMps));
    } else if (tailSpeedMps === 0) {
      // 最後一名停下但收容車超過 2 km 遠：靠近到 2 km 邊界即停
      const catchupCeiling = Math.min(ceilingDistM, Math.max(0, tailDistM - SWEEP_TRAIL_MAX_M));
      const rem = Math.max(0, catchupCeiling - currentDistM);
      const stepM = Math.min(rem, maxSpeedMps * dtS);
      const nextDistM = Math.min(routeLengthM, currentDistM + stepM);
      return {
        nextDistM,
        speedMps: stepM > 1e-6 ? Math.min(maxSpeedMps, stepM / dtS) : 0,
        targetDistM,
      };
    } else {
      // 距離超過 2 km（例如晚啟動）：可追近至 2 km 內，但仍絕不超過 targetDistM
      allowedSpeedMps = maxSpeedMps;
    }
  } else {
    allowedSpeedMps = Math.min(maxSpeedMps, SWEEP_UNKNOWN_SPEED_FALLBACK_MPS);
  }

  const stepM = Math.min(ceilingDistM - currentDistM, allowedSpeedMps * dtS);
  const nextDistM = Math.min(routeLengthM, currentDistM + stepM);
  const speedMps = stepM > 1e-6 ? Math.min(allowedSpeedMps, stepM / dtS) : 0;
  return { nextDistM, speedMps, targetDistM };
}

export interface PlannerOptions {
  maxSpeedMps: number;
  random: () => number;
}

export class SupportPlanner {
  distanceM = 0;
  targetDistM = 0;
  speedMps = 0;
  parked = true;
  finished = false;
  phase: SupportPhase = 'waiting_start';
  dwellUntilMs: number | null = null;
  pack: PackSummary | null = null;
  readonly trailGapM: number;
  private pendingAheadM: number | null = null;

  constructor(
    readonly role: SupportRole,
    readonly routeLengthM: number,
    private readonly opts: PlannerOptions,
  ) {
    if (!(routeLengthM > 0)) throw new Error('路線全長須大於 0');
    this.trailGapM = SWEEP_TRAIL_MIN_M + opts.random() * (SWEEP_TRAIL_MAX_M - SWEEP_TRAIL_MIN_M);
  }

  updatePack(pack: PackSummary | null): void {
    this.pack = pack;
  }

  private rollAheadM(): number {
    return FRONT_AHEAD_MIN_M + this.opts.random() * (FRONT_AHEAD_MAX_M - FRONT_AHEAD_MIN_M);
  }

  private rollDwellMs(): number {
    return FRONT_DWELL_MIN_MS + this.opts.random() * (FRONT_DWELL_MAX_MS - FRONT_DWELL_MIN_MS);
  }

  step(dtS: number, nowMs: number): SupportStep {
    if (this.distanceM >= this.routeLengthM - 1e-6) {
      this.distanceM = this.routeLengthM;
      this.speedMps = 0;
      this.parked = true;
      this.finished = true;
      this.phase = 'finished';
      return this.snapshot();
    }

    if (this.role === 'front') {
      return this.stepFront(dtS, nowMs);
    }
    return this.stepSweep(dtS);
  }

  private stepFront(dtS: number, nowMs: number): SupportStep {
    if (this.phase === 'waiting_start') {
      if (this.pack !== null) {
        this.targetDistM = computeFrontTargetDistM(
          this.pack.leadDistM,
          this.distanceM,
          this.routeLengthM,
          this.opts.random,
        );
        if (this.targetDistM > this.distanceM + 1e-6) {
          this.phase = 'driving';
        }
      }
    } else if (this.phase === 'dwelling') {
      if (this.dwellUntilMs !== null && nowMs >= this.dwellUntilMs) {
        this.dwellUntilMs = null;
        this.pendingAheadM = this.rollAheadM();
      }
      if (this.dwellUntilMs === null && this.pack !== null) {
        const ahead = this.pendingAheadM ?? this.rollAheadM();
        this.pendingAheadM = ahead;
        const candidate = clamp(this.pack.leadDistM + ahead, 0, this.routeLengthM);
        if (candidate > this.distanceM + 1e-6) {
          this.targetDistM = candidate;
          this.pendingAheadM = null;
          this.phase = 'driving';
        }
      }
    }

    if (this.phase === 'driving') {
      const target = Math.min(this.targetDistM, this.routeLengthM);
      const rem = Math.max(0, target - this.distanceM);
      const move = Math.min(rem, this.opts.maxSpeedMps * Math.max(0, dtS));
      this.distanceM = Math.min(this.routeLengthM, this.distanceM + move);
      if (this.distanceM >= this.routeLengthM - 1e-6) {
        this.distanceM = this.routeLengthM;
        this.speedMps = 0;
        this.parked = true;
        this.finished = true;
        this.phase = 'finished';
      } else if (this.distanceM >= target - 1e-6) {
        this.distanceM = target;
        this.speedMps = 0;
        this.parked = true;
        this.phase = 'dwelling';
        this.dwellUntilMs = nowMs + this.rollDwellMs();
      } else {
        this.speedMps = dtS > 0 ? Math.min(this.opts.maxSpeedMps, move / dtS) : 0;
        this.parked = false;
      }
    } else {
      this.speedMps = 0;
      this.parked = true;
    }

    return this.snapshot();
  }

  private stepSweep(dtS: number): SupportStep {
    if (this.pack === null) {
      this.speedMps = 0;
      this.parked = true;
      this.phase = 'waiting_start';
      return this.snapshot();
    }

    const res = computeSweepStep({
      currentDistM: this.distanceM,
      tailDistM: this.pack.tailDistM,
      tailSpeedMps: this.pack.tailSpeedMps,
      trailGapM: this.trailGapM,
      routeLengthM: this.routeLengthM,
      maxSpeedMps: this.opts.maxSpeedMps,
      dtS,
    });
    this.distanceM = res.nextDistM;
    this.targetDistM = res.targetDistM;
    this.speedMps = res.speedMps;
    this.parked = res.speedMps === 0;
    if (this.distanceM >= this.routeLengthM - 1e-6) {
      this.distanceM = this.routeLengthM;
      this.speedMps = 0;
      this.parked = true;
      this.finished = true;
      this.phase = 'finished';
    } else {
      this.phase = 'following';
    }
    return this.snapshot();
  }

  private snapshot(): SupportStep {
    return {
      distanceM: this.distanceM,
      targetDistM: this.targetDistM,
      speedMps: this.speedMps,
      parked: this.parked,
      finished: this.finished,
      phase: this.phase,
      dwellUntilMs: this.dwellUntilMs,
    };
  }
}
