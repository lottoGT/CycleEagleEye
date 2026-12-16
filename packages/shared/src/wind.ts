/**
 * 風對騎乘的影響：把風拆成沿行進方向（順逆風）與垂直方向（側風）的分量。
 * 風向一律是「風的來向」（氣象慣例，0 = 北風，從北邊吹來）。
 */

export interface WindComponents {
  /** 正值 = 逆風（迎面吹來），負值 = 順風 */
  headwindMps: number;
  /** 正值 = 風從右側吹來，負值 = 從左側 */
  crosswindMps: number;
}

/**
 * @param routeBearingDeg 行進方位（0 = 往北，順時針）
 * @param windFromDeg 風的來向
 * @param windSpeedMps 風速
 */
export function windComponents(routeBearingDeg: number, windFromDeg: number, windSpeedMps: number): WindComponents {
  const rel = ((windFromDeg - routeBearingDeg) * Math.PI) / 180;
  const clean = (v: number) => (Math.abs(v) < 1e-9 ? 0 : v);
  return {
    headwindMps: clean(windSpeedMps * Math.cos(rel)),
    crosswindMps: clean(windSpeedMps * Math.sin(rel)),
  };
}

export type WindFeel = 'headwind' | 'tailwind' | 'crosswind' | 'calm';

/** 低於這個風速視為無風 */
export const CALM_WIND_MPS = 1;

/** 主要的感受：順逆風分量明顯大於側風時算順 / 逆風，否則算側風 */
export function windFeel(c: WindComponents): WindFeel {
  const along = Math.abs(c.headwindMps);
  const cross = Math.abs(c.crosswindMps);
  if (Math.hypot(along, cross) < CALM_WIND_MPS) return 'calm';
  if (along >= cross) return c.headwindMps > 0 ? 'headwind' : 'tailwind';
  return 'crosswind';
}

/** 給畫面用的一句話，例如「逆風 3.2 m/s」「右側風 4.0 m/s」「微風」 */
export function describeWind(c: WindComponents): string {
  const feel = windFeel(c);
  switch (feel) {
    case 'calm':
      return '微風';
    case 'headwind':
      return `逆風 ${c.headwindMps.toFixed(1)} m/s`;
    case 'tailwind':
      return `順風 ${(-c.headwindMps).toFixed(1)} m/s`;
    case 'crosswind':
      return `${c.crosswindMps > 0 ? '右' : '左'}側風 ${Math.abs(c.crosswindMps).toFixed(1)} m/s`;
  }
}

/** 十六方位的中文名稱，例如 225° → 「西南風」 */
export function windDirectionName(fromDeg: number): string {
  const names = ['北', '北北東', '東北', '東北東', '東', '東南東', '東南', '南南東', '南', '南南西', '西南', '西南西', '西', '西北西', '西北', '北北西'];
  const i = Math.round((((fromDeg % 360) + 360) % 360) / 22.5) % 16;
  return `${names[i]}風`;
}
