/**
 * 長途壓力測試的場景產生器（T-30-04 B）：把一份帶時間的 GPX 走「正式產生流程」做成 RecapScene 與 RecapMapLayer。
 *   DATA_DIR 與輸出都在 --out 資料夾（不碰正式 data/）：
 *   npx tsx apps/server/scripts/longride-from-gpx.ts --gpx=<檔案> --code=135 --out=<資料夾>
 * 同一趟多位車手：--gpx 可重複（--gpx=a.gpx --gpx=b.gpx），或給一個資料夾（--gpx=<資料夾>，裡面所有 .gpx）；每份是一位車手
 * （依檔名排序，名字 Rider1、Rider2…）。路線用 --route-from=<序號，從 1 起算，預設 1> 那份建立；活動時間取所有檔的最早與最晚；
 * 各人的遙測照自己的時間灌入（全部點依時間合併排序，時鐘單調前進）。
 * 流程：GPX → 簡化成路線（≥ 12 m 取一點）→ 建活動（時間取 GPX 首尾）→ 一位車手 → 遙測照 GPX 的點依時間灌入
 * （心率、功率、踏頻照檔案，沒有就不送）→ 場景（真的打 Overpass 與地形，走 server 的節流與快取）→ 地圖圖層（影片工作的 12 分鐘預算，最多重試 3 次）。
 * --sim-teammates=N（預設 0）：從路線來源那份軌跡衍生 N 位「測試隊友A、B…」（lib/simTeammates.ts，固定種子；跟團、爬坡掉隊、突圍、停車補給、兩人一組突圍×2、長時間落後、早到終點，8 位一輪），
 * 加在真實車手之後。**模擬，僅供測試**：只出現在這個腳本的輸出（暫存資料夾），活動標題與 stats.json 都標明，不進產品、不進正式資料庫。
 * 輸出：scene.json、map.json、stats.json。GPX 與座標只放在 --out（暫存），不可 commit。
 * 不連 3300、不開 port（直接呼叫 server 模組）；沒有讀 .env（沒有 CWA 金鑰，天氣為 null）。
 */
import fs from 'node:fs';
import path from 'node:path';

const arg = (name: string, def?: string) => {
  const hit = process.argv.slice(2).find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : def;
};
const outDir = path.resolve(arg('out')!);
// config.ts 在載入時讀 DATA_DIR：先設再動態 import
process.env.DATA_DIR = path.join(outDir, 'data');
fs.mkdirSync(process.env.DATA_DIR, { recursive: true });

const { API, buildRoutePoints, haversineM, RecapMapLayer, RecapScene, routeStats } = await import('@cgel/shared');
type TelemetryReport = import('@cgel/shared').TelemetryReport;
const { openDb } = await import('../src/db.js');
const { createApp } = await import('../src/app.js');
const { createServices } = await import('../src/services.js');
const { MAP_BUDGET_VIDEO_MS } = await import('../src/recap/map/service.js');
const { SCENE_BUDGET_VIDEO_MS } = await import('../src/recap/scene/service.js');
const { PASSCODE, json, joinRider, loginCookie } = await import('../src/testing.js');
const { overviewVertexCount } = await import('../src/recap/map/overview.js');
const { simulateTeammates, SIM_TEAMMATE_NOTICE } = await import('./lib/simTeammates.js');

interface GpxPoint {
  lat: number;
  lng: number;
  eleM: number | null;
  ts: number;
  hr: number | null;
  power: number | null;
  cad: number | null;
}

function readGpx(file: string): GpxPoint[] {
  const xml = fs.readFileSync(file, 'utf8');
  const pts: GpxPoint[] = [];
  const re = /<trkpt\s+lat="([^"]+)"\s+lon="([^"]+)"\s*>([\s\S]*?)<\/trkpt>/g;
  const num = (inner: string, tag: string) => {
    const m = new RegExp(`<${tag}>([^<]+)</${tag}>`).exec(inner);
    const v = m ? Number(m[1]) : NaN;
    return Number.isFinite(v) ? v : null;
  };
  for (let m = re.exec(xml); m; m = re.exec(xml)) {
    const inner = m[3]!;
    const t = /<time>([^<]+)<\/time>/.exec(inner);
    const ts = t ? Date.parse(t[1]!) : NaN;
    if (!Number.isFinite(ts)) continue;
    pts.push({ lat: Number(m[1]), lng: Number(m[2]), eleM: num(inner, 'ele'), ts, hr: num(inner, 'gpxtpx:hr'), power: num(inner, 'power'), cad: num(inner, 'gpxtpx:cad') });
  }
  return pts.sort((a, b) => a.ts - b.ts).filter((p, i, a) => i === 0 || p.ts > a[i - 1]!.ts);
}

const gpxArgs = process.argv.slice(2).filter((a) => a.startsWith('--gpx=')).map((a) => path.resolve(a.slice(6)));
const gpxFiles = gpxArgs.flatMap((a) =>
  fs.statSync(a).isDirectory()
    ? fs.readdirSync(a).filter((f) => f.toLowerCase().endsWith('.gpx')).sort().map((f) => path.join(a, f))
    : [a],
);
if (gpxFiles.length === 0) throw new Error('沒有 GPX（--gpx=<檔案或資料夾>）');
const tracksByRider = gpxFiles.map((f) => readGpx(f));
for (const t of tracksByRider) if (t.length < 100) throw new Error('GPX 點數太少');
const routeIdx = Math.max(1, Math.min(tracksByRider.length, Number(arg('route-from', '1')))) - 1;
// 模擬隊友（測試資料）：由路線來源那份軌跡衍生，接在真實車手之後
const riderNames = tracksByRider.map((_, i) => `Rider${i + 1}`);
const simCount = Math.max(0, Math.floor(Number(arg('sim-teammates', '0')) || 0));
const sim = simulateTeammates(tracksByRider[routeIdx]!, simCount);
for (const mate of sim) {
  tracksByRider.push(mate.points);
  riderNames.push(mate.name);
}
const gpx = tracksByRider[routeIdx]!; // 路線來源
const startTs = Math.min(...tracksByRider.map((t) => t[0]!.ts));
const endTs = Math.max(...tracksByRider.map((t) => t[t.length - 1]!.ts));

// ── 路線：簡化 ──
const thinned: Array<{ lat: number; lng: number; eleM: number | null }> = [];
for (const p of gpx) {
  const last = thinned[thinned.length - 1];
  if (!last || haversineM(last, p) >= 12) thinned.push({ lat: p.lat, lng: p.lng, eleM: p.eleM });
}
const lastP = gpx[gpx.length - 1]!;
if (haversineM(thinned[thinned.length - 1]!, lastP) > 0) thinned.push({ lat: lastP.lat, lng: lastP.lng, eleM: lastP.eleM });
const points = buildRoutePoints(thinned);
const rstats = routeStats(points);

// ── 服務：時鐘在灌入遙測時跟著 GPX，之後回到真實時間（Overpass 節流用同一個時鐘，不能停住） ──
let fakeNow: number | null = startTs - 3_600_000;
const eventEndsAt = endTs + 60_000;
const clock = () => (fakeNow !== null ? fakeNow : Math.max(Date.now(), eventEndsAt + 60_000));
const services = createServices({
  db: openDb(path.join(outDir, 'longride.sqlite')),
  clock,
  adminPasscode: PASSCODE,
  minBroadcastIntervalMs: 0,
  recap: { dataDir: path.join(outDir, 'data') },
  video: { autoRun: false },
});
const app = createApp(services);

const simTitle = simCount > 0 ? `（${SIM_TEAMMATE_NOTICE}）` : '';
const stats: Record<string, unknown> = { code: arg('code'), ...(simCount > 0 ? { simulated: SIM_TEAMMATE_NOTICE, simTeammates: sim.map((m) => ({ name: m.name, role: m.role, points: m.points.length })) } : {}), riders: tracksByRider.length, gpxPoints: tracksByRider.map((t) => t.length), routePoints: points.length };
const t0 = Date.now();
try {
  const route = services.routeStore.create({
    name: `longride-${arg('code')}`,
    source: 'gpx',
    profile: null,
    waypoints: [],
    points,
    distanceM: rstats.distanceM,
    ascentM: rstats.ascentM,
    descentM: rstats.descentM,
  });
  const cookie = await loginCookie(app);
  const evRes = await app.request(
    '/api/events',
    json(
      { title: `longride-${arg('code')}${simTitle}`, description: simCount > 0 ? SIM_TEAMMATE_NOTICE : '', rules: ['test'], meetingPoint: 'test', startsAt: startTs, endsAt: eventEndsAt, routeId: route.id, region: 'TW' },
      { cookie },
    ),
  );
  if (evRes.status !== 201 && evRes.status !== 200) throw new Error(`建活動失敗 ${evRes.status} ${await evRes.text()}`);
  const event = (await evRes.json()) as { id: string };
  const links = (await (await app.request(`/api/events/${event.id}/links`, { headers: { cookie } })).json()) as { riderInviteToken: string };
  const riders = [];
  for (let i = 0; i < tracksByRider.length; i++) {
    const join = await joinRider(app, event.id, links.riderInviteToken, { name: riderNames[i]!, shareMetrics: true });
    if (join.res.status !== 201 && join.res.status !== 200) throw new Error(`加入失敗 ${join.res.status}`);
    riders.push(join.data.rider);
  }

  // ── 遙測：所有人的點依時間合併排序後逐點灌入（時鐘單調前進；一個點一次 ingest） ──
  const tIngest = Date.now();
  let accepted = 0;
  let rejected = 0;
  const merged = tracksByRider.flatMap((t, i) => t.map((p) => ({ p, i }))).sort((a, b) => a.p.ts - b.p.ts);
  for (const { p, i } of merged) {
    fakeNow = p.ts;
    const report: TelemetryReport = {
      ts: p.ts,
      lat: p.lat,
      lng: p.lng,
      source: 'karoo',
      ...(p.eleM !== null ? { eleM: p.eleM } : {}),
      ...(p.hr !== null && p.hr >= 20 && p.hr <= 250 ? { hrBpm: Math.round(p.hr) } : {}),
      ...(p.power !== null && p.power >= 0 && p.power <= 2500 ? { powerW: Math.round(p.power) } : {}),
      ...(p.cad !== null && p.cad >= 0 && p.cad <= 250 ? { cadenceRpm: Math.round(p.cad) } : {}),
    };
    const r = services.room.ingest(riders[i]!, [report]);
    if (r.ok) accepted += r.accepted;
    else rejected++;
  }
  fakeNow = null; // 之後用真實時間（活動早已結束）
  stats.ingestSec = +((Date.now() - tIngest) / 1000).toFixed(1);
  stats.telemetryAccepted = accepted;
  stats.telemetryRejected = rejected;
  stats.hasHr = tracksByRider.map((t) => t.some((p) => p.hr !== null));
  stats.hasPower = tracksByRider.map((t) => t.some((p) => p.power !== null));
  stats.distanceKm = +(rstats.distanceM / 1000).toFixed(1);
  stats.ascentM = Math.round(rstats.ascentM);
  stats.activitySpanS = Math.round((endTs - startTs) / 1000);
  console.log(`灌入 ${accepted}/${merged.length} 點（${stats.ingestSec} s）`);

  const ev = services.events.get(event.id)!;

  // ── 場景（最多 3 次；每次只補沒取到的，Overpass 的片段在 SQLite 快取） ──
  const sceneAttempts: Array<{ sec: number; complete: boolean; warnings: string[] }> = [];
  let sceneRes: Awaited<ReturnType<typeof services.scene.scene>> | null = null;
  for (let i = 0; i < 3; i++) {
    const t = Date.now();
    sceneRes = await services.scene.scene(ev, { budgetMs: SCENE_BUDGET_VIDEO_MS }); // 影片工作用的預算
    sceneAttempts.push({ sec: +((Date.now() - t) / 1000).toFixed(1), complete: sceneRes.complete, warnings: sceneRes.warnings });
    console.log(`場景第 ${i + 1} 次：${sceneAttempts[i]!.sec} s complete=${sceneRes.complete} ${sceneRes.warnings.join(' / ')}`);
    if (sceneRes.complete) break;
  }
  const scene = RecapScene.parse(sceneRes!.scene);
  fs.writeFileSync(path.join(outDir, 'scene.json'), JSON.stringify(scene));
  stats.sceneAttempts = sceneAttempts;
  stats.sceneSecTotal = +sceneAttempts.reduce((s, a) => s + a.sec, 0).toFixed(1);
  stats.sceneComplete = sceneRes!.complete;
  stats.sceneBytes = fs.statSync(path.join(outDir, 'scene.json')).size;
  stats.sceneCounts = {
    trackPoints: scene.tracks.reduce((s, t) => s + t.points.length, 0),
    places: scene.places.length,
    features: scene.features?.length ?? 0,
    tunnels: scene.tunnels?.length ?? 0,
    areas: scene.areas?.length ?? 0,
    cuts: scene.cuts.length,
    weather: scene.weather !== null,
  };

  // ── 地圖圖層（影片工作的預算；最多 3 次） ──
  const mapAttempts: Array<{ sec: number; chunksTotal: number; chunksFailed: number; complete: boolean; cached: boolean }> = [];
  let built: Awaited<ReturnType<typeof services.map.layer>> = null;
  for (let i = 0; i < 3; i++) {
    const t = Date.now();
    built = await services.map.layer(ev, { budgetMs: MAP_BUDGET_VIDEO_MS });
    if (!built) throw new Error('沒有路線');
    mapAttempts.push({ sec: +((Date.now() - t) / 1000).toFixed(1), chunksTotal: built.chunksTotal, chunksFailed: built.chunksFailed, complete: built.complete, cached: built.cached });
    console.log(`地圖第 ${i + 1} 次：${mapAttempts[i]!.sec} s ${built.chunksTotal - built.chunksFailed}/${built.chunksTotal} 段 complete=${built.complete}`);
    if (built.complete) break;
  }
  const layer = RecapMapLayer.parse(built!.layer);
  fs.writeFileSync(path.join(outDir, 'map.json'), JSON.stringify(layer));
  stats.mapAttempts = mapAttempts;
  stats.mapRetries = mapAttempts.length - 1;
  stats.mapSecTotal = +mapAttempts.reduce((s, a) => s + a.sec, 0).toFixed(1);
  stats.mapComplete = built!.complete;
  stats.mapChunksTotal = built!.chunksTotal;
  stats.mapChunksFailed = built!.chunksFailed;
  stats.mapBytes = fs.statSync(path.join(outDir, 'map.json')).size;
  stats.mapCounts = { buildings: layer.buildings.length, areas: layer.areas.length, roads: layer.roads.length, labels: layer.labels?.length ?? 0, truncated: layer.truncated };
  // T-30-05：大範圍底圖（overview）的元素數、頂點數、截斷、塊數、重試與耗時；場景的路名段數
  const ovLayer = layer.overview;
  stats.overview = ovLayer
    ? {
        roads: ovLayer.roads.length,
        water: ovLayer.water.length,
        urban: ovLayer.urban.length,
        places: ovLayer.places.length,
        vertices: overviewVertexCount(ovLayer),
        truncated: ovLayer.truncated,
        ...(mapAttempts.length > 0 ? { stats: built!.overviewStats ?? null } : {}),
      }
    : null;
  stats.sceneRoads = scene.roads?.length ?? 0;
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
