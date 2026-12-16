/**
 * 模擬隊友（T-20261202-01 C）——**模擬，僅供測試**。
 *
 * 使用者的隊友不提供 GPS，所以拿使用者自己的一份軌跡衍生出幾位「測試隊友A、B、C…」，用來測多人畫面
 * （排行榜、隊友入鏡、集團分組、突圍與掉隊時的鏡頭、名牌重疊）。這是測試資料：
 * - 只能出現在驗證輸出（apps/server/scripts/longride-from-gpx.ts 的 --sim-teammates），不進產品、不進正式資料庫、不 commit 任何軌跡或座標；
 * - 名字固定為「測試隊友A」「測試隊友B」……，事件標題也會標「模擬，僅供測試」；
 * - 產品程式（apps 下各套件 src 的非測試檔）不可 import 這支檔案（有測試守著）。
 *
 * 衍生方式：隊友在主軌跡的路線上，位置 = 主軌跡在「時間 t − δ(t)」的位置（δ > 0 落後、< 0 領先），再加路面上左右偏移幾公尺。
 * 角色依 SIM_ROLES 輪替（8 位一輪，超過再從頭來，參數不同）：
 *   A 一路跟在集團裡：δ 約 3–9 秒，慢慢起伏，左右偏移約 ±2–4 m。
 *   B 爬坡掉隊：δ 隨累積爬升（5 m 死區濾掉 GPS 海拔雜訊）增加，最後落後約 5–8 分鐘，之後只會越拉越遠。
 *   C 某段突圍領先：路程 40–50% 之間 δ 平順降到約 −60～−90 秒，領先一段後被追回。
 *   D 中途停車補給：約 55% 處停 3–5 分鐘（位置完全不動），之後慢慢追回一部分。
 *   E、F 兩人一組突圍（T-20261202-02）：同一段（路程 60–72%）一起領先約 2–3 分鐘，兩人相差幾秒、一左一右，之後被追回。
 *   G 中途長時間落後（T-20261202-02）：路程 25–45% 之間落後拉到 11–14 分鐘，之後一直維持（10 分鐘以上）。
 *   H 比主軌跡早到終點（T-20261202-02）：路程 20% 起越騎越快，終點時領先 3–5 分鐘；到終點就不再送點。
 * 心率、功率、踏頻：只從主軌跡「該時刻有的」衍生（乘上角色與雜訊），主軌跡沒有就是 null，不填假值；停車時功率 0、心率逐漸下降。
 * 固定亂數種子：同一份主軌跡與人數，每次產生的結果一模一樣。
 */

export const SIM_TEAMMATE_NOTICE = '模擬，僅供測試';
const NAME_PREFIX = '測試隊友';

export interface SimPoint {
  lat: number;
  lng: number;
  eleM: number | null;
  ts: number;
  hr: number | null;
  power: number | null;
  cad: number | null;
}

export type SimRole = 'group' | 'dropper' | 'attacker' | 'stopper' | 'duo' | 'straggler' | 'early';
/** 第 k 位的角色依這個順序輪替（8 位一輪；前 4 位與 T-20261202-01 相同） */
export const SIM_ROLES: readonly SimRole[] = ['group', 'dropper', 'attacker', 'stopper', 'duo', 'duo', 'straggler', 'early'];

export interface SimTeammate {
  /** 「測試隊友A」… */
  name: string;
  role: SimRole;
  points: SimPoint[];
}

/** 第 i 位（從 0 起算）的固定名字：測試隊友A … 測試隊友Z，之後 AA、AB… */
export function simTeammateName(i: number): string {
  let n = i;
  let s = '';
  do {
    s = String.fromCharCode(65 + (n % 26)) + s;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return `${NAME_PREFIX}${s}`;
}

/** mulberry32：固定種子的亂數 */
export function seededRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const M_PER_DEG_LAT = 111_320;
const smooth01 = (x: number) => {
  const t = Math.max(0, Math.min(1, x));
  return t * t * (3 - 2 * t);
};
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/** 慢速起伏的平滑雜訊（兩個正弦疊起來，週期 90–300 秒），值域約 ±1 */
function makeSlowNoise(rng: () => number): (tSec: number) => number {
  const a = { T: 90 + rng() * 210, ph: rng() * Math.PI * 2 };
  const b = { T: 90 + rng() * 210, ph: rng() * Math.PI * 2 };
  return (t) => 0.6 * Math.sin((2 * Math.PI * t) / a.T + a.ph) + 0.4 * Math.sin((2 * Math.PI * t) / b.T + b.ph);
}

interface MainSeries {
  t: number[];
  lat: number[];
  lng: number[];
  ele: Array<number | null>;
  hr: Array<number | null>;
  power: Array<number | null>;
  cad: Array<number | null>;
  /** 累積里程（公尺）與路程比例 */
  dist: number[];
  progress: number[];
  /** 累積爬升（公尺，5 m 死區） */
  ascent: number[];
  stepMs: number;
}

function buildSeries(main: readonly SimPoint[]): MainSeries {
  const t = main.map((p) => p.ts);
  const lat = main.map((p) => p.lat);
  const lng = main.map((p) => p.lng);
  const kx = Math.cos((lat[0]! * Math.PI) / 180) * M_PER_DEG_LAT;
  const dist: number[] = [0];
  for (let i = 1; i < main.length; i++) dist.push(dist[i - 1]! + Math.hypot((lng[i]! - lng[i - 1]!) * kx, (lat[i]! - lat[i - 1]!) * M_PER_DEG_LAT));
  const total = Math.max(1, dist[dist.length - 1]!);
  // 累積爬升：海拔變化超過 5 m 才算（GPS 海拔每秒跳動不能一直累積）
  const ascent: number[] = [0];
  let ref: number | null = null;
  let acc = 0;
  for (let i = 0; i < main.length; i++) {
    const e = main[i]!.eleM;
    if (e !== null) {
      if (ref === null) ref = e;
      else if (e - ref >= 5) {
        acc += e - ref;
        ref = e;
      } else if (e < ref) ref = e;
    }
    if (i > 0) ascent.push(acc);
  }
  const steps: number[] = [];
  for (let i = 1; i < t.length; i++) steps.push(t[i]! - t[i - 1]!);
  steps.sort((a, b) => a - b);
  const stepMs = steps.length > 0 ? Math.max(500, steps[Math.floor(steps.length / 2)]!) : 1000;
  return {
    t,
    lat,
    lng,
    ele: main.map((p) => p.eleM),
    hr: main.map((p) => p.hr),
    power: main.map((p) => p.power),
    cad: main.map((p) => p.cad),
    dist,
    progress: dist.map((d) => d / total),
    ascent,
    stepMs,
  };
}

/** 時間 tau（毫秒）落在主軌跡的哪兩點之間，回傳索引與內插比例（超出範圍夾在兩端） */
function locate(s: MainSeries, tau: number): { i: number; f: number } {
  const n = s.t.length;
  if (tau <= s.t[0]!) return { i: 0, f: 0 };
  if (tau >= s.t[n - 1]!) return { i: n - 2, f: 1 };
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (s.t[mid]! <= tau) lo = mid;
    else hi = mid;
  }
  const span = s.t[hi]! - s.t[lo]!;
  return { i: lo, f: span <= 0 ? 0 : (tau - s.t[lo]!) / span };
}

const lerp = (a: number, b: number, f: number) => a + (b - a) * f;
const lerpNull = (a: number | null, b: number | null, f: number): number | null => (a === null || b === null ? null : lerp(a, b, f));

interface RoleParams {
  role: SimRole;
  /** 左右偏移振幅（公尺）、週期（秒）、相位、平均偏向（公尺，右為正） */
  lateralAmp: number;
  lateralPeriod: number;
  lateralPhase: number;
  lateralBias: number;
  noise: (tSec: number) => number;
  /** 落後秒數 δ(tMs, 主軌跡索引)；> 0 落後、< 0 領先 */
  delay: (tMs: number, iMain: number) => number;
  /** 停車起訖（毫秒）；沒有為 null */
  stop: { fromMs: number; toMs: number } | null;
  /** 心率偏移（bpm）、功率倍率 */
  hrBias: (tMs: number, iMain: number) => number;
  powerFactor: (tMs: number, iMain: number) => number;
}

function makeRole(role: SimRole, ordinal: number, s: MainSeries, rng: () => number, pairSeed = 0, duoIndex = 0): RoleParams {
  const t0 = s.t[0]!;
  const tEnd = s.t[s.t.length - 1]!;
  const spanMs = Math.max(1, tEnd - t0);
  const noise = makeSlowNoise(rng);
  const lateralAmp = 2 + rng() * 2;
  const lateralPeriod = 40 + rng() * 80;
  const lateralPhase = rng() * Math.PI * 2;
  const secOf = (tMs: number) => (tMs - t0) / 1000;
  // 路程比例（用主軌跡索引查，tMs 在主軌跡範圍外時夾住）
  const progOf = (i: number) => s.progress[Math.max(0, Math.min(s.progress.length - 1, i))]!;
  const base = { lateralAmp, lateralPeriod, lateralPhase, noise };

  if (role === 'group') {
    const d0 = 3 + rng() * 6;
    return {
      role,
      ...base,
      lateralBias: (rng() - 0.5) * 3,
      delay: (tMs) => d0 + 1.5 * noise(secOf(tMs)),
      stop: null,
      hrBias: () => (ordinal * 2) % 5,
      powerFactor: () => 0.96 + 0.02 * ordinal,
    };
  }
  if (role === 'dropper') {
    const finalLagS = 300 + rng() * 180; // 5–8 分鐘
    const totalAscent = Math.max(0, s.ascent[s.ascent.length - 1]!);
    // 累積爬升夠多就依爬升掉隊；幾乎沒有爬升（平地路線）就依路程比例（二次，後段拉得更開）
    const byAscent = totalAscent >= 40;
    return {
      role,
      ...base,
      lateralBias: 1 + rng(),
      delay: (_t, i) => {
        const share = byAscent ? s.ascent[Math.min(s.ascent.length - 1, Math.max(0, i))]! / totalAscent : progOf(i) ** 2;
        return 6 + (finalLagS - 6) * share;
      },
      stop: null,
      hrBias: (_t, i) => 4 + 8 * progOf(i),
      powerFactor: (_t, i) => 0.93 - 0.08 * progOf(i),
    };
  }
  if (role === 'attacker') {
    const p0 = 0.4 + rng() * 0.03;
    const leadS = 60 + rng() * 30;
    const d0 = 4 + rng() * 3;
    // 路程 [p0, p0+0.03] 加速離開、[p0+0.03, p0+0.07] 保持領先、[p0+0.07, p0+0.10] 被追回
    const bump = (p: number) => smooth01((p - p0) / 0.03) * (1 - smooth01((p - (p0 + 0.07)) / 0.03));
    return {
      role,
      ...base,
      lateralBias: -1,
      delay: (_t, i) => d0 * (1 - bump(progOf(i))) - leadS * bump(progOf(i)) + 1.2 * noise(secOf(s.t[Math.min(s.t.length - 1, Math.max(0, i))]!)),
      stop: null,
      hrBias: (_t, i) => 10 * bump(progOf(i)),
      powerFactor: (_t, i) => 1 + 0.15 * bump(progOf(i)),
    };
  }
  if (role === 'duo') {
    // 兩人一組：突圍的時段與領先秒數由同一個種子決定（兩人一樣），各自只差幾秒與左右邊
    const pair = seededRng(pairSeed);
    const p0 = 0.6 + pair() * 0.02;
    const leadS = 120 + pair() * 60;
    const first = duoIndex === 0;
    const gapS = first ? 0 : 2 + rng() * 2;
    const d0 = 4 + rng() * 3;
    const bump = (p: number) => smooth01((p - p0) / 0.03) * (1 - smooth01((p - (p0 + 0.09)) / 0.03));
    return {
      role,
      ...base,
      lateralAmp: 1 + rng(),
      lateralBias: first ? -2.5 : 2.5,
      delay: (_t, i) => d0 * (1 - bump(progOf(i))) + (gapS - leadS) * bump(progOf(i)),
      stop: null,
      hrBias: (_t, i) => 12 * bump(progOf(i)),
      powerFactor: (_t, i) => 1 + 0.18 * bump(progOf(i)),
    };
  }
  if (role === 'straggler') {
    const lagS = 660 + rng() * 180; // 11–14 分鐘
    const d0 = 6 + rng() * 4;
    return {
      role,
      ...base,
      lateralBias: 1.5,
      delay: (_t, i) => d0 + (lagS - d0) * smooth01((progOf(i) - 0.25) / 0.2),
      stop: null,
      hrBias: (_t, i) => -6 * smooth01((progOf(i) - 0.25) / 0.2),
      powerFactor: (_t, i) => 0.95 - 0.15 * smooth01((progOf(i) - 0.25) / 0.2),
    };
  }
  if (role === 'early') {
    const leadS = 180 + rng() * 120; // 終點時領先 3–5 分鐘
    const d0 = 5 + rng() * 3;
    return {
      role,
      ...base,
      lateralBias: -1.5,
      delay: (_t, i) => d0 - (leadS + d0) * smooth01((progOf(i) - 0.2) / 0.75),
      stop: null,
      hrBias: (_t, i) => 6 * smooth01((progOf(i) - 0.2) / 0.75),
      powerFactor: (_t, i) => 1.04 + 0.06 * smooth01((progOf(i) - 0.2) / 0.75),
    };
  }
  // stopper：約 55% 處停車補給 3–5 分鐘，之後以 4% 的速度優勢慢慢追回到落後 90 秒為止
  const stopS = 180 + rng() * 120;
  const pStop = 0.53 + rng() * 0.05;
  let fromMs = t0 + spanMs * pStop;
  // 對齊到主軌跡上路程比例剛過 pStop 的那一點（比例不是時間的線性函數）
  for (let i = 0; i < s.progress.length; i++) {
    if (s.progress[i]! >= pStop) {
      fromMs = s.t[i]!;
      break;
    }
  }
  const toMs = fromMs + stopS * 1000;
  const d0 = 5 + rng() * 3;
  const delay = (tMs: number): number => {
    if (tMs <= fromMs) return d0;
    if (tMs <= toMs) return d0 + (tMs - fromMs) / 1000; // 位置不動：落後秒數與時間同步增加（斜率 1）
    const afterS = (tMs - toMs) / 1000;
    return Math.max(90, d0 + stopS - 0.04 * afterS);
  };
  return {
    role,
    ...base,
    lateralBias: 0,
    delay,
    stop: { fromMs, toMs },
    hrBias: (tMs) => {
      if (tMs <= fromMs) return 0;
      const sinceS = (Math.min(tMs, toMs + 120_000) - fromMs) / 1000;
      // 停車時心率往下掉，重新騎動後再慢慢回到主軌跡的水準
      return tMs <= toMs ? -Math.min(45, sinceS * 0.3) : -Math.max(0, 45 - (tMs - toMs) / 1000 * 0.4) * 0.9;
    },
    powerFactor: () => 0.97,
  };
}

/** 主軌跡 main 衍生 count 位模擬隊友；count ≤ 0 回空陣列。main 至少 100 點、時間遞增 */
export function simulateTeammates(main: readonly SimPoint[], count: number, seed = 20261202): SimTeammate[] {
  if (count <= 0) return [];
  if (main.length < 100) throw new Error('主軌跡點數太少，無法衍生模擬隊友');
  const s = buildSeries(main);
  const t0 = s.t[0]!;
  const tEndMain = s.t[s.t.length - 1]!;
  const kx = Math.cos((s.lat[0]! * Math.PI) / 180) * M_PER_DEG_LAT;
  const out: SimTeammate[] = [];
  for (let k = 0; k < count; k++) {
    const role = SIM_ROLES[k % SIM_ROLES.length]!;
    const rng = seededRng(seed + k * 7919);
    // 兩人一組（duo）：同一輪的兩位共用 pairSeed，第一位 duoIndex 0、第二位 1
    const round = Math.floor(k / SIM_ROLES.length);
    const firstDuo = SIM_ROLES.indexOf('duo');
    const r = makeRole(role, round + k, s, rng, seed + 104_729 * (round + 1), (k % SIM_ROLES.length) - firstDuo);
    const points: SimPoint[] = [];
    // 主軌跡走完後，落後的隊友還要繼續騎到終點（最多再 20 分鐘）：往後延伸取樣時間
    const lastLimit = tEndMain + 20 * 60_000;
    let prevTau = -Infinity;
    for (let n = 0; ; n++) {
      const ts = n < s.t.length ? s.t[n]! : s.t[s.t.length - 1]! + (n - s.t.length + 1) * s.stepMs;
      if (ts > lastLimit) break;
      const loc = locate(s, ts);
      const iMain = Math.min(s.t.length - 1, loc.i);
      const delayS = r.delay(ts, iMain);
      // 鏡射在每個 δ 都是平順函數；τ 必須不倒退（停車時剛好不動）
      let tau = clamp(ts - delayS * 1000, t0, tEndMain);
      if (tau < prevTau) tau = prevTau;
      prevTau = tau;
      // 隊友已經騎完全程（τ 到終點）：之後的點不要送（重複的終點點沒有意義）；比主軌跡早到的（H）也在這裡結束
      if (tau >= tEndMain) {
        points.push(pointAt(s, tau, ts, r, kx, (ts - t0) / 1000));
        break;
      }
      points.push(pointAt(s, tau, ts, r, kx, (ts - t0) / 1000));
    }
    out.push({ name: simTeammateName(k), role, points });
  }
  return out;
}

function pointAt(s: MainSeries, tau: number, ts: number, r: RoleParams, kx: number, sinceStartS: number): SimPoint {
  const loc = locate(s, tau);
  const i = loc.i;
  const j = Math.min(s.t.length - 1, i + 1);
  const lat = lerp(s.lat[i]!, s.lat[j]!, loc.f);
  const lng = lerp(s.lng[i]!, s.lng[j]!, loc.f);
  // 行進方向：取前後各 4 秒的兩點
  const a = locate(s, tau - 4000);
  const b = locate(s, tau + 4000);
  const aLat = lerp(s.lat[a.i]!, s.lat[Math.min(s.t.length - 1, a.i + 1)]!, a.f);
  const aLng = lerp(s.lng[a.i]!, s.lng[Math.min(s.t.length - 1, a.i + 1)]!, a.f);
  const bLat = lerp(s.lat[b.i]!, s.lat[Math.min(s.t.length - 1, b.i + 1)]!, b.f);
  const bLng = lerp(s.lng[b.i]!, s.lng[Math.min(s.t.length - 1, b.i + 1)]!, b.f);
  const dx = (bLng - aLng) * kx;
  const dy = (bLat - aLat) * M_PER_DEG_LAT;
  const len = Math.hypot(dx, dy);
  // 右手邊垂直方向（東、北分量）＝(dy, -dx) / len；偏移公尺 = 平均偏向 + 振幅 × sin
  const stopped = r.stop !== null && ts > r.stop.fromMs && ts <= r.stop.toMs;
  const offM = stopped ? 3 : r.lateralBias + r.lateralAmp * Math.sin((2 * Math.PI * sinceStartS) / r.lateralPeriod + r.lateralPhase);
  const rx = len > 0.5 ? dy / len : 0;
  const ry = len > 0.5 ? -dx / len : 0;
  const pLat = lat + (ry * offM) / M_PER_DEG_LAT;
  const pLng = lng + (rx * offM) / kx;

  const hr0 = lerpNull(s.hr[i]!, s.hr[j]!, loc.f);
  const pw0 = lerpNull(s.power[i]!, s.power[j]!, loc.f);
  const cad0 = lerpNull(s.cad[i]!, s.cad[j]!, loc.f);
  const ele = lerpNull(s.ele[i]!, s.ele[j]!, loc.f);
  const jitter = r.noise(sinceStartS * 0.7 + 13);
  const iMain = Math.min(s.t.length - 1, i);
  return {
    lat: Math.round(pLat * 1e7) / 1e7,
    lng: Math.round(pLng * 1e7) / 1e7,
    eleM: ele === null ? null : Math.round(ele * 10) / 10,
    ts: Math.round(ts),
    hr: hr0 === null ? null : Math.round(clamp(hr0 + r.hrBias(ts, iMain) + 2 * jitter, 40, 220)),
    power: pw0 === null ? null : stopped ? 0 : Math.max(0, Math.round(pw0 * r.powerFactor(ts, iMain) * (1 + 0.04 * jitter))),
    cad: cad0 === null ? null : stopped ? 0 : Math.max(0, Math.round(cad0)),
  };
}
