import { describe, expect, it } from 'vitest';
import type { RoutePoint } from '@cgel/shared';
import { groupFollowOptions, matchGroup, resolveCamera, resolveSpectatorCamera, toggleAll, toggleGroup, toggleRider, toViewerRiders } from './camera.js';
import { group, rider, snapshot, state } from './fixtures.js';

const snap = snapshot({
  riders: [rider('a', { color: '#ff0000', name: '小明' }), rider('b', { color: '#00ff00' }), rider('c'), rider('z')],
  states: [
    state('a', { rank: 1, routeDistM: 500, headingDeg: 10 }),
    state('b', { rank: 2, routeDistM: 100, online: false, headingDeg: 20 }),
    state('c', { rank: null, routeDistM: null, headingDeg: 30 }),
  ],
  groups: [group('g1', ['a'], { label: '領先集團' }), group('g2', ['c'], { label: '主集團' })],
});

describe('matchGroup', () => {
  it('picks the group with the most shared members', () => {
    const groups = [group('g1', ['a', 'b']), group('g2', ['c', 'd', 'e'])];
    expect(matchGroup(groups, ['b', 'c', 'd'])?.id).toBe('g2');
    expect(matchGroup(groups, ['x'])).toBeNull();
  });
});

describe('resolveCamera', () => {
  it('auto follows the director shot, keeping only riders with a position', () => {
    const t = resolveCamera({ kind: 'auto' }, snap, { riderIds: ['z', 'a', 'b'], label: '領先集團', groupIndex: 0 });
    // 集團最前面那位是鏡頭焦點
    expect(t).toEqual({ followIds: ['a', 'b'], caption: '自動導播・領先集團', highlightIds: ['a'] });
  });

  it('auto without groups frames everyone with a position', () => {
    expect(resolveCamera({ kind: 'auto' }, snap, null).followIds).toEqual(['a', 'b', 'c']);
    expect(resolveCamera({ kind: 'auto' }, null, null)).toMatchObject({ followIds: [], caption: '自動導播' });
  });

  it('rider mode follows that rider by name', () => {
    expect(resolveCamera({ kind: 'rider', riderId: 'a' }, snap, null)).toEqual({
      followIds: ['a'],
      caption: '跟隨・小明',
      highlightIds: ['a'],
    });
  });

  it('group mode tracks the group by members and uses its current label', () => {
    const t = resolveCamera({ kind: 'group', riderIds: ['c', 'q'], label: '舊名' }, snap, null);
    expect(t).toMatchObject({ followIds: ['c'], caption: '跟隨・主集團' });
  });

  it('free mode does not follow anything', () => {
    expect(resolveCamera({ kind: 'free' }, snap, null)).toMatchObject({ followIds: [], caption: '自由視角' });
  });

  it('all mode frames every positioned rider and toggles back to auto', () => {
    expect(resolveCamera({ kind: 'all' }, snap, { riderIds: ['a'], label: '領先集團', groupIndex: 0 })).toEqual({
      followIds: ['a', 'b', 'c'],
      caption: '看全部・全場',
      highlightIds: ['a'],
    });
    const m = toggleAll({ kind: 'auto' });
    expect(m).toEqual({ kind: 'all' });
    expect(toggleAll(m)).toEqual({ kind: 'auto' });
  });
});

describe('resolveSpectatorCamera', () => {
  const finish = { lat: 24.056, lng: 121.162 };

  it('活動結束未重播時空拍環繞終點，進入重播開頭立刻關閉 smoothRetarget 並只跟有位置的車手', () => {
    const endedPlan = resolveSpectatorCamera({
      mode: { kind: 'auto' },
      snapshot: snap,
      directorShot: null,
      replaying: false,
      ended: true,
      finish,
    });
    expect(endedPlan).toEqual({
      followIds: [],
      caption: '終點・空拍環繞',
      highlightIds: [],
      orbit: finish,
      smoothRetarget: true,
    });

    // 重播第一筆紀錄只有 1 位車手有位置、其餘 8 位尚未回報位置
    const firstFrameSnap = snapshot({
      riders: [rider('alex'), rider('r2'), rider('r3')],
      states: [state('alex', { rank: 1, routeDistM: 120 })],
      groups: [group('g1', ['alex'], { label: '領先集團' })],
    });
    const replayPlan = resolveSpectatorCamera({
      mode: { kind: 'auto' },
      snapshot: firstFrameSnap,
      directorShot: null,
      replaying: true,
      ended: true,
      finish,
    });
    expect(replayPlan).toEqual({
      followIds: ['alex'],
      caption: '重播・全場',
      highlightIds: ['alex'],
      orbit: null,
      smoothRetarget: false,
    });
  });

  it('重播有多位車手時只框住有位置的車手，名次互換時 followIds 順序保持穩定、highlightIds 跟著換領先者', () => {
    const before = snapshot({
      riders: [rider('r1'), rider('r2'), rider('unreported')],
      states: [state('r2', { rank: 1, routeDistM: 300 }), state('r1', { rank: 2, routeDistM: 250 })],
    });
    const after = snapshot({
      riders: [rider('r1'), rider('r2'), rider('unreported')],
      states: [state('r1', { rank: 1, routeDistM: 340 }), state('r2', { rank: 2, routeDistM: 320 })],
    });
    const p1 = resolveSpectatorCamera({
      mode: { kind: 'auto' },
      snapshot: before,
      directorShot: null,
      replaying: true,
      ended: true,
      finish,
    });
    const p2 = resolveSpectatorCamera({
      mode: { kind: 'auto' },
      snapshot: after,
      directorShot: null,
      replaying: true,
      ended: true,
      finish,
    });
    expect(p1.followIds).toEqual(['r1', 'r2']);
    expect(p2.followIds).toEqual(['r1', 'r2']);
    expect(p1.highlightIds).toEqual(['r2']);
    expect(p2.highlightIds).toEqual(['r1']);
    expect(p1.smoothRetarget).toBe(false);
  });

  it('直播模式維持 smoothRetarget 與自動導播鏡頭', () => {
    const livePlan = resolveSpectatorCamera({
      mode: { kind: 'auto' },
      snapshot: snap,
      directorShot: { riderIds: ['b', 'a'], label: '領先集團', groupIndex: 0 },
      replaying: false,
      ended: false,
      finish,
    });
    expect(livePlan).toEqual({
      followIds: ['a', 'b'],
      caption: '自動導播・領先集團',
      highlightIds: ['b'],
      orbit: null,
      smoothRetarget: true,
    });
  });
});

describe('toggles', () => {
  it('clicking the same rider twice returns to auto', () => {
    const m = toggleRider({ kind: 'auto' }, 'a');
    expect(m).toEqual({ kind: 'rider', riderId: 'a' });
    expect(toggleRider(m, 'a')).toEqual({ kind: 'auto' });
    expect(toggleRider(m, 'b')).toEqual({ kind: 'rider', riderId: 'b' });
  });

  it('clicking the same group twice returns to auto', () => {
    const g = group('g2', ['c', 'd'], { label: '主集團' });
    const m = toggleGroup({ kind: 'auto' }, g);
    expect(m).toEqual({ kind: 'group', riderIds: ['c', 'd'], label: '主集團' });
    expect(toggleGroup(m, group('g3', ['d', 'e']))).toEqual({ kind: 'auto' });
    expect(toggleGroup(m, group('g1', ['a']))).toMatchObject({ kind: 'group', riderIds: ['a'] });
  });
});

describe('toViewerRiders', () => {
  const route: RoutePoint[] = [
    { lat: 24, lng: 121, eleM: null, distM: 0, gradePct: 0 },
    { lat: 24.01, lng: 121, eleM: null, distM: 1112, gradePct: 0 },
  ];

  it('uses the rider color, dims offline riders, labels all riders in a small field', () => {
    const out = toViewerRiders(snap, null, new Set(['a']));
    expect(out.map((r) => r.id)).toEqual(['a', 'b', 'c']);
    expect(out[0]).toMatchObject({ color: '#ff0000', label: '小明', online: true, headingDeg: 10 });
    expect(out[1]).toMatchObject({ color: '#00ff00', label: 'B', online: false });
  });

  it('少人時全員標示即時數據，到期時清掉舊值', () => {
    const live = snapshot({
      riders: [rider('a'), rider('b'), rider('c')],
      states: [
        state('a', { speedKph: 32, powerW: 210 }),
        state('b', { speedKph: 28 }),
        state('c', { speedKph: 30, powerW: 180 }),
      ],
    });
    const labels = new Set(['a', 'b']);
    expect(toViewerRiders(live, null, labels).map((r) => r.label)).toEqual(['A\n32 km/h · 210 W', 'B\n28 km/h', 'C\n30 km/h · 180 W']);
    expect(toViewerRiders(live, null, labels, true).map((r) => r.label)).toEqual(['A', 'B', 'C']);
  });

  it('prefers the route heading when the rider is on the route', () => {
    const out = toViewerRiders(snap, route);
    expect(out[0]!.headingDeg).toBeCloseTo(0, 0); // 路線正北
    expect(out[2]!.headingDeg).toBe(30); // 不在路線上，用回報的方向
    // 位置不吸附到路線
    expect(out[0]).toMatchObject({ lat: 24, lng: 121 });
  });
});

it('uses only the approved server-time marker and leaves the replay source intact', () => {
  const fix = state('a', { speedKph: 36, headingDeg: 90 });
  const approved = { ...fix, displayPosition: { lat: 24, lng: 121.001, routeDistM: null } };
  const live = snapshot({ serverTime: 9000, riders: [rider('a')], states: [approved] });
  expect(toViewerRiders(live, null)[0]?.lng).toBe(121.001);
  expect(toViewerRiders({ ...live, states: [fix] }, null)[0]?.lng).toBe(121);
  expect(toViewerRiders({ ...live, status: 'ended' }, null)[0]?.lng).toBe(121);
  expect(live.states[0]?.lng).toBe(121);
});

it('shows all six labels, then only podium, focus and stars', () => {
  const ids = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];
  const labels = (n: number) => toViewerRiders(snapshot({
    riders: ids.map(id => rider(id)), states: ids.slice(0, n).map((id, i) => state(id, { rank: i + 1 })),
  }), null, new Set(['e', 'g'])).filter(r => r.label).map(r => r.id);
  expect(labels(6)).toEqual(ids.slice(0, 6));
  expect(labels(7)).toEqual(['a', 'b', 'c', 'e', 'g']);
});

it('widens automatic group framing with speed and leaves individual follow alone', () => {
  const base = { rangeM: 650, pitchDeg: -30 };
  const fast = snapshot({ states: [state('a', { speedKph: 48 })] });
  expect(groupFollowOptions(base, { kind: 'auto' }, ['a'], snap).rangeM).toBe(900);
  expect(groupFollowOptions(base, { kind: 'auto' }, ['a'], fast).rangeM).toBe(1400);
  expect(groupFollowOptions(base, { kind: 'rider', riderId: 'a' }, ['a'], fast)).toBe(base);
});
