/**
 * 地圖與 3D 場景裡 TypeScript 畫出來的顏色（Leaflet 路線外框、標記、Cesium 標籤與名牌、canvas 圖示）。
 * CSS 走 themes.css 的變數；這裡的東西畫在地圖圖資上（街道、衛星），所以另外一組，跟著主題換。
 * 預設淺色；網址 ?theme=dark 時用深色（見 index.html 的 inline script 設的 data-theme）。
 * 坡度色階在 features/god-eye/gradeColors.ts，不跟主題。
 */
export interface MapPalette {
  /** Cesium 場景背景（地球之外的空間） */
  sceneBg: string;
  /** 路線底下的描邊：讓各色坡度段在街道圖與衛星圖上都分得出來 */
  casing: string;
  /** 2D 路線（沒有坡度色的時候）*/
  line: string;
  /** 剛重新算出來的路段 */
  lineFresh: string;
  /** 圓點標記的外圈；自己的點用 selfRing 區分 */
  markerRing: string;
  selfRing: string;
  /** 文字標籤：字色與外框（外框色同時是「光暈」）*/
  labelFill: string;
  labelOutline: string;
  /** 畫在 canvas 上的名牌與路牌：底、字、邊 */
  plateBg: string;
  plateFg: string;
  plateEdge: string;
  /** 「目前位置／選取」的強調色 */
  accent: string;
  accentEdge: string;
  /** 小圖示（溫度計、雨滴）的底 */
  glyphFill: string;
  /** 海拔剖面的輪廓線 */
  profileLine: string;
  /** 起點、終點 */
  start: string;
  end: string;
}

const LIGHT: MapPalette = {
  sceneBg: '#e8e0d0',
  casing: '#2a1f14',
  line: '#1d6fd8',
  lineFresh: '#0a4fa8',
  markerRing: '#ffffff',
  selfRing: '#211a12',
  labelFill: '#211a12',
  labelOutline: '#ffffff',
  plateBg: 'rgba(255, 253, 249, 0.96)',
  plateFg: '#211a12',
  plateEdge: '#c2410c',
  accent: '#c2410c',
  accentEdge: '#ffffff',
  glyphFill: '#fffdf9',
  profileLine: '#211a12',
  start: '#15803d',
  end: '#b91c1c',
};

const DARK: MapPalette = {
  sceneBg: '#0b1120',
  casing: '#0b1120',
  line: '#0ea5e9',
  lineFresh: '#a5f3fc',
  markerRing: '#0b1120',
  selfRing: '#ffffff',
  labelFill: '#ffffff',
  labelOutline: '#0b1120',
  plateBg: 'rgba(11, 17, 32, 0.92)',
  plateFg: '#f8fafc',
  plateEdge: '#38bdf8',
  accent: '#38bdf8',
  accentEdge: '#0b1120',
  glyphFill: '#0b1120',
  profileLine: '#e2e8f0',
  start: '#22c55e',
  end: '#ef4444',
};

export function isDarkTheme(): boolean {
  return typeof document !== 'undefined' && document.documentElement.getAttribute('data-theme') === 'dark';
}

export function mapPalette(): MapPalette {
  return isDarkTheme() ? DARK : LIGHT;
}

const hex = (n: number) => Math.round(n).toString(16).padStart(2, '0');
function parseHex(c: string): [number, number, number] | null {
  const m = /^#([0-9a-f]{6})$/i.exec(c.trim());
  if (!m) return null;
  const v = parseInt(m[1]!, 16);
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
}
function luminance([r, g, b]: [number, number, number]): number {
  const f = (x: number) => {
    const s = x / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}

/**
 * 資料色（風速、氣溫的色階）拿來當「文字」用時：淺色主題下把它加深到對淺底至少 4.5:1，
 * 色相保持。深色主題原樣回傳。不是 #rrggbb 的值（例如 var(...)）也原樣回傳。
 */
export function readableText(color: string, bg = '#fffdf9'): string {
  if (isDarkTheme()) return color;
  const rgb = parseHex(color);
  const bgRgb = parseHex(bg);
  if (!rgb || !bgRgb) return color;
  const lb = luminance(bgRgb);
  let cur: [number, number, number] = rgb;
  for (let i = 0; i < 20; i++) {
    const l = luminance(cur);
    if ((lb + 0.05) / (l + 0.05) >= 4.6) break;
    cur = [cur[0] * 0.88, cur[1] * 0.88, cur[2] * 0.88];
  }
  return `#${hex(cur[0])}${hex(cur[1])}${hex(cur[2])}`;
}

/**
 * 壓在任意車手色（共用色盤，shared 不能改）上的字：白字或深字，取對比高的那個。
 * 黃、橘、綠這幾個色的白字只有 2–3:1，深字有 7:1 以上。
 */
export function inkOnColor(bg: string): string {
  const rgb = parseHex(bg);
  if (!rgb) return '#ffffff';
  const l = luminance(rgb);
  const white = 1.05 / (l + 0.05);
  const dark = (l + 0.05) / (0.0125 + 0.05);
  return white >= dark ? '#ffffff' : '#211a12';
}
