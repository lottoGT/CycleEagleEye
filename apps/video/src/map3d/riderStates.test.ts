import { describe, expect, it } from 'vitest';
import {
  despikeElevation,
  interpolateElevationSpans,
  routeStats,
  type ElevationSpan,
  type RecapScene,
  type RoutePoint,
} from '@cgel/shared';
import suhuaRoute from '../../../../packages/shared/src/fixtures/suhua-route.json' with { type: 'json' };
import suhuaTunnels from '../../../../packages/shared/src/fixtures/suhua-tunnels.json' with { type: 'json' };
import { YANGMINGSHAN_SCENE_FIXTURE } from '../painted/fixtures/yangmingshanScene.js';
import { adaptRecapScene } from '../painted/sceneAdapter.js';
import { evaluateMap3dRidersAtVideoMs, map3dRouteGainAtDist } from './riderStates.js';
import { buildMap3dTimeline } from './uniformTimeline.js';

function makeFinishScene(points: readonly RoutePoint[]): RecapScene {
  const t0 = 1_796_000_000_000;
  const totalDist = points[points.length - 1]!.distM;
  const durationMs = 10 * 3_600_000;
  // 建立 200 個均勻分布的車手軌跡點直到終點
  const trackPts = Array.from({ length: 201 }, (_, i) => {
    const ratio = i / 200;
    const targetD = ratio * totalDist;
    const idx = Math.min(points.length - 1, Math.round(ratio * (points.length - 1)));
    const p = points[idx]!;
    return {
      t: t0 + Math.round(ratio * durationMs),
      lat: p.lat,
      lng: p.lng,
      distM: targetD,
    };
  });
  return {
    version: 1,
    event: { id: 'ev-suhua', title: '蘇澳→墾丁', startsAt: t0, endsAt: t0 + durationMs },
    route: points.map((p) => ({ lat: p.lat, lng: p.lng, eleM: p.eleM, distM: p.distM })),
    riders: [{ id: 'r1', name: 'A', color: '#38e8ff' }],
    tracks: [{ riderId: 'r1', points: trackPts }],
    cuts: [{ riderId: 'r1', trackEndsAt: null }],
    places: [],
    boards: { kom: null, power: [], endurance: { entries: [] } },
    weather: null,
    terrain: null,
    attributions: [],
  };
}

describe('map3d elevation gain consistency with routeStats', () => {
  it('matches routeStats.ascentM within ±1% at the end of the Suhua route', () => {
    const raw = (suhuaRoute as { points: RoutePoint[] }).points;
    const spans = (suhuaTunnels as { spans: ElevationSpan[] }).spans;
    const cleaned = despikeElevation(interpolateElevationSpans(raw, spans));
    const expectedAscent = routeStats(cleaned).ascentM;

    const scene = makeFinishScene(cleaned);
    const adapted = adaptRecapScene(scene);
    const timeline = buildMap3dTimeline(scene, 30, adapted);

    const endMs = ((timeline.finishEndFrame - 1) / 30) * 1000;
    const riders = evaluateMap3dRidersAtVideoMs(adapted, timeline, endMs);
    expect(riders).toHaveLength(1);
    const endGain = Math.round(riders[0]!.totalGainM);
    const errPct = Math.abs(endGain - expectedAscent) / expectedAscent;
    expect(errPct).toBeLessThanOrEqual(0.01);
    expect(endGain).toBe(expectedAscent);
  });

  it('matches routeStats.ascentM on Yangmingshan fixture and stays 0 when route has no elevation', () => {
    const adapted = adaptRecapScene(YANGMINGSHAN_SCENE_FIXTURE);
    const routePts: RoutePoint[] = YANGMINGSHAN_SCENE_FIXTURE.route!.map((p) => ({
      ...p,
      gradePct: 0,
    }));
    const expected = routeStats(routePts).ascentM;
    const endGain = Math.round(map3dRouteGainAtDist(adapted, adapted.totalRouteDistM));
    expect(Math.abs(endGain - expected) / expected).toBeLessThanOrEqual(0.01);

    expect(map3dRouteGainAtDist({ hasElevation: false, elevationProfile: [] }, 5000)).toBe(0);
  });
});
