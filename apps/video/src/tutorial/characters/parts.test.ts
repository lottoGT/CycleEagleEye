import { expect, it } from 'vitest';
import { flatMat, smoothMat } from './parts.js';

it('同配色的人物與背景分別快取平滑、平面著色的材質', () => {
  const color = '#f6cfaa';
  const skin = smoothMat(color);
  const backdrop = flatMat(color);
  expect(skin.flatShading).toBe(false);
  expect(backdrop.flatShading).toBe(true);
  expect(skin.color.equals(backdrop.color)).toBe(true);
  expect(smoothMat(color)).toBe(skin);
  expect(flatMat(color)).toBe(backdrop);
  expect(smoothMat(color, { roughness: 0.35 })).not.toBe(skin);
});
