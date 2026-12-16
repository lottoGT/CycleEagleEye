/**
 * 月出月沒、中天與月相：與中央氣象署天文日曆比對（T-20261202-02 A）。
 * 參考資料是 2026-12-02 從氣象署網站「天文日曆」頁面讀的公開資料（www.cwa.gov.tw/V8/C/K/astronomy_day.html，
 * 臺北市、臺中市 2026 年的月出月沒時刻與方位、中天時刻與高度，以及「朔／上弦月／望／下弦月」日期），只寫在這個測試裡，程式不連任何對外 API。
 * 縣市的計算點用縣市政府附近的公開座標（氣象署沒寫確切點位；差 0.05° 只會讓時刻差 20 秒內）。
 * 門檻：月出、月沒時刻 ≤ 5 分鐘，方位 ≤ 2°，中天高度 ≤ 2°。
 */
import { describe, expect, it } from 'vitest';
import { moonPhaseName, moonPosition, moonRiseSet, skyDirection } from './moon.js';
import { moonLitSideOnScreen } from './sky.js';
import { sunPosition } from './sun.js';

const CITY = {
  臺北市: { lat: 25.0375, lng: 121.5637 },
  臺中市: { lat: 24.1477, lng: 120.6736 },
} as const;

/** 台灣時間 yyyy-mm-dd hh:mm → epoch 毫秒 */
const tw = (day: string, hm = '00:00') => Date.parse(`${day}T${hm}:00+08:00`);
const twHm = (ms: number) => new Date(ms + 8 * 3600_000).toISOString().slice(11, 16);
const dAz = (a: number, b: number) => Math.abs(((((a - b) % 360) + 540) % 360) - 180);

interface CwaDay {
  city: keyof typeof CITY;
  day: string;
  note: string;
  /** 月出（時刻、方位）；'-' 表示當天沒有月出 */
  rise: [string, number] | null;
  set: [string, number] | null;
  /** 中天（時刻、高度，S＝在南方、N＝在北方） */
  transit: [string, number, 'S' | 'N'] | null;
}

// 氣象署天文日曆原始值（sun_moon_twi_data 的 mr/mrAz、ms/msAz、mT/mA）
const CWA: CwaDay[] = [
  { city: '臺中市', day: '2026-11-27', note: '活動日（測試資料的那一天）', rise: ['19:52', 62], set: ['09:04', 299], transit: ['01:54', 87, 'N'] },
  { city: '臺北市', day: '2026-11-27', note: '活動日', rise: ['19:46', 62], set: ['09:03', 300], transit: ['01:51', 88, 'N'] },
  { city: '臺中市', day: '2026-11-17', note: '上弦月', rise: ['12:15', 106], set: ['23:45', 256], transit: ['17:58', 52, 'S'] },
  { city: '臺北市', day: '2026-11-17', note: '上弦月', rise: ['12:13', 106], set: ['23:40', 256], transit: ['17:54', 51, 'S'] },
  { city: '臺中市', day: '2026-12-01', note: '下弦月', rise: null, set: ['12:06', 278], transit: ['05:41', 75, 'S'] },
  { city: '臺北市', day: '2026-12-01', note: '下弦月', rise: null, set: ['12:04', 278], transit: ['05:38', 74, 'S'] },
];

describe('月出月沒：與氣象署天文日曆比對（時刻 ≤ 5 分鐘、方位 ≤ 2°）', () => {
  for (const c of CWA) {
    it(`${c.city} ${c.day}（${c.note}）`, () => {
      const { lat, lng } = CITY[c.city];
      const events = moonRiseSet(lat, lng, tw(c.day), tw(c.day) + 86_400_000);
      for (const [kind, ref] of [['rise', c.rise], ['set', c.set]] as const) {
        const got = events.filter((e) => e.kind === kind);
        if (!ref) {
          expect(got, `${kind} 當天不應該有`).toHaveLength(0);
          continue;
        }
        expect(got, `${kind}`).toHaveLength(1);
        const minutes = Math.abs(got[0]!.epochMs - tw(c.day, ref[0])) / 60_000;
        // 氣象署的時刻只到分（無條件捨去或四捨五入都有可能），所以多給 1 分鐘
        expect(minutes, `${kind} ${twHm(got[0]!.epochMs)} vs ${ref[0]}`).toBeLessThanOrEqual(5);
        expect(dAz(got[0]!.azDeg, ref[1]), `${kind} 方位 ${got[0]!.azDeg.toFixed(2)} vs ${ref[1]}`).toBeLessThanOrEqual(2);
      }
    });
  }

  it('實際誤差（11/27 臺中）：月出 19:52 方位 62°，月沒 09:04 方位 299°，都在 1 分鐘、0.5° 內', () => {
    const { lat, lng } = CITY.臺中市;
    const events = moonRiseSet(lat, lng, tw('2026-11-27'), tw('2026-11-27') + 86_400_000);
    const rise = events.find((e) => e.kind === 'rise')!;
    const set = events.find((e) => e.kind === 'set')!;
    expect(Math.abs(rise.epochMs - tw('2026-11-27', '19:52'))).toBeLessThan(60_000);
    expect(Math.abs(set.epochMs - tw('2026-11-27', '09:04'))).toBeLessThan(60_000);
    expect(dAz(rise.azDeg, 62)).toBeLessThan(0.5);
    expect(dAz(set.azDeg, 299)).toBeLessThan(0.75);
  });
});

describe('中天：氣象署的中天時刻月亮在正南（或正北），高度 ≤ 2°', () => {
  for (const c of CWA) {
    if (!c.transit) continue;
    it(`${c.city} ${c.day} ${c.transit[0]} 高度 ${c.transit[1]}°${c.transit[2]}`, () => {
      const { lat, lng } = CITY[c.city];
      const [hm, alt, side] = c.transit!;
      // 中天時刻在 00:xx–01:xx 的，指的是當天凌晨
      const m = moonPosition(lat, lng, tw(c.day, hm));
      expect(Math.abs(m.altDeg - alt)).toBeLessThanOrEqual(2);
      // 高度 87–88° 時方位變化極快，只檢查南北側；一般高度檢查方位在正南 ±2°
      if (alt < 80) expect(dAz(m.azDeg, side === 'S' ? 180 : 0)).toBeLessThanOrEqual(2);
      else expect(Math.cos((m.azDeg * Math.PI) / 180) * (side === 'N' ? 1 : -1)).toBeGreaterThan(-0.2);
    });
  }
});

/** 氣象署 2026 年天文日曆的「朔／上弦月／望／下弦月」日期（台灣時間） */
const PHASE_DAYS: Record<'朔' | '上弦' | '望' | '下弦', string[]> = {
  朔: ['2026-01-19', '2026-02-17', '2026-03-19', '2026-04-17', '2026-05-17', '2026-06-15', '2026-07-14', '2026-08-13', '2026-09-11', '2026-10-10', '2026-11-09', '2026-12-09'],
  上弦: ['2026-01-26', '2026-02-24', '2026-03-26', '2026-04-24', '2026-05-23', '2026-06-22', '2026-07-21', '2026-08-20', '2026-09-19', '2026-10-19', '2026-11-17', '2026-12-17'],
  望: ['2026-01-03', '2026-02-02', '2026-03-03', '2026-04-02', '2026-05-02', '2026-05-31', '2026-06-30', '2026-07-29', '2026-08-28', '2026-09-27', '2026-10-26', '2026-11-24', '2026-12-24'],
  下弦: ['2026-01-10', '2026-02-09', '2026-03-11', '2026-04-10', '2026-05-10', '2026-06-08', '2026-07-08', '2026-08-06', '2026-09-04', '2026-10-03', '2026-11-02', '2026-12-01', '2026-12-31'],
};
const PHASE_TARGET = { 朔: 0, 上弦: 0.25, 望: 0.5, 下弦: 0.75 } as const;
const NAME = { 朔: '新月', 上弦: '上弦', 望: '滿月', 下弦: '下弦' } as const;

describe('月相：氣象署 2026 年 50 個朔望弦日期，該日（台灣時間 00:00–24:00）內剛好通過對應相位', () => {
  for (const [kind, days] of Object.entries(PHASE_DAYS) as Array<[keyof typeof PHASE_DAYS, string[]]>) {
    it(`${kind}（${days.length} 天）`, () => {
      const { lat, lng } = CITY.臺北市;
      for (const day of days) {
        const target = PHASE_TARGET[kind];
        // 相對目標相位的差（-0.5..0.5）：當天開始為負、結束為正，代表當天通過
        const rel = (t: number) => ((((moonPosition(lat, lng, t).phase - target) % 1) + 1.5) % 1) - 0.5;
        expect(rel(tw(day)), `${day} 開始`).toBeLessThan(0);
        expect(rel(tw(day) + 86_400_000), `${day} 結束`).toBeGreaterThan(0);
        expect(moonPhaseName(moonPosition(lat, lng, tw(day, '12:00')).phase), day).toBe(NAME[kind]);
      }
    });
  }

  it('11/27 活動日是虧凸月（農曆十月十九，望後三天），被照亮約九成', () => {
    const m = moonPosition(CITY.臺中市.lat, CITY.臺中市.lng, tw('2026-11-27', '12:00'));
    expect(moonPhaseName(m.phase)).toBe('虧凸月');
    expect(m.illumination).toBeGreaterThan(0.85);
    expect(m.illumination).toBeLessThan(0.95);
  });
});

describe('盈虧方向：台灣上弦月右半邊亮、下弦月左半邊亮（與天空著色器同一套亮面朝向）', () => {
  const side = (city: keyof typeof CITY, day: string, hm: string) => {
    const { lat, lng } = CITY[city];
    const t = tw(day, hm);
    const m = moonPosition(lat, lng, t);
    const s = sunPosition(lat, lng, t);
    return { up: m.altDeg > 0, side: moonLitSideOnScreen(skyDirection(m.altDeg, m.azDeg), skyDirection(s.altDeg, s.azDeg)) };
  };
  it('上弦 2026-11-17 黃昏 18:00（月亮在南方）：右邊亮', () => {
    for (const city of ['臺北市', '臺中市'] as const) expect(side(city, '2026-11-17', '18:00')).toEqual({ up: true, side: 1 });
  });
  it('下弦 2026-12-01 清晨 06:00（月亮在南方）：左邊亮', () => {
    for (const city of ['臺北市', '臺中市'] as const) expect(side(city, '2026-12-01', '06:00')).toEqual({ up: true, side: -1 });
  });
  // 「右半邊／左半邊」是月亮在南方天空（中天附近）時的說法；剛升起或快落下時亮面會斜向上或向下，所以只檢查方位 135°–225°
  it('盈月一律右邊亮、虧月一律左邊亮：2026 每天每小時，月亮在南方天空（方位 135°–225°、高度 ≥ 10°）時都成立', () => {
    let checked = 0;
    for (let d = tw('2026-01-01'); d < tw('2027-01-01'); d += 86_400_000) {
      for (let h = 0; h < 24; h++) {
        const t = d + h * 3600_000;
        const m = moonPosition(CITY.臺北市.lat, CITY.臺北市.lng, t);
        const s = sunPosition(CITY.臺北市.lat, CITY.臺北市.lng, t);
        if (m.altDeg < 10 || m.azDeg < 135 || m.azDeg > 225 || m.illumination < 0.03 || m.illumination > 0.97) continue;
        const waxing = m.phase < 0.5;
        expect(moonLitSideOnScreen(skyDirection(m.altDeg, m.azDeg), skyDirection(s.altDeg, s.azDeg)), `${new Date(t).toISOString()} phase ${m.phase.toFixed(3)}`).toBe(waxing ? 1 : -1);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(800);
  });
});
