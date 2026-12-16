#!/usr/bin/env node
/**
 * 產生開發用路線 fixture（埔里 → 霧社 → 清境 → 武嶺）。
 * 需要本機 BRouter（npm run brouter:start）。輸出為 Route 形狀的 JSON。
 *
 *   node apps/web/src/features/god-eye/fixtures/build-fixture.mjs
 *
 * 坡度算法與舊版 RouteService 相同：前後各約 40 m 的海拔差。
 * 這份檔案只給 /routes/dev-fixture/preview 使用，正式頁面不會讀它。
 */
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const BROUTER = process.env.BROUTER_URL ?? 'http://127.0.0.1:17777';
const OUT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'puli-wuling.json');

const waypoints = [
  { lat: 23.96628, lng: 120.96911, name: '埔里' },
  { lat: 24.02433, lng: 121.12916, name: '霧社' },
  { lat: 24.05607, lng: 121.16226, name: '清境' },
  { lat: 24.13738, lng: 121.27571, name: '武嶺' },
];

const R = 6_371_008.8;
const rad = (d) => (d * Math.PI) / 180;
function dist(a, b) {
  const s =
    Math.sin(rad(b.lat - a.lat) / 2) ** 2 +
    Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lng - a.lng) / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
}

const coords = [];
let brouterAscentM = 0;
for (let i = 0; i < waypoints.length - 1; i++) {
  const a = waypoints[i];
  const b = waypoints[i + 1];
  const url = `${BROUTER}/brouter?lonlats=${a.lng},${a.lat}|${b.lng},${b.lat}&profile=fastbike&alternativeidx=0&format=geojson`;
  const res = await fetch(url);
  const text = await res.text();
  if (!res.ok) throw new Error(`BRouter 第 ${i + 1} 段失敗：${text.slice(0, 200)}`);
  const feature = JSON.parse(text).features[0];
  brouterAscentM += Number(feature.properties['filtered ascend'] ?? 0);
  const leg = feature.geometry.coordinates;
  coords.push(...(i === 0 ? leg : leg.slice(1)));
}

let d = 0;
const points = coords.map(([lng, lat, ele], i) => {
  if (i > 0) d += dist({ lat: coords[i - 1][1], lng: coords[i - 1][0] }, { lat, lng });
  return { lat: +lat.toFixed(6), lng: +lng.toFixed(6), eleM: ele ?? null, distM: d, gradePct: 0 };
});

const WINDOW_M = 40;
let back = 0;
let fwd = 0;
for (let i = 0; i < points.length; i++) {
  const di = points[i].distM;
  while (back < i && points[back + 1].distM <= di - WINDOW_M) back++;
  if (fwd < i) fwd = i;
  while (fwd < points.length - 1 && points[fwd].distM < di + WINDOW_M) fwd++;
  const span = points[fwd].distM - points[back].distM;
  const eb = points[back].eleM;
  const ef = points[fwd].eleM;
  const g = span > 5 && eb != null && ef != null ? ((ef - eb) / span) * 100 : 0;
  points[i].gradePct = +Math.max(-30, Math.min(30, g)).toFixed(1);
}
for (const p of points) p.distM = +p.distM.toFixed(1);

// 爬升用 BRouter 的 filtered ascend（已濾掉 SRTM 雜訊）；下降由淨高差反推
const ascentM = brouterAscentM;
const descentM = Math.max(0, ascentM - ((points.at(-1).eleM ?? 0) - (points[0].eleM ?? 0)));

const now = Date.UTC(2026, 10, 15);
const route = {
  id: 'dev-fixture',
  name: '開發用路線：埔里 → 武嶺',
  source: 'planned',
  profile: 'fastbike',
  waypoints,
  points,
  distanceM: Math.round(d),
  ascentM: Math.round(ascentM),
  descentM: Math.round(descentM),
  createdAt: now,
  updatedAt: now,
};
writeFileSync(OUT, JSON.stringify(route));
console.log(`${points.length} 點，${(d / 1000).toFixed(1)} km，爬升 ${Math.round(ascentM)} m → ${OUT}`);
