import { describe, expect, it } from 'vitest';
import type { RecapScene } from '@cgel/shared';
import { YANGMINGSHAN_SCENE_FIXTURE } from '../painted/fixtures/yangmingshanScene.js';
import { adaptRecapScene } from '../painted/sceneAdapter.js';
import { buildLocalRiderTrails } from './cometTrails.js';
import { evaluateMap3dRidersAtVideoMs } from './riderStates.js';
import { buildMap3dTimeline } from './uniformTimeline.js';
import { boardGap, rankBoard } from './leaderboard.js';
import { adaptMap3dScene, boardRiderAt, raceTracks } from './raceProgress.js';

const point = (t: number, metres: number, north = 0) => ({
  t: t * 1000, lat: 25 + north / 111_000, lng: 121 + metres / 100_800, distM: null,
});
const scene: RecapScene = {
  ...YANGMINGSHAN_SCENE_FIXTURE,
  route: [0, 500, 1000, 1500, 2000].map(d => ({ ...point(0, d), distM: d, eleM: 10 })),
  terrain: null,
  cuts: [],
  riders: ['leader', 'guest', 'lost'].map(id => ({ id, name: id, color: '#fff' })),
  tracks: [
    { riderId: 'leader', points: [point(0, 0), point(60, 500), point(120, 1000), point(240, 1000), point(360, 2000)] },
    { riderId: 'guest', points: [point(0, 0), point(60, 500), point(90, 1000), point(240, 1000), point(300, 2000), point(320, 1800)] },
    { riderId: 'lost', points: [point(0, 0), point(60, 500), point(120, 1000, 500), point(180, 1950, 500)] },
  ],
};

describe('自由騎使用同一條推導路線排名與計時', () => {
  const tracks = raceTracks(adaptMap3dScene(scene, 'leader', true), true);
  const state = (id: string, t: number) => boardRiderAt(tracks.get(id)!, t * 1000, true, false);

  it('集結時先到的人等待，同位置秒差為零，之後依實際通過終點次序排名', () => {
    const leader = state('leader', 200);
    const guest = state('guest', 200);
    expect(leader.distM).toBeCloseTo(1000);
    expect(guest.distM).toBeCloseTo(1000);
    expect(boardGap({ leader: guest, rider: leader, leaderTrack: tracks.get('guest')!.track.points, nowMs: 200_000 })).toEqual({ kind: 'time', ms: 0 });
    expect(state('guest', 330).finishedAtMs).toBeCloseTo(299_700);
    expect(state('leader', 330).finishedAtMs).toBeNull();
    expect(rankBoard([...tracks.keys()].map(id => state(id, 360)), [])).toEqual(['guest', 'leader', 'lost']);
  });

  it('繞遠且中斷只保留最後投影，等到終點段才列為未完成', () => {
    expect(state('lost', 150).incomplete).toBe(false);
    const lost = tracks.get('lost')!;
    expect(state('lost', 181).incomplete).toBe(false);
    expect(boardRiderAt(lost, 360_000, false, false)).toMatchObject({ active: false, incomplete: false });
    const final = boardRiderAt(lost, 360_000, false, true);
    expect(final).toMatchObject({ active: true, incomplete: true, finishedAtMs: null });
    expect(final.distM).toBeCloseTo(500);
  });

  it('終點段前一格，平滑後的阿山光點已經在推導終點', () => {
    const adapted = adaptMap3dScene(scene, 'leader', true);
    const tl = buildMap3dTimeline(scene, 30, adapted, { freeRide: true, leaderRiderId: 'leader' });
    const points = scene.tracks[0]!.points.map(p => ({ ...p, distM: (p.lng - 121) * 100_800 }));
    const [trail] = buildLocalRiderTrails([{ riderId: 'leader', segments: [points] }], scene.riders, adapted);
    const finish = tl.segments.find(s => s.kind === 'finish')!;
    const [last] = evaluateMap3dRidersAtVideoMs(adapted, tl, (finish.startFrame - 1) * 1000 / 30, 1, {
      localTrailsById: new Map([['leader', trail!]]), heightAt: () => 0,
    });
    expect(last!.worldX).toBeCloseTo(adapted.finishPoint.x);
    expect(last!.worldZ).toBeCloseTo(adapted.finishPoint.z);
  });

  it('有路線活動保留原始里程與既有的場景轉換', () => {
    const adapted = adaptMap3dScene(YANGMINGSHAN_SCENE_FIXTURE, null, false);
    expect(adapted.riders).toEqual(adaptRecapScene(YANGMINGSHAN_SCENE_FIXTURE).riders);
  });
});

describe('以公開軌跡的共同計時線判定完賽', () => {
  it.each([true, false])('各自遮掉尾端 300 m，保留取樣誤差及真正中斷者（freeRide=%s）', freeRide => {
    // 真實終點 2 km。自由騎的推導路線也已遮掉領騎人的尾段。
    const total = freeRide ? 1700 : 2000;
    const masked = {
      ...scene,
      route: [0, 500, 1000, total].map(d => ({ ...point(0, d), distM: d, eleM: 10 })),
      tracks: scene.riders.map(({ id }, i) => ({
        riderId: id,
        points: [0, 500, [1700, 1658, 800][i]!].map((d, j) => ({
          ...point(j * (i === 1 ? 50 : 60), d), distM: freeRide ? null : d,
        })),
      })),
    };
    const adapted = adaptMap3dScene(masked, 'leader', freeRide);
    const { standings } = buildMap3dTimeline(masked, 30, adapted, { freeRide, privacyEndpointM: 300 });
    const guest = standings.get('guest')!;
    const leader = standings.get('leader')!;
    expect(guest.arrivalMs).toBeCloseTo(50_000 + (1653 - 500) / (1658 - 500) * 50_000);
    expect(leader.arrivalMs).toBeCloseTo(60_000 + (1653 - 500) / (1700 - 500) * 60_000);
    expect(standings.get('lost')!.arrivalMs).toBeNull();
    expect(guest.track.points.at(-1)!.distM).toBeCloseTo(1658);
    if (freeRide) expect(raceTracks(adapted, true, 0).get('guest')!.arrivalMs).toBeNull();
  });

  it.each([true, false])('自訂遮罩超過 500 m 時，仍依活動設定判定（freeRide=%s）', freeRide => {
    const adapted = adaptMap3dScene(scene, 'leader', true);
    const guest = adapted.riders.find(r => r.riderId === 'guest')!;
    guest.points = guest.points.slice(0, 4);
    guest.points.at(-1)!.distM = 1160;
    expect(raceTracks(adapted, freeRide).get('guest')!.arrivalMs).toBeNull();
    expect(raceTracks(adapted, freeRide, 800).get('guest')!.arrivalMs).not.toBeNull();
    expect(raceTracks(adapted, freeRide, 800).get('lost')!.arrivalMs).toBeNull();
  });
});
