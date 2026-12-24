import { describe, expect, it } from 'vitest';
import { detectClimbs, RecapScene, type RecapSceneFeature, type RoutePoint } from '@cgel/shared';
import { buildMap3dTimeline } from '../map3d/uniformTimeline.js';
import { evaluateMap3dRidersAtVideoMs, map3dRouteGainAtDist } from '../map3d/riderStates.js';
import { adaptRecapScene, computeLeaderProgress, sampleRouteElevationAtDist } from './sceneAdapter.js';
import {
  findRiderSummitPassings,
  mergeContinuousClimbs,
  scheduleSummitSlots,
  selectSummitCandidates,
  SUMMIT_MAX_DURATION_S,
  SUMMIT_MIN_SLOT_S,
} from './summitSpotlight.js';
import {
  applyPhotoPlanToTimelineSummary,
  buildPaintedTimeline,
  buildPersonalPhotoPlan,
  toTimelineSummary,
  videoMsAtRouteDistFromSummary,
} from './timeline.js';
import { buildCheerCrowdPlacements, cheerVisibility } from './cheerCrowds.js';
import { computePaintedCameraTrack } from './paintedDirector.js';
import {
  resolveCheerSpectatorScale,
  resolveSummitCheerSignText,
  resolveSummitSpectatorVisibility,
} from './PaintedCheerCrowds.js';
import { buildShotVignettes } from './trafficVignettes.js';
import type { RecapPersonalPhoto } from './types.js';
import { YANGMINGSHAN_SCENE_FIXTURE } from './fixtures/yangmingshanScene.js';

/** 建置合成測試路線（給定里程→海拔函式與車手設定） */
function makeSyntheticClimbScene(opts: {
  lengthM: number;
  eleAt: (distM: number) => number | null;
  riders?: Array<{
    id: string;
    name: string;
    speedMps: number;
    startOffsetS?: number;
    stopAtDistM?: number;
    privacyGap?: [number, number];
    cutAtDistM?: number;
  }>;
  features?: RecapSceneFeature[];
  places?: RecapScene['places'];
}): RecapScene {
  const stepM = 40;
  const route: NonNullable<RecapScene['route']> = [];
  for (let d = 0; d <= opts.lengthM; d += stepM) {
    route.push({
      lat: 24.12 + d / 111_320,
      lng: 121.27,
      eleM: opts.eleAt(d),
      distM: d,
    });
  }
  if (route[route.length - 1]!.distM < opts.lengthM) {
    route.push({
      lat: 24.12 + opts.lengthM / 111_320,
      lng: 121.27,
      eleM: opts.eleAt(opts.lengthM),
      distM: opts.lengthM,
    });
  }

  const startsAt = Date.UTC(2026, 11, 24, 0, 0, 0);
  const riderDefs = opts.riders ?? [
    { id: 'r1', name: '小晴', speedMps: 4.5, startOffsetS: 0 },
    { id: 'r2', name: '阿遠', speedMps: 4.1, startOffsetS: 5 },
    { id: 'r3', name: '小藍', speedMps: 3.8, startOffsetS: 10 },
  ];

  const riders = riderDefs.map((r, i) => ({
    id: r.id,
    name: r.name,
    color: ['#ed6042', '#ffc033', '#3376d6', '#10b981', '#8b5cf6'][i % 5]!,
  }));

  let maxT = startsAt + 60_000;
  const cuts: RecapScene['cuts'] = [];
  const tracks = riderDefs.map((r) => {
    const pts: RecapScene['tracks'][number]['points'] = [];
    const maxDist = r.stopAtDistM ?? opts.lengthM;
    const startMs = startsAt + (r.startOffsetS ?? 0) * 1000;
    let cutMs: number | null = null;
    for (let d = 0; d <= maxDist; d += 25) {
      const t = startMs + Math.round((d / r.speedMps) * 1000);
      if (r.cutAtDistM !== undefined && d >= r.cutAtDistM) {
        if (cutMs === null) cutMs = t;
        break;
      }
      if (r.privacyGap && d >= r.privacyGap[0] && d <= r.privacyGap[1]) continue;
      pts.push({
        t,
        lat: 24.12 + d / 111_320,
        lng: 121.27,
        distM: d,
        powerW: null,
        powerEstimated: false,
      });
      if (t > maxT) maxT = t;
    }
    cuts.push({ riderId: r.id, trackEndsAt: cutMs });
    return { riderId: r.id, points: pts };
  });

  return RecapScene.parse({
    version: 1,
    event: { id: 'test-summit', title: '測試爬坡', startsAt, endsAt: maxT },
    route,
    riders,
    tracks,
    cuts,
    places: opts.places ?? [],
    features: opts.features ?? [],
    streetFurniture: [],
    zones: [{ fromDistM: 0, toDistM: opts.lengthM, zone: 'mountain' }],
    terrain: null,
    boards: { kom: null, power: [], endurance: { entries: [] } },
    weather: null,
    attributions: [],
  });
}

describe('selectSummitCandidates（坡頂選擇）', () => {
  it('無合格爬坡（平路與短小起伏）回傳空陣列', () => {
    const flat = makeSyntheticClimbScene({
      lengthM: 5000,
      eleAt: (d) => 10 + Math.sin(d / 300) * 4,
    });
    expect(selectSummitCandidates(flat, adaptRecapScene(flat))).toEqual([]);

    // 70 m 短丘雖過 detectClimbs 的 50 m 底線，但未達 120 m 門檻不應入選
    const smallBump = makeSyntheticClimbScene({
      lengthM: 3000,
      eleAt: (d) => (d <= 1200 ? 100 + (d / 1200) * 70 : 170 - ((d - 1200) / 1800) * 50),
    });
    expect(selectSummitCandidates(smallBump, adaptRecapScene(smallBump))).toEqual([]);
  });

  it('單一爬坡且終點在坡頂（300 m 內）合併為一個，不重複拍', () => {
    const finishClimb = makeSyntheticClimbScene({
      lengthM: 3200,
      eleAt: (d) => (d <= 3000 ? 200 + (d / 3000) * 240 : 440 - ((d - 3000) / 200) * 4),
      places: [{ name: '測試坡頂', kind: 'landmark', distM: 3000, lat: 24.147, lng: 121.27, priority: 30 }],
    });
    const picked = selectSummitCandidates(finishClimb, adaptRecapScene(finishClimb));
    expect(picked).toHaveLength(1);
    expect(picked[0]!.isFinishMerged).toBe(true);
    expect(picked[0]!.name).toBe('測試坡頂');
    expect(picked[0]!.eleM).toBeGreaterThan(438);
    expect(picked[0]!.eleM).toBeLessThanOrEqual(440);
  });

  it('三個爬坡最多挑兩個：優先選有專屬地標的，再選爬升最多的，最後依路線順序排', () => {
    // 坡 1：0..2000m 爬升 150m（有專屬地標武嶺碑於 2080m）
    // 坡 2：3000..6000m 爬升 280m（無地標，爬升最大）
    // 坡 3：7000..9500m 爬升 210m（無地標，第二大但讓位給地標坡 1）
    const eleAt = (d: number) => {
      if (d <= 2000) return 1000 + (d / 2000) * 150;
      if (d <= 3000) return 1150 - ((d - 2000) / 1000) * 120;
      if (d <= 6000) return 1030 + ((d - 3000) / 3000) * 280;
      if (d <= 7000) return 1310 - ((d - 6000) / 1000) * 150;
      if (d <= 9500) return 1160 + ((d - 7000) / 2500) * 210;
      return 1370;
    };
    const wulingFeature: RecapSceneFeature = {
      kind: 'landmark',
      lat: 24.12 + 2080 / 111_320,
      lng: 121.27,
      distM: 2080,
      sideM: 10.5,
      name: '武嶺',
      heightM: 5,
      eleM: 1140,
      assetId: 'wuling-monument',
    };
    const scene = makeSyntheticClimbScene({
      lengthM: 10_000,
      eleAt,
      features: [wulingFeature],
      places: [{ name: '大坪頂', kind: 'landmark', distM: 6000, lat: 24.174, lng: 121.27, priority: 25 }],
    });
    const picked = selectSummitCandidates(scene, adaptRecapScene(scene));
    expect(picked).toHaveLength(2);
    // 依路線里程排序：先坡 1（對齊武嶺地標 2080 m），再坡 2（爬升 280 m，6000 m）
    expect(picked[0]!.landmark?.assetId).toBe('wuling-monument');
    expect(picked[0]!.anchorDistM).toBe(2080);
    expect(picked[0]!.name).toBe('武嶺');
    expect(picked[1]!.anchorDistM).toBeGreaterThan(5800);
    expect(picked[1]!.anchorDistM).toBeLessThanOrEqual(6040);
    expect(picked[1]!.name).toBe('大坪頂');
  });

  it('陽明山 fixture 能偵測出唯一坡頂且與終點合併', () => {
    const picked = selectSummitCandidates(YANGMINGSHAN_SCENE_FIXTURE, adaptRecapScene(YANGMINGSHAN_SCENE_FIXTURE));
    expect(picked).toHaveLength(1);
    expect(picked[0]!.isFinishMerged).toBe(true);
  });
});

describe('findRiderSummitPassings（真實通過時刻與隱私／未抵達排除）', () => {
  it('依真實通過時間排序，並排除未到坡頂、軌跡截斷、終點隱私遮罩與自訂隱私區覆蓋坡頂的車手', () => {
    const scene = makeSyntheticClimbScene({
      lengthM: 3000,
      eleAt: (d) => (d <= 2200 ? 200 + (d / 2200) * 200 : 400 - ((d - 2200) / 800) * 60),
      riders: [
        { id: 'fast', name: '快腳', speedMps: 5.0, startOffsetS: 20 },        // 通過 2200 m 於 +460 s
        { id: 'early', name: '先發', speedMps: 4.8, startOffsetS: 0 },        // 通過 2200 m 於 +458.3 s（最早）
        { id: 'dnf', name: '折返', speedMps: 4.5, stopAtDistM: 1800 },        // 未達坡頂
        { id: 'cut', name: '截斷', speedMps: 4.5, cutAtDistM: 2000 },         // 坡頂前截斷
        { id: 'privZone', name: '隱私區', speedMps: 4.5, privacyGap: [2080, 2320] }, // 坡頂被 240 m 隱私區挖空
      ],
    });
    const adapted = adaptRecapScene(scene);
    const passings = findRiderSummitPassings(adapted, 2200);
    expect(passings.map((p) => p.riderId)).toEqual(['early', 'fast']);
    expect(passings[0]!.passMs).toBeLessThan(passings[1]!.passMs);

    // 測試終點坡頂被 hideEnd（300 m）遮蔽：只保留到 2700 m 的車手絕不可出現
    const endMaskedScene = makeSyntheticClimbScene({
      lengthM: 3000,
      eleAt: (d) => 200 + (d / 3000) * 220,
      riders: [
        { id: 'public', name: '公開完賽', speedMps: 4.5 },
        { id: 'hideEnd', name: '隱藏終點', speedMps: 4.8, stopAtDistM: 2700 },
      ],
    });
    const endPassings = findRiderSummitPassings(adaptRecapScene(endMaskedScene), 3000);
    expect(endPassings.map((p) => p.riderId)).toEqual(['public']);
  });
});

describe('scheduleSummitSlots（1／3／8／20 人排程不漏人且不超時）', () => {
  const fps = 30;
  const maxFrames = SUMMIT_MAX_DURATION_S * fps;
  const minSlotFrames = Math.round(SUMMIT_MIN_SLOT_S * fps);

  function makePassings(count: number, gapMs: number) {
    return Array.from({ length: count }, (_, i) => ({
      riderId: `r-${i + 1}`,
      name: `車手${i + 1}`,
      color: '#2563eb',
      passMs: 1_700_000_000_000 + i * gapMs,
      speedMps: 4.0,
      trackFirstMs: 1_700_000_000_000 - 300_000,
      trackLastMs: 1_700_000_000_000 + i * gapMs + 60_000,
      trackEndDistM: 5000,
    }));
  }

  for (const count of [1, 3, 8, 10, 13, 20]) {
    it(`${count} 位車手排程：全數出現不漏人、總長 <= 16 秒、每槽 >= 1.2 秒`, () => {
      const passings = makePassings(count, 25_000);
      const { slots, durationFrames } = scheduleSummitSlots(passings, fps, 300);

      expect(durationFrames).toBeGreaterThan(0);
      expect(durationFrames).toBeLessThanOrEqual(maxFrames);

      const seen = slots.flatMap((s) => s.riders.map((r) => r.riderId));
      expect(seen).toEqual(passings.map((p) => p.riderId));

      let cursor = 300;
      for (const s of slots) {
        expect(s.startFrame).toBe(cursor);
        expect(s.endFrame).toBe(cursor + s.durationFrames);
        expect(s.durationFrames).toBeGreaterThanOrEqual(minSlotFrames);
        cursor = s.endFrame;
      }
      expect(cursor - 300).toBe(durationFrames);

      if (count <= 13) {
        // 13 人以內先縮短每人秒數（最低 1.2 秒），仍維持單人特寫
        expect(slots).toHaveLength(count);
        expect(slots.every((s) => s.mode === 'solo')).toBe(true);
      } else {
        // 20 人超過單人上限，改為小組同框
        expect(slots.length).toBeLessThan(count);
        expect(slots.some((s) => s.riders.length >= 2)).toBe(true);
      }
    });
  }

  it('實際通過時間極接近（<= 3.5 秒）的車手會自然同框帶過，不重複播同一段', () => {
    const passings = [
      ...makePassings(2, 2_000),
      {
        riderId: 'r-3',
        name: '車手3',
        color: '#2563eb',
        passMs: 1_700_000_040_000,
        speedMps: 4.0,
        trackFirstMs: 1_700_000_000_000 - 300_000,
        trackLastMs: 1_700_000_100_000,
        trackEndDistM: 5000,
      },
    ];
    const { slots } = scheduleSummitSlots(passings, fps, 0);
    expect(slots).toHaveLength(2);
    expect(slots[0]!.mode).toBe('natural_group');
    expect(slots[0]!.riders.map((r) => r.riderId)).toEqual(['r-1', 'r-2']);
    expect(slots[1]!.mode).toBe('solo');
    expect(slots[1]!.riders.map((r) => r.riderId)).toEqual(['r-3']);
  });
});

describe('timeline 坡頂插入與照片插播格數同步', () => {
  it('無合格爬坡的路線：時間軸總格數、每段起訖與查表維持原樣', () => {
    const flat = makeSyntheticClimbScene({
      lengthM: 4800,
      eleAt: (d) => 8 + Math.sin(d / 400) * 3,
    });
    const adapted = adaptRecapScene(flat);
    const tl = buildPaintedTimeline(flat, 30, adapted);
    const map3dTl = buildMap3dTimeline(flat, 30, adapted, {});

    expect(tl.summitSpotlights ?? []).toHaveLength(0);
    expect(tl.mapOutputFrame).toBeUndefined();
    expect(tl.segments.find((s) => s.kind === 'ride')!.endFrame).toBe(
      map3dTl.segments.find((s) => s.kind === 'ride')!.endFrame,
    );
    expect(tl.segments.find((s) => s.kind === 'ascend')!.endFrame).toBe(
      map3dTl.segments.find((s) => s.kind === 'ascend')!.endFrame,
    );
  });

  it('中途坡頂插入後主時間軸無跳播無重播，照片插播（坡頂前／坡頂處／坡頂後／無 GPS 拍攝時間／無位置）格數皆正確對應', () => {
    // 單一中途爬坡：0..2500m 爬升 220m，之後下坡到 5000m
    const scene = makeSyntheticClimbScene({
      lengthM: 5000,
      eleAt: (d) => (d <= 2500 ? 100 + (d / 2500) * 220 : 320 - ((d - 2500) / 2500) * 160),
      riders: [
        { id: 'r1', name: '小晴', speedMps: 4.6, startOffsetS: 0 },
        { id: 'r2', name: '阿遠', speedMps: 4.2, startOffsetS: 8 },
        { id: 'r3', name: '小藍', speedMps: 3.9, startOffsetS: 16 },
      ],
      places: [
        { name: '山腰', kind: 'landmark', distM: 1200, lat: 24.131, lng: 121.27, priority: 30 },
        { name: '中繼坡頂', kind: 'landmark', distM: 2500, lat: 24.142, lng: 121.27, priority: 35 },
        { name: '山腳村', kind: 'landmark', distM: 4200, lat: 24.158, lng: 121.27, priority: 30 },
      ],
    });

    const adapted = adaptRecapScene(scene);
    const tl = buildPaintedTimeline(scene, 30, adapted);
    expect(tl.summitSpotlights).toHaveLength(1);
    const sp = tl.summitSpotlights![0]!;
    expect(sp.durationFrames).toBe(180); // 3 人 × 2.0 s @ 30 fps
    expect(tl.totalFrames).toBe(tl.baseTotalFrames! + sp.durationFrames);
    expect(tl.finishEndFrame).toBe(tl.baseFinishEndFrame! + sp.durationFrames);

    // 驗證 mapOutputFrame：每個基底格（0..baseTotalFrames-1）皆恰好出現一次且依序連續，無跳播無重播
    const seenBase: number[] = [];
    let summitCount = 0;
    for (let f = 0; f < tl.totalFrames; f++) {
      const m = tl.mapOutputFrame!(f);
      if (m.kind === 'base') seenBase.push(m.baseFrame);
      else summitCount++;
    }
    expect(summitCount).toBe(sp.durationFrames);
    expect(seenBase).toEqual(Array.from({ length: tl.baseTotalFrames! }, (_, i) => i));

    // 地名大字不與坡頂段落重疊
    for (const pt of tl.placeTitles) {
      const overlaps = pt.startFrame < sp.outputEndFrame && pt.endFrame > sp.outputStartFrame;
      expect(overlaps).toBe(false);
    }

    // 照片插播：坡頂前、坡頂當處、坡頂後、無 GPS 依拍攝時間（坡頂後）、無位置（終點後）
    const summary = toTimelineSummary(tl);
    const afterSummitActMs = tl.activityTimeAtVideoMs(((sp.outputEndFrame + 60) / 30) * 1000);
    const photos: RecapPersonalPhoto[] = [
      { id: 'p-before', routeDistM: 1000, caption: '爬坡中', uploaderName: '小晴', imageUrl: 'a.jpg' },
      { id: 'p-at', routeDistM: sp.anchorDistM, caption: '坡頂合照', uploaderName: '小晴', imageUrl: 'b.jpg' },
      { id: 'p-after', routeDistM: 4000, caption: '下坡風光', uploaderName: '阿遠', imageUrl: 'c.jpg' },
      { id: 'p-time', routeDistM: null, takenAt: afterSummitActMs, caption: '時間對齊', uploaderName: '小藍', imageUrl: 'd.jpg' },
      { id: 'p-end', routeDistM: null, caption: '終點紀念', uploaderName: '小藍', imageUrl: 'e.jpg' },
    ];
    const plan = buildPersonalPhotoPlan(summary, photos);
    const byId = new Map(plan.inserts.map((ins) => [ins.photo.id, ins]));

    // 坡頂前照片停在坡頂開始之前
    expect(byId.get('p-before')!.baseFrame).toBeLessThan(sp.outputStartFrame);
    // 坡頂處照片與坡頂後照片都停在坡頂段落結束之後（絕不插斷坡頂特寫）
    expect(byId.get('p-at')!.baseFrame).toBeGreaterThanOrEqual(sp.outputEndFrame);
    expect(byId.get('p-after')!.baseFrame).toBeGreaterThan(byId.get('p-at')!.baseFrame);
    // 依拍攝時間對齊的照片也落在坡頂段落結束之後
    expect(byId.get('p-time')!.baseFrame).toBeGreaterThanOrEqual(sp.outputEndFrame);
    // 無位置照片落在更新後的 finishEndFrame - 1
    expect(byId.get('p-end')!.afterFinish).toBe(true);
    expect(byId.get('p-end')!.baseFrame).toBe(tl.finishEndFrame - 1);

    // 驗證 summary 查表與函式一致
    expect(Math.abs(videoMsAtRouteDistFromSummary(summary, 1000) - tl.videoMsAtRouteDist(1000))).toBeLessThan(5);
    expect(Math.abs(videoMsAtRouteDistFromSummary(summary, 4000) - tl.videoMsAtRouteDist(4000))).toBeLessThan(5);

    // 主辦照片套用後再給個人版使用仍保持單調且總格數一致
    const shifted = applyPhotoPlanToTimelineSummary(summary, plan);
    expect(shifted.totalFrames).toBe(plan.outputTotalFrames);
    expect(shifted.finishEndFrame).toBe(summary.finishEndFrame + 5 * 60);
  });

  it('坡頂鏡頭前後採雲霧轉場、多人之間不閃白畫面、車手靠右且不與違規情境重疊', () => {
    const adapted = adaptRecapScene(YANGMINGSHAN_SCENE_FIXTURE);
    const tl = buildPaintedTimeline(YANGMINGSHAN_SCENE_FIXTURE, 30, adapted);
    expect(tl.summitSpotlights).toHaveLength(1);
    const sp = tl.summitSpotlights![0]!;
    // r6 於 42% 處截斷未達坡頂，故只有 r1..r5 五位進入坡頂特寫
    const spotlightRiders = sp.slots.flatMap((s) => s.riders.map((r) => r.riderId));
    expect(spotlightRiders).toEqual(['r1', 'r2', 'r3', 'r4', 'r5']);

    const track = computePaintedCameraTrack(adapted, tl);
    expect(track).toHaveLength(tl.finishEndFrame);

    // 段落進出邊界皆由不透明雲霧轉場遮蓋
    expect(track[sp.outputStartFrame - 1]!.clock.cloud).toBe(1);
    expect(track[sp.outputStartFrame]!.clock.cloud).toBe(1);
    expect(track[sp.outputEndFrame - 1]!.clock.cloud).toBe(1);
    expect(track[sp.outputEndFrame]!.clock.cloud).toBe(1);

    // 多人之間槽位切換處不出現雲霧白畫面
    for (let i = 1; i < sp.slots.length; i++) {
      const cut = sp.slots[i]!.startFrame;
      expect(track[cut - 1]!.clock.cloud).toBe(0);
      expect(track[cut]!.clock.cloud).toBe(0);
    }

    // 坡頂段落不產生任何違規情境或字泡
    const vignettes = buildShotVignettes(adapted, track, 30, true, null);
    for (const v of vignettes) {
      const overlaps = v.startFrame < sp.outputEndFrame && v.endFrame >= sp.outputStartFrame;
      expect(overlaps).toBe(false);
    }

    // 坡頂特寫中車手靠右（雙向車道 lateralOffsetM > 0），且單人槽位只顯示該槽位的車手（不含其他隊友）
    const midSlot = sp.slots[1]!;
    const midCam = track[Math.floor((midSlot.startFrame + midSlot.endFrame) / 2)]!;
    const activeInSlot = (midCam.sceneRiders ?? []).filter((r) => r.active && r.opacity > 0.05);
    expect(activeInSlot.map((r) => r.id)).toEqual(midSlot.riders.map((r) => r.riderId));
    expect(activeInSlot[0]!.lateralOffsetM).toBeGreaterThan(0);

    // 指名加油牌只在本人槽位出現，拍到其他車手時自動改為通用加油字
    const riders = [
      { riderId: 'r1', name: '小晴' },
      { riderId: 'r2', name: '阿遠' },
    ];
    expect(
      resolveSummitCheerSignText('小晴 加油！', riders, {
        riders: [{ riderId: 'r1', name: '小晴', color: '#ed6042', passMs: 0, speedMps: 4, trackFirstMs: 0, trackLastMs: 1, trackEndDistM: 100 }],
      }),
    ).toBe('小晴 加油！');
    expect(
      resolveSummitCheerSignText('小晴 加油！', riders, {
        riders: [{ riderId: 'r2', name: '阿遠', color: '#ffc033', passMs: 0, speedMps: 4, trackFirstMs: 0, trackLastMs: 1, trackEndDistM: 100 }],
      }),
    ).not.toContain('小晴');
    expect(
      resolveSummitCheerSignText('Allez!', riders, {
        riders: [{ riderId: 'r2', name: '阿遠', color: '#ffc033', passMs: 0, speedMps: 4, trackFirstMs: 0, trackLastMs: 1, trackEndDistM: 100 }],
      }),
    ).toBe('Allez!');
  });

  it('同一車手同一里程在坡頂段與主線的爬升、里程、海拔完全一致，且進出坡頂段爬升不倒退', () => {
    // 刻意在爬坡中加入每 40 m 振幅 ±4.5 m 的微起伏（峰谷約 9 m < 10 m 遲滯但 > 1 m 原始門檻），
    // 使 1 m 原始累加與主線 10 m 遲滯累計產生明顯落差
    const noisyClimb = makeSyntheticClimbScene({
      lengthM: 3200,
      eleAt: (d) => 200 + (d / 3200) * 240 + ((Math.round(d / 40) % 2 === 0) ? 0 : -4.2),
      riders: [
        { id: 'r1', name: '小晴', speedMps: 4.5, startOffsetS: 0 },
        { id: 'r2', name: '阿遠', speedMps: 4.0, startOffsetS: 20 },
      ],
    });
    const adapted = adaptRecapScene(noisyClimb);
    // 確認此測試路線的原始累加確實與 10 m 遲滯不同，測試具鑑別力
    const rawGain = adapted.totalRouteGainM;
    const hysteresisGain = map3dRouteGainAtDist(adapted, adapted.totalRouteDistM);
    expect(rawGain - hysteresisGain).toBeGreaterThan(20);

    const tl = buildPaintedTimeline(noisyClimb, 30, adapted);
    expect(tl.summitSpotlights).toHaveLength(1);
    const sp = tl.summitSpotlights![0]!;
    const track = computePaintedCameraTrack(adapted, tl);

    // 1. 同一車手於坡頂段每一格：HUD 計算出的 gainM / eleM 與主線 map3dRouteGainAtDist / sampleRouteElevationAtDist 完全一致
    for (const sl of sp.slots) {
      const targetId = sl.riders[0]!.riderId;
      for (let f = sl.startFrame; f < sl.endFrame; f += 5) {
        const cam = track[f]!;
        const r = cam.sceneRiders!.find((x) => x.id === targetId)!;
        expect(r.active).toBe(true);
        const hud = computeLeaderProgress(adapted, [r]);
        expect(hud.gainM).toBeCloseTo(map3dRouteGainAtDist(adapted, r.distM), 6);
        expect(hud.eleM).toBeCloseTo(sampleRouteElevationAtDist(adapted, r.distM)!, 6);
        expect(cam.pelotonGainM).toBeCloseTo(map3dRouteGainAtDist(adapted, r.distM), 6);
      }
    }

    // 2. 同一車手（r1）在主線進場前 → 坡頂段（r1 槽位）→ 離開坡頂後回主線，爬升與里程單調不倒退
    const beforeMainR1 = evaluateMap3dRidersAtVideoMs(
      adapted,
      tl,
      ((sp.outputStartFrame - 1) / 30) * 1000,
    ).find((x) => x.id === 'r1')!;
    const r1Slot = sp.slots.find((s) => s.riders.some((r) => r.riderId === 'r1'))!;
    const summitEndR1 = track[r1Slot.endFrame - 1]!.sceneRiders!.find((x) => x.id === 'r1')!;
    const afterMainR1 = evaluateMap3dRidersAtVideoMs(
      adapted,
      tl,
      (sp.outputEndFrame / 30) * 1000,
    ).find((x) => x.id === 'r1')!;

    expect(summitEndR1.totalGainM).toBeGreaterThanOrEqual(beforeMainR1.totalGainM - 1e-6);
    expect(afterMainR1.totalGainM).toBeCloseTo(beforeMainR1.totalGainM, 4);
    expect(Math.abs(summitEndR1.totalGainM - map3dRouteGainAtDist(adapted, summitEndR1.distM))).toBeLessThan(1e-6);
  });

  it('無爬坡路線（如平路河濱）的鏡頭軌跡與時間軸完全維持原樣', () => {
    const flat = makeSyntheticClimbScene({
      lengthM: 4800,
      eleAt: (d) => 8 + Math.sin(d / 400) * 3,
    });
    const adapted = adaptRecapScene(flat);
    const tl = buildPaintedTimeline(flat, 30, adapted);
    expect(tl.summitSpotlights ?? []).toHaveLength(0);
    expect(tl.baseTimeline).toBeUndefined();
    const track = computePaintedCameraTrack(adapted, tl);
    expect(track).toHaveLength(tl.finishEndFrame);
    expect(track.every((f) => f.summitSpotlight === undefined)).toBe(true);
  });

  it('坡頂段逐格每位加油民眾縮放值完全不變（僅完整顯示或隱藏），且主線非坡頂段行為不變', () => {
    const climb = makeSyntheticClimbScene({
      lengthM: 3200,
      eleAt: (d) => 200 + (d / 3200) * 260,
      riders: [
        { id: 'r1', name: '小晴', speedMps: 4.5, startOffsetS: 0 },
        { id: 'r2', name: '阿遠', speedMps: 4.1, startOffsetS: 25 },
        { id: 'r3', name: '小藍', speedMps: 3.8, startOffsetS: 50 },
      ],
    });
    const adapted = adaptRecapScene(climb);
    const tl = buildPaintedTimeline(climb, 30, adapted);
    expect(tl.summitSpotlights).toHaveLength(1);
    const sp = tl.summitSpotlights![0]!;
    const track = computePaintedCameraTrack(adapted, tl);
    const { spectators } = buildCheerCrowdPlacements(adapted);
    expect(spectators.length).toBeGreaterThan(0);

    // 1. 坡頂段逐格檢查：同一位民眾跨全部 3 個槽位、每一格的縮放值必須完全相等（不因車手位置而縮放）
    const firstCam = track[sp.outputStartFrame]!;
    const baseline = spectators.map((s) =>
      resolveCheerSpectatorScale(
        s,
        adapted,
        firstCam.position,
        null,
        firstCam.summitSpotlight,
      ),
    );
    // 每位民眾只能是 0（隱藏）或該動作的完整尺寸，不可出現半縮放中間值
    spectators.forEach((s, idx) => {
      const full = s.scale * (s.action === 'sign' ? 0.82 : 1);
      expect(baseline[idx] === 0 || Math.abs(baseline[idx]! - full) < 1e-9).toBe(true);
    });

    for (let f = sp.outputStartFrame; f < sp.outputEndFrame; f++) {
      const cam = track[f]!;
      expect(cam.summitSpotlight).toBeDefined();
      const lead = cam.sceneRiders?.find((r) => r.active);
      const subjectPos: readonly [number, number, number] | null = lead
        ? [lead.worldX, lead.worldY, lead.worldZ]
        : null;
      for (let i = 0; i < spectators.length; i++) {
        const s = spectators[i]!;
        const scale = resolveCheerSpectatorScale(s, adapted, cam.position, subjectPos, cam.summitSpotlight);
        expect(scale).toBe(baseline[i]);
      }
    }

    // 2. 非坡頂主線段：resolveCheerSpectatorScale 嚴格等同既有 s.scale * cheerVisibility
    const mainCam = track[Math.max(0, sp.outputStartFrame - 30)]!;
    expect(mainCam.summitSpotlight).toBeUndefined();
    const mainLead = mainCam.sceneRiders?.find((r) => r.active) ?? mainCam.trackingRiders?.[0];
    const mainSubj: readonly [number, number, number] | null = mainLead
      ? [mainLead.worldX, mainLead.worldY, mainLead.worldZ]
      : null;
    for (const s of spectators) {
      expect(resolveCheerSpectatorScale(s, adapted, mainCam.position, mainSubj, undefined)).toBeCloseTo(
        s.scale * cheerVisibility(s, mainCam.position, mainSubj),
        10,
      );
    }

    // 3. 舉牌視線若穿過終點木拱門彩旗區，坡頂段應回傳 0（隱藏，避免被彩旗遮住一半）
    const fin = adapted.finishPoint;
    const occludedSign = {
      ...spectators[0]!,
      id: 'occluded-sign',
      action: 'sign' as const,
      signText: 'Allez!',
      x: fin.x,
      y: fin.y,
      z: fin.z + 18,
      facingYaw: Math.PI,
      scale: 2.5,
    };
    const archTestCam: readonly [number, number, number] = [fin.x, fin.y + 8.5, fin.z - 18];
    expect(
      resolveSummitSpectatorVisibility(occludedSign, adapted, archTestCam, {
        anchorDistM: fin.distM,
        hasLandmark: false,
      }),
    ).toBe(0);
  });
});

it('selects a retraced crest once even when separated by a descent and a second climb', () => {
  const scene = makeSyntheticClimbScene({
    lengthM: 8000,
    eleAt: d => Math.min(d % 4000, 4000 - d % 4000) * 0.1,
  });
  expect(selectSummitCandidates(scene, adaptRecapScene(scene))).toHaveLength(2);
  for (const point of scene.route!) point.lat = 24.12 + Math.min(point.distM, 8000 - point.distM) / 111320;
  expect(selectSummitCandidates(scene, adaptRecapScene(scene))).toHaveLength(1);
});

describe('mergeContinuousClimbs（連續長坡合併通則）', () => {
  function piecewiseEle(knots: ReadonlyArray<readonly [number, number]>): (distM: number) => number {
    return (d: number) => {
      if (d <= knots[0]![0]) return knots[0]![1];
      for (let i = 1; i < knots.length; i++) {
        const [x0, y0] = knots[i - 1]!;
        const [x1, y1] = knots[i]!;
        if (d <= x1) {
          const t = (d - x0) / Math.max(1e-6, x1 - x0);
          return y0 + (y1 - y0) * t;
        }
      }
      return knots[knots.length - 1]![1];
    };
  }

  function buildPoints(lengthM: number, stepM: number, eleAt: (d: number) => number | null): RoutePoint[] {
    const pts: RoutePoint[] = [];
    for (let d = 0; d <= lengthM; d += stepM) {
      pts.push({
        lat: 23.4 + d / 111320,
        lng: 120.6,
        eleM: eleAt(d),
        distM: d,
        gradePct: 0,
      });
    }
    return pts;
  }

  it('長坡含多個 25–30 m 小下坑會合併成一座山並選到真正最高點，重新計算爬升與長度', () => {
    const eleAt = piecewiseEle([
      [0, 260],
      [2800, 438],
      [3100, 412], // 下切 26 m
      [4400, 510],
      [4600, 480], // 下切 30 m
      [7000, 740],
      [7300, 702], // 下切 38 m（超過 detectClimbs 10% 切段門檻，但仍在合併通則內）
      [10000, 938],
      [12000, 760],
    ]);
    const pts = buildPoints(12000, 50, eleAt);
    const raw = detectClimbs(pts).climbs;
    expect(raw.length).toBeGreaterThanOrEqual(4);

    const merged = mergeContinuousClimbs(raw, pts);
    expect(merged).toHaveLength(1);
    expect(merged[0]!.summitKm).toBeCloseTo(10.0, 1);
    expect(merged[0]!.summit.eleM).toBeCloseTo(938, 0);
    expect(merged[0]!.lengthM).toBeCloseTo(10000, -2);
    expect(merged[0]!.gainM).toBeCloseTo(678, -1);
    expect(merged[0]!.averageGradePct).toBeCloseTo((merged[0]!.gainM / merged[0]!.lengthM) * 100, 3);

    const scene = makeSyntheticClimbScene({ lengthM: 12000, eleAt });
    const candidates = selectSummitCandidates(scene, adaptRecapScene(scene));
    expect(candidates).toHaveLength(1);
    expect(candidates[0]!.summitDistM).toBeCloseTo(10000, -2);
    expect(candidates[0]!.eleM).toBeCloseTo(938, 0);
  });

  it('兩座真正分開的山（谷底深降或長間距）絕不合併', () => {
    // 情況 A：兩座山中間深降 120 m（即使間距 < 1500 m）
    const deepValley = piecewiseEle([
      [0, 120],
      [3000, 340],
      [4100, 220], // 下切 120 m > 55 m
      [7500, 520],
      [8500, 400],
    ]);
    const ptsDeep = buildPoints(8500, 50, deepValley);
    const rawDeep = detectClimbs(ptsDeep).climbs;
    expect(rawDeep).toHaveLength(2);
    expect(mergeContinuousClimbs(rawDeep, ptsDeep)).toHaveLength(2);

    // 情況 B：兩座山中間下切雖只有 35 m，但平路谷地長 2600 m（> 1500 m）
    const wideValley = piecewiseEle([
      [0, 100],
      [3000, 340],
      [5600, 305], // gap = 2600 m > 1500 m
      [8600, 580],
    ]);
    const ptsWide = buildPoints(8600, 50, wideValley);
    const rawWide = detectClimbs(ptsWide).climbs;
    expect(rawWide).toHaveLength(2);
    expect(mergeContinuousClimbs(rawWide, ptsWide)).toHaveLength(2);
  });

  it('中間缺海拔（eleM: null）絕不跨缺口合併', () => {
    const baseEle = piecewiseEle([
      [0, 200],
      [2500, 400],
      [2800, 378], // 下切僅 22 m、間距 300 m（原本會合併）
      [5500, 620],
    ]);
    const ptsWithGap = buildPoints(5500, 50, (d) => (d >= 2600 && d <= 2700 ? null : baseEle(d)));
    const raw = detectClimbs(ptsWithGap).climbs;
    expect(raw).toHaveLength(2);
    const merged = mergeContinuousClimbs(raw, ptsWithGap);
    expect(merged).toHaveLength(2);
  });

  it('單坡路線（劍南路 ~135 m 等級）維持原坡頂選擇不退步', () => {
    const jiannan = piecewiseEle([
      [0, 25],
      [2200, 160], // gain 135 m, avg 6.1%
      [3500, 40],
    ]);
    const scene = makeSyntheticClimbScene({ lengthM: 3500, eleAt: jiannan });
    const candidates = selectSummitCandidates(scene, adaptRecapScene(scene));
    expect(candidates).toHaveLength(1);
    expect(candidates[0]!.summitDistM).toBeCloseTo(2200, -2);
    expect(candidates[0]!.eleM).toBeCloseTo(160, 0);
  });
});
