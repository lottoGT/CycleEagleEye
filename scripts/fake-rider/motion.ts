import { pointAtDistance, type RoutePoint, type TelemetryReport } from '@cgel/shared';
import type { RegroupCoordinator } from './regroup.js';

export function seededRandom(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max, n));
export const speedKmh = (flat: number, grade: number) =>
  clamp(flat * Math.exp(-0.065 * grade), Math.min(4, flat), 75);

export function gpsDrift(random: () => number) {
  let angle = random() * 2 * Math.PI;
  let radius = 3 + random() * 5;
  return (lat: number, lng: number) => {
    angle += (random() - 0.5) * 0.38;
    radius = clamp(radius + random() - 0.5, 3, 8);
    const offset = random() < 0.007 ? 30 + random() * 50 : radius;
    return {
      lat: clamp(lat + offset * Math.sin(angle) / 111320, -90, 90),
      lng: ((lng + offset * Math.cos(angle) / (111320 * Math.max(0.001, Math.cos(lat * Math.PI / 180))) + 540) % 360) - 180,
      accuracyM: offset + 1,
    };
  };
}

export function stopDistances(endM: number, signals: number[] | null, random: () => number) {
  if (signals !== null) return signals.filter(() => random() < 0.45);
  const stops: number[] = [];
  for (let d = 0; (d += 450 + random() * 1050) < endM;) stops.push(d);
  return stops;
}

export interface MotionOptions {
  flatKmh: number;
  stops: number[];
  drift: boolean;
  hr: boolean;
  power: boolean;
  source: 'phone' | 'karoo';
  regroup?: {
    coordinator: RegroupCoordinator;
    riderIndex: number;
  };
}

export class Motion {
  distanceM = 0;
  elapsedS = 0;
  private stopIndex = 0;
  private waitingS = 0;
  private regroupIndex = 0;
  private regroupWaiting = false;
  private regroupCompleted = false;
  private lastTs: number | null = null;
  private readonly drift;
  readonly endM: number;

  constructor(private points: RoutePoint[], private options: MotionOptions, private random: () => number) {
    this.endM = points.at(-1)?.distM ?? 0;
    if (!(this.endM > 0)) throw new Error('路線至少要有兩個不同位置');
    this.drift = gpsDrift(random);
  }

  get isRegrouping(): boolean {
    return this.regroupWaiting;
  }

  get finished(): boolean {
    return this.options.regroup ? this.regroupCompleted : this.distanceM >= this.endM;
  }

  sample(seconds: number, ts: number): TelemetryReport {
    const prevTs = this.lastTs ?? ts;
    this.lastTs = ts;
    this.elapsedS += seconds;
    let remaining = seconds;

    if (this.regroupWaiting && this.options.regroup) {
      const coord = this.options.regroup.coordinator;
      const departAt = coord.departAtTs(this.regroupIndex);
      if (departAt === null || ts < departAt) {
        remaining = 0;
      } else {
        const span = ts - prevTs;
        remaining = span > 0 && seconds > 0 ? seconds * Math.min(1, (ts - departAt) / span) : 0;
        this.regroupWaiting = false;
        this.regroupIndex++;
        if (this.regroupIndex >= coord.distancesM.length) {
          this.regroupCompleted = true;
        }
        while ((this.options.stops[this.stopIndex] ?? Infinity) <= this.distanceM + 1e-6) {
          this.stopIndex++;
        }
      }
    }

    while (remaining > 0 && this.distanceM < this.endM && !this.regroupWaiting) {
      if (this.waitingS > 0) {
        const wait = Math.min(this.waitingS, remaining);
        this.waitingS -= wait;
        remaining -= wait;
        continue;
      }
      const here = pointAtDistance(this.points, this.distanceM)!;
      const speed = speedKmh(this.options.flatKmh, here.gradePct) / 3.6;
      const nextStop = this.options.stops[this.stopIndex] ?? Infinity;
      const nextRegroup = this.options.regroup && this.regroupIndex < this.options.regroup.coordinator.distancesM.length
        ? Math.min(this.endM, this.options.regroup.coordinator.distancesM[this.regroupIndex]!)
        : Infinity;
      // Short steps follow changing grades even in accelerated runs.
      const step = Math.min(remaining, 2, (nextStop - this.distanceM) / speed, (nextRegroup - this.distanceM) / speed);
      this.distanceM = Math.min(this.endM, this.distanceM + step * speed);
      remaining -= step;
      if (nextRegroup - this.distanceM < 1e-6) {
        this.distanceM = nextRegroup;
        while ((this.options.stops[this.stopIndex] ?? Infinity) <= this.distanceM + 1e-6) {
          this.stopIndex++;
        }
        this.waitingS = 0;
        this.regroupWaiting = true;
        this.options.regroup!.coordinator.arrive(this.regroupIndex, this.options.regroup!.riderIndex, ts);
        break;
      }
      if (nextStop - this.distanceM < 1e-6) {
        this.distanceM = nextStop;
        this.stopIndex++;
        this.waitingS = 20 + this.random() * 40;
      }
    }
    const at = pointAtDistance(this.points, this.distanceM)!;
    const stopped = this.waitingS > 0 || this.regroupWaiting || this.distanceM >= this.endM;
    const speedMps = stopped ? 0 : speedKmh(this.options.flatKmh, at.gradePct) / 3.6;
    const coords = this.options.drift ? this.drift(at.lat, at.lng) : { lat: at.lat, lng: at.lng, accuracyM: 3 };
    return {
      ts, ...coords, speedMps, source: this.options.source,
      ...(speedMps > 0 && { headingDeg: at.headingDeg }),
      ...(at.eleM !== null && { eleM: at.eleM }),
      ...(this.options.hr && { hrBpm: stopped ? 104 : Math.round(clamp(137 + 2.4 * at.gradePct, 105, 188)) }),
      ...(this.options.power && { powerW: stopped ? 0 : Math.round(clamp(165 + 12 * at.gradePct, 45, 430)) }),
    };
  }
}
