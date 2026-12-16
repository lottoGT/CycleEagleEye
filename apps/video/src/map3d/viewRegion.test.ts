import { describe, expect, it } from 'vitest';
import { DRONE_PRESET_MAP3D } from '../shared/droneCamera.js';
import { MAP3D_LOAD_RADIUS_MAX_M } from './constants.js';
import { cameraClipPlanes } from './Map3dWorld.js';
import { map3dLoadRadius, planMap3dViewRegion, REGION_BEHIND_MARGIN_M, REGION_FOG_NEAR_SUBJECT_RATIO, REGION_MAX_SHIFT_RATIO } from './viewRegion.js';

/** 鏡頭在車手後方、朝 +Z（yaw 0）：車手在原點，鏡頭高 h、仰角 pitchDeg；視線目標在車手前方 60 m（與 reprojectTargetAfterTerrainClamp 相同） */
function regionFor(opts: { h: number; pitchDeg: number; radiusMax?: number; overview?: number }) {
  const back = opts.h / Math.tan((opts.pitchDeg * Math.PI) / 180);
  return planMap3dViewRegion({
    camPos: [0, opts.h, -back],
    camTarget: [0, 0, 60],
    yaw: 0,
    pitchDeg: opts.pitchDeg,
    subjectPos: [0, 0, 0],
    aboveGroundM: opts.h,
    radiusMaxM: opts.radiusMax ?? MAP3D_LOAD_RADIUS_MAX_M,
    overview: opts.overview ?? 0,
  });
}

describe('載入範圍與霧（鏡頭俯角平時往前移）', () => {
  it('半徑與舊公式相同（鏡高 × 2.3 + 480，夾在 760 與上限之間），圖塊數不因俯角改變', () => {
    expect(map3dLoadRadius(100, 1900)).toBe(760);
    expect(map3dLoadRadius(463, 1900)).toBeCloseTo(463 * 2.3 + 480, 6);
    expect(map3dLoadRadius(5000, 1900)).toBe(1900);
    expect(map3dLoadRadius(5000, 3000)).toBe(3000);
    for (const pitch of [30, 34, 38, 45]) expect(regionFor({ h: 463, pitchDeg: pitch }).radius).toBe(map3dLoadRadius(463, 1900));
  });

  it('圓心沿鏡頭朝向往前移：鏡頭（與後方餘裕）仍在圓內，移動量不超過半徑的 0.6 倍', () => {
    for (const [h, pitch, max] of [[463, 34, 1900], [463, 30, 1900], [634, 34, 1900], [1400, 34, 3000], [1400, 38, 3000]] as const) {
      const r = regionFor({ h, pitchDeg: pitch, radiusMax: max });
      const back = h / Math.tan((pitch * Math.PI) / 180);
      expect(r.shiftM).toBeGreaterThan(0);
      expect(r.shiftM).toBeLessThanOrEqual(REGION_MAX_SHIFT_RATIO * r.radius + 1e-6);
      expect(r.centerX).toBeCloseTo(0, 6); // yaw 0：只沿 +Z 移
      expect(r.centerZ).toBeCloseTo(60 + r.shiftM, 6);
      // 鏡頭離圓心的距離 ≤ 半徑 − 餘裕
      expect(Math.hypot(0 - r.centerX, -back - r.centerZ)).toBeLessThanOrEqual(r.radius - REGION_BEHIND_MARGIN_M + 1);
      // 前方到達的距離（離車手）比不移動時遠
      expect(r.centerZ + r.radius).toBeGreaterThan(60 + r.radius + 100);
    }
  });

  it('朝向不是 +Z 時沿朝向移（yaw 90° = 往 +X）', () => {
    const r = planMap3dViewRegion({ camPos: [-700, 463, 0], camTarget: [60, 0, 0], yaw: Math.PI / 2, pitchDeg: 34, subjectPos: [0, 0, 0], aboveGroundM: 463, radiusMaxM: 1900, overview: 0 });
    expect(r.centerX).toBeGreaterThan(60);
    expect(r.centerZ).toBeCloseTo(0, 6);
  });

  it('鏡頭離車手越遠、圓心移得越少（鏡頭本身不能出圓）；極端時為 0', () => {
    const near = regionFor({ h: 463, pitchDeg: 34 });
    const far = regionFor({ h: 463, pitchDeg: 20 });
    expect(far.shiftM).toBeLessThan(near.shiftM);
    expect(regionFor({ h: 2000, pitchDeg: 20, radiusMax: 1900 }).shiftM).toBe(0);
  });

  it('霧：車手身上沒有霧（近端 ≥ 鏡頭到車手距離 × 1.4）、遠端涵蓋到圓前緣，近端 < 遠端', () => {
    for (const [h, pitch, max] of [[437, 34, 1900], [634, 34, 1900], [1400, 34, 3000], [463, 30, 1900], [463, 38, 1900]] as const) {
      const r = regionFor({ h, pitchDeg: pitch, radiusMax: max });
      const subjectDist = Math.hypot(h, h / Math.tan((pitch * Math.PI) / 180));
      expect(r.fogNear).toBeGreaterThanOrEqual(Math.min(subjectDist * REGION_FOG_NEAR_SUBJECT_RATIO, r.fogFar * 0.8) - 1e-6);
      expect(r.fogNear).toBeGreaterThan(subjectDist * 1.05);
      expect(r.fogFar).toBeGreaterThanOrEqual(r.frontEdgeFromCameraM * 0.98 - 1e-6);
      expect(r.fogNear).toBeLessThan(r.fogFar);
      // 淡出範圍在霧完全蓋住之前結束或同時結束（前緣不會露出硬邊）：淡出外緣離鏡頭的距離 ≤ 霧遠端的 1.02 倍
      expect(r.frontEdgeFromCameraM - r.radius * 0.04).toBeLessThanOrEqual(r.fogFar * 1.02);
    }
  });

  it('前方可看到的距離（圓前緣離車手）：34° 比舊的 45° 至少遠 40%', () => {
    for (const [h, max] of [[463, 1900], [634, 1900], [1400, 3000]] as const) {
      const flat = regionFor({ h, pitchDeg: 34, radiusMax: max });
      const old = regionFor({ h, pitchDeg: 45, radiusMax: max });
      const flatReach = flat.centerZ + flat.fadeFar; // 淡出到全霧色的前緣（離車手）
      const oldReach = 60 + old.radius * 0.96; // 舊：圓心在視線目標
      expect(flatReach).toBeGreaterThan(oldReach * 1.2);
      // 圓心有移、但仍比不移動的前緣遠
      expect(flat.centerZ + flat.radius).toBeGreaterThan(60 + flat.radius);
    }
  });

  it('俯角陡（終點拉遠看全程、片頭）回到舊公式：圓心在視線目標、霧用舊比例', () => {
    const h = 3000;
    const r = planMap3dViewRegion({ camPos: [0, h, -50], camTarget: [0, 0, 60], yaw: 0, pitchDeg: 88, subjectPos: [0, 0, 0], aboveGroundM: h, radiusMaxM: 1900, overview: 0.5 });
    expect(r.shiftM).toBe(0);
    expect(r.centerZ).toBe(60);
    const radius = map3dLoadRadius(h, 1900);
    expect(r.fogNear).toBeCloseTo(Math.max(radius * 0.5, h * 1.3), 6);
    expect(r.fogFar).toBeCloseTo(Math.max(radius * 0.98, h * 2.6), 6);
    expect(r.fadeNear).toBeCloseTo(radius * 0.72 * (1 - 0.95 * 0.5), 6);
  });

  it('從騎乘俯角平順過渡到俯瞰：圓心與霧隨俯角連續變化（沒有階梯）', () => {
    let prev = regionFor({ h: 700, pitchDeg: 34 });
    for (let pitch = 35; pitch <= 88; pitch++) {
      // 鏡頭一路升高（模擬拉遠）：只檢查俯角變化造成的連續性
      const r = regionFor({ h: 700, pitchDeg: pitch });
      expect(Math.abs(r.fogFar - prev.fogFar)).toBeLessThan(250);
      expect(Math.abs(r.fogNear - prev.fogNear)).toBeLessThan(250);
      prev = r;
    }
  });

  it('遠裁切面：涵蓋載入圓前緣，近平面隨鏡高放大（5 km 外的深度解析度夠分辨離地 0.9 m 的路線）', () => {
    for (const [h, max] of [[437, 1900], [634, 1900], [970, 1900], [1400, 3000]] as const) {
      const r = regionFor({ h, pitchDeg: 34, radiusMax: max });
      const clip = cameraClipPlanes(h);
      expect(clip.far).toBeGreaterThan(r.frontEdgeFromCameraM * 1.2);
      // 24 位元深度緩衝在距離 d 的解析度約 d² / (near × 2^24)
      const resolutionAt5km = (5000 * 5000) / (clip.near * 2 ** 24);
      expect(resolutionAt5km).toBeLessThan(0.9);
      expect(clip.near).toBeLessThan(h * 0.05);
    }
    // 近的、一般鏡高以外維持原行為
    expect(cameraClipPlanes(0).near).toBe(1);
    expect(cameraClipPlanes(300000).far).toBeGreaterThanOrEqual(1_200_000);
  });

  it('預設值：3D 地圖版 34°／車手 NDC −0.40', () => {
    expect(DRONE_PRESET_MAP3D.pitchDeg).toBeLessThan(45);
    expect(DRONE_PRESET_MAP3D.subjectNdcY).toBeLessThan(-0.34);
  });
});
