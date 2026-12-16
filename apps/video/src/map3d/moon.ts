/**
 * 月亮位置與月相（純函式；T-20261202-01 A）。
 * 依 Meeus《Astronomical Algorithms》第 47 章的月球位置級數（取主要的 46 項經度、30 項緯度、12 項距離），
 * 加上第 40 章的觀測者視差（月球視差約 0.95°，不修正高度會差將近 1°），再用第 48 章算被照亮的比例。
 * 與完整級數比，月心經緯度誤差約 0.03°，高度與方位誤差 < 0.2°（測試用日食與月食的已知時刻驗證，門檻 2°）。
 * 這裡只算「真實的月亮」：呼叫端地平線下（altDeg < 0）就不畫，不可以為了好看硬放一顆。
 */
const RAD = Math.PI / 180;
const norm360 = (d: number) => ((d % 360) + 360) % 360;

/** 朔望月平均長度（日）：月齡 = 月相（0..1）× 這個數 */
export const SYNODIC_MONTH_DAYS = 29.530588;

export interface MoonState {
  /** 高度角（度，含視差修正；< 0 在地平線下） */
  altDeg: number;
  /** 方位角（度，從正北順時針） */
  azDeg: number;
  /** 月相週期位置 0..1：0 新月、0.25 上弦、0.5 滿月、0.75 下弦（地心黃經差 / 360°） */
  phase: number;
  /** 月齡（日，0..29.53） */
  ageDays: number;
  /** 被陽光照亮的圓面比例 0..1（0 新月、1 滿月） */
  illumination: number;
  /** 月日黃經差（度，0..360）；0 新月、180 滿月 */
  elongationDeg: number;
  /** 地心距離（公里） */
  distanceKm: number;
}

// [D, M, M', F, Σl（1e-6 度，sin）, Σr（1e-3 公里，cos）]（Meeus 表 47.A；M 乘數為 ±1 的項要乘 E、±2 乘 E²）
type LrTerm = readonly [number, number, number, number, number, number];
const LR_TERMS: readonly LrTerm[] = [
  [0, 0, 1, 0, 6288774, -20905355],
  [2, 0, -1, 0, 1274027, -3699111],
  [2, 0, 0, 0, 658314, -2955968],
  [0, 0, 2, 0, 213618, -569925],
  [0, 1, 0, 0, -185116, 48888],
  [0, 0, 0, 2, -114332, -3149],
  [2, 0, -2, 0, 58793, 246158],
  [2, -1, -1, 0, 57066, -152138],
  [2, 0, 1, 0, 53322, -170733],
  [2, -1, 0, 0, 45758, -204586],
  [0, 1, -1, 0, -40923, -129620],
  [1, 0, 0, 0, -34720, 108743],
  [0, 1, 1, 0, -30383, 104755],
  [2, 0, 0, -2, 15327, 10321],
  [0, 0, 1, 2, -12528, 0],
  [0, 0, 1, -2, 10980, 79661],
  [4, 0, -1, 0, 10675, -34782],
  [0, 0, 3, 0, 10034, -23210],
  [4, 0, -2, 0, 8548, -21636],
  [2, 1, -1, 0, -7888, 24208],
  [2, 1, 0, 0, -6766, 30824],
  [1, 0, -1, 0, -5163, -8379],
  [1, 1, 0, 0, 4987, -16675],
  [2, -1, 1, 0, 4036, -12831],
  [2, 0, 2, 0, 3994, -10445],
  [4, 0, 0, 0, 3861, -11650],
  [2, 0, -3, 0, 3665, 14403],
  [0, 1, -2, 0, -2689, -7003],
  [2, 0, -1, 2, -2602, 0],
  [2, -1, -2, 0, 2390, 10056],
  [1, 0, 1, 0, -2348, 6322],
  [2, -2, 0, 0, 2236, -9884],
  [0, 1, 2, 0, -2120, 5751],
  [0, 2, 0, 0, -2069, 0],
  [2, -2, -1, 0, 2048, -4950],
  [2, 0, 1, -2, -1773, 4130],
  [2, 0, 0, 2, -1595, 0],
  [4, -1, -1, 0, 1215, -3958],
  [0, 0, 2, 2, -1110, 0],
  [3, 0, -1, 0, -892, 3258],
  [2, 1, 1, 0, -810, 2616],
  [4, -1, -2, 0, 759, -1897],
  [0, 2, -1, 0, -713, -2117],
  [2, 2, -1, 0, -700, 2354],
  [2, 1, -2, 0, 691, 0],
  [2, -1, 0, -2, 596, 0],
  [4, 0, 1, 0, 549, -1423],
  [0, 0, 4, 0, 537, -1117],
  [4, -1, 0, 0, 520, -1571],
  [1, 0, -2, 0, -487, -1739],
];

// [D, M, M', F, Σb（1e-6 度，sin）]
type BTerm = readonly [number, number, number, number, number];
const B_TERMS: readonly BTerm[] = [
  [0, 0, 0, 1, 5128122],
  [0, 0, 1, 1, 280602],
  [0, 0, 1, -1, 277693],
  [2, 0, 0, -1, 173237],
  [2, 0, -1, 1, 55413],
  [2, 0, -1, -1, 46271],
  [2, 0, 0, 1, 32573],
  [0, 0, 2, 1, 17198],
  [2, 0, 1, -1, 9266],
  [0, 0, 2, -1, 8822],
  [2, -1, 0, -1, 8216],
  [2, 0, -2, -1, 4324],
  [2, 0, 1, 1, 4200],
  [2, 1, 0, -1, -3359],
  [2, -1, -1, 1, 2463],
  [2, -1, 0, 1, 2211],
  [2, -1, -1, -1, 2065],
  [0, 1, -1, -1, -1870],
  [4, 0, -1, -1, 1828],
  [0, 1, 0, 1, -1794],
  [0, 0, 0, 3, -1749],
  [0, 1, -1, 1, -1565],
  [1, 0, 0, 1, -1491],
  [0, 1, 1, 1, -1475],
  [0, 1, 1, -1, -1410],
  [0, 1, 0, -1, -1344],
  [1, 0, 0, -1, -1335],
  [0, 0, 3, 1, 1107],
  [4, 0, 0, -1, 1021],
  [4, 0, -1, 1, 833],
];

function julianDay(epochMs: number): number {
  return epochMs / 86_400_000 + 2_440_587.5;
}

interface Ecliptic {
  lambdaDeg: number;
  betaDeg: number;
  distanceKm: number;
}

/** 月球地心視黃經、黃緯與距離（第 47 章；黃經含章動） */
function moonEcliptic(T: number): Ecliptic {
  const Lp = norm360(218.3164477 + 481267.88123421 * T - 0.0015786 * T * T);
  const D = norm360(297.8501921 + 445267.1114034 * T - 0.0018819 * T * T) * RAD;
  const M = norm360(357.5291092 + 35999.0502909 * T - 0.0001536 * T * T) * RAD;
  const Mp = norm360(134.9633964 + 477198.8675055 * T + 0.0087414 * T * T) * RAD;
  const F = norm360(93.272095 + 483202.0175233 * T - 0.0036539 * T * T) * RAD;
  const E = 1 - 0.002516 * T - 0.0000074 * T * T;
  const eFactor = (m: number) => (Math.abs(m) === 1 ? E : Math.abs(m) === 2 ? E * E : 1);

  let sumL = 0;
  let sumR = 0;
  for (const [d, m, mp, f, l, r] of LR_TERMS) {
    const arg = d * D + m * M + mp * Mp + f * F;
    const e = eFactor(m);
    sumL += l * e * Math.sin(arg);
    sumR += r * e * Math.cos(arg);
  }
  let sumB = 0;
  for (const [d, m, mp, f, b] of B_TERMS) {
    sumB += b * eFactor(m) * Math.sin(d * D + m * M + mp * Mp + f * F);
  }
  // 金星、木星與地球扁率的附加項
  const A1 = norm360(119.75 + 131.849 * T) * RAD;
  const A2 = norm360(53.09 + 479264.29 * T) * RAD;
  const A3 = norm360(313.45 + 481266.484 * T) * RAD;
  const LpR = Lp * RAD;
  sumL += 3958 * Math.sin(A1) + 1962 * Math.sin(LpR - F) + 318 * Math.sin(A2);
  sumB += -2235 * Math.sin(LpR) + 382 * Math.sin(A3) + 175 * Math.sin(A1 - F) + 175 * Math.sin(A1 + F) + 127 * Math.sin(LpR - Mp) - 115 * Math.sin(LpR + Mp);

  const omega = (125.04452 - 1934.136261 * T) * RAD;
  const nutation = -0.004778 * Math.sin(omega) - 0.000366 * Math.sin(2 * Lp * RAD); // Δψ（度），低精度
  return {
    lambdaDeg: norm360(Lp + sumL / 1e6 + nutation),
    betaDeg: sumB / 1e6,
    distanceKm: 385000.56 + sumR / 1000,
  };
}

/** 太陽視黃經（度）與日地距離（天文單位）：第 25 章低精度（誤差 0.01°） */
function sunEcliptic(T: number): { lambdaDeg: number; rAu: number } {
  const L0 = norm360(280.46646 + 36000.76983 * T + 0.0003032 * T * T);
  const M = norm360(357.52911 + 35999.05029 * T - 0.0001537 * T * T) * RAD;
  const C = (1.914602 - 0.004817 * T) * Math.sin(M) + (0.019993 - 0.000101 * T) * Math.sin(2 * M) + 0.000289 * Math.sin(3 * M);
  const omega = (125.04 - 1934.136 * T) * RAD;
  return {
    lambdaDeg: norm360(L0 + C - 0.00569 - 0.00478 * Math.sin(omega)),
    rAu: 1.00014 - 0.01671 * Math.cos(M) - 0.00014 * Math.cos(2 * M),
  };
}

/**
 * 某個地點與時刻的月亮：高度、方位（含視差）、月相與被照亮的比例。
 * lat／lng 度（東經為正）；epochMs 為 UTC epoch 毫秒。
 */
export function moonPosition(latDeg: number, lngDeg: number, epochMs: number): MoonState {
  const jd = julianDay(epochMs);
  const T = (jd - 2_451_545.0) / 36525;
  const moon = moonEcliptic(T);
  const sun = sunEcliptic(T);

  // 黃道 → 赤道（真黃赤交角）
  const omega = (125.04452 - 1934.136261 * T) * RAD;
  const eps = (23.4392911 - 0.0130042 * T + 0.00256 * Math.cos(omega)) * RAD;
  const lam = moon.lambdaDeg * RAD;
  const bet = moon.betaDeg * RAD;
  const ra = Math.atan2(Math.sin(lam) * Math.cos(eps) - Math.tan(bet) * Math.sin(eps), Math.cos(lam));
  const dec = Math.asin(Math.sin(bet) * Math.cos(eps) + Math.cos(bet) * Math.sin(eps) * Math.sin(lam));

  // 時角（格林威治視恆星時 + 經度 − 赤經）
  const gmstDeg = norm360(280.46061837 + 360.98564736629 * (jd - 2_451_545.0) + 0.000387933 * T * T);
  const H = (gmstDeg + lngDeg) * RAD - ra;

  // 觀測者視差（Meeus 第 40 章；海平面）
  const lat = latDeg * RAD;
  const u = Math.atan(0.99664719 * Math.tan(lat));
  const rhoSin = 0.99664719 * Math.sin(u);
  const rhoCos = Math.cos(u);
  const sinPi = 6378.14 / moon.distanceKm;
  const dRa = Math.atan2(-rhoCos * sinPi * Math.sin(H), Math.cos(dec) - rhoCos * sinPi * Math.cos(H));
  const decT = Math.atan2((Math.sin(dec) - rhoSin * sinPi) * Math.cos(dRa), Math.cos(dec) - rhoCos * sinPi * Math.cos(H));
  const Ht = H - dRa;

  const sinAlt = Math.sin(lat) * Math.sin(decT) + Math.cos(lat) * Math.cos(decT) * Math.cos(Ht);
  const alt = Math.asin(Math.max(-1, Math.min(1, sinAlt)));
  const az = Math.atan2(-Math.sin(Ht), Math.tan(decT) * Math.cos(lat) - Math.sin(lat) * Math.cos(Ht));

  // 月相（第 48 章）：月日角距 ψ、相位角 i、被照亮比例 k = (1 + cos i) / 2
  const diff = norm360(moon.lambdaDeg - sun.lambdaDeg);
  const cosPsi = Math.cos(bet) * Math.cos(diff * RAD);
  const psi = Math.acos(Math.max(-1, Math.min(1, cosPsi)));
  const moonAu = moon.distanceKm / 149_597_870.7;
  const phaseAngle = Math.atan2(sun.rAu * Math.sin(psi), moonAu - sun.rAu * cosPsi);
  const phase = diff / 360;
  return {
    altDeg: alt / RAD,
    azDeg: norm360(az / RAD),
    phase,
    ageDays: phase * SYNODIC_MONTH_DAYS,
    illumination: (1 + Math.cos(phaseAngle)) / 2,
    elongationDeg: diff,
    distanceKm: moon.distanceKm,
  };
}

/** 天空方向單位向量（世界座標：+X 東、+Y 上、-Z 北；方位從北順時針） */
export function skyDirection(altDeg: number, azDeg: number): [number, number, number] {
  const a = altDeg * RAD;
  const z = azDeg * RAD;
  return [Math.sin(z) * Math.cos(a), Math.sin(a), -Math.cos(z) * Math.cos(a)];
}

/** 月相名稱（給截圖說明與日誌；8 個相位，每個以 ±1/16 週期為範圍） */
export function moonPhaseName(phase: number): string {
  const names = ['新月', '眉月', '上弦', '盈凸月', '滿月', '虧凸月', '下弦', '殘月'];
  return names[Math.floor(((phase % 1) + 1) % 1 * 8 + 0.5) % 8]!;
}

/** 月亮的平均半徑（公里）：算視半徑用 */
const MOON_RADIUS_KM = 1737.4;
/** 地平線上的大氣折射（度）：天文日曆的月出月沒以 34′ 計 */
export const HORIZON_REFRACTION_DEG = 34 / 60;

/**
 * 月出、月沒的判定高度（月心的地心修正後高度，度）：月亮上緣剛碰到視地平線 = −(大氣折射 34′ + 月亮視半徑)。
 * 與中央氣象署天文日曆的定義相同（T-20261202-02：用 2026 年三天的月出月沒時刻比對，誤差 ≤ 1 分鐘）。
 */
export function moonRiseSetAltDeg(distanceKm: number): number {
  return -(HORIZON_REFRACTION_DEG + Math.asin(MOON_RADIUS_KM / distanceKm) / RAD);
}

export interface MoonRiseSetEvent {
  kind: 'rise' | 'set';
  /** UTC epoch 毫秒（二分到 1 秒內） */
  epochMs: number;
  /** 月出／月沒當下的方位角（度，從正北順時針） */
  azDeg: number;
}

/**
 * [fromMs, toMs) 之間的月出與月沒（依時間排序）。每 stepMs 取樣找變號，再二分到 1 秒。
 * 月亮一天升落各最多一次，間隔遠大於 10 分鐘，取樣不會漏掉。
 */
export function moonRiseSet(latDeg: number, lngDeg: number, fromMs: number, toMs: number, stepMs = 10 * 60_000): MoonRiseSetEvent[] {
  const above = (t: number) => {
    const m = moonPosition(latDeg, lngDeg, t);
    return m.altDeg - moonRiseSetAltDeg(m.distanceKm);
  };
  const out: MoonRiseSetEvent[] = [];
  let t0 = fromMs;
  let v0 = above(t0);
  while (t0 < toMs) {
    const t1 = Math.min(toMs, t0 + stepMs);
    const v1 = above(t1);
    if (v0 < 0 !== v1 < 0) {
      let lo = t0;
      let hi = t1;
      while (hi - lo > 1000) {
        const mid = (lo + hi) / 2;
        if (above(mid) < 0 === v0 < 0) lo = mid;
        else hi = mid;
      }
      const t = (lo + hi) / 2;
      out.push({ kind: v0 < 0 ? 'rise' : 'set', epochMs: t, azDeg: moonPosition(latDeg, lngDeg, t).azDeg });
    }
    t0 = t1;
    v0 = v1;
  }
  return out;
}
