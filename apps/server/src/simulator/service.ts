/**
 * 開發用模擬器：在活動裡放 N 位假車手沿路線前進。步進邏輯參考舊版 SimulatorService
 * （依坡度與個人能力決定速度），但遙測走 RoomService.ingest，和真車手完全相同的路徑。
 * 假車手存成一般車手（riders.simulated = 1），停止後保留，再次啟動會沿用。
 */
import {
  AVATARS,
  DEFAULT_BIKE_KG,
  LETTER_AVATAR_ID,
  estimateCdA,
  estimatePowerW,
  getAvatar,
  pointAtDistance,
  type Route,
  type SimulatorStatus,
  type TelemetryReport,
} from '@cgel/shared';
import type { Clock, EventStore } from '../events/store.js';
import type { RiderStore } from '../riders/store.js';
import type { RouteProvider } from '../room/routeProvider.js';
import { telemetryWindow, type RoomService } from '../room/service.js';

interface SimRider {
  riderId: string;
  distM: number;
  /** 能力係數，越大越快；依序遞減，隊伍才會拉開 */
  factor: number;
  baseHr: number;
  /** 每三人一位有功率計（送量測功率），其餘讓 server 估算 */
  hasPowerMeter: boolean;
  bikeKg: number;
  cda: number;
  weightKg: number;
}

interface Sim {
  eventId: string;
  route: Route;
  riders: SimRider[];
  timeScale: number;
  intervalMs: number;
  step: number;
  timer: NodeJS.Timeout | null;
}

/**
 * 能力係數分三層：前 ~1/6 是領先群（1.12）、中段是主集團（1.0）、後 1/4 是落後群（0.85），
 * 同層內只差一點點，所以會自然形成幾個集團而不是平均散開。
 */
export function simFactor(i: number, n: number): number {
  if (n === 1) return 1;
  const frac = i / n;
  const tier = frac < 1 / 6 ? 1.12 : frac < 0.75 ? 1 : 0.85;
  return tier - 0.004 * (i % 4);
}

export type SimStartError = 'event_not_found' | 'route_required' | 'ride_not_live' | 'ride_ended';

/**
 * 模擬車手的名字。英文與中文交錯，Karoo 的字母圖示（A–Z、0–9 開頭）
 * 與中文名字的純色後備圖示在模擬時都看得到。
 */
const SIM_NAMES = ['Alex', '阿明', 'Ben', '小華', 'Chris', '志豪', 'Dana', '雅婷', 'Evan', '建宏', 'Fiona', '俊傑'];

export function simulatedName(index: number): string {
  const base = SIM_NAMES[index % SIM_NAMES.length] as string;
  const round = Math.floor(index / SIM_NAMES.length);
  return round === 0 ? `${base}（模擬）` : `${base} ${round + 1}（模擬）`;
}

export class SimulatorService {
  private sims = new Map<string, Sim>();

  constructor(
    private readonly deps: {
      events: EventStore;
      riders: RiderStore;
      room: RoomService;
      routes: RouteProvider;
      clock: Clock;
    },
  ) {}

  status(eventId: string): SimulatorStatus {
    const sim = this.sims.get(eventId);
    return {
      eventId,
      running: Boolean(sim?.timer),
      riderIds: sim?.riders.map((r) => r.riderId) ?? [],
      timeScale: sim?.timeScale ?? 1,
      intervalMs: sim?.intervalMs ?? 1000,
    };
  }

  /** autoRun = false 時不啟動計時器，測試用 tick() 手動步進 */
  start(
    eventId: string,
    opts: { riders: number; timeScale: number; intervalMs: number; autoRun?: boolean },
  ): { ok: true; status: SimulatorStatus } | { ok: false; code: SimStartError } {
    const event = this.deps.events.get(eventId);
    if (!event) return { ok: false, code: 'event_not_found' };
    const route = event.routeId ? this.deps.routes.getRoute(event.routeId) : null;
    if (!route || route.points.length < 2) return { ok: false, code: 'route_required' };
    const window = telemetryWindow(event, this.deps.clock());
    if (window !== 'open') return { ok: false, code: window };

    this.stop(eventId);
    const existing = this.deps.riders.listSimulated(eventId);
    for (let i = existing.length; i < opts.riders; i++) {
      const preset = AVATARS[i % AVATARS.length]!;
      existing.push(
        this.deps.riders.create({
          eventId,
          name: simulatedName(i),
          avatarId: LETTER_AVATAR_ID,
          heightCm: preset.heightCm,
          weightKg: preset.weightKg,
          ftpW: preset.defaultFtp,
          simulated: true,
          shareHeartRate: true,
          sharePower: true,
        }).rider,
      );
    }
    const chosen = existing.slice(0, opts.riders);
    const n = chosen.length;
    const riders: SimRider[] = chosen.map((r, i) => {
      const heightCm = r.heightCm ?? getAvatar(r.avatarId)?.heightCm ?? null;
      return {
        riderId: r.id,
        distM: route.points[0]!.distM,
        factor: simFactor(i, n),
        baseHr: 148 + ((i * 7) % 20),
        hasPowerMeter: i % 3 === 0,
        bikeKg: DEFAULT_BIKE_KG,
        cda: estimateCdA(heightCm, r.weightKg),
        weightKg: r.weightKg,
      };
    });
    const sim: Sim = { eventId, route, riders, timeScale: opts.timeScale, intervalMs: opts.intervalMs, step: 0, timer: null };
    this.sims.set(eventId, sim);
    if (opts.autoRun !== false) {
      sim.timer = setInterval(() => this.tick(eventId), opts.intervalMs);
      sim.timer.unref();
    }
    this.tick(eventId);
    return { ok: true, status: this.status(eventId) };
  }

  /** 所有假車手前進一步並送出遙測。活動結束（ingest 被拒）就自動停止。 */
  tick(eventId: string): void {
    const sim = this.sims.get(eventId);
    if (!sim) return;
    const points = sim.route.points;
    const endDist = points[points.length - 1]!.distM;
    const dtS = (sim.intervalMs / 1000) * sim.timeScale;
    const now = this.deps.clock();
    sim.step++;

    for (const [idx, r] of sim.riders.entries()) {
      const here = pointAtDistance(points, r.distM)!;
      let speedKph = 0;
      if (r.distM < endDist) {
        const base = Math.max(11, Math.min(46, (32 - here.gradePct * 2.1) * r.factor));
        const jitter = Math.sin(sim.step / 3 + idx) * 0.9;
        speedKph = Math.max(8, base + jitter);
        r.distM = Math.min(endDist, r.distM + (speedKph / 3.6) * dtS);
      }
      const at = pointAtDistance(points, r.distM)!;
      const speedMps = speedKph / 3.6;
      const report: TelemetryReport = {
        ts: now,
        lat: at.lat,
        lng: at.lng,
        ...(at.eleM === null ? {} : { eleM: at.eleM }),
        speedMps,
        headingDeg: at.headingDeg,
        hrBpm: Math.round(r.baseHr + Math.max(0, at.gradePct * 2.4) + Math.sin(sim.step / 5 + idx) * 3),
        cadenceRpm: speedKph > 0 ? Math.round(86 - Math.max(0, at.gradePct * 1.5)) : 0,
        source: 'simulator',
      };
      if (r.hasPowerMeter) {
        report.powerW = Math.min(
          2500,
          estimatePowerW({ speedMps, gradePct: at.gradePct, riderKg: r.weightKg, bikeKg: r.bikeKg, cdaM2: r.cda }),
        );
      }
      const rider = this.deps.riders.get(r.riderId);
      if (!rider) continue;
      const result = this.deps.room.ingest(rider, [report]);
      if (!result.ok) {
        this.stop(eventId);
        return;
      }
    }
  }

  stop(eventId: string): SimulatorStatus {
    const sim = this.sims.get(eventId);
    if (sim?.timer) clearInterval(sim.timer);
    if (sim) sim.timer = null;
    return this.status(eventId);
  }

  /** 停止並刪除假車手 */
  purge(eventId: string): void {
    this.stop(eventId);
    this.sims.delete(eventId);
    const ids = this.deps.riders.deleteSimulated(eventId);
    this.deps.room.forgetRiders(eventId, ids);
  }

  stopAll(): void {
    for (const id of this.sims.keys()) this.stop(id);
  }
}
