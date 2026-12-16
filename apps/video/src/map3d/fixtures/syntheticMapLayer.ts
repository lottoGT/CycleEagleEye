/**
 * 開發與測試用的合成地圖圖層（RecapMapLayer）：沿路線兩側確定性地產生建物、林地、公園、水池與街道。
 * 【假資料】只用來在沒有 Overpass 的環境下驗證渲染，不代表真實地圖，也不會被正式流程使用。
 */
import type { RecapMapLayer, RecapScene } from '@cgel/shared';
import { createRng } from '../../toon/prng.js';

type LL = [number, number];

export function buildSyntheticMapLayer(scene: RecapScene, seed = 20261129): RecapMapLayer {
  const route = scene.route ?? [];
  const rng = createRng(seed);
  const buildings: RecapMapLayer['buildings'] = [];
  const areas: RecapMapLayer['areas'] = [];
  const roads: RecapMapLayer['roads'] = [];
  if (route.length < 2) return { buildings, areas, roads, truncated: false, attributions: ['合成測試地圖（非真實資料）'] };

  const lat0 = route[0]!.lat;
  const mLat = 111_320;
  const mLng = 111_320 * Math.cos((lat0 * Math.PI) / 180);
  const off = (lat: number, lng: number, dx: number, dz: number): LL => [lat - dz / mLat, lng + dx / mLng];

  roads.push({ kind: 'secondary', points: route.map((p) => [p.lat, p.lng] as LL) });

  const stride = Math.max(1, Math.floor(route.length / 160));
  for (let i = 0; i < route.length - 1; i += stride) {
    const a = route[i]!;
    const b = route[Math.min(route.length - 1, i + stride)]!;
    const dx = (b.lng - a.lng) * mLng;
    const dz = -(b.lat - a.lat) * mLat;
    const len = Math.hypot(dx, dz) || 1;
    const nx = -dz / len;
    const nz = dx / len;
    const zone = Math.floor(a.distM / 600) % 4;
    for (const side of [-1, 1]) {
      const dist = 40 + rng() * 140;
      const cx = nx * side * dist;
      const cz = nz * side * dist;
      if (zone === 0 || zone === 2) {
        // 聚落：一排建物
        const n = 2 + Math.floor(rng() * 3);
        for (let k = 0; k < n; k++) {
          const w = 10 + rng() * 22;
          const d = 8 + rng() * 18;
          const ox = cx + (dx / len) * (k * 38 + rng() * 10);
          const oz = cz + (dz / len) * (k * 38 + rng() * 10);
          const h = rng() < 0.2 ? 24 + rng() * 40 : rng() < 0.5 ? 9 + rng() * 9 : 6 + rng() * 4;
          const ring: LL[] = [off(a.lat, a.lng, ox, oz), off(a.lat, a.lng, ox + w, oz), off(a.lat, a.lng, ox + w, oz + d), off(a.lat, a.lng, ox, oz + d)];
          buildings.push({ ring, heightM: Math.round(h), heightSource: rng() < 0.4 ? 'levels' : 'default' });
        }
      } else if (zone === 1) {
        const r = 70 + rng() * 120;
        const ring: LL[] = [];
        for (let k = 0; k < 10; k++) {
          const ang = (k / 10) * Math.PI * 2;
          ring.push(off(a.lat, a.lng, cx * 1.6 + Math.cos(ang) * r * (0.8 + rng() * 0.4), cz * 1.6 + Math.sin(ang) * r * (0.8 + rng() * 0.4)));
        }
        areas.push({ kind: 'forest', ring });
      } else {
        const r = 40 + rng() * 60;
        const ring: LL[] = [];
        for (let k = 0; k < 8; k++) {
          const ang = (k / 8) * Math.PI * 2;
          ring.push(off(a.lat, a.lng, cx * 1.4 + Math.cos(ang) * r, cz * 1.4 + Math.sin(ang) * r));
        }
        areas.push({ kind: i % 3 === 0 ? 'water' : 'park', ring });
      }
    }
    if (i % (stride * 6) === 0) {
      roads.push({ kind: 'residential', points: [off(a.lat, a.lng, nx * 220, nz * 220), off(a.lat, a.lng, 0, 0), off(a.lat, a.lng, -nx * 220, -nz * 220)] });
    }
  }
  return { buildings, areas, roads, truncated: false, attributions: ['合成測試地圖（非真實資料）'] };
}
