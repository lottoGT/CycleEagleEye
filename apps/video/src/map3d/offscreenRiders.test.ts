import { describe, expect, it } from 'vitest';
import type { PaintedRiderState } from '../painted/sceneAdapter.js';
import { cameraPoseForHeight } from '../shared/droneCamera.js';
import { hudRects, rectsOverlap } from '../shared/hudLayout.js';
import { arrowRect, layoutOffscreenRiders } from './offscreenRiders.js';
import { bridgePlateRect } from './bridgePlates.js';

const W = 1080;
const H = 1920;
// 鏡頭在原點後方、朝 +z（yaw 0；世界座標 -Z 是北，所以這裡朝南、畫面右邊是 -x），俯角 34°、鏡高 800 m，被跟拍對象在原點
const cam = cameraPoseForHeight({ anchor: [0, 0, 0], yaw: 0, heightM: 800, pitchDeg: 34, fovDeg: 48, ndcY: -0.4 });
const r = (id: string, x: number, z: number, extra: Partial<PaintedRiderState> = {}): PaintedRiderState =>
  ({ id, name: `測試隊友${id}`, color: '#ff8800', worldX: x, worldY: 0, worldZ: z, active: true, opacity: 1, distM: z, powerW: null, powerEstimated: false, eleM: null, ...extra }) as unknown as PaintedRiderState;

describe('出框車手的方向箭頭', () => {
  it('畫面內的人與被跟拍對象沒有箭頭；沒在場（active false）的也沒有', () => {
    const out = layoutOffscreenRiders([r('S', 0, 0), r('A', 20, 100), r('Z', 0, 20_000, { active: false })], cam, 'S', W, H);
    expect(out).toEqual([]);
  });

  it('遠遠領先（前方 20 km）：箭頭在上緣、朝上；掉隊在鏡頭後方：箭頭在下緣、朝下', () => {
    const out = layoutOffscreenRiders([r('S', 0, 0), r('F', 0, 20_000), r('B', 0, -5_000)], cam, 'S', W, H);
    const f = out.find((o) => o.id === 'F')!;
    const b = out.find((o) => o.id === 'B')!;
    expect(f.edge).toBe('top');
    expect(Math.sin(f.angle)).toBeLessThan(-0.9);
    expect(b.edge).toBe('bottom');
    expect(Math.sin(b.angle)).toBeGreaterThan(0.9);
    expect(f.name).toBe('測試隊友F');
  });

  it('在左右兩側：箭頭在左緣或右緣', () => {
    const out = layoutOffscreenRiders([r('S', 0, 0), r('L', 6000, 1500), r('R', -6000, 1500)], cam, 'S', W, H);
    expect(out.find((o) => o.id === 'L')!.edge).toBe('left');
    expect(out.find((o) => o.id === 'R')!.edge).toBe('right');
  });

  it('名字過長時截斷並保持在畫面安全範圍內', () => {
    const out = layoutOffscreenRiders([r('S', 0, 0), r('L', 6000, 1500, { name: '非常長名字一二三四五六七八九十' })], cam, 'S', W, H);
    expect(out[0]!.name).toMatch(/…$/);
    expect(out[0]!.box.x1 - out[0]!.box.x0).toBeLessThanOrEqual(320);
  });

  it('箭頭與名字都在箭頭範圍內，不壓 HUD；同一邊好幾個人時名字不重疊', () => {
    const riders = [r('S', 0, 0), ...['1', '2', '3', '4', '5'].map((k, i) => r(k, 0, -5_000 - i * 30)), r('F', 0, 20_000)];
    const out = layoutOffscreenRiders(riders, cam, 'S', W, H);
    expect(out).toHaveLength(6);
    const zone = arrowRect(W, H);
    for (const o of out) {
      expect(o.box.x0).toBeGreaterThanOrEqual(zone.x0 - 1);
      expect(o.box.x1).toBeLessThanOrEqual(zone.x1 + 1);
      for (const h of hudRects(W, H)) expect(rectsOverlap(o.box, h)).toBe(false);
    }
    for (let i = 0; i < out.length; i++) for (let j = i + 1; j < out.length; j++) expect(rectsOverlap(out[i]!.box, out[j]!.box)).toBe(false);
  });
});

describe('箭頭範圍不壓過橋名牌與地名大字', () => {
  it('平時與移到地名大字上方的過橋名牌、地名大字（下緣 336 px、112 px 字）都在箭頭範圍下面', () => {
    const zone = arrowRect(W, H);
    for (const lifted of [false, true]) expect(bridgePlateRect('大甲溪橋', W, H, lifted).y0).toBeGreaterThan(zone.y1);
    expect(H - 336 - 190).toBeGreaterThan(zone.y1);
    // 往下的箭頭（尖端在範圍下緣）名字方塊在箭頭上方，也在範圍內
    const out = layoutOffscreenRiders([r('S', 0, 0), r('B', 0, -5_000)], cam, 'S', W, H);
    expect(out[0]!.box.y1).toBeLessThanOrEqual(zone.y1);
  });
});
