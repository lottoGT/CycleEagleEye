import type { RouteArea } from '@cgel/shared';
import { describe, expect, it } from 'vitest';
import {
  areaAtDist,
  DISTRICT_FADE_FRAMES,
  districtAtFrame,
  districtStripLayout,
  districtText,
} from './districts.js';
import {
  DISTRICT_STRIP_FONT_PX,
  DISTRICT_STRIP_HEIGHT_PX,
  DISTRICT_STRIP_MAX_HEIGHT_PX,
  DISTRICT_STRIP_MIN_FONT_PX,
  MINI_MAP_SIZE_PX,
} from '../shared/hudLayout.js';

const A = (startDistM: number, endDistM: number, name: string, county: string | null = '臺中市'): RouteArea => ({ startDistM, endDistM, name, county });
const areas = [A(0, 6500, '清水區'), A(6500, 9500, '沙鹿區'), A(9500, 17_500, '清水區'), A(30_500, 36_623, '梧棲區', null)];

describe('areaAtDist：依里程查行政區', () => {
  it('落在區段內；邊界屬於下一段；最後一段含終點', () => {
    expect(areaAtDist(areas, 100)!.name).toBe('清水區');
    expect(areaAtDist(areas, 6500)!.name).toBe('沙鹿區');
    expect(areaAtDist(areas, 9499.9)!.name).toBe('沙鹿區');
    expect(areaAtDist(areas, 36_623)!.name).toBe('梧棲區');
  });
  it('重複區段（繞回同一區）各自對應；回來那一段查得到', () => {
    expect(areaAtDist(areas, 12_000)!.name).toBe('清水區');
    expect(areaAtDist(areas, 12_000)!.startDistM).toBe(9500);
  });
  it('沒有區段涵蓋（空隙、範圍外）、沒有 areas（舊場景）、空陣列：null，不猜', () => {
    expect(areaAtDist(areas, 20_000)).toBeNull();
    expect(areaAtDist(areas, -5)).toBeNull();
    expect(areaAtDist(areas, 40_000)).toBeNull();
    expect(areaAtDist(undefined, 100)).toBeNull();
    expect(areaAtDist([], 100)).toBeNull();
    expect(areaAtDist(areas, NaN)).toBeNull();
  });
  it('區段重疊時取最晚開始的那一段', () => {
    expect(areaAtDist([A(0, 1000, '甲區'), A(800, 1500, '乙區')], 900)!.name).toBe('乙區');
  });
  it('顯示文字：縣市＋區名；縣市查不到只顯示區名', () => {
    expect(districtText(A(0, 1, '沙鹿區'))).toBe('臺中市 沙鹿區');
    expect(districtText(A(0, 1, '梧棲區', null))).toBe('梧棲區');
    expect(districtText(null)).toBeNull();
  });
});

describe('districtAtFrame：換區淡出再淡入、沒有區段不留空框', () => {
  // 里程隨格數線性增加：每格 10 m
  const distAt = (f: number) => f * 10;
  const twoAreas = [A(0, 5000, '清水區'), A(5000, 9000, '沙鹿區')];
  const at = (frame: number) => districtAtFrame({ areas: twoAreas, distAt, frame });

  it('穩定區段：滿不透明', () => {
    expect(at(100)).toEqual({ text: '臺中市 清水區', textOpacity: 1, boxOpacity: 1 });
  });
  it('換區：舊名字淡出（底框不閃）、再淡入新名字', () => {
    const switchFrame = 500; // 5000 m
    const seq = Array.from({ length: DISTRICT_FADE_FRAMES + 4 }, (_, i) => at(switchFrame + i));
    // 前半是舊名字且透明度遞減
    const half = DISTRICT_FADE_FRAMES / 2;
    const first = seq.slice(0, half - 1);
    expect(first.every((d) => d!.text === '臺中市 清水區')).toBe(true);
    for (let i = 1; i < first.length; i++) expect(first[i]!.textOpacity).toBeLessThan(first[i - 1]!.textOpacity);
    // 後半是新名字且透明度遞增，之後穩定
    const second = seq.slice(half, DISTRICT_FADE_FRAMES);
    expect(second.every((d) => d!.text === '臺中市 沙鹿區')).toBe(true);
    for (let i = 1; i < second.length; i++) expect(second[i]!.textOpacity).toBeGreaterThan(second[i - 1]!.textOpacity);
    expect(seq[DISTRICT_FADE_FRAMES + 2]).toEqual({ text: '臺中市 沙鹿區', textOpacity: 1, boxOpacity: 1 });
    // 兩個區之間底框不閃
    expect(seq.slice(0, DISTRICT_FADE_FRAMES).every((d) => d!.boxOpacity === 1)).toBe(true);
    // 相鄰格透明度差很小（不會突跳）
    for (let i = 1; i < DISTRICT_FADE_FRAMES; i++) expect(Math.abs(seq[i]!.textOpacity - seq[i - 1]!.textOpacity)).toBeLessThan(0.25);
  });
  it('沒有區段（舊場景沒有 areas、空隙）：回 null，不留空框', () => {
    expect(districtAtFrame({ areas: undefined, distAt, frame: 100 })).toBeNull();
    expect(districtAtFrame({ areas: [], distAt, frame: 100 })).toBeNull();
    expect(districtAtFrame({ areas: [A(0, 1000, '清水區')], distAt, frame: 500 })).toBeNull();
  });
  it('進入空隙時淡出（底框跟著文字）、離開空隙時淡入', () => {
    const gap = [A(0, 1000, '清水區'), A(2000, 3000, '沙鹿區')];
    const out = Array.from({ length: DISTRICT_FADE_FRAMES }, (_, i) => districtAtFrame({ areas: gap, distAt, frame: 100 + i }));
    const shown = out.filter(Boolean);
    expect(shown.length).toBeGreaterThan(3);
    expect(shown.every((d) => d!.boxOpacity === d!.textOpacity)).toBe(true);
    expect(out[out.length - 1]).toBeNull();
    const back = Array.from({ length: DISTRICT_FADE_FRAMES }, (_, i) => districtAtFrame({ areas: gap, distAt, frame: 200 + i }));
    expect(back[0]).toBeNull();
    expect(back[back.length - 1]!.textOpacity).toBeGreaterThan(0.9);
  });
  it('影片開頭（往回找超出第 0 格）不出錯', () => {
    expect(districtAtFrame({ areas: twoAreas, distAt, frame: 0 })!.textOpacity).toBe(1);
  });
});

describe('districtStripLayout：地名條自動換行、縮字與不截斷', () => {
  it('短地名維持單行 42 px 與預設高度', () => {
    const out = districtStripLayout('梧棲區');
    expect(out).toEqual({
      lines: ['梧棲區'],
      fontPx: DISTRICT_STRIP_FONT_PX,
      heightPx: DISTRICT_STRIP_HEIGHT_PX,
    });
    expect(out.lines.join('')).not.toContain('…');
  });

  it('單行放不下時優先在空白處換成 2 行，高度跟著變高', () => {
    const out = districtStripLayout('宜蘭縣 南澳鄉');
    expect(out.lines).toEqual(['宜蘭縣', '南澳鄉']);
    expect(out.fontPx).toBe(DISTRICT_STRIP_FONT_PX);
    expect(out.heightPx).toBeGreaterThan(DISTRICT_STRIP_HEIGHT_PX);
    expect(out.heightPx).toBeLessThanOrEqual(DISTRICT_STRIP_MAX_HEIGHT_PX);

    const longCounty = districtStripLayout('屏東縣 牡丹鄉旭海村');
    expect(longCounty.lines).toEqual(['屏東縣', '牡丹鄉旭海村']);
    expect(longCounty.fontPx).toBeGreaterThanOrEqual(DISTRICT_STRIP_MIN_FONT_PX);
    expect(longCounty.fontPx).toBeLessThanOrEqual(DISTRICT_STRIP_FONT_PX);
    expect(longCounty.lines.join(' ')).toBe('屏東縣 牡丹鄉旭海村');
  });

  it('2 行仍放不下時逐步縮小字級，最小 30 px 且絕不出現「…」', () => {
    const mid = districtStripLayout('宜蘭縣 頭城鎮大里里草嶺');
    expect(mid.lines).toEqual(['宜蘭縣', '頭城鎮大里里草嶺']);
    expect(mid.fontPx).toBeLessThan(DISTRICT_STRIP_FONT_PX);
    expect(mid.fontPx).toBeGreaterThanOrEqual(DISTRICT_STRIP_MIN_FONT_PX);
    expect(mid.lines.join('')).not.toContain('…');

    const extreme = districtStripLayout('一二三四五六七八九十一二三四五六七八九十');
    expect(extreme.lines.length).toBeLessThanOrEqual(2);
    expect(extreme.fontPx).toBe(DISTRICT_STRIP_MIN_FONT_PX);
    expect(extreme.lines.join('')).toBe('一二三四五六七八九十一二三四五六七八九十');
    expect(extreme.lines.join('')).not.toContain('…');
  });

  it('沒有空白的長地名也能自動拆成 2 行且不超出寬度', () => {
    const noSpace = districtStripLayout('新北市萬里區野柳里', MINI_MAP_SIZE_PX);
    expect(noSpace.lines).toHaveLength(2);
    expect(noSpace.lines.join('')).toBe('新北市萬里區野柳里');
    expect(noSpace.heightPx).toBeGreaterThan(DISTRICT_STRIP_HEIGHT_PX);
  });
});
