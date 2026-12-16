import { PRIVACY_ENDPOINT_DEFAULT_M, projectOntoRoute, TRAIL_GAP_MAX_MS, type ProjectionAnchor, type RecapScene } from '@cgel/shared';
import { adaptRecapScene, sampleRiderTrackAtTime, type AdaptedPaintedScene, type AdaptedRiderTrack } from '../painted/sceneAdapter.js';
import { BOARD_ARRIVAL_EPS_M, BOARD_FINISH_TOLERANCE_M, finishedAtOf, finishLineOf, type BoardRider } from './leaderboard.js';

/** 舊的無路線場景也只有公開座標可用。先在同一條影片路線上量距，彗星仍用各自的 GPS 軌跡繪製。 */
export function adaptMap3dScene(scene: RecapScene, leaderRiderId: string | null, freeRide: boolean): AdaptedPaintedScene {
  const route = scene.route;
  if (!freeRide || !route?.length) return adaptRecapScene(scene, { leaderRiderId });
  const tracks = scene.tracks.map(track => {
    let anchor: ProjectionAnchor | null = null;
    const points = track.points.map(p => {
      const hit = projectOntoRoute(route, p, { anchor, ts: p.t });
      if (hit) anchor = { routeDistM: hit.routeDistM, ts: p.t };
      // 離開路線時保留最後一次可確認的里程，跨出路線後多騎的距離不計入排名。
      return { ...p, distM: anchor?.routeDistM ?? 0 };
    });
    return { ...track, points };
  });
  return adaptRecapScene({ ...scene, tracks }, { leaderRiderId });
}

export interface RaceTrack {
  track: AdaptedRiderTrack;
  arrivalMs: number | null;
}

/** 每人各自遮罩，公開端點會受取樣間隔和 GPS 偏差影響。容差只用來選共同計時線，不延伸軌跡。 */
export function raceTracks(
  adapted: AdaptedPaintedScene,
  freeRide: boolean,
  privacyEndpointM = PRIVACY_ENDPOINT_DEFAULT_M,
): Map<string, RaceTrack> {
  const marginM = privacyEndpointM > 0 ? privacyEndpointM + 100 : 0;
  const toleranceM = Math.max(freeRide ? BOARD_ARRIVAL_EPS_M : BOARD_FINISH_TOLERANCE_M, marginM);
  // 短路線不能讓起點落進終點容差。
  const total = adapted.totalRouteDistM;
  const line = finishLineOf(adapted.riders, total, Math.min(toleranceM, total / 2), freeRide);
  return new Map(adapted.riders.map(track => {
    let arrivalMs: number | null = null;
    if (freeRide && line !== null && track.trackEndsAt === null) {
      // 可能通過終點後又離開，只需有一次公開定位到線。缺口兩端不內插抵達時間。
      const i = track.points.findIndex(p => p.distM >= line);
      if (i >= 0) {
        const p = track.points[i]!;
        const prev = track.points[i - 1];
        arrivalMs = prev && p.t - prev.t <= Math.min(track.pauseGapThresholdMs ?? Infinity, TRAIL_GAP_MAX_MS)
          ? prev.t + (line - prev.distM) / (p.distM - prev.distM) * (p.t - prev.t)
          : p.t;
      }
    } else {
      arrivalMs = finishedAtOf(track, line, Infinity);
    }
    return [track.riderId, { track, arrivalMs }];
  }));
}

export function boardRiderAt({ track, arrivalMs }: RaceTrack, nowMs: number, visible: boolean, inFinish: boolean): BoardRider {
  const last = track.points.at(-1);
  const finishedAtMs = arrivalMs !== null && nowMs >= arrivalMs ? arrivalMs : null;
  // 最後定位可能比隊友早結束；活動時間在轉場前就會停住，必須等影片進入終點段。
  const incomplete = inFinish && Boolean(last && arrivalMs === null && nowMs >= last.t);
  return {
    id: track.riderId,
    active: visible || incomplete || finishedAtMs !== null,
    distM: sampleRiderTrackAtTime(track, nowMs).distM,
    finishedAtMs,
    incomplete,
  };
}
