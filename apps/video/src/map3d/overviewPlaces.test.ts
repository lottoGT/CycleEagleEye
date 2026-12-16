import { describe, expect, it } from 'vitest';
import { RECAP_VIDEO_HEIGHT as H, RECAP_VIDEO_WIDTH as W } from '../painted/constants.js';
import { cameraPoseForHeight } from '../shared/droneCamera.js';
import { hudRects } from './labels.js';
import {
  OVERVIEW_PLACE_MAX,
  overviewPlaceAlpha,
  overviewPlaceMinFrames,
  overviewStartFrame,
  placeOverviewPlace,
  planOverviewPlaces,
  type OverviewPlaceCandidate,
} from './overviewPlaces.js';

const cam = cameraPoseForHeight({ anchor: [0, 0, 0], yaw: 0, heightM: 60_000, pitchDeg: 85, fovDeg: 48, ndcY: 0 });
const cand = (name: string, x: number, z: number, kind: 'city' | 'town' = 'town'): OverviewPlaceCandidate => ({ key: name, name, kind, x, z });
const rectsOverlap = (a: { x0: number; x1: number; y0: number; y1: number }, b: typeof a) => a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0;

describe('底圖縣市鄉鎮名', () => {
  it('位置：名字在地面點旁邊，大字（縣市 ≥ 60 px、鄉鎮 ≥ 48 px）', () => {
    const c = cand('恆春鎮', 5000, 3000);
    const pl = placeOverviewPlace(c, 0, cam, W, H)!;
    expect(pl.box.y1).toBeLessThan(pl.anchorY);
    expect(pl.box.y1 - pl.box.y0).toBeGreaterThanOrEqual(60);
    expect(placeOverviewPlace(cand('屏東市', 0, 0, 'city'), 0, cam, W, H, 'right')!.box.x0).toBeGreaterThan(pl.anchorX - 5000);
  });
  it('挑選：不蓋 HUD、不蓋軌跡、彼此不重疊、數量有上限、縣市優先', () => {
    const cands = [
      cand('甲鎮', -9000, 12000),
      cand('乙鄉', 12000, 12000),
      cand('丙市', 0, 20000, 'city'),
      ...Array.from({ length: 12 }, (_, i) => cand(`鄉${i}`, -20000 + i * 3500, 24000 + (i % 3) * 2000)),
    ];
    const track = Array.from({ length: 80 }, (_, i) => ({ x: -2000 + i * 100, y: 0, z: 2000 + i * 400 }));
    const chosen = planOverviewPlaces({ candidates: cands, cameras: [cam], heightAt: () => 0, track, width: W, height: H });
    expect(chosen.length).toBeLessThanOrEqual(OVERVIEW_PLACE_MAX);
    const boxes = chosen.map((c) => placeOverviewPlace(cands[c.index]!, 0, cam, W, H, c.side)!.box);
    const hud = hudRects(W, H);
    for (const b of boxes) for (const h of hud) expect(rectsOverlap(b, h)).toBe(false);
    for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) expect(rectsOverlap(boxes[i]!, boxes[j]!)).toBe(false);
    if (chosen.length > 0 && cands.some((c) => c.kind === 'city')) expect(cands[chosen[0]!.index]!.kind).toBe('city');
  });
  it('名字落在軌跡上就換邊或不選，絕不蓋住軌跡', () => {
    // 軌跡剛好經過這個鎮的地面點
    const c = cand('壓線鎮', 0, 5000);
    const track = Array.from({ length: 200 }, (_, i) => ({ x: -3000 + i * 30, y: 0, z: 5000 }));
    const chosen = planOverviewPlaces({ candidates: [c], cameras: [cam], heightAt: () => 0, track, width: W, height: H });
    for (const ch of chosen) {
      const b = placeOverviewPlace(c, 0, cam, W, H, ch.side)!.box;
      for (const t of track) {
        const q = placeOverviewPlace({ ...c, x: t.x, z: t.z }, 0, cam, W, H)!;
        expect(q.anchorX >= b.x0 && q.anchorX <= b.x1 && q.anchorY >= b.y0 && q.anchorY <= b.y1).toBe(false);
      }
    }
  });
  it('透明度：淡入 0.4 秒、中間 1、最後 0.4 秒淡出；區間外 0；顯示 ≥ 2.5 秒＋兩次淡入淡出才算夠長', () => {
    expect(overviewPlaceAlpha(99, 100, 300)).toBe(0);
    expect(overviewPlaceAlpha(100, 100, 300)).toBeLessThan(0.2);
    expect(overviewPlaceAlpha(112, 100, 300)).toBe(1);
    expect(overviewPlaceAlpha(299, 100, 300)).toBeLessThan(0.2);
    expect(overviewPlaceAlpha(300, 100, 300)).toBe(0);
    expect(overviewPlaceMinFrames(30)).toBe(75 + 24);
  });
  it('出現時機：俯瞰權重達標且高度升到最終高度的 85% 以上', () => {
    const frames = [
      { overview: 0, heightM: 100 },
      { overview: 0.9, heightM: 5000 },
      { overview: 1, heightM: 40_000 },
      { overview: 1, heightM: 60_000 },
      { overview: 1, heightM: 69_000 },
      { overview: 1, heightM: 70_000 },
    ];
    expect(overviewStartFrame(frames, 0, 6)).toBe(3);
    expect(overviewStartFrame(frames.map((f) => ({ ...f, overview: 0 })), 0, 6)).toBe(-1);
  });
});
