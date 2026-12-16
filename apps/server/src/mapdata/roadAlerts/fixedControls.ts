/**
 * 固定管制表 zod schema、載入驗證與路線比對。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  BicycleImpact,
  RoadAlertSchedule,
  RouteCorridor,
  haversineM,
  type LatLng,
  type RoadAlert,
} from '@cgel/shared';
import { z } from 'zod';

export const FixedControlEntry = z.object({
  id: z.string().min(1),
  road: z.string().min(1),
  roadAliases: z.array(z.string().min(1)).min(1),
  mileageRange: z.string().min(1),
  mileageStartKm: z.number(),
  mileageEndKm: z.number(),
  title: z.string().min(1),
  description: z.string().min(1),
  schedule: RoadAlertSchedule,
  affectsBicycle: z.boolean(),
  bicycleImpact: BicycleImpact,
  bicycleNote: z.string().nullable(),
  officialUrl: z.string().url(),
  officialUrls: z.array(z.string().url()).min(1),
  lastVerified: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  corridorPolyline: z.array(z.tuple([z.number(), z.number()])).min(1),
  corridorRadiusM: z.number().positive(),
});
export type FixedControlEntry = z.infer<typeof FixedControlEntry>;

export const FixedControlsTable = z.array(FixedControlEntry);

let cachedEntries: readonly FixedControlEntry[] | null = null;

/** 讀取並驗證 fixedControls.json（快取於模組記憶體） */
export function loadFixedControls(): readonly FixedControlEntry[] {
  if (cachedEntries) return cachedEntries;
  const here = path.dirname(fileURLToPath(import.meta.url));
  const raw = JSON.parse(fs.readFileSync(path.join(here, 'fixedControls.json'), 'utf8')) as unknown;
  cachedEntries = FixedControlsTable.parse(raw);
  return cachedEntries;
}

const SAMPLE_STEP_M = 400;

/** 沿固定管制段的折線取樣，計算與路線的距離命中區間 */
function samplePolyline(poly: readonly [number, number][]): LatLng[] {
  if (poly.length === 0) return [];
  const out: LatLng[] = [{ lat: poly[0]![0], lng: poly[0]![1] }];
  for (let i = 0; i < poly.length - 1; i++) {
    const a: LatLng = { lat: poly[i]![0], lng: poly[i]![1] };
    const b: LatLng = { lat: poly[i + 1]![0], lng: poly[i + 1]![1] };
    const dist = haversineM(a, b);
    const steps = Math.floor(dist / SAMPLE_STEP_M);
    for (let s = 1; s <= steps; s++) {
      const t = s / (steps + 1);
      out.push({ lat: a.lat + (b.lat - a.lat) * t, lng: a.lng + (b.lng - a.lng) * t });
    }
    out.push(b);
  }
  return out;
}

const round1 = (v: number) => Math.round(v * 10) / 10;

/**
 * 比對一條路線命中的固定管制項目。
 * 以路段幾何走廊為主（並輔以 routeRoads 若有），防止平行道路遠距誤觸，同時支援無 OSM 環境的合成路線。
 */
export function matchFixedControls(
  corridor: RouteCorridor,
  routeRoads: readonly string[] = [],
  entries: readonly FixedControlEntry[] = loadFixedControls(),
): RoadAlert[] {
  const alerts: RoadAlert[] = [];
  const hasKnownProvincialRoads = routeRoads.some((r) => /^台\d/.test(r));

  for (const entry of entries) {
    const samples = samplePolyline(entry.corridorPolyline);
    let minDistM = Infinity;
    let maxDistM = -Infinity;
    let bestOffRouteM = Infinity;
    let bestPoint: LatLng | null = null;

    for (const pt of samples) {
      const hit = corridor.locate(pt, entry.corridorRadiusM);
      if (!hit) continue;
      if (hit.routeDistM < minDistM) minDistM = hit.routeDistM;
      if (hit.routeDistM > maxDistM) maxDistM = hit.routeDistM;
      if (hit.offRouteM < bestOffRouteM) {
        bestOffRouteM = hit.offRouteM;
        bestPoint = pt;
      }
    }

    if (!bestPoint) continue;

    // 若路線已成功取得 OSM 省道編號且與該條目完全不符，只在極貼近（<= 250 m）時才採納（防平行道路誤觸）
    const roadMatched = entry.roadAliases.some((alias) => routeRoads.includes(alias));
    if (hasKnownProvincialRoads && !roadMatched && bestOffRouteM > 250) {
      continue;
    }

    const startKm = round1(minDistM / 1000);
    const endKm = round1(maxDistM / 1000);

    alerts.push({
      id: entry.id,
      kind: 'fixed',
      road: entry.road,
      mileageRange: entry.mileageRange,
      title: entry.title,
      description: entry.description,
      schedule: entry.schedule,
      affectsBicycle: entry.affectsBicycle,
      bicycleImpact: entry.bicycleImpact,
      bicycleNote: entry.bicycleNote,
      officialUrl: entry.officialUrl,
      officialUrls: entry.officialUrls,
      source: 'fixed_table',
      lastVerified: entry.lastVerified,
      routeKm: startKm,
      routeEndKm: endKm > startKm ? endKm : null,
      matchConfidence: 'exact',
      matchNote: `固定管制表（最後確認 ${entry.lastVerified}）`,
      lat: bestPoint.lat,
      lng: bestPoint.lng,
      eventCategory: '固定管制',
    });
  }

  return alerts;
}
