import { describe, expect, it } from 'vitest';
import { RECAP_VIDEO_HEIGHT, RECAP_VIDEO_WIDTH } from '../painted/constants.js';
import { DRONE_FIT_BOX, DRONE_PRESET_MAP3D, DRONE_SUBJECT_NDC_Y, pointsInSafeBox, projectToScreen } from './droneCamera.js';
import { hudRects } from './hudLayout.js';
import { decimateTrackPoints, NORTH_UP_YAW, OVERVIEW_PITCH_DEG, overviewPose, overviewWeight, planFinishZoom, pointsWithin, principalAxis, type Vec3 } from './overviewCamera.js';

const FPS = 30;
const deg = (r: number) => (r * 180) / Math.PI;
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

/** 往北走 len 公尺再往東走 len 公尺的 L 形軌跡（x 東、z 北的反向不重要） */
function lShape(len: number, n = 600): Vec3[] {
  const pts: Vec3[] = [];
  for (let i = 0; i <= n; i++) pts.push([0, 0, (i / n) * len]);
  for (let i = 1; i <= n; i++) pts.push([(i / n) * len, 0, len]);
  return pts;
}

function plan(len: number, frames = 165) {
  const pts = lShape(len);
  const end = pts[pts.length - 1]!;
  const head: Vec3 = [end[0], end[1] + 2.35, end[2]];
  const hud = { obstacles: hudRects(RECAP_VIDEO_WIDTH, RECAP_VIDEO_HEIGHT, 2) };
  const res = planFinishZoom({
    tracks: [pts],
    subjectAnchors: Array.from({ length: frames }, () => end),
    subjectHead: head,
    lastFollow: { yaw: 0, heightM: 500, pitchDeg: 45, ndcY: DRONE_SUBJECT_NDC_Y },
    fovDeg: DRONE_PRESET_MAP3D.fovDeg,
    hud,
  });
  return { res: res!, pts, head, hud };
}

describe('終點後拉遠看全程（planFinishZoom）', () => {
  for (const len of [3_000, 40_000, 400_000]) {
    it(`${len / 1000} km 的 L 形軌跡：最後一格整條軌跡都在安全框內且避開 HUD，高度只升不降`, () => {
      const { res, pts, hud } = plan(len);
      expect(res.fits).toBe(true);
      const lastF = res.frames[res.frames.length - 1]!;
      const pose = overviewPose(lastF.anchor, lastF.yaw, lastF.heightM, lastF.pitchDeg, DRONE_PRESET_MAP3D.fovDeg, lastF.ndcY);
      expect(pointsInSafeBox(pose, pts, DRONE_FIT_BOX, RECAP_VIDEO_WIDTH, RECAP_VIDEO_HEIGHT, hud, pts.map(() => 0))).toBe(true);
      expect(lastF.pitchDeg).toBeCloseTo(OVERVIEW_PITCH_DEG, 5);
      for (let i = 1; i < res.frames.length; i++) expect(res.frames[i]!.heightM).toBeGreaterThanOrEqual(res.frames[i - 1]!.heightM - 1e-6);
      // 第一格接得上跟拍姿態（高度不跳）
      expect(res.frames[0]!.heightM).toBeCloseTo(500, 0);
    });

    it(`${len / 1000} km：拉遠過程中被跟拍對象一直在安全框內`, () => {
      const { res, head, hud } = plan(len);
      for (const f of res.frames) {
        const pose = overviewPose(f.anchor, f.yaw, f.heightM, f.pitchDeg, DRONE_PRESET_MAP3D.fovDeg, f.ndcY);
        expect(pointsInSafeBox(pose, [head], { left: 0.05, right: 0.95, top: 0.05, bottom: 0.95 }, RECAP_VIDEO_WIDTH, RECAP_VIDEO_HEIGHT)).toBe(true);
      }
      void hud;
    });

    it(`${len / 1000} km：朝向最多轉 90 度，角速度不超過 30°/s，鏡高每格變化平順（等比成長）`, () => {
      const { res } = plan(len);
      let maxRate = 0;
      for (let i = 1; i < res.frames.length; i++) maxRate = Math.max(maxRate, Math.abs(deg(wrap(res.frames[i]!.yaw - res.frames[i - 1]!.yaw))) * FPS);
      expect(maxRate).toBeLessThanOrEqual(30);
      expect(Math.abs(deg(wrap(res.frames[res.frames.length - 1]!.yaw - res.frames[0]!.yaw)))).toBeLessThanOrEqual(90 + 1e-6);
      // 相鄰格高度比：沒有突然的倍增
      for (let i = 1; i < res.frames.length; i++) expect(res.frames[i]!.heightM / res.frames[i - 1]!.heightM).toBeLessThan(1.4);
    });
  }

  describe('北邊朝上（northUp，T-20261201-03）', () => {
    const run = (yaw0: number, len = 40_000) => {
      const pts = lShape(len);
      const end = pts[pts.length - 1]!;
      return planFinishZoom({
        tracks: [pts],
        subjectAnchors: Array.from({ length: 165 }, () => end),
        subjectHead: [end[0], end[1] + 2.35, end[2]],
        lastFollow: { yaw: yaw0, heightM: 500, pitchDeg: 34, ndcY: -0.4 },
        fovDeg: DRONE_PRESET_MAP3D.fovDeg,
        hud: { obstacles: hudRects(RECAP_VIDEO_WIDTH, RECAP_VIDEO_HEIGHT, 2) },
        northUp: true,
      })!;
    };
    for (const yaw0 of [0, Math.PI / 2, -Math.PI / 2, 2.9, -2.9, 0.4]) {
      it(`起始朝向 ${Math.round(deg(yaw0))}°：最後一格朝向正北（yaw = 180°），走最短的轉法（≤ 180°），角速度平順，整條軌跡仍在安全框內`, () => {
        const res = run(yaw0);
        const last = res.frames[res.frames.length - 1]!;
        expect(Math.abs(deg(wrap(last.yaw - NORTH_UP_YAW)))).toBeLessThan(1e-6);
        const total = Math.abs(deg(wrap(NORTH_UP_YAW - yaw0)));
        // 累計轉角 = 最短轉角（不繞遠路、不來回）
        let sum = 0;
        let maxRate = 0;
        for (let i = 1; i < res.frames.length; i++) {
          const d = Math.abs(deg(wrap(res.frames[i]!.yaw - res.frames[i - 1]!.yaw)));
          sum += d;
          maxRate = Math.max(maxRate, d * FPS);
        }
        expect(sum).toBeLessThan(total + 1e-6);
        // smoothstep：峰值角速度 = 1.5 × 總轉角 ÷ 拉遠秒數（5.5 秒）
        expect(maxRate).toBeLessThanOrEqual((1.5 * total) / ((res.frames.length - 1) / FPS) + 1);
        expect(res.fits).toBe(true);
        // 北邊在畫面上方：軌跡終點（L 形的盡頭）往北 1 km 的點，投影後比終點高（y 較小）
        const pose = overviewPose(last.anchor, last.yaw, last.heightM, last.pitchDeg, DRONE_PRESET_MAP3D.fovDeg, last.ndcY);
        const a = projectToScreen(pose, [last.anchor[0], last.anchor[1], last.anchor[2]], RECAP_VIDEO_WIDTH, RECAP_VIDEO_HEIGHT);
        const north = projectToScreen(pose, [last.anchor[0], last.anchor[1], last.anchor[2] - 1000], RECAP_VIDEO_WIDTH, RECAP_VIDEO_HEIGHT);
        const east = projectToScreen(pose, [last.anchor[0] + 1000, last.anchor[1], last.anchor[2]], RECAP_VIDEO_WIDTH, RECAP_VIDEO_HEIGHT);
        expect(north.y).toBeLessThan(a.y);
        expect(Math.abs(north.x - a.x)).toBeLessThan(2);
        expect(east.x).toBeGreaterThan(a.x); // 東在右邊
      });
    }
  });

  it('沒有軌跡點回 null', () => {
    expect(
      planFinishZoom({ tracks: [], subjectAnchors: [[0, 0, 0]], subjectHead: [0, 2, 0], lastFollow: { yaw: 0, heightM: 500, pitchDeg: 45, ndcY: -0.34 }, fovDeg: 48 }),
    ).toBeNull();
  });
});

describe('輔助函式', () => {
  it('pointsWithin：圓半徑連續成長，範圍也連續成長（折線穿過圓周的交點算進去）', () => {
    const line: Vec3[] = [[0, 0, 0], [0, 0, 1000]];
    const c: Vec3 = [0, 0, 0];
    expect(pointsWithin([line], c, 10).map((p) => Math.round(p[2]))).toEqual([0, 10]);
    expect(pointsWithin([line], c, 999).some((p) => Math.round(p[2]) === 999)).toBe(true);
    expect(pointsWithin([line], c, 1000)).toHaveLength(2);
    // 兩端都在圈外、中間穿過
    const far: Vec3[] = [[-500, 0, 300], [500, 0, 300]];
    expect(pointsWithin([far], c, 200)).toHaveLength(0);
    expect(pointsWithin([far], c, 320).length).toBeGreaterThan(0);
  });

  it('overviewWeight：低空 0、高空 1、單調', () => {
    expect(overviewWeight(500)).toBe(0);
    expect(overviewWeight(1_000_000)).toBe(1);
    let prev = 0;
    for (let h = 0; h < 6000; h += 100) {
      const w = overviewWeight(h);
      expect(w).toBeGreaterThanOrEqual(prev);
      prev = w;
    }
  });

  it('decimateTrackPoints：不超過上限，保留首尾與各軸極值', () => {
    const pts = Array.from({ length: 5000 }, (_, i) => ({ x: Math.sin(i / 300) * 1000, z: i }));
    const out = decimateTrackPoints(pts, 300);
    expect(out.length).toBeLessThanOrEqual(300);
    expect(out[0]).toBe(pts[0]);
    expect(out[out.length - 1]).toBe(pts[pts.length - 1]);
    expect(Math.max(...out.map((p) => p.x))).toBe(Math.max(...pts.map((p) => p.x)));
    expect(Math.min(...out.map((p) => p.x))).toBe(Math.min(...pts.map((p) => p.x)));
  });

  it('principalAxis：南北向長條軌跡的主軸朝南北（yaw 0 或 180）', () => {
    const pts = Array.from({ length: 100 }, (_, i) => ({ x: (i % 3) * 5, z: i * 100 }));
    const a = principalAxis(pts);
    expect(Math.min(Math.abs(deg(a.yaw)), Math.abs(Math.abs(deg(a.yaw)) - 180))).toBeLessThan(2);
    expect(a.elongation).toBeLessThan(0.1);
  });
});
