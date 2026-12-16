import {
  FEW_SIGNAL_PROFILES, pointAtDistance, projectOntoRoute,
  type CompareRoutesResponse, type PlanRouteResponse, type Waypoint,
} from '@cgel/shared';
import { readTrafficSignals } from '../mapdata/osmLocal/trafficSignals.js';
import { PlanFailure, type Planner } from './planner.js';
import { countTrafficSignals, routeStretches } from './trafficSignals.js';

const MAX_DETOUR_PCT = {
  fastbike_fewsignals_low: 5,
  fastbike_fewsignals: 10,
  fastbike_fewsignals_high: 20,
};

export function detourPercent(distanceM: number, baselineM: number): number | null {
  return baselineM > 0 ? (distanceM - baselineM) * 100 / baselineM : null;
}

/** Sample by travelled distance so the number of OSM shape points does not bias overlap. */
function coveredBy(route: PlanRouteResponse, other: PlanRouteResponse): boolean {
  const samples = Math.max(1, Math.min(512, Math.ceil(route.distanceM / 20)));
  const stretches = routeStretches(other.points);
  let misses = 0;
  for (let i = 0; i < samples; i++) {
    const p = pointAtDistance(route.points, route.distanceM * (i + 0.5) / samples);
    const hit = p && stretches.some(({ box, points }) =>
      p.lat >= box.minLat && p.lat <= box.maxLat && p.lng >= box.minLon && p.lng <= box.maxLon &&
      projectOntoRoute(points, p, { ts: 0, maxOffsetM: 15 }) !== null);
    if (!hit && ++misses >= samples * 0.05) return false;
  }
  return true;
}

export function sameGeometry(a: PlanRouteResponse, b: PlanRouteResponse): boolean {
  // A route can traverse the very same pavement twice.
  if (Math.min(a.distanceM, b.distanceM) < 0.95 * Math.max(a.distanceM, b.distanceM)) return false;
  return coveredBy(a, b) && coveredBy(b, a);
}

export async function compareSignalRoutes(
  waypoints: Waypoint[], planner: Planner, readSignals = readTrafficSignals,
): Promise<CompareRoutesResponse> {
  const baseline = await planner.plan(waypoints, 'fastbike');
  const plans = [baseline];
  // Each plan already parallelizes its legs. Finish one tier before starting the next.
  for (const profile of FEW_SIGNAL_PROFILES) {
    let plan: PlanRouteResponse;
    try {
      plan = await planner.plan(waypoints, profile);
    } catch (error) {
      if (error instanceof PlanFailure) continue;
      throw error;
    }
    const detour = detourPercent(plan.distanceM, baseline.distanceM);
    if (detour === null || detour > MAX_DETOUR_PCT[profile]) continue;
    if (!plans.some(other => sameGeometry(plan, other))) plans.push(plan);
  }
  const signals = readSignals(plans.flatMap(plan => routeStretches(plan.points).map(s => s.box)));
  return { candidates: plans.map(plan => ({
    plan, detourPct: detourPercent(plan.distanceM, baseline.distanceM),
    signals: signals === null ? null : countTrafficSignals(plan.points, signals),
  })) };
}
