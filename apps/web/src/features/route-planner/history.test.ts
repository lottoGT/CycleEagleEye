import { describe, expect, it } from 'vitest';
import type { RoutePoint } from '@cgel/shared';
import {
  addMarker,
  addPin,
  initHistory,
  insertPin,
  markerDisplayNames,
  moveMarker,
  movePin,
  pinLabel,
  projectMarkers,
  pushHistory,
  redo,
  removeMarker,
  removePin,
  renameMarker,
  reversePins,
  undo,
  type EditorSnapshot,
} from './history.js';

const P = (n: number) => ({ lat: 24 + n / 100, lng: 121 });
const snap = (n: number): EditorSnapshot => ({ waypoints: [P(n)], profile: 'fastbike', plan: null });

describe('history', () => {
  it('undoes and redoes, and a new edit clears the redo stack', () => {
    let h = initHistory(snap(0));
    h = pushHistory(h, snap(1));
    h = pushHistory(h, snap(2));
    h = undo(h);
    expect(h.present).toEqual(snap(1));
    h = redo(h);
    expect(h.present).toEqual(snap(2));
    h = undo(undo(h));
    expect(h.present).toEqual(snap(0));
    expect(undo(h)).toBe(h);
    h = pushHistory(h, snap(9));
    expect(h.future).toEqual([]);
    expect(redo(h)).toBe(h);
  });
});

describe('pin edits', () => {
  const wps = [P(0), P(1), P(2), P(3)];

  it('adding a pin only affects the new leg', () => {
    expect(addPin([], P(0)).affectedLegs).toEqual([]);
    const e = addPin(wps, P(4));
    expect(e.waypoints).toHaveLength(5);
    expect(e.affectedLegs).toEqual([3]);
  });

  it('moving a pin affects the two adjacent legs', () => {
    expect(movePin(wps, 0, P(9)).affectedLegs).toEqual([0]);
    expect(movePin(wps, 2, P(9)).affectedLegs).toEqual([1, 2]);
    expect(movePin(wps, 3, P(9)).affectedLegs).toEqual([2]);
    expect(movePin(wps, 2, P(9)).waypoints[2]).toEqual(P(9));
  });

  it('inserting splits a leg', () => {
    const e = insertPin(wps, 1, P(1.5));
    expect(e.waypoints.map((w) => w.lat)).toEqual([24, 24.01, 24.015, 24.02, 24.03]);
    expect(e.affectedLegs).toEqual([1, 2]);
  });

  it('removing a middle pin joins its neighbours', () => {
    const e = removePin(wps, 1);
    expect(e.waypoints).toEqual([P(0), P(2), P(3)]);
    expect(e.affectedLegs).toEqual([0]);
    expect(removePin(wps, 0).affectedLegs).toEqual([]);
    expect(removePin(wps, 3).affectedLegs).toEqual([]);
  });

  it('reverses pins', () => {
    expect(reversePins(wps).waypoints).toEqual([P(3), P(2), P(1), P(0)]);
  });

  it('labels start, via and end', () => {
    expect([0, 1, 2, 3].map((i) => pinLabel(i, 4))).toEqual(['起', '1', '2', '終']);
    expect(pinLabel(0, 1)).toBe('起');
  });
});

describe('route markers', () => {
  const mLngAt24 = 111_320 * Math.cos((24 * Math.PI) / 180);
  const pts: RoutePoint[] = [
    { lat: 24, lng: 121, eleM: 100, distM: 0, gradePct: 0 },
    { lat: 24.01, lng: 121, eleM: 150, distM: 1113.2, gradePct: 4.5 },
  ];

  it('adds up to 10 markers, moves, renames, removes, projects 200 m threshold and assigns fallback names', () => {
    let list = addMarker([], 'kom', { lat: 24.008, lng: 121 }, 'm1');
    list = addMarker(list, 'kom', { lat: 24.002, lng: 121 + 120 / mLngAt24 }, 'm2', '大坑口');
    list = addMarker(list, 'sprint', { lat: 24.005, lng: 121 + 250 / mLngAt24 }, 'm3');
    const projected = projectMarkers(pts, list);

    // m2 在約 223 m 處、m1 在約 891 m 處；m3 離路線 250 m > 200 m 為 null
    expect(projected.find((m) => m.id === 'm1')!.distM).toBeGreaterThan(850);
    expect(projected.find((m) => m.id === 'm2')!.distM).toBeGreaterThan(200);
    expect(projected.find((m) => m.id === 'm3')!.distM).toBeNull();

    const names = markerDisplayNames(projected);
    // m2 里程在 m1 前面，所以 m1 自動編號為「登山王 2」；m3 為「衝刺 1」
    expect(names.get('m2')).toBe('大坑口');
    expect(names.get('m1')).toBe('登山王 2');
    expect(names.get('m3')).toBe('衝刺 1');

    // 拖移 m3 回到路線上後變有里程
    const moved = projectMarkers(pts, moveMarker(list, 'm3', { lat: 24.005, lng: 121 }));
    expect(moved.find((m) => m.id === 'm3')!.distM).toBeGreaterThan(500);

    const renamed = renameMarker(list, 'm1', '  風櫃嘴涼亭  ');
    expect(renamed.find((m) => m.id === 'm1')!.name).toBe('風櫃嘴涼亭');
    expect(removeMarker(renamed, 'm2').map((m) => m.id)).toEqual(['m1', 'm3']);

    // 上限 10 個
    let full = list;
    for (let i = 4; i <= 12; i++) {
      full = addMarker(full, 'sprint', { lat: 24, lng: 121 }, `m${i}`);
    }
    expect(full).toHaveLength(10);
  });
});
