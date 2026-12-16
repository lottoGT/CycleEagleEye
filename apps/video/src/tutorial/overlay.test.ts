import { describe, expect, it } from 'vitest';
import { overlayScreenBox, rectToPixels, resolveCue } from './layout.js';

const W = 1920;
const H = 1080;
describe('裝置疊層時間點', () => {
  const starts = [0, 60, 150];
  it('第幾句＋延遲秒數換成幀', () => {
    expect(resolveCue(undefined, starts, 30)).toBe(0);
    expect(resolveCue({}, starts, 30)).toBe(0);
    expect(resolveCue({ line: 1 }, starts, 30)).toBe(60);
    expect(resolveCue({ line: 2, delaySec: 0.5 }, starts, 30)).toBe(165);
    expect(resolveCue({ delaySec: 1 }, starts, 30)).toBe(30);
  });
  it('超出範圍的句子夾到最後一句，負值不小於 0', () => {
    expect(resolveCue({ line: 9 }, starts, 30)).toBe(150);
    expect(resolveCue({ line: -3 }, starts, 30)).toBe(0);
    expect(resolveCue({ line: 0, delaySec: -2 }, starts, 30)).toBe(0);
    expect(resolveCue({ line: 1 }, [], 30)).toBe(0);
  });
});

describe('裝置疊層版面', () => {
  it('螢幕大小依裝置比例，card 用 aspect', () => {
    expect(overlayScreenBox({ device: 'phone', x: 0.5, y: 0.1, w: 0.1 }, W, H)).toEqual({ left: 960, top: 108, width: 192, height: 192 * 2.05 });
    const card = overlayScreenBox({ device: 'card', x: 0, y: 0, w: 0.5, aspect: 4 / 3 }, W, H);
    expect(card.height).toBeCloseTo(720);
    expect(overlayScreenBox({ device: 'card', x: 0, y: 0, w: 0.5 }, W, H).height).toBeCloseTo(540);
  });
  it('片段區域預設全畫面', () => {
    expect(rectToPixels(undefined, W, H)).toEqual({ left: 0, top: 0, width: W, height: H });
    expect(rectToPixels({ x: 0, y: 0, w: 0.5, h: 1 }, W, H)).toEqual({ left: 0, top: 0, width: 960, height: H });
  });
});
