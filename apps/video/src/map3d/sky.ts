/**
 * 夜空（星空與月亮）的畫面參數（純函式；T-20261202-01 A）。
 *
 * 3D 地圖版的鏡頭俯角 34°、車手在畫面 NDC −0.40，光軸約朝下 24°、垂直視角 48°，所以「真正的地平線」剛好在畫面上緣，
 * 畫面上方那塊看起來像天空的地方，其實是載入範圍外的遠方地面被霧蓋掉的部分（天空穹頂在地面下方露出來的顏色）。
 * 要讓星星出現在那塊「看起來是天空」的地方，星空天球的地平線要對齊畫面上地面消失的地方：
 * 星空的天球仰角 = 畫面方向的仰角 + dip，dip 是地面前緣（載入範圍前緣）低於真實地平線的角度。
 * 星空的方位依真實方位，但仰角下移了 dip（星星是固定種子產生的裝飾，沒有真偽）。
 * 月亮不跟著下移（T-20261202-02）：畫在真實的方位與高度（moonShaderDirs 抵銷 dip），不在地平線上就不畫；
 * 因為畫面上緣剛好是真實地平線，月亮多半在畫面外，這是正確的。
 */
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const RAD = Math.PI / 180;

/** 視覺地平線下移的上限（度）：鏡頭很高或載入範圍很近時不讓天球整個被拉下來 */
export const SKY_DIP_MAX_DEG = 24;

/**
 * 地面前緣低於真實地平線的角度（度）：atan(鏡頭離地高度 / 前緣離鏡頭的距離)。
 * 終點拉遠看全程（overview 往 1）時鏡頭朝下，天空不在畫面內，dip 淡出為 0（也避免鏡高幾萬公尺時算出離譜的角度）。
 */
export function skyHorizonDipDeg(aboveGroundM: number, frontEdgeFromCameraM: number, overview: number): number {
  const d = Math.max(1, frontEdgeFromCameraM);
  const deg = Math.atan(Math.max(0, aboveGroundM) / d) / RAD;
  return clamp(deg, 0, SKY_DIP_MAX_DEG) * (1 - clamp(overview, 0, 1));
}

const smooth = (a: number, b: number, x: number) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

/**
 * 星星與月亮的可見度 0..1：白天 0、黃昏淡入、夜景 1。
 * 輸入是 look.night（夜景權重 + 黃昏權重 × 0.35）：太陽高度剛進黃昏區時約 0.2、黃昏中點約 0.42、進入夜景區為 1。
 */
export function nightSkyVisibility(night: number): number {
  return smooth(0.12, 0.85, night);
}

/** 星空參數（著色器用；數字寫在這裡，測試與著色器共用） */
export const STAR_FIELD = {
  /** 3D 分格每邊的格數（單位球上每格約 1/150 弧度 ≈ 0.38°） */
  cellsPerUnit: 150,
  /** 每格有星的機率：約 2 萬顆分布在整個天球（比肉眼可見的多，影片縮到 720p 之後才看得到足夠的星） */
  density: 0.06,
} as const;

/** 月亮的視半徑（弧度）：真實月亮半徑約 0.0045 rad（0.26°），在 1080 寬的畫面只有十幾像素；畫成 3 倍讓它看得清楚 */
export const MOON_REAL_RADIUS_RAD = 0.0045;
export const MOON_DRAW_SCALE = 3;
export const MOON_DRAW_RADIUS_RAD = MOON_REAL_RADIUS_RAD * MOON_DRAW_SCALE;

type Vec3 = [number, number, number];
const dot3 = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross3 = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm3 = (a: Vec3): Vec3 => {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};

/** 與天空著色器（materials.ts liftDir）相同：畫面方向 d 的仰角加 dip（弧度），方位不變，仰角上限 1.5 rad */
export function liftSkyDir(d: Vec3, dipRad: number): Vec3 {
  const e = Math.min(Math.asin(clamp(d[1], -1, 1)) + dipRad, 1.5);
  const hl = Math.hypot(d[0], d[2]);
  const hx = hl > 1e-5 ? d[0] / hl : 1;
  const hz = hl > 1e-5 ? d[2] / hl : 0;
  return [hx * Math.cos(e), Math.sin(e), hz * Math.cos(e)];
}

/**
 * 月亮畫在真實方向（T-20261202-02 A）：天空著色器的星空沿用 dip（星星位置是固定種子產生的，沒有真偽），
 * 但月亮不再跟著下移。著色器是在「加了 dip 的天球」裡找月亮（像素 d 的 liftDir(d) 落在 uMoonDir 上才畫），
 * 所以把真實的月亮方向先繞水平軸往上轉 dip 再傳進去，畫面上的月亮就剛好在真實方向（圓心誤差 0）。
 * 同一個旋轉也套到太陽方向，月面的亮面朝向在畫面上不變（旋轉軸是鏡頭正對月亮時的「畫面右方」，左右不會翻）。
 * 月亮真實高度 + dip 超過著色器的仰角上限 1.5 rad（約 86°）時無法表示；那種月亮在天頂附近，俯視的鏡頭看不到。
 */
export function moonShaderDirs(moonDir: Vec3, sunDir: Vec3, dipRad: number): { moonDir: Vec3; sunDir: Vec3 } {
  if (dipRad === 0) return { moonDir, sunDir };
  const h: Vec3 = norm3([moonDir[0], 0, moonDir[2]]);
  const k = norm3(cross3(h, [0, 1, 0]));
  const rot = (v: Vec3): Vec3 => {
    const c = Math.cos(dipRad);
    const s = Math.sin(dipRad);
    const kv = cross3(k, v);
    const kd = dot3(k, v) * (1 - c);
    return [v[0] * c + kv[0] * s + k[0] * kd, v[1] * c + kv[1] * s + k[1] * kd, v[2] * c + kv[2] * s + k[2] * kd];
  };
  return { moonDir: rot(moonDir), sunDir: rot(sunDir) };
}

/**
 * 鏡頭正對月亮、畫面上方朝天頂時，亮面在畫面的哪一側：+1 右、−1 左（與天空著色器同一套：亮面朝太陽方向在月面上的投影）。
 * 北半球的台灣：上弦月（黃昏在南方天空、太陽在西）右半邊亮，下弦月（清晨、太陽在東）左半邊亮。
 */
export function moonLitSideOnScreen(moonDir: Vec3, sunDir: Vec3): 1 | -1 {
  const right = norm3(cross3(moonDir, [0, 1, 0]));
  const toSun: Vec3 = [sunDir[0] - moonDir[0] * dot3(sunDir, moonDir), sunDir[1] - moonDir[1] * dot3(sunDir, moonDir), sunDir[2] - moonDir[2] * dot3(sunDir, moonDir)];
  return dot3(toSun, right) >= 0 ? 1 : -1;
}
