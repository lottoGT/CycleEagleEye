import {
  ROUTE_MAX_OFFSET_M, haversineM, projectOntoRoute,
  type ProjectionAnchor, type RoutePoint, type TelemetryReport,
} from '@cgel/shared';

// 對齊回顧的終點容差。起終點可能分設在同一停車場的不同出口。
const FINISH_M = 50;
const LOOP_GAP_M = 3 * ROUTE_MAX_OFFSET_M;

function isLoop(points: RoutePoint[]): boolean {
  const end = points.at(-1)!;
  return haversineM(points[0]!, end) <= Math.min(LOOP_GAP_M, end.distM / 5);
}

/** 即時、領騎半徑和補傳都用相同的搜尋範圍。 */
export function projectRide(
  points: RoutePoint[], report: TelemetryReport, anchor: ProjectionAnchor | null,
  { speedMps = report.speedMps, headingDeg = report.headingDeg, protectFinish = true }: {
    speedMps?: number | null;
    headingDeg?: number | null;
    protectFinish?: boolean;
  } = {},
) {
  const opts = { ts: report.ts, speedMps, headingDeg };
  const local = projectOntoRoute(points, report, { ...opts, anchor });
  if (local || !anchor) return local;
  // 一般掉頭或抄捷徑仍可重新定位。環線末段若只剩起點附近可投影，視為離開路線，保留原 anchor。
  const global = projectOntoRoute(points, report, opts);
  const length = points.at(-1)!.distM;
  // 出發時的第一筆定位可能剛好落在終點。尚未騎進回程前允許重新鎖定起點。
  if (protectFinish && global && anchor.routeDistM >= length * 0.9 && global.routeDistM <= length * 0.1 && isLoop(points)) {
    return null;
  }
  return global;
}

/** 先在終點圈外騎進後半程，才能觸發一次。只看遮罩前的定位，不放寬公開資料。 */
export function loopProgress(
  points: RoutePoint[], report: TelemetryReport, anchor: ProjectionAnchor | null,
  distM: number, armed: boolean,
) {
  const end = points.at(-1)!;
  if (distM < end.distM / 2 || !isLoop(points)) return { armed: false, finish: false };
  const radius = Math.min(FINISH_M, end.distM / 20);
  const remaining = end.distM - distM;
  const clearance = Math.min(2 * ROUTE_MAX_OFFSET_M, end.distM / 4);
  if (remaining > radius && haversineM(report, end) > clearance && haversineM(report, points[0]!) > clearance) {
    return { armed: true, finish: false };
  }
  const finish = armed && anchor !== null && anchor.routeDistM >= end.distM * 0.9 &&
    remaining <= radius && haversineM(report, end) <= radius;
  return { armed: armed && !finish, finish };
}
