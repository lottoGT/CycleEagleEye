/**
 * 全隊入鏡（T-20261202-02 C）：框入順序、放不下時的取捨、被跟拍對象畫面位置、鏡高平順，以及實際軌跡上的改前改後。
 */
import { describe, expect, it } from 'vitest';
import { RECAP_VIDEO_FPS, RECAP_VIDEO_HEIGHT, RECAP_VIDEO_WIDTH } from '@cgel/shared';
import { makeHeightAt } from '../map3d/geometry.js';
import { YANGMINGSHAN_SCENE_FIXTURE } from '../painted/fixtures/yangmingshanScene.js';
import { adaptRecapScene, evaluateSceneRidersAtVideoMs } from '../painted/sceneAdapter.js';
import { buildPaintedTimeline } from '../painted/timeline.js';
import {
  cameraPoseForHeight,
  chooseTeamNdcY,
  computeDroneCameraTrack,
  DRONE_FIT_BOX,
  DRONE_PRESET_MAP3D,
  DRONE_SAFE_BOX,
  DRONE_TEAM_NDC_RATE_PER_S,
  limitRiseFall,
  pointsInSafeBox,
  projectToScreen,
  teamFitAt,
  teamFitOrder,
  type DronePreset,
} from './droneCamera.js';

const W = RECAP_VIDEO_WIDTH;
const H = RECAP_VIDEO_HEIGHT;
const FPS = RECAP_VIDEO_FPS;

/** 直路往北（+z，yaw 0）上的車手：along 是沿路公尺數（正 = 前方），side 是左右偏移 */
const rider = (id: string, along: number, side = 0) => ({ id, worldX: side, worldY: 0, worldZ: along, distM: 10_000 + along });
const BASE = { yaw: 0, pitchDeg: DRONE_PRESET_MAP3D.pitchDeg, fovDeg: DRONE_PRESET_MAP3D.fovDeg, minH: 300, maxH: 2200 };

describe('框入順序：被跟拍對象 → 人最多的集團 → 其他人（各自近到遠）', () => {
  it('被跟拍對象突圍在前：後面四人的集團排在單獨掉隊的人前面，即使掉隊的人比較近', () => {
    const subject = rider('S', 0);
    const group = [rider('G1', -600), rider('G2', -610), rider('G3', -620), rider('G4', -630)];
    const dropped = rider('D', -300);
    const order = teamFitOrder(subject, [dropped, ...group]).map((r) => r.id);
    expect(order).toEqual(['S', 'G1', 'G2', 'G3', 'G4', 'D']);
  });
  it('被跟拍對象就在最大集團裡：集團成員先排，其他人依距離', () => {
    const order = teamFitOrder(rider('S', 0), [rider('A', -1500), rider('B', -10), rider('C', 20), rider('E', 900)]).map((r) => r.id);
    expect(order).toEqual(['S', 'B', 'C', 'E', 'A']);
  });
});

describe('放得下就全收；放不下時保住被跟拍對象與最大集團', () => {
  it('全隊在 400 m 內：全部框進來，鏡高低於上限，而且每個人在那個鏡高真的都在安全框內', () => {
    const ordered = teamFitOrder(rider('S', 0), [rider('A', 150, 4), rider('B', -120, -3), rider('C', 380, 2)]);
    const r = teamFitAt({ ordered, ndcY: -0.4, ...BASE });
    expect(r.ids.sort()).toEqual(['A', 'B', 'C', 'S']);
    expect(r.heightM).toBeLessThan(BASE.maxH);
    const pose = cameraPoseForHeight({ anchor: [0, 0, 0], yaw: 0, heightM: r.heightM, pitchDeg: BASE.pitchDeg, fovDeg: BASE.fovDeg, ndcY: -0.4 });
    expect(pointsInSafeBox(pose, ordered.map((o) => [o.worldX, 2.35, o.worldZ] as const), DRONE_SAFE_BOX)).toBe(true);
  });

  it('一人掉隊 6 km：拉到上限也放不下，就不收他；被跟拍對象與集團都在', () => {
    const ordered = teamFitOrder(rider('S', 0), [rider('A', 40), rider('B', -30), rider('D', -6000)]);
    const r = teamFitAt({ ordered, ndcY: -0.4, ...BASE });
    expect(r.ids).toContain('S');
    expect(r.ids).toContain('A');
    expect(r.ids).toContain('B');
    expect(r.ids).not.toContain('D');
  });

  it('被跟拍對象永遠在：只有他一個人時用最低鏡高', () => {
    const r = teamFitAt({ ordered: [rider('S', 0)], ndcY: -0.4, ...BASE });
    expect(r).toEqual({ heightM: BASE.minH, ids: ['S'] });
  });
});

describe('被跟拍對象的畫面位置：後面有人時往上移，比較省鏡高', () => {
  it('隊友在後方 700 m：固定在預設位置時拉到上限也放不下，往上移就框得進', () => {
    const ordered = teamFitOrder(rider('S', 0), [rider('B', -700)]);
    const opts = DRONE_PRESET_MAP3D.teamFit!.ndcYOptions;
    const pick = chooseTeamNdcY(ordered, BASE, opts);
    const fixed = teamFitAt({ ordered, ndcY: opts[0]!, ...BASE });
    expect(fixed.ids).toEqual(['S']);
    expect(pick.framed).toBe(2);
    expect(pick.ndcY).toBeGreaterThan(opts[0]!);
  });
  it('隊友在後方 250 m：兩個位置都框得進時，選鏡高（含偏離懲罰）比較低的', () => {
    const ordered = teamFitOrder(rider('S', 0), [rider('B', -250)]);
    const opts = DRONE_PRESET_MAP3D.teamFit!.ndcYOptions;
    const pick = chooseTeamNdcY(ordered, BASE, opts);
    const fixed = teamFitAt({ ordered, ndcY: opts[0]!, ...BASE });
    expect(pick.framed).toBe(2);
    expect(pick.heightM).toBeLessThanOrEqual(fixed.heightM + 1e-6);
  });
  it('隊友都在前方：維持預設位置（車手在畫面下方、前方看得遠）', () => {
    const ordered = teamFitOrder(rider('S', 0), [rider('A', 200), rider('C', 350)]);
    expect(chooseTeamNdcY(ordered, BASE, DRONE_PRESET_MAP3D.teamFit!.ndcYOptions).ndcY).toBe(DRONE_PRESET_MAP3D.teamFit!.ndcYOptions[0]);
  });
});

describe('limitRiseFall：每格變化有上限，而且不低於需要的值', () => {
  it('階梯變成斜坡，提早升、晚點降', () => {
    const v = [0, 0, 0, 0, 1, 1, 0, 0, 0, 0];
    const out = limitRiseFall(v, 0.25);
    for (let i = 1; i < out.length; i++) expect(Math.abs(out[i]! - out[i - 1]!)).toBeLessThanOrEqual(0.25 + 1e-12);
    for (let i = 0; i < v.length; i++) expect(out[i]!).toBeGreaterThanOrEqual(v[i]!);
    expect(out[1]).toBeCloseTo(0.25, 9);
    expect(out[8]).toBeCloseTo(0.25, 9);
  });
});

describe('實際軌跡（陽明山 6 人）：全隊入鏡改前改後', () => {
  const scene = YANGMINGSHAN_SCENE_FIXTURE;
  const adapted = adaptRecapScene(scene, { leaderRiderId: null });
  const timeline = buildPaintedTimeline(scene, FPS, adapted, { leaderRiderId: null });
  const heightAt = makeHeightAt({ near: adapted.nearTerrain, mid: adapted.midTerrain, far: adapted.farTerrain });
  const before: DronePreset = { ...DRONE_PRESET_MAP3D, teamFit: undefined };
  const measure = (preset: DronePreset, riderId: string | null) => {
    const frames = computeDroneCameraTrack(adapted, timeline, { riderId, heightAt, preset });
    const ratios: number[] = [];
    const heights: number[] = [];
    let subjectOut = 0;
    let maxNdcStep = 0;
    let prevNdc: number | null = null;
    for (const f of frames) {
      if (f.segment !== 'ride' && f.segment !== 'ascend') {
        prevNdc = null;
        continue;
      }
      const rs = evaluateSceneRidersAtVideoMs(adapted, timeline, (f.frame / FPS) * 1000, 1).filter((r) => r.active && r.opacity > 0.05);
      if (rs.length === 0) continue;
      const inFrame = rs.filter((r) => {
        const p = projectToScreen(f, [r.worldX, r.worldY + 2.35, r.worldZ], W, H);
        return p.depth > 0 && p.x >= 0 && p.x <= W && p.y >= 0 && p.y <= H;
      });
      ratios.push(inFrame.length / rs.length);
      heights.push(f.heightM);
      const s = rs.find((r) => r.id === f.subjectId);
      if (s && !pointsInSafeBox(f, [[s.worldX, s.worldY + 2.35, s.worldZ]], DRONE_SAFE_BOX)) subjectOut++;
      const ndc = f.subjectNdcY ?? preset.subjectNdcY;
      if (prevNdc !== null) maxNdcStep = Math.max(maxNdcStep, Math.abs(ndc - prevNdc));
      prevNdc = ndc;
    }
    const mean = ratios.reduce((a, b) => a + b, 0) / ratios.length;
    return { frames, mean, min: Math.min(...ratios), heights, subjectOut, maxNdcStep };
  };

  it('入鏡比例平均不比改前低，被跟拍對象整段在安全框內，鏡高不超過全隊入鏡上限', () => {
    const a = measure(before, null);
    const b = measure(DRONE_PRESET_MAP3D, null);
    expect(b.mean).toBeGreaterThanOrEqual(a.mean - 1e-9);
    expect(b.subjectOut).toBe(0);
    expect(Math.max(...b.heights)).toBeLessThanOrEqual(DRONE_PRESET_MAP3D.teamFit!.maxM + 300); // 地形淨空可以再抬高一點
  });

  it('被跟拍對象的畫面位置變化很慢（≤ 每秒 0.06 NDC），鏡高沒有一秒內上下抽動', () => {
    const b = measure(DRONE_PRESET_MAP3D, null);
    expect(b.maxNdcStep).toBeLessThanOrEqual(DRONE_TEAM_NDC_RATE_PER_S / FPS + 1e-9);
    const perSec = b.heights.filter((_, i) => i % FPS === 0);
    let flips = 0;
    for (let i = 2; i < perSec.length; i++) {
      const d1 = perSec[i - 1]! - perSec[i - 2]!;
      const d2 = perSec[i]! - perSec[i - 1]!;
      if (Math.abs(d1) > 20 && Math.abs(d2) > 20 && Math.sign(d1) !== Math.sign(d2)) flips++;
    }
    expect(flips).toBeLessThanOrEqual(1);
  });

  it('個人版：該車手每一格都在安全框內', () => {
    for (const r of scene.riders) {
      const m = measure(DRONE_PRESET_MAP3D, r.id);
      expect(m.subjectOut, r.id).toBe(0);
      expect(m.frames.filter((f) => f.segment === 'ride').every((f) => f.subjectId === r.id || f.subjectReason === 'fallback-front')).toBe(true);
    }
  });

  it('框入的人數（groupSize）不超過在場人數，也用了 DRONE_FIT_BOX 的餘裕', () => {
    const b = measure(DRONE_PRESET_MAP3D, null);
    expect(Math.max(...b.frames.map((f) => f.groupSize))).toBeLessThanOrEqual(scene.riders.length - 1);
    expect(DRONE_FIT_BOX.top).toBeGreaterThan(DRONE_SAFE_BOX.top);
  });
});
