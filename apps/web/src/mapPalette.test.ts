import { afterEach, describe, expect, it, vi } from 'vitest';
import { inkOnColor, isDarkTheme, mapPalette, readableText } from './mapPalette.js';

function contrast(a: string, b: string): number {
  const lum = (h: string) => {
    const v = parseInt(h.slice(1), 16);
    const f = (x: number) => {
      const s = x / 255;
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * f((v >> 16) & 255) + 0.7152 * f((v >> 8) & 255) + 0.0722 * f(v & 255);
  };
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x! + 0.05) / (y! + 0.05);
}

function stubTheme(theme: string | null) {
  vi.stubGlobal('document', { documentElement: { getAttribute: () => theme } });
}

afterEach(() => vi.unstubAllGlobals());

describe('mapPalette', () => {
  it('沒有 document（node）時當作淺色', () => {
    expect(isDarkTheme()).toBe(false);
    expect(mapPalette().labelOutline).toBe('#ffffff');
  });

  it('data-theme=dark 用深色組', () => {
    stubTheme('dark');
    expect(isDarkTheme()).toBe(true);
    expect(mapPalette().sceneBg).toBe('#0b1120');
    expect(mapPalette().labelFill).toBe('#ffffff');
  });

  it('淺色組的文字標籤與名牌對比至少 4.5:1', () => {
    stubTheme(null);
    const p = mapPalette();
    expect(contrast(p.labelFill, p.labelOutline)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(p.plateFg, '#fffdf9')).toBeGreaterThanOrEqual(4.5);
  });
});

describe('readableText', () => {
  it('淺色主題把淡色資料色加深到對淺底至少 4.5:1，色相不變（仍是同一個主色通道最大）', () => {
    for (const c of ['#f59e0b', '#38bdf8', '#fde68a', '#4ade80', '#fb923c']) {
      const out = readableText(c);
      expect(contrast(out, '#fffdf9')).toBeGreaterThanOrEqual(4.5);
    }
    const out = readableText('#38bdf8');
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(out.slice(i, i + 2), 16));
    expect(b).toBeGreaterThan(r!);
    expect(g).toBeGreaterThan(r!);
  });

  it('已經夠深的顏色原樣回傳', () => {
    expect(readableText('#1d4ed8')).toBe('#1d4ed8');
  });

  it('深色主題與非 #rrggbb 的值原樣回傳', () => {
    expect(readableText('var(--x)')).toBe('var(--x)');
    stubTheme('dark');
    expect(readableText('#f59e0b')).toBe('#f59e0b');
  });
});

describe('inkOnColor', () => {
  it('黃、橘、綠底用深字，深藍底用白字', () => {
    expect(inkOnColor('#eab308')).toBe('#211a12');
    expect(inkOnColor('#f97316')).toBe('#211a12');
    expect(inkOnColor('#22c55e')).toBe('#211a12');
    expect(inkOnColor('#1d4ed8')).toBe('#ffffff');
  });

  it('挑到的字色對比一定不輸另一個選項', () => {
    for (const c of ['#38bdf8', '#ef4444', '#a855f7', '#ec4899', '#14b8a6']) {
      const ink = inkOnColor(c);
      const other = ink === '#ffffff' ? '#211a12' : '#ffffff';
      expect(contrast(ink, c)).toBeGreaterThanOrEqual(contrast(other, c));
    }
  });
});
