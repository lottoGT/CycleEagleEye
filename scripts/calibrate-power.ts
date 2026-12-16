/**
 * 功率估算校正分析腳本（唯讀開啟備份的 SQLite，不內嵌任何座標或個人資料）。
 *
 * 用法：
 *   ./node_modules/.bin/tsx scripts/calibrate-power.ts <sqlite-backup-path> [event-id]
 *
 * 注意：請先用 `sqlite3 -readonly <正式DB> ".backup '<暫存路徑>/cgel-copy.sqlite'"` 備份後再傳入備份檔路徑；
 * 本腳本拒絕開啟路徑中含 `/data/` 的正式資料庫檔。
 */
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  DEFAULT_BIKE_KG,
  estimateCdA,
  estimatePowerW,
  pointAtDistance,
  type RoutePoint,
} from '../packages/shared/src/index.js';
import { bestPowers } from '../apps/server/src/recap/effort.js';
import { createPowerState, roadHoodsCdA, stepRiderPower } from '../apps/server/src/room/powerEstimator.js';

interface DbSample {
  t: number;
  power_w: number | null;
  power_estimated: number;
  speed_kph: number | null;
  route_dist_m: number | null;
  ridden_m: number;
  ele_m: number | null;
}

interface RiderRow {
  id: string;
  name: string;
  weight_kg: number;
  height_cm: number | null;
  meter_cnt: number;
  est_cnt: number;
}

function usage(): never {
  console.error('Usage: tsx scripts/calibrate-power.ts <sqlite-backup-path> [event-id]');
  process.exit(1);
}

const dbArg = process.argv[2];
if (!dbArg) usage();
const resolvedDb = path.resolve(dbArg);
if (resolvedDb.includes(`${path.sep}data${path.sep}`)) {
  console.error('Refusing to open a database inside data/. Copy it to a scratch folder with sqlite3 .backup first.');
  process.exit(1);
}

const db = new DatabaseSync(resolvedDb, { open: true, readOnly: true });

const eventIdArg = process.argv[3];
const eventRow = (
  eventIdArg
    ? db.prepare('SELECT id, title, route_id FROM events WHERE id = ?').get(eventIdArg)
    : db
        .prepare(
          `SELECT e.id, e.title, e.route_id
           FROM events e
           JOIN recap_samples s ON s.event_id = e.id
           GROUP BY e.id
           HAVING SUM(CASE WHEN s.power_w IS NOT NULL AND s.power_estimated = 0 THEN 1 ELSE 0 END) > 0
              AND SUM(CASE WHEN s.power_estimated = 1 THEN 1 ELSE 0 END) > 0
           ORDER BY e.starts_at DESC LIMIT 1`,
        )
        .get()
) as { id: string; title: string; route_id: string | null } | undefined;

if (!eventRow) {
  console.error('No matching event found with both power-meter and estimated-power samples.');
  process.exit(1);
}

const riders = db
  .prepare(
    `SELECT r.id, r.name, r.weight_kg, r.height_cm,
            SUM(CASE WHEN s.power_w IS NOT NULL AND s.power_estimated = 0 THEN 1 ELSE 0 END) AS meter_cnt,
            SUM(CASE WHEN s.power_estimated = 1 THEN 1 ELSE 0 END) AS est_cnt
     FROM riders r
     JOIN recap_samples s ON s.event_id = r.event_id AND s.rider_id = r.id
     WHERE r.event_id = ?
     GROUP BY r.id`,
  )
  .all(eventRow.id) as unknown as RiderRow[];

const meterRider = riders.find((r) => r.meter_cnt > r.est_cnt && r.meter_cnt > 50);
const estRider = riders.find((r) => r.est_cnt > r.meter_cnt && r.est_cnt > 50 && r.name === meterRider?.name)
  ?? riders.find((r) => r.est_cnt > r.meter_cnt && r.est_cnt > 50);

if (!meterRider || !estRider) {
  console.error('Could not find paired meter and estimated riders in event:', eventRow.title);
  process.exit(1);
}

const loadSamples = (riderId: string): DbSample[] =>
  db
    .prepare(
      `SELECT t, power_w, power_estimated, speed_kph, route_dist_m, ridden_m, ele_m
       FROM recap_samples WHERE event_id = ? AND rider_id = ? ORDER BY t`,
    )
    .all(eventRow.id, riderId) as unknown as DbSample[];

const phoneSamples = loadSamples(estRider.id);
const karooSamples = loadSamples(meterRider.id);

const routePoints: RoutePoint[] | null = eventRow.route_id
  ? (JSON.parse(
      (db.prepare('SELECT points_json FROM routes WHERE id = ?').get(eventRow.route_id) as { points_json: string }).points_json,
    ) as RoutePoint[])
  : null;

const tStart = Math.max(phoneSamples[0]!.t, karooSamples[0]!.t);
const tEnd = Math.min(phoneSamples[phoneSamples.length - 1]!.t, karooSamples[karooSamples.length - 1]!.t);
const startSec = Math.ceil(tStart / 1000);
const endSec = Math.floor(tEnd / 1000);

function resample1Hz<T>(samples: readonly T[], getTs: (s: T) => number, getVal: (s: T, idx: number) => number | null): Map<number, number> {
  const out = new Map<number, number>();
  let j = 0;
  for (let sec = startSec; sec <= endSec; sec++) {
    const t = sec * 1000;
    while (j + 1 < samples.length && getTs(samples[j + 1]!) <= t) j++;
    const cur = samples[j];
    const next = samples[j + 1];
    if (!cur || t < getTs(cur)) continue;
    const age = t - getTs(cur);
    if (age > 15_000) continue;
    if (next && getTs(next) - getTs(cur) > 30_000 && age > 5000) continue;
    const v = getVal(cur, j);
    if (v !== null) out.set(sec, v);
  }
  return out;
}

function smooth30s(series: Map<number, number>, windowS = 30): Map<number, number> {
  const out = new Map<number, number>();
  for (let sec = startSec; sec <= endSec; sec++) {
    let sum = 0;
    let cnt = 0;
    for (let d = -windowS + 1; d <= 0; d++) {
      const v = series.get(sec + d);
      if (v !== undefined) {
        sum += v;
        cnt++;
      }
    }
    if (cnt >= Math.ceil(windowS * 0.8)) out.set(sec, sum / cnt);
  }
  return out;
}

function centeredGrade(samples: readonly DbSample[], idx: number, halfDistM = 45): number | null {
  const cur = samples[idx]!;
  if (cur.ele_m === null) return null;
  let lo = idx;
  let hi = idx;
  while (lo > 0 && cur.ridden_m - samples[lo]!.ridden_m < halfDistM && cur.t - samples[lo]!.t < 30_000) lo--;
  while (hi < samples.length - 1 && samples[hi]!.ridden_m - cur.ridden_m < halfDistM && samples[hi]!.t - cur.t < 30_000) hi++;
  const span = samples[hi]!.ridden_m - samples[lo]!.ridden_m;
  if (span < 20 || samples[lo]!.ele_m === null || samples[hi]!.ele_m === null) return 0;
  return ((samples[hi]!.ele_m! - samples[lo]!.ele_m!) / span) * 100;
}

// Estimate best clock alignment lag (-10..+10 s) by minimizing route_dist_m MAE
const pDist1Hz = resample1Hz(phoneSamples, (s) => s.t, (s) => s.route_dist_m);
const kDist1Hz = resample1Hz(karooSamples, (s) => s.t, (s) => s.route_dist_m);
let bestLagS = 0;
let bestDistMae = Infinity;
for (let lag = -10; lag <= 10; lag++) {
  let sum = 0;
  let n = 0;
  for (const [sec, kd] of kDist1Hz) {
    const pd = pDist1Hz.get(sec + lag);
    if (pd === undefined || Math.abs(pd - kd) > 200) continue;
    sum += Math.abs(pd - kd);
    n++;
  }
  if (n > 0 && sum / n < bestDistMae) {
    bestDistMae = sum / n;
    bestLagS = lag;
  }
}

// Run calibrated estimator causally on phone samples
const calibratedCda = roadHoodsCdA(estRider.height_cm, estRider.weight_kg);
let pState = createPowerState();
const calibratedPhone: { t: number; powerW: number | null }[] = [];
for (let i = 0; i < phoneSamples.length; i++) {
  const s = phoneSamples[i]!;
  const prev = i > 0 ? phoneSamples[i - 1]! : null;
  const dRidden = prev ? Math.max(0, s.ridden_m - prev.ridden_m) : 0;
  const movedM = prev ? (dRidden > 0 ? dRidden : 1) : 0;
  const res = stepRiderPower({
    prevState: pState,
    ts: s.t,
    speedMps: s.speed_kph !== null ? s.speed_kph / 3.6 : null,
    movedM,
    riddenM: s.ridden_m,
    gpsJumped: false,
    deviceEleM: s.ele_m,
    routePoints,
    routeDistM: s.route_dist_m,
    measuredW: null,
    riderKg: estRider.weight_kg,
    bikeKg: DEFAULT_BIKE_KG,
    cdaM2: calibratedCda,
  });
  pState = res.state;
  calibratedPhone.push({ t: s.t, powerW: res.power.powerW });
}

// Decomposition series on Karoo's own speed + grade
const legacyCda = estimateCdA(meterRider.height_cm, meterRider.weight_kg);
const kTrueGrades = karooSamples.map((_, i) => centeredGrade(karooSamples, i));
const kRouteLegacy = karooSamples.map((s) => {
  const g = routePoints && s.route_dist_m !== null ? (pointAtDistance(routePoints, s.route_dist_m)?.gradePct ?? null) : null;
  return {
    t: s.t,
    powerW:
      g !== null && s.speed_kph !== null
        ? estimatePowerW({ speedMps: s.speed_kph / 3.6, gradePct: g, riderKg: meterRider.weight_kg, bikeKg: DEFAULT_BIKE_KG, cdaM2: legacyCda })
        : null,
  };
});
const kBaroLegacy = karooSamples.map((s, i) => {
  const g = kTrueGrades[i] ?? null;
  return {
    t: s.t,
    powerW:
      g !== null && s.speed_kph !== null
        ? estimatePowerW({ speedMps: s.speed_kph / 3.6, gradePct: g, riderKg: meterRider.weight_kg, bikeKg: DEFAULT_BIKE_KG, cdaM2: legacyCda })
        : null,
  };
});

const kMeas1Hz = resample1Hz(karooSamples, (s) => s.t, (s) => (s.power_w !== null && s.power_estimated === 0 ? s.power_w : null));
const kMeas30s = smooth30s(kMeas1Hz);
const kTrueGrade1Hz = resample1Hz(karooSamples, (s) => s.t, (_, i) => kTrueGrades[i] ?? null);
const kSpeed1Hz = resample1Hz(karooSamples, (s) => s.t, (s) => s.speed_kph);

function summarize(name: string, series: readonly { t: number; powerW: number | null }[], lagS: number) {
  const s1Hz = resample1Hz(series, (x) => x.t, (x) => x.powerW);
  const s30s = smooth30s(s1Hz);
  let diff30 = 0;
  let abs30 = 0;
  let sq30 = 0;
  let n30 = 0;
  for (const [sec, meas] of kMeas30s) {
    const est = s30s.get(sec + lagS);
    if (est === undefined) continue;
    const d = est - meas;
    diff30 += d;
    abs30 += Math.abs(d);
    sq30 += d * d;
    n30++;
  }
  let abs1 = 0;
  let maxW = 0;
  let n1 = 0;
  for (const [sec, meas] of kMeas1Hz) {
    const est = s1Hz.get(sec + lagS);
    if (est === undefined) continue;
    abs1 += Math.abs(est - meas);
    if (est > maxW) maxW = est;
    n1++;
  }
  const bp = bestPowers(series);
  console.log(
    `${name.padEnd(42)} | n=${String(n30).padStart(4)} | 30s Bias=${(diff30 / n30).toFixed(1).padStart(6)} W | 30s MAE=${(abs30 / n30).toFixed(1).padStart(5)} W | 30s RMSE=${Math.sqrt(sq30 / n30).toFixed(1).padStart(5)} W | 1Hz MAE=${(abs1 / n1).toFixed(1).padStart(5)} W | Max=${String(Math.round(maxW)).padStart(3)} W | Best(1m/5m/20m)=${bp['60']}/${bp['300']}/${bp['1200']} W`,
  );
  return s30s;
}

const baselinePhone = phoneSamples.map((s) => ({ t: s.t, powerW: s.power_w }));
const kMeasSeries = karooSamples.filter((s) => s.power_estimated === 0).map((s) => ({ t: s.t, powerW: s.power_w }));

console.log(`Event: ${eventRow.title}`);
console.log(`Meter rider: ${meterRider.name} (${meterRider.meter_cnt} measured samples, ${meterRider.est_cnt} estimated)`);
console.log(`Phone rider: ${estRider.name} (${estRider.est_cnt} estimated samples)`);
console.log(`Aligned lag: ${bestLagS}s (distance MAE = ${bestDistMae.toFixed(1)} m),Karoo Best(1m/5m/20m) = ${bestPowers(kMeasSeries)['60']}/${bestPowers(kMeasSeries)['300']}/${bestPowers(kMeasSeries)['1200']} W\n`);

const base30s = summarize('Phone Baseline (DB)', baselinePhone, bestLagS);
summarize('Karoo Speed + Legacy Route Grade (50m)', kRouteLegacy, 0);
summarize('Karoo Speed + Karoo Baro Grade (Formula)', kBaroLegacy, 0);
const cal30s = summarize('Phone Calibrated (New)', calibratedPhone, bestLagS);

function printBuckets(title: string, bins: readonly [string, (v: number) => boolean][], source: Map<number, number>) {
  console.log(`\n${title}`);
  for (const [label, pred] of bins) {
    let nB = 0, bDiff = 0, bAbs = 0;
    let nA = 0, aDiff = 0, aAbs = 0;
    for (const [sec, meas] of kMeas30s) {
      const val = source.get(sec);
      if (val === undefined || !pred(val)) continue;
      const b = base30s.get(sec + bestLagS);
      const a = cal30s.get(sec + bestLagS);
      if (b !== undefined) { nB++; bDiff += b - meas; bAbs += Math.abs(b - meas); }
      if (a !== undefined) { nA++; aDiff += a - meas; aAbs += Math.abs(a - meas); }
    }
    if (nB === 0 || nA === 0) continue;
    console.log(
      `  ${label.padEnd(18)} | Before(n=${String(nB).padStart(4)}): Bias=${(bDiff / nB).toFixed(1).padStart(6)} W, MAE=${(bAbs / nB).toFixed(1).padStart(5)} W | After(n=${String(nA).padStart(4)}): Bias=${(aDiff / nA).toFixed(1).padStart(6)} W, MAE=${(aAbs / nA).toFixed(1).padStart(5)} W`,
    );
  }
}

printBuckets('By True Grade (Karoo barometric):', [
  ['< -4%', (g) => g < -4],
  ['-4% ~ -1.5%', (g) => g >= -4 && g < -1.5],
  ['-1.5% ~ +1.5%', (g) => g >= -1.5 && g < 1.5],
  ['+1.5% ~ +4%', (g) => g >= 1.5 && g < 4],
  ['+4% ~ +8%', (g) => g >= 4 && g < 8],
  ['>= +8%', (g) => g >= 8],
], kTrueGrade1Hz);

printBuckets('By Speed (km/h):', [
  ['< 3.6 (stopped)', (v) => v < 3.6],
  ['3.6 ~ 15', (v) => v >= 3.6 && v < 15],
  ['15 ~ 22', (v) => v >= 15 && v < 22],
  ['22 ~ 28', (v) => v >= 22 && v < 28],
  ['28 ~ 34', (v) => v >= 28 && v < 34],
  ['>= 34', (v) => v >= 34],
], kSpeed1Hz);
