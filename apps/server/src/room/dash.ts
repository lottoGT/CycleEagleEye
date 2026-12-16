import { Hono } from 'hono';
import {
  API,
  DASH_CHAT_LIMIT,
  DASH_CHAT_TEXT_MAX,
  haversineM,
  type RiderDashResponse,
  type RiderState,
  type RoomSnapshot,
  type WeatherSample,
} from '@cgel/shared';
import { linkExpiredError } from '../auth/eventAccess.js';
import { apiError, pathParam } from '../errors.js';
import { riderFromBearer } from '../riders/routes.js';
import type { Services } from '../services.js';

const OBSERVATION_MAX_WIND_AGE_MS = 90 * 60_000;
const SAME_POINT_EPSILON_M = 1e-3;

function truncateChatText(text: string): string {
  const chars = Array.from(text);
  if (chars.length <= DASH_CHAT_TEXT_MAX) return text;
  return `${chars.slice(0, DASH_CHAT_TEXT_MAX - 1).join('')}…`;
}

function hasWindData(s: WeatherSample): boolean {
  return s.windSpeedMps !== null || s.windGustMps !== null || s.windFromDeg !== null;
}

/** 從已快取的氣象樣本中選離車手最近的風；同一點觀測優先（不超過 90 分鐘），沒有可用風資料回 null */
export function selectWind(
  samples: readonly WeatherSample[],
  selfState: Pick<RiderState, 'lat' | 'lng' | 'routeDistM'>,
  now: number,
): RiderDashResponse['wind'] {
  const distanceOf =
    selfState.routeDistM !== null
      ? (s: WeatherSample) => Math.abs(s.routeDistM - (selfState.routeDistM as number))
      : (s: WeatherSample) => haversineM(selfState, s);

  let best: WeatherSample | null = null;
  let bestDist = Infinity;

  for (const s of samples) {
    if (!hasWindData(s)) continue;
    if (s.kind === 'observation' && now - s.time > OBSERVATION_MAX_WIND_AGE_MS) continue;

    const d = distanceOf(s);
    if (d < bestDist - SAME_POINT_EPSILON_M) {
      best = s;
      bestDist = d;
      continue;
    }
    if (Math.abs(d - bestDist) <= SAME_POINT_EPSILON_M && best !== null) {
      if (s.kind !== best.kind) {
        if (s.kind === 'observation') {
          best = s;
          bestDist = Math.min(bestDist, d);
        }
      } else if (Math.abs(now - s.time) < Math.abs(now - best.time)) {
        best = s;
        bestDist = Math.min(bestDist, d);
      }
    }
  }

  if (!best) return null;
  return {
    speedMps: best.windSpeedMps,
    gustMps: best.windGustMps,
    fromDeg: best.windFromDeg,
    time: best.time,
    kind: best.kind,
  };
}

function computeGapAndRank(snap: RoomSnapshot, riderId: string) {
  const riderNameById = new Map(snap.riders.map((r) => [r.id, r.name]));
  const rankedStates = snap.states.filter((st) => st.rank !== null);
  const selfState = snap.states.find((st) => st.riderId === riderId) ?? null;
  const rank = selfState?.rank ?? null;
  const rankedCount = rankedStates.length;

  let gap: RiderDashResponse['gap'] = null;
  if (rank !== null) {
    if (rank === 1) {
      const second = rankedStates.find((st) => st.rank === 2);
      if (second && second.gapToLeaderM !== null) {
        gap = {
          to: 'second',
          meters: second.gapToLeaderM,
          name: riderNameById.get(second.riderId) ?? '',
        };
      }
    } else {
      const leader = rankedStates.find((st) => st.rank === 1);
      if (leader && selfState?.gapToLeaderM != null) {
        gap = {
          to: 'leader',
          meters: selfState.gapToLeaderM,
          name: riderNameById.get(leader.riderId) ?? '',
        };
      }
    }
  }

  return { selfState, rank, rankedCount, gap };
}

/** 車錶儀表板精簡狀態路由（GET API.riderDash） */
export function dashRoutes(s: Services) {
  const app = new Hono();

  app.get(API.riderDash(':eventId'), (c) => {
    const eventId = pathParam(c, 'eventId');
    const event = s.events.get(eventId);
    if (!event) return apiError(c, 404, 'event_not_found', '找不到活動');
    const rider = riderFromBearer(c, s, eventId);
    if (!rider) return apiError(c, 401, 'unauthorized', '需要車手 token');
    if (s.events.isExternalLinkExpired(eventId)) return linkExpiredError(c);

    const snap = s.room.snapshotFor(eventId, rider.id);
    if (!snap) return apiError(c, 404, 'event_not_found', '找不到活動');

    const { selfState, rank, rankedCount, gap } = computeGapAndRank(snap, rider.id);

    let wind: RiderDashResponse['wind'] = null;
    if (selfState && event.routeId) {
      const route = s.routes.getRoute(event.routeId);
      if (route && route.points.length >= 2) {
        const departAt = snap.serverTime >= event.endsAt ? snap.serverTime : event.startsAt;
        const wx = s.mapData.weatherCached(route.points, departAt);
        wind = selectWind(wx.samples, selfState, snap.serverTime);
      }
    }

    const afterChatId = c.req.query('afterChatId');
    const chat = s.chat.listAfter(eventId, afterChatId, DASH_CHAT_LIMIT).map((m) => ({
      id: m.id,
      sentAt: m.sentAt,
      kind: m.kind,
      nickname: m.nickname,
      text: truncateChatText(m.text),
      quickId: m.quickId,
    }));

    const res: RiderDashResponse = {
      serverTime: snap.serverTime,
      status: snap.status,
      startsAt: event.startsAt,
      endsAt: event.endsAt,
      finished: rider.finishedAt != null,
      ftpW: rider.ftpW,
      rankingMode: snap.rankingMode,
      rank,
      rankedCount,
      gap,
      wind,
      chat,
    };
    return c.json(res);
  });

  return app;
}
