import { setTimeout as sleep } from 'node:timers/promises';
import { pointAtDistance, type RoutePoint, type SupportJoinResponse } from '@cgel/shared';
import { RequestError } from '../fake-rider/client.js';
import { seededRandom } from '../fake-rider/motion.js';
import type { SupportClient, TraccarAck } from './client.js';
import { isInOfflineWindow, type OfflineWindow, type SupportRole } from './options.js';
import { extractPackSummary, SupportPlanner, type SupportPhase } from './planner.js';

/** 停車時往路邊偏約 15 m，避免停在車道中央 */
const PARKED_LAT_OFFSET_DEG = 0.000135;

export interface SupportProbeOptions {
  client: SupportClient;
  trackerId: string;
  endsAt: number;
  fix: () => { lat: number; lng: number; ts: number; speedMps: number; headingDeg: number };
  signal?: AbortSignal;
  log: (message: string) => void;
  graceMs?: number;
  now?: () => number;
}

async function waitUntil(targetMs: number, now: () => number, signal?: AbortSignal): Promise<boolean> {
  while (now() < targetMs) {
    if (signal?.aborted) return false;
    const wait = Math.min(250, targetMs - now());
    try {
      await sleep(Math.max(1, wait), undefined, signal ? { signal } : undefined);
    } catch {
      return false;
    }
  }
  return !signal?.aborted;
}

export async function probeSupportAfterEnd(
  opts: SupportProbeOptions,
): Promise<{ skipped?: boolean; ok: boolean; ack?: TraccarAck }> {
  const now = opts.now ?? Date.now;
  const graceMs = opts.graceMs ?? 500;
  const ready = await waitUntil(opts.endsAt + graceMs, now, opts.signal);
  if (!ready) return { skipped: true, ok: false };

  let ack: TraccarAck;
  try {
    ack = await opts.client.sendTraccar(opts.trackerId, opts.fix());
  } catch (e) {
    const reason = e instanceof RequestError ? `HTTP ${e.status}（${e.code}）` : '連線失敗';
    const msg = `驗證失敗：結束後 Traccar 探測失敗（${reason}）`;
    opts.log(msg);
    throw new Error(msg);
  }

  if (ack.ok === false && ack.accepted === 0 && ack.reason === 'ride_ended') {
    opts.log('結束後驗證通過：Traccar 已拒收（reason: ride_ended）');
    return { ok: true, ack };
  }

  const msg = `驗證失敗：結束後 Traccar 未被拒（ok=${ack.ok}, accepted=${ack.accepted}, reason=${ack.reason ?? 'none'}）`;
  opts.log(msg);
  throw new Error(msg);
}

export interface RunSupportOptions {
  client: SupportClient;
  joined: SupportJoinResponse;
  hostCookie: string;
  role: SupportRole;
  maxSpeedKmh: number;
  pollMs: number;
  reportMs: number;
  seed: number;
  offlineTest?: OfflineWindow;
  afterEndProbe: boolean;
  signal: AbortSignal;
  log: (message: string) => void;
  now?: () => number;
}

function phaseLabel(role: SupportRole, phase: SupportPhase): string {
  switch (phase) {
    case 'waiting_start': return '待命（等待車手位置）';
    case 'driving': return '前往補給點';
    case 'dwelling': return '路邊補給停留中';
    case 'following': return role === 'sweep' ? '跟隨隊尾' : '行駛中';
    case 'finished': return '已抵達終點停駐';
  }
}

function positionAt(points: RoutePoint[], distanceM: number, parked: boolean) {
  const pt = pointAtDistance(points, distanceM);
  const base = pt ?? points[0]!;
  return {
    lat: base.lat + (parked ? PARKED_LAT_OFFSET_DEG : 0),
    lng: base.lng,
    headingDeg: pt?.headingDeg ?? 0,
  };
}

export async function runSupport(o: RunSupportOptions): Promise<void> {
  const now = o.now ?? Date.now;
  const points = o.joined.points;
  const routeLengthM = points.at(-1)?.distM ?? 0;
  if (points.length < 2 || !(routeLengthM > 0)) {
    throw new Error('此活動沒有路線，無法沿路線模擬補給車');
  }

  const planner = new SupportPlanner(o.role, routeLengthM, {
    maxSpeedMps: o.maxSpeedKmh / 3.6,
    random: seededRandom(o.seed),
  });

  let endsAt = o.joined.endsAt;
  let ended = now() >= endsAt;
  let sharing = false;
  let nextPollAt = 0;
  let nextReportAt = 0;
  let nextLogAt = 0;
  let lastTickAt = now();
  let lastStateTag = '';
  const stats = { sent: 0, rejected: 0, polls: 0 };

  const initialOffline = o.offlineTest ? isInOfflineWindow(o.offlineTest, now()) : false;
  if (!ended && !initialOffline) {
    await o.client.setSharing(o.joined.supportToken, true);
    sharing = true;
  }

  const roleDesc = o.role === 'front'
    ? '前方補給（第一名 +5~15 km，停留 10~20 分）'
    : `隊尾收容（最後一名 -${(planner.trailGapM / 1000).toFixed(2)} km，不超車）`;
  o.log(`已加入（${o.joined.name}，路線 ${(routeLengthM / 1000).toFixed(2)} km，${roleDesc}）`);
  if (initialOffline && o.offlineTest) {
    o.log(`下線測試：目前位於停用時段（${o.offlineTest.raw}），暫不開啟分享`);
  }

  try {
    while (!o.signal.aborted && !ended && now() < endsAt) {
      const current = now();

      // 1. 每 30 秒輪詢活動快照（使用主辦人 cookie）
      if (current >= nextPollAt) {
        nextPollAt = current + o.pollMs;
        try {
          const snap = await o.client.snapshot(o.joined.eventId, o.hostCookie);
          stats.polls++;
          endsAt = snap.endsAt;
          if (snap.status === 'ended') {
            ended = true;
            break;
          }
          planner.updatePack(extractPackSummary(snap));
        } catch (e) {
          if (e instanceof RequestError && e.status < 500 && e.status !== 429) throw e;
          o.log(`輪詢快照失敗：${e instanceof RequestError ? e.message : '網路連線失敗'}`);
        }
      }

      // 2. 下線測試切換分享開關
      if (o.offlineTest) {
        const shouldBeOffline = isInOfflineWindow(o.offlineTest, current);
        if (shouldBeOffline && sharing) {
          await o.client.setSharing(o.joined.supportToken, false);
          sharing = false;
          o.log(`下線測試：已關閉分享（${o.offlineTest.raw}）`);
        } else if (!shouldBeOffline && !sharing) {
          await o.client.setSharing(o.joined.supportToken, true);
          sharing = true;
          o.log('下線測試：已重新開啟分享');
        }
      }

      // 3. 更新車輛位移並每 reportMs 透過 Traccar 回報
      if (current >= nextReportAt) {
        const dtS = Math.max(0, (current - lastTickAt) / 1000);
        lastTickAt = current;
        nextReportAt = current + o.reportMs;

        const step = planner.step(dtS, current);
        if (sharing) {
          const pos = positionAt(points, step.distanceM, step.parked);
          try {
            const ack = await o.client.sendTraccar(o.joined.trackerId, {
              ...pos,
              ts: current,
              speedMps: step.speedMps,
            });
            if (ack.accepted > 0) {
              stats.sent += ack.accepted;
            } else {
              stats.rejected++;
              if (ack.reason === 'ride_ended') {
                ended = true;
                break;
              }
            }
          } catch (e) {
            stats.rejected++;
            o.log(`Traccar 回報失敗：${e instanceof RequestError ? e.message : '網路連線失敗'}`);
          }
        }

        const stateTag = `${step.phase}:${sharing ? 'on' : 'off'}`;
        if (current >= nextLogAt || stateTag !== lastStateTag) {
          const packNote = planner.pack
            ? o.role === 'front'
              ? `目標 ${(step.targetDistM / 1000).toFixed(2)} km；第一名 ${(planner.pack.leadDistM / 1000).toFixed(2)} km`
              : `目標 ${(step.targetDistM / 1000).toFixed(2)} km；最後一名 ${(planner.pack.tailDistM / 1000).toFixed(2)} km`
            : '尚無車手定位';
          const shareNote = sharing ? '' : '（下線中）';
          o.log(
            `${(step.distanceM / 1000).toFixed(2)}/${(routeLengthM / 1000).toFixed(2)} km　` +
            `${(step.speedMps * 3.6).toFixed(1)} km/h　${phaseLabel(o.role, step.phase)}${shareNote}（${packNote}）`,
          );
          nextLogAt = current + 30_000;
          lastStateTag = stateTag;
        }
      }

      const wakeAt = Math.min(nextPollAt, nextReportAt, endsAt);
      const waitMs = Math.max(50, Math.min(250, wakeAt - now()));
      try {
        await sleep(waitMs, undefined, { signal: o.signal });
      } catch {
        break;
      }
    }

    if (o.afterEndProbe && !o.signal.aborted) {
      const pos = positionAt(points, planner.distanceM, true);
      await probeSupportAfterEnd({
        client: o.client,
        trackerId: o.joined.trackerId,
        endsAt,
        fix: () => ({ ...pos, ts: now(), speedMps: 0 }),
        signal: o.signal,
        log: o.log,
        now,
      });
    }
  } finally {
    if (sharing && !ended && now() < endsAt) {
      await o.client.setSharing(o.joined.supportToken, false).catch(() => {});
    }
    o.log(
      `已結束：送達 ${stats.sent} 筆、被拒 ${stats.rejected} 筆、輪詢快照 ${stats.polls} 次、最終里程 ${(planner.distanceM / 1000).toFixed(2)}/${(routeLengthM / 1000).toFixed(2)} km`,
    );
  }
}
