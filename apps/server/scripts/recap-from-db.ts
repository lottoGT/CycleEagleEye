/**
 * 用既有活動（正式 DB 的 .backup 複本）重新產生 RecapScene 與 RecapMapLayer（T-30-05 重渲染 11/27 用）：
 *   npx tsx apps/server/scripts/recap-from-db.ts --db=<cgel.sqlite 複本> --event=<活動 id> --out=<資料夾> [--terrain-from=<既有 recap/terrain 資料夾>]
 * DATA_DIR 與輸出都在 --out（不碰正式 data/）；--db 要是複本，不是正式檔。不連 3300、不開 port。
 * 地圖圖層、場景快取從空的開始（驗證新版快取與完整流程）；--terrain-from 只複製地形圖磚快取（省下載）。
 * 輸出 scene.json、map.json、stats.json（含座標，只放暫存，不可 commit）。
 */
import fs from 'node:fs';
import path from 'node:path';

const arg = (name: string, def?: string) => {
  const hit = process.argv.slice(2).find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : def;
};
const outDir = path.resolve(arg('out')!);
process.env.DATA_DIR = path.join(outDir, 'data');
fs.mkdirSync(path.join(outDir, 'data', 'recap'), { recursive: true });
const terrainFrom = arg('terrain-from');
if (terrainFrom) fs.cpSync(terrainFrom, path.join(outDir, 'data', 'recap', 'terrain'), { recursive: true });

const { RecapMapLayer, RecapScene } = await import('@cgel/shared');
const { openDb } = await import('../src/db.js');
const { createServices } = await import('../src/services.js');
const { MAP_BUDGET_VIDEO_MS } = await import('../src/recap/map/service.js');
const { SCENE_BUDGET_VIDEO_MS } = await import('../src/recap/scene/service.js');
const { PASSCODE } = await import('../src/testing.js');

const services = createServices({
  db: openDb(path.resolve(arg('db')!)),
  adminPasscode: PASSCODE,
  minBroadcastIntervalMs: 0,
  recap: { dataDir: path.join(outDir, 'data') },
  video: { autoRun: false },
});
const stats: Record<string, unknown> = { eventId: arg('event') };
const t0 = Date.now();
try {
  const ev = services.events.get(arg('event')!);
  if (!ev) throw new Error('找不到活動');
  let sceneRes: Awaited<ReturnType<typeof services.scene.scene>> | null = null;
  const sceneAttempts: Array<{ sec: number; complete: boolean; warnings: string[] }> = [];
  for (let i = 0; i < 3; i++) {
    const t = Date.now();
    sceneRes = await services.scene.scene(ev, { budgetMs: SCENE_BUDGET_VIDEO_MS });
    sceneAttempts.push({ sec: +((Date.now() - t) / 1000).toFixed(1), complete: sceneRes.complete, warnings: sceneRes.warnings });
    if (sceneRes.complete) break;
  }
  const scene = RecapScene.parse(sceneRes!.scene);
  fs.writeFileSync(path.join(outDir, 'scene.json'), JSON.stringify(scene));
  stats.sceneAttempts = sceneAttempts;
  stats.sceneComplete = sceneRes!.complete;
  stats.sceneBytes = fs.statSync(path.join(outDir, 'scene.json')).size;
  stats.sceneCounts = { areas: scene.areas?.length ?? 0, roads: scene.roads?.length ?? 0, places: scene.places.length, riders: scene.riders.length };

  const mapAttempts: Array<{ sec: number; complete: boolean; overviewStats?: unknown }> = [];
  let built: Awaited<ReturnType<typeof services.map.layer>> = null;
  for (let i = 0; i < 3; i++) {
    const t = Date.now();
    built = await services.map.layer(ev, { budgetMs: MAP_BUDGET_VIDEO_MS });
    if (!built) throw new Error('沒有路線');
    mapAttempts.push({ sec: +((Date.now() - t) / 1000).toFixed(1), complete: built.complete, overviewStats: built.overviewStats });
    if (built.complete && built.layer.overview) break;
  }
  const layer = RecapMapLayer.parse(built!.layer);
  fs.writeFileSync(path.join(outDir, 'map.json'), JSON.stringify(layer));
  const ov = layer.overview;
  stats.mapAttempts = mapAttempts;
  stats.mapComplete = built!.complete;
  stats.mapBytes = fs.statSync(path.join(outDir, 'map.json')).size;
  stats.mapCounts = { buildings: layer.buildings.length, areas: layer.areas.length, roads: layer.roads.length, labels: layer.labels?.length ?? 0, truncated: layer.truncated };
  stats.overviewCounts = ov ? { roads: ov.roads.length, water: ov.water.length, urban: ov.urban.length, places: ov.places.length, truncated: ov.truncated } : null;
  stats.generateSecTotal = +((Date.now() - t0) / 1000).toFixed(1);
} catch (err) {
  stats.error = err instanceof Error ? err.message : String(err);
  console.error('失敗', err);
  process.exitCode = 1;
} finally {
  fs.writeFileSync(path.join(outDir, 'stats.json'), JSON.stringify(stats, null, 2));
  services.dispose();
}
console.log(JSON.stringify(stats));
