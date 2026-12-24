import {
  buildPlaces,
  classifyRouteZones,
  RECAP_FAR_FEATURE_MAX_FROM_ROUTE_M,
  RECAP_FEATURE_MAX_COUNT,
  RECAP_FEATURE_MAX_FROM_ROUTE_M,
  RECAP_STREET_FURNITURE_MAX_COUNT,
  RouteSideIndex,
  selectSceneFeatures,
  selectStreetFurniture,
  type FeatureCandidate,
  type RecapStreetFurniture,
  type RoutePoint,
  type ZoneFeatureHint,
} from '@cgel/shared';
import { KvCache } from '../../server/src/mapdata/http.js';
import { OverpassService } from '../../server/src/mapdata/overpass.js';
import { applyLandmarkAssets } from '../../server/src/recap/scene/assetMap.js';
import { OverpassSceneFetcher } from '../../server/src/recap/scene/features.js';
import { LANDMARKS } from '../../server/src/recap/scene/landmarks.js';

export async function enrichRouteWithServerSceneModules(
  label: string,
  route: RoutePoint[],
  overpass: OverpassService,
  cache: KvCache,
) {
  const fetcher = new OverpassSceneFetcher(overpass, cache);
  const budget = { deadlineAt: Date.now() + 180_000 };
  const sideIndex = new RouteSideIndex(route);
  const routeLengthM = route[route.length - 1]!.distM;

  const nearRes = await fetcher.nearFeatures(route, budget);
  const coastRes = await fetcher.coastlines(route, budget);
  const farRes = await fetcher.farFeatures(route, budget);
  console.log(`[${label}] OverpassSceneFetcher:`, {
    nearOk: nearRes.ok,
    nearCount: nearRes.items.length,
    coastOk: coastRes.ok,
    coastLines: coastRes.lines.length,
    farOk: farRes.ok,
    farCount: farRes.items.length,
  });

  const candidates: FeatureCandidate[] = [];
  const furnitureCandidates: RecapStreetFurniture[] = [];
  const zoneHints: ZoneFeatureHint[] = [];

  for (const raw of nearRes.items) {
    const hit = sideIndex.locate(raw, raw.maxFromRouteM ?? RECAP_FEATURE_MAX_FROM_ROUTE_M);
    if (!hit) continue;
    const distM = Math.round(hit.distM);
    const sideM = Math.round(hit.sideM * 10) / 10;
    if (raw.kind === 'traffic_signal' || raw.kind === 'street_lamp') {
      furnitureCandidates.push({ kind: raw.kind, lat: raw.lat, lng: raw.lng, distM, sideM });
      continue;
    }
    zoneHints.push({ distM, kind: raw.kind });
    candidates.push({
      kind: raw.kind,
      lat: raw.lat,
      lng: raw.lng,
      distM,
      sideM,
      name: raw.name,
      heightM: raw.heightM,
      eleM: raw.eleM,
      assetId: null,
      areaM2: raw.areaM2,
    });
  }
  for (const raw of farRes.items) {
    const hit = sideIndex.locate(raw, raw.maxFromRouteM ?? RECAP_FAR_FEATURE_MAX_FROM_ROUTE_M);
    if (!hit) continue;
    candidates.push({
      kind: raw.kind,
      lat: raw.lat,
      lng: raw.lng,
      distM: Math.round(hit.distM),
      sideM: Math.round(hit.sideM * 10) / 10,
      name: raw.name,
      heightM: raw.heightM,
      eleM: raw.eleM,
      assetId: null,
      areaM2: raw.areaM2,
    });
  }

  const withAssets = applyLandmarkAssets(candidates, sideIndex);
  const features = selectSceneFeatures(withAssets, routeLengthM, RECAP_FEATURE_MAX_COUNT);
  const streetFurniture = selectStreetFurniture(furnitureCandidates, routeLengthM, RECAP_STREET_FURNITURE_MAX_COUNT);
  const zones = classifyRouteZones(route, zoneHints, coastRes.lines);
  const places = buildPlaces(route, [], LANDMARKS);

  const byKind: Record<string, number> = {};
  for (const f of features) byKind[f.assetId ?? f.kind] = (byKind[f.assetId ?? f.kind] ?? 0) + 1;
  console.log(`[${label}] enriched:`, {
    features: features.length,
    byKind,
    streetFurniture: streetFurniture.length,
    zones,
    places: places.map((p) => `${p.name}@${Math.round(p.distM)}m`),
  });

  return { features, streetFurniture, zones, places };
}
