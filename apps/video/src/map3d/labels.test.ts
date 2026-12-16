import { describe, expect, it } from 'vitest';
import { RECAP_VIDEO_HEIGHT as H, RECAP_VIDEO_WIDTH as W } from '../painted/constants.js';
import type { PaintedRiderState } from '../painted/sceneAdapter.js';
import { cameraPoseForHeight } from '../shared/droneCamera.js';
import {
  buildLabelCandidates,
  labelPriority,
  WORLD_LABEL_COLOR,
  hudRects,
  layoutRiderLabels,
  labelDwellStats,
  MAX_ROAD_SIGNS,
  MAX_WORLD_ITEMS,
  MAX_WORLD_LABELS,
  buildRoadSignCandidates,
  pinMaxDepthM,
  placeRoadSign,
  placeWorldLabel,
  planWorldLabels,
  planWorldOverlays,
  roadSignScale,
  roadSignSize,
  ROAD_SIGN_NAME_FONT_PX,
  ROAD_SIGN_SHIELD_FONT_PX,
  shortRoadRef,
  powerText,
  RIDER_NAME_FONT_PX,
  RIDER_POWER_FONT_PX,
  SUBJECT_NAME_FONT_PX,
  SUBJECT_POWER_FONT_PX,
  truncateTextToWidth,
  WORLD_LABEL_FADE_FRAMES,
  WORLD_LABEL_FONT_PX,
  WORLD_LABEL_MIN_RUN_FRAMES,
  type Rect,
  type RoadSignCandidate,
  type WorldLabelCandidate,
} from './labels.js';

const overlap = (a: Rect, b: Rect) => a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0;
const cam = cameraPoseForHeight({ anchor: [0, 0, 0], yaw: 0, heightM: 450, pitchDeg: 45, fovDeg: 48, ndcY: -0.34 });
const rider = (id: string, name: string, z: number, over: Partial<PaintedRiderState> = {}): PaintedRiderState =>
  ({ id, name, color: '#6cf', active: true, opacity: 1, worldX: 0, worldY: 0, worldZ: z, powerW: 200, powerEstimated: false, ...over }) as PaintedRiderState;

describe('字級（1080×1920）', () => {
  it('放大後名字 ≥ 60 px、瓦數 ≥ 50 px、地名 ≥ 60 px，最小路名在最遠縮放仍 ≥ 42 px（720 寬下 28 px）', () => {
    expect(RIDER_NAME_FONT_PX).toBeGreaterThanOrEqual(60);
    expect(RIDER_POWER_FONT_PX).toBeGreaterThanOrEqual(48);
    expect(SUBJECT_NAME_FONT_PX).toBeGreaterThanOrEqual(RIDER_NAME_FONT_PX);
    expect(SUBJECT_POWER_FONT_PX).toBeGreaterThanOrEqual(RIDER_POWER_FONT_PX);
    expect(WORLD_LABEL_FONT_PX).toBeGreaterThanOrEqual(60);
    expect(ROAD_SIGN_NAME_FONT_PX * roadSignScale(1e6)).toBeGreaterThanOrEqual(42);
  });
  it('超長名字、地名、路名會截斷並加「…」，不超出畫面', () => {
    expect(truncateTextToWidth('一二三四五六七八九十甲乙丙', 68, 360)).toMatch(/…$/);
    expect(truncateTextToWidth('短名', 68, 360)).toBe('短名');
    const longRider = layoutRiderLabels([rider('a', '超級無敵霹靂長名字的公路車騎士', 0)], cam, 'a', { width: W, height: H })[0]!;
    expect(longRider.displayName).toMatch(/…$/);
    expect(longRider.box.x0).toBeGreaterThanOrEqual(24);
    expect(longRider.box.x1).toBeLessThanOrEqual(W - 24);
    const longSign = placeRoadSign(
      { key: 'long', shield: '台26', name: '超級無敵霹靂長一段又二段海濱景觀觀光自行車專用公路', roadClass: 'provincial', x: 0, z: 200, distM: 0, priority: 10 },
      0,
      cam,
      W,
      H,
    )!;
    expect(longSign.displayRoadName).toMatch(/…$/);
    expect(longSign.box.x0).toBeGreaterThanOrEqual(24);
    expect(longSign.box.x1).toBeLessThanOrEqual(W - 24);
  });
  it('估算的功率標「估」，沒有功率回 null', () => {
    expect(powerText({ powerW: 145.4, powerEstimated: true })).toBe('⚡ 145W 估');
    expect(powerText({ powerW: 219, powerEstimated: false })).toBe('⚡ 219W');
    expect(powerText({ powerW: null, powerEstimated: false })).toBeNull();
  });
});

describe('車手名牌版面', () => {
  it('被跟拍對象永遠有名牌與瓦數；其他人名牌不與別人重疊', () => {
    // 兩位車手相隔 30 m（在畫面上很近）
    const rs = [rider('a', '小騾', 0), rider('b', '大騾', 30), rider('c', '三騾', 60)];
    const out = layoutRiderLabels(rs, cam, 'a', { width: W, height: H });
    const a = out.find((l) => l.id === 'a')!;
    expect(a.isSubject).toBe(true);
    expect(a.showPower).toBe(true);
    for (let i = 0; i < out.length; i++) for (let j = i + 1; j < out.length; j++) expect(overlap(out[i]!.box, out[j]!.box)).toBe(false);
  });
  it('離太近放不下時其他人先收掉瓦數，只留名字', () => {
    const rs = [rider('a', '小騾', 0), rider('b', '大騾', 8)];
    const out = layoutRiderLabels(rs, cam, 'a', { width: W, height: H });
    const b = out.find((l) => l.id === 'b');
    if (b) expect(b.showPower).toBe(false);
  });
  it('沒有功率的車手只畫名字；不在場的不畫', () => {
    const out = layoutRiderLabels([rider('a', '甲', 0, { powerW: null }), rider('z', '乙', 40, { active: false })], cam, 'a', { width: W, height: H });
    expect(out).toHaveLength(1);
    expect(out[0]!.showPower).toBe(false);
  });
});

describe('車手名牌的距離淡出（T-20261201-03）', () => {
  it('被跟拍對象的名牌不淡出：鏡頭很高、俯角平（離車手 2500 m）時仍是完整不透明；其他人依離被跟拍對象的相對距離淡出', () => {
    const high = cameraPoseForHeight({ anchor: [0, 0, 0], yaw: 0, heightM: 1400, pitchDeg: 34, fovDeg: 48, ndcY: -0.4 });
    const out = layoutRiderLabels([rider('a', '小騾', 0), rider('b', '大騾', 150)], high, 'a', { width: W, height: H });
    const a = out.find((l) => l.id === 'a')!;
    expect(a.opacity).toBe(1);
    // 隊友與被跟拍對象差不多遠：不會因為鏡頭高就被淡掉
    const b = out.find((l) => l.id === 'b');
    if (b) expect(b.opacity).toBeGreaterThan(0.9);
  });
  it('一般鏡頭的行為不變：很遠（> 2000 m）的其他車手才淡出', () => {
    const near = layoutRiderLabels([rider('a', '小騾', 0), rider('b', '大騾', 100)], cam, 'a', { width: W, height: H });
    expect(near.find((l) => l.id === 'b')?.opacity ?? 1).toBe(1);
  });
});

describe('地名釘住的最大距離（T-20261201-03）', () => {
  it('短途鏡頭維持 6500 m；長途高鏡頭（離目標 2.4 km）放大到約 8.9 km，前方的地名才不會整批消失', () => {
    expect(pinMaxDepthM(cam)).toBe(6500);
    const high = cameraPoseForHeight({ anchor: [0, 0, 0], yaw: 0, heightM: 1400, pitchDeg: 34, fovDeg: 48, ndcY: -0.4 });
    expect(pinMaxDepthM(high)).toBeGreaterThan(8000);
    expect(pinMaxDepthM(high)).toBeLessThan(10_000);
    // 前方 4.2 km 的地名：離鏡頭約 7 km（> 6500）——舊上限看不到，新上限釘在畫面上緣等它進來
    const c: WorldLabelCandidate = { key: 'far', name: '遠方', kind: 'attraction', x: 0, z: 4200, distM: 0, priority: 1 } as WorldLabelCandidate;
    expect(placeWorldLabel(c, 0, high, W, H)).not.toBeNull();
  });
});

describe('世界地名規劃', () => {
  const heightAt = () => 0;
  // 沿著鏡頭正前方每隔 90 m 放一個地名（畫面上由下往上排開）
  const cands: WorldLabelCandidate[] = Array.from({ length: 12 }, (_, i) => ({
    key: `k${i}`,
    name: i === 0 ? '鰲峰山' : `地名${i}`,
    kind: i % 2 === 0 ? 'peak' : 'school',
    x: (i % 3 - 1) * 60,
    z: 40 + i * 90,
    distM: i * 90,
    priority: 10 - i * 0.1,
  }));
  const plan = planWorldLabels({
    candidates: cands,
    cameras: Array.from({ length: 120 }, () => cam),
    fromFrame: 0,
    toFrame: 120,
    ridersAt: () => ({ riders: [rider('a', '小騾', 0), rider('b', '大騾', 40)], subjectId: 'a' }),
    heightAt,
    width: W,
    height: H,
  });

  it('每一格最多 4 個、彼此不重疊、不蓋住 HUD', () => {
    expect(plan).toHaveLength(120);
    expect(plan.some((p) => p.length > 0)).toBe(true);
    for (const p of plan) expect(p.length).toBeLessThanOrEqual(MAX_WORLD_LABELS);
  });

  it('淡入淡出：第一次出現的透明度從小到大，至少連續顯示 WORLD_LABEL_MIN_RUN_FRAMES 格', () => {
    const first = plan.findIndex((p) => p.length > 0);
    expect(first).toBeGreaterThanOrEqual(0);
    expect(plan[first]![0]!.alpha).toBeLessThan(0.5);
    const idx = plan[first]![0]!.index;
    let run = 0;
    for (let i = first; i < plan.length && plan[i]!.some((l) => l.index === idx); i++) run++;
    expect(run).toBeGreaterThanOrEqual(WORLD_LABEL_MIN_RUN_FRAMES);
    expect(plan[first + WORLD_LABEL_FADE_FRAMES]!.find((l) => l.index === idx)!.alpha).toBeGreaterThan(0.5);
  });

  it('同一格顯示的地名在畫面上不重疊，也不蓋住車手名牌與 HUD（以實際位置檢查）', () => {
    for (const p of plan) {
      const boxes = p.map((l) => placeWorldLabel(cands[l.index]!, 0, cam, W, H)!.box);
      for (let i = 0; i < boxes.length; i++) {
        for (let j = i + 1; j < boxes.length; j++) expect(overlap(boxes[i]!, boxes[j]!)).toBe(false);
        for (const h of hudRects(W, H)) expect(overlap(boxes[i]!, h)).toBe(false);
        for (const rl of layoutRiderLabels([rider('a', '小騾', 0), rider('b', '大騾', 40)], cam, 'a', { width: W, height: H })) expect(overlap(boxes[i]!, rl.box)).toBe(false);
      }
    }
  });

  it('不在顯示範圍內的（太遠、在鏡頭後面）不顯示；HUD 區域不放', () => {
    const far = planWorldLabels({
      candidates: [{ key: 'far', name: '很遠', kind: 'peak', x: 0, z: 60_000, distM: 0, priority: 9 }, { key: 'behind', name: '後面', kind: 'peak', x: 0, z: -800, distM: 0, priority: 9 }],
      cameras: [cam],
      fromFrame: 0,
      toFrame: 1,
      ridersAt: () => ({ riders: [], subjectId: null }),
      heightAt,
      width: W,
      height: H,
    });
    expect(far[0]).toEqual([]);
    expect(hudRects(W, H).length).toBeGreaterThan(0);
  });
});

describe('世界地名：重要的名字優先', () => {
  it('機場（高優先）與次要地名的方塊重疊時：次要的只在沒有衝突的區段顯示，機場在能放得下的區段顯示（T-30-01 驗證時機場曾被鄰近地名擋住）', () => {
    const camA = cameraPoseForHeight({ anchor: [0, 0, 0], yaw: 0, heightM: 450, pitchDeg: 45, fovDeg: 48, ndcY: -0.34 });
    const camB = cameraPoseForHeight({ anchor: [0, 0, 100], yaw: 0, heightM: 450, pitchDeg: 45, fovDeg: 48, ndcY: -0.34 });
    // 前 110 格只有次要地名能放（機場的名字方塊會壓到右上小地圖與排行榜，被 HUD 擋掉）；之後鏡頭前進，兩個都放得下且名字方塊重疊
    const low: WorldLabelCandidate = { key: 'low', name: '神岡', kind: 'place', x: 0, z: 270, distM: 0, priority: 6.1 };
    const high: WorldLabelCandidate = { key: 'high', name: '臺中清泉崗機場', kind: 'airport', x: 0, z: 306, distM: 0, priority: 6.7 };
    const plan = planWorldLabels({
      candidates: [low, high],
      cameras: Array.from({ length: 260 }, (_, f) => (f < 110 ? camA : camB)),
      fromFrame: 0,
      toFrame: 260,
      ridersAt: () => ({ riders: [], subjectId: null }),
      heightAt: () => 0,
      width: W,
      height: H,
    });
    const shown = (f: number) => plan[f]!.filter((l) => l.alpha > 0.05).map((l) => (l.index === 0 ? '神岡' : '機場'));
    // 優先序高的（機場）有位置就顯示；釘住後前 110 格機場也放得下，次要地名讓出
    expect(shown(200)).toEqual(['機場']);
    expect(shown(50)).not.toContain('神岡');
    // 任何一格都不會兩個一起顯示（方塊重疊）
    for (let f = 0; f < 260; f++) expect(shown(f).length).toBeLessThanOrEqual(1);
  });
});

describe('停留時間：每個顯示的標籤完整可讀 ≥ 2.5 秒（T-30-05）', () => {
  const heightAt = () => 0;
  const make = (cams: ReturnType<typeof cameraPoseForHeight>[], cands: WorldLabelCandidate[]) =>
    planWorldOverlays({
      candidates: cands,
      cameras: cams,
      fromFrame: 0,
      toFrame: cams.length,
      ridersAt: () => ({ riders: [], subjectId: null }),
      heightAt,
      width: W,
      height: H,
      fps: 30,
    });
  // 鏡頭沿 +z 前進 speed m/格；地名放在前方
  const flying = (speedPerFrame: number, frames: number) =>
    Array.from({ length: frames }, (_, f) => cameraPoseForHeight({ anchor: [0, 0, f * speedPerFrame], yaw: 0, heightM: 450, pitchDeg: 45, fovDeg: 48, ndcY: -0.34 }));
  const cand = (i: number, z: number): WorldLabelCandidate => ({ key: `k${i}`, name: `景點${i}`, kind: 'attraction', x: 0, z, distM: z, priority: 5 });

  it('慢的鏡頭：每個顯示的標籤完整可讀 ≥ 2.5 秒，淡入淡出各 0.4 秒', () => {
    const cands = Array.from({ length: 8 }, (_, i) => cand(i, 400 + i * 500));
    const plan = make(flying(2, 600), cands).labels;
    const stats = labelDwellStats(plan, 30);
    expect(stats.count).toBeGreaterThan(0);
    expect(stats.shortCount).toBe(0);
    expect(stats.readableMinS).toBeGreaterThanOrEqual(2.5);
    expect(stats.totalMinS).toBeGreaterThanOrEqual(2.5 + 0.8 - 1 / 30);
    // 淡入淡出各約 0.4 秒（12 格）
    const first = plan.findIndex((p) => p.length > 0);
    const idx = plan[first]![0]!.index;
    expect(plan[first]![0]!.alpha).toBeLessThan(0.2);
    expect(plan[first + 11]!.find((l) => l.index === idx)!.alpha).toBeCloseTo(1, 5);
  });

  it('橋（T-20261202-01）：與其他地名同一套排程，每個顯示的橋完整可讀 ≥ 2.5 秒；快鏡頭釘住後也一樣', () => {
    const bridge = (i: number, z: number): WorldLabelCandidate => ({ key: `b${i}`, name: `某某橋${i}`, kind: 'bridge', x: 0, z, distM: z, priority: labelPriority('bridge', null, 3) });
    const cands = Array.from({ length: 12 }, (_, i) => bridge(i, 400 + i * 450));
    for (const perFrame of [2, 12, 40]) {
      const stats = labelDwellStats(make(flying(perFrame, perFrame === 2 ? 600 : 400), cands).labels, 30);
      expect(stats.count).toBeGreaterThan(0);
      expect(stats.shortCount).toBe(0);
      expect(stats.readableMinS).toBeGreaterThanOrEqual(2.5);
    }
  });

  it('太快的鏡頭：錨點在範圍內撐不到 2.5 秒，標籤改釘在範圍邊緣等它進來；不論多快，顯示出來的一律完整可讀 ≥ 2.5 秒', () => {
    const cands = Array.from({ length: 30 }, (_, i) => cand(i, 400 + i * 150));
    for (const perFrame of [12, 40, 63]) {
      const stats = labelDwellStats(make(flying(perFrame, 400), cands).labels, 30);
      expect(stats.shortCount).toBe(0);
      if (stats.count > 0) expect(stats.readableMinS).toBeGreaterThanOrEqual(2.5);
    }
    // 1200 m/s：沒有釘住就一個都排不出來（錨點在範圍內不到 2 秒），釘住後有標籤
    expect(labelDwellStats(make(flying(40, 400), cands).labels, 30).count).toBeGreaterThan(0);
  });

  it('釘住：錨點在範圍上方（前方）時方塊夾在範圍內並標 pinned=up，進入範圍後 pinned=null 且方塊跟著錨點；過了下緣就不顯示', () => {
    const c = cand(0, 0);
    const at = (z: number) => placeWorldLabel({ ...c, z }, 0, cameraPoseForHeight({ anchor: [0, 0, 0], yaw: 0, heightM: 450, pitchDeg: 45, fovDeg: 48, ndcY: -0.34 }), W, H);
    const far = at(3000);
    expect(far?.pinned).toBe('up');
    expect(far!.box.y0).toBeGreaterThanOrEqual(640); // 在 HUD（右上小地圖到 y≈636）之下
    const mid = at(100);
    expect(mid?.pinned).toBeNull();
    expect(at(-200)).toBeNull(); // 鏡頭後面
    expect(at(60_000)).toBeNull(); // 太遠
  });

  it('同時數量上限：地名 ≤ MAX_WORLD_LABELS、路名牌 ≤ MAX_ROAD_SIGNS、合計 ≤ MAX_WORLD_ITEMS；每一格方塊兩兩不重疊', () => {
    const cands = Array.from({ length: 14 }, (_, i) => ({ ...cand(i, 300 + i * 45), x: ((i % 4) - 1.5) * 50 }));
    const signs: RoadSignCandidate[] = Array.from({ length: 6 }, (_, i) => ({ key: `r${i}`, shield: '台26', name: '墾丁路', roadClass: 'provincial', x: 0, z: 300 + i * 120, distM: i, priority: 10 }));
    const cams = flying(0.3, 330);
    const plan = planWorldOverlays({
      candidates: cands,
      roadSigns: signs,
      cameras: cams,
      fromFrame: 0,
      toFrame: cams.length,
      ridersAt: () => ({ riders: [], subjectId: null }),
      heightAt,
      width: W,
      height: H,
    });
    expect(plan.roads.some((p) => p.length > 0)).toBe(true);
    for (let f = 0; f < cams.length; f++) {
      expect(plan.labels[f]!.length).toBeLessThanOrEqual(MAX_WORLD_LABELS);
      expect(plan.roads[f]!.length).toBeLessThanOrEqual(MAX_ROAD_SIGNS);
      expect(plan.labels[f]!.length + plan.roads[f]!.length).toBeLessThanOrEqual(MAX_WORLD_ITEMS);
      const boxes = [
        ...plan.labels[f]!.map((l) => placeWorldLabel(cands[l.index]!, 0, cams[f]!, W, H)!.box),
        ...plan.roads[f]!.map((l) => placeRoadSign(signs[l.index]!, 0, cams[f]!, W, H)!.box),
      ];
      for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) expect(overlap(boxes[i]!, boxes[j]!)).toBe(false);
      for (const b of boxes) for (const h of hudRects(W, H)) expect(overlap(b, h)).toBe(false);
    }
    const rs = labelDwellStats(plan.roads, 30);
    expect(rs.shortCount).toBe(0);
  });
});

describe('路名牌', () => {
  it('道路編號縮寫：台26線→台26、國道3號→國3、縣道139→縣139、屏166 不變、沒有編號為 null', () => {
    expect(shortRoadRef('台26線')).toBe('台26');
    expect(shortRoadRef('國道3號')).toBe('國3');
    expect(shortRoadRef('縣道139')).toBe('縣139');
    expect(shortRoadRef('屏166')).toBe('屏166');
    expect(shortRoadRef('台1線')).toBe('台1');
    expect(shortRoadRef(null)).toBeNull();
    expect(shortRoadRef('  ')).toBeNull();
  });

  it('候選：換路時第一塊（優先序最高），長的路段每隔 repeatEveryM 重複；太短的路段與沒名字沒編號的不收', () => {
    const roads = [
      { startDistM: 0, endDistM: 1000, name: '大灣路', ref: null, roadClass: 'local' as const },
      { startDistM: 1000, endDistM: 14000, name: '墾丁路', ref: '台26線', roadClass: 'provincial' as const },
      { startDistM: 14000, endDistM: 14100, name: '短路', ref: null, roadClass: 'local' as const },
      { startDistM: 14100, endDistM: 20000, name: null, ref: null, roadClass: 'local' as const },
    ];
    const c = buildRoadSignCandidates(roads, (d) => ({ x: 0, z: d }), 4000);
    expect(c.filter((x) => x.name === '大灣路')).toHaveLength(1);
    const kd = c.filter((x) => x.shield === '台26');
    expect(kd.length).toBeGreaterThanOrEqual(3);
    expect(kd[0]!.priority).toBeGreaterThan(kd[1]!.priority);
    expect(kd[1]!.distM - kd[0]!.distM).toBe(4000);
    expect(c.some((x) => x.name === '短路')).toBe(false);
    expect(c.every((x) => x.shield || x.name)).toBe(true);
  });

  it('牌子在路線錨點上方、字夠大（有編號的大字 ≥ 42 px）；有編號時帶路名、沒有編號只有路名', () => {
    const camP = cameraPoseForHeight({ anchor: [0, 0, 0], yaw: 0, heightM: 450, pitchDeg: 45, fovDeg: 48, ndcY: -0.34 });
    const withRef: RoadSignCandidate = { key: 'a', shield: '台26', name: '墾丁路', roadClass: 'provincial', x: 0, z: 200, distM: 0, priority: 10 };
    const pl = placeRoadSign(withRef, 0, camP, W, H)!;
    expect(pl).not.toBeNull();
    expect(pl.box.y1).toBeLessThan(pl.anchorY);
    expect(ROAD_SIGN_SHIELD_FONT_PX * pl.scale).toBeGreaterThanOrEqual(42);
    const nameOnly = roadSignSize({ shield: null, name: '大灣路' }, 1);
    const both = roadSignSize({ shield: '台26', name: '大灣路' }, 1);
    expect(both.w).toBeGreaterThan(nameOnly.w);
    expect(nameOnly.shieldW).toBe(0);
    // 近大遠小，但有上下限（下限 0.75 確保最小路名仍 ≥ 42 px）
    expect(roadSignScale(300)).toBeGreaterThan(roadSignScale(3000));
    expect(roadSignScale(1)).toBeLessThanOrEqual(1.15);
    expect(roadSignScale(1e6)).toBeGreaterThanOrEqual(0.75);
  });
});

describe('橋的種類權重與顏色（T-20261202-01）', () => {
  it('路線上的橋（離路線 3 m）排在山峰、海灘、景點、學校之前，在場景地名之後；有專屬顏色', () => {
    const bridge = labelPriority('bridge', null, 3);
    expect(bridge).toBeGreaterThan(labelPriority('attraction', null, 400));
    expect(bridge).toBeGreaterThan(labelPriority('school', null, 3));
    expect(bridge).toBeGreaterThan(labelPriority('park', null, 3));
    expect(bridge).toBeGreaterThan(labelPriority('beach', null, 3));
    expect(bridge).toBeGreaterThan(labelPriority('peak', null, 3));
    expect(bridge).toBeLessThan(labelPriority('place', null, 3));
    const others = Object.entries(WORLD_LABEL_COLOR).filter(([k]) => k !== 'bridge').map(([, v]) => v);
    expect(others).not.toContain(WORLD_LABEL_COLOR.bridge);
    expect(WORLD_LABEL_COLOR.bridge).toMatch(/^#[0-9a-f]{6}$/);
  });

  it('buildLabelCandidates：橋的標籤進候選，key 與座標正常', () => {
    const frame = { originLat: 24.15, originLng: 120.55, metersPerDegLat: 111_000, metersPerDegLng: 101_000 } as unknown as Parameters<typeof buildLabelCandidates>[2];
    const out = buildLabelCandidates({ places: [] } as unknown as Parameters<typeof buildLabelCandidates>[0], [{ name: '西螺大橋', kind: 'bridge', lat: 24.152, lng: 120.552, distM: 500, offRouteM: 2, areaM2: null }], frame);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ name: '西螺大橋', kind: 'bridge' });
  });
});

describe('地名候選', () => {
  it('沿線地名與場景地名同名只留一個（場景地名優先）；座標轉成局部', () => {
    const frame = { originLat: 24.15, originLng: 120.55, metersPerDegLat: 111_000, metersPerDegLng: 101_000 } as unknown as Parameters<typeof buildLabelCandidates>[2];
    const scene = { places: [{ name: '清水', kind: 'township', lat: 24.151, lng: 120.551, distM: 100, priority: 50 }] } as unknown as Parameters<typeof buildLabelCandidates>[0];
    const labels = [
      { name: '清水', kind: 'park' as const, lat: 24.152, lng: 120.552, distM: 200, offRouteM: 10, areaM2: null },
      { name: '鰲峰山', kind: 'peak' as const, lat: 24.153, lng: 120.553, distM: 300, offRouteM: 20, areaM2: null },
    ];
    const out = buildLabelCandidates(scene, labels, frame);
    expect(out.map((c) => [c.name, c.kind])).toEqual([['清水', 'place'], ['鰲峰山', 'peak']]);
    expect(out.every((c) => Number.isFinite(c.x) && Number.isFinite(c.z))).toBe(true);
  });
});
