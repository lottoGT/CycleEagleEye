import { describe, expect, it } from 'vitest';
import type { RoutePoint, RouteTrafficSegment } from '@cgel/shared';
import {
  INTEL_CHAT_HEIGHT_DEFAULT_PX,
  INTEL_CHAT_HEIGHT_MAX_PX,
  INTEL_CHAT_HEIGHT_MIN_PX,
  INTEL_CHAT_HEIGHT_STORAGE_KEY,
  INTEL_MOBILE_TAB_ORDER,
  INTEL_PANEL_ORDER,
  INTEL_SIDEBAR_MAX_PX,
  INTEL_SIDEBAR_MIN_PX,
  clampChatPanelHeight,
  clampSidebarWidth,
  defaultSidebarWidth,
  loadChatPanelHeight,
  loadCollapsedPanels,
  loadSidebarCollapsed,
  loadSidebarWidth,
  resolveIntelLayoutMode,
  resolveMobileActiveTab,
  resolveRoadAlertFocusPoint,
  saveChatPanelHeight,
  saveCollapsedPanels,
  saveSidebarCollapsed,
  saveSidebarWidth,
  summarizeTrafficByStatus,
  togglePanelCollapsed,
} from './intelDashboard.js';

function makeStorage(initial: Record<string, string> = {}) {
  const map = new Map<string, string>(Object.entries(initial));
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
  };
}

function makeRoutePoints(totalKm = 10): RoutePoint[] {
  const pts: RoutePoint[] = [];
  for (let km = 0; km <= totalKm; km++) {
    pts.push({
      lat: 23.5 + km * 0.009,
      lng: 120.88,
      eleM: 300 + km * 100,
      distM: km * 1000,
      gradePct: 5,
    });
  }
  return pts;
}

describe('intelDashboard layout & splitter', () => {
  it('resolves desktop at >= 1100px and stacked below 1100px', () => {
    expect(resolveIntelLayoutMode(1440)).toBe('desktop');
    expect(resolveIntelLayoutMode(1100)).toBe('desktop');
    expect(resolveIntelLayoutMode(1099)).toBe('stacked');
    expect(resolveIntelLayoutMode(768)).toBe('stacked');
    expect(resolveIntelLayoutMode(390)).toBe('stacked');
  });

  it('clamps sidebar width between 360px and 760px and computes ~38% default', () => {
    expect(clampSidebarWidth(100, 1440)).toBe(INTEL_SIDEBAR_MIN_PX);
    expect(clampSidebarWidth(900, 1440)).toBe(INTEL_SIDEBAR_MAX_PX);
    expect(clampSidebarWidth(560, 1440)).toBe(560);
    expect(defaultSidebarWidth(1440)).toBe(Math.round(1440 * 0.38));
    expect(defaultSidebarWidth(800)).toBe(INTEL_SIDEBAR_MIN_PX);
  });

  it('persists sidebar width and collapsed state in storage', () => {
    const storage = makeStorage();
    expect(loadSidebarWidth(1440, storage)).toBe(Math.round(1440 * 0.38));
    saveSidebarWidth(620, storage);
    expect(loadSidebarWidth(1440, storage)).toBe(620);

    // Clamps out-of-range stored values
    saveSidebarWidth(9999, storage);
    expect(loadSidebarWidth(1440, storage)).toBe(INTEL_SIDEBAR_MAX_PX);

    expect(loadSidebarCollapsed(storage)).toBe(false);
    saveSidebarCollapsed(true, storage);
    expect(loadSidebarCollapsed(storage)).toBe(true);
  });

  it('clamps and persists desktop chat panel height in storage', () => {
    expect(clampChatPanelHeight(50)).toBe(INTEL_CHAT_HEIGHT_MIN_PX);
    expect(clampChatPanelHeight(2000)).toBe(INTEL_CHAT_HEIGHT_MAX_PX);
    expect(clampChatPanelHeight(480.4)).toBe(480);
    expect(clampChatPanelHeight(Number.NaN)).toBe(INTEL_CHAT_HEIGHT_DEFAULT_PX);
    expect(clampChatPanelHeight(-10)).toBe(INTEL_CHAT_HEIGHT_DEFAULT_PX);

    const storage = makeStorage();
    expect(loadChatPanelHeight(storage)).toBe(INTEL_CHAT_HEIGHT_DEFAULT_PX);
    saveChatPanelHeight(520, storage);
    expect(storage.getItem(INTEL_CHAT_HEIGHT_STORAGE_KEY)).toBe('520');
    expect(loadChatPanelHeight(storage)).toBe(520);

    saveChatPanelHeight(9999, storage);
    expect(loadChatPanelHeight(storage)).toBe(INTEL_CHAT_HEIGHT_MAX_PX);
  });
});

describe('intelDashboard panel order & collapse state', () => {
  it('defines configured panel orders for spectator and preview', () => {
    expect(INTEL_PANEL_ORDER.spectator).toEqual([
      'ranking',
      'roadAlerts',
      'cctv',
      'traffic',
      'weather',
      'chat',
    ]);
    expect(INTEL_PANEL_ORDER.preview).toEqual(['roadAlerts', 'cctv', 'traffic', 'weather']);
    expect(INTEL_MOBILE_TAB_ORDER.spectator).toEqual([
      'chat',
      'ranking',
      'roadAlerts',
      'cctv',
      'traffic',
    ]);
    expect(INTEL_MOBILE_TAB_ORDER.preview).toEqual(['roadAlerts', 'cctv', 'traffic', 'weather']);
  });

  it('toggles, saves, and loads collapsed panels cleanly per surface', () => {
    const storage = makeStorage();
    expect(loadCollapsedPanels('spectator', storage).size).toBe(0);

    let collapsed = loadCollapsedPanels('spectator', storage);
    collapsed = togglePanelCollapsed(collapsed, 'weather');
    collapsed = togglePanelCollapsed(collapsed, 'traffic');
    saveCollapsedPanels('spectator', collapsed, storage);

    const reloaded = loadCollapsedPanels('spectator', storage);
    expect(reloaded.has('weather')).toBe(true);
    expect(reloaded.has('traffic')).toBe(true);
    expect(reloaded.has('roadAlerts')).toBe(false);

    // Ignores unknown/corrupted panel IDs
    const dirty = makeStorage({
      'cgel.intel.collapsedPanels.preview': JSON.stringify(['roadAlerts', 'ranking', 'invalid']),
    });
    const previewCollapsed = loadCollapsedPanels('preview', dirty);
    expect(previewCollapsed.has('roadAlerts')).toBe(true);
    expect(previewCollapsed.has('ranking')).toBe(false);
  });

  it('resolves valid mobile active tab fallback', () => {
    expect(resolveMobileActiveTab('spectator', 'roadAlerts')).toBe('roadAlerts');
    expect(resolveMobileActiveTab('preview', 'ranking')).toBe('roadAlerts');
    expect(resolveMobileActiveTab('spectator', null)).toBe('chat');
  });
});

describe('summarizeTrafficByStatus', () => {
  it('computes exact km and percentage for every status using same-direction priority', () => {
    const pts = makeRoutePoints(10); // 10 km
    const segments: RouteTrafficSegment[] = [
      {
        startDistM: 0,
        endDistM: 4000,
        status: 'flowing',
        speedKmh: 58,
        volumePerMin: null,
        direction: 'same',
        source: 'live_section',
        updatedAt: null,
      },
      {
        startDistM: 4000,
        endDistM: 6500,
        status: 'busy',
        speedKmh: 34,
        volumePerMin: null,
        direction: 'same',
        source: 'live_section',
        updatedAt: null,
      },
      {
        startDistM: 6500,
        endDistM: 7500,
        status: 'congested',
        speedKmh: 15,
        volumePerMin: null,
        direction: 'opposite',
        source: 'live_section',
        updatedAt: null,
      },
      {
        startDistM: 7500,
        endDistM: 8500,
        status: 'closed',
        speedKmh: 0,
        volumePerMin: null,
        direction: 'same',
        source: 'live_section',
        updatedAt: null,
      },
    ];

    const summary = summarizeTrafficByStatus(pts, segments);
    expect(summary.totalKm).toBeCloseTo(10, 4);
    expect(summary.hasActiveData).toBe(true);

    const byStatus = new Map(summary.items.map((item) => [item.status, item]));
    expect(byStatus.get('flowing')?.km).toBeCloseTo(4.0, 3);
    expect(byStatus.get('busy')?.km).toBeCloseTo(2.5, 3);
    expect(byStatus.get('congested')?.km).toBeCloseTo(1.0, 3);
    expect(byStatus.get('closed')?.km).toBeCloseTo(1.0, 3);
    expect(byStatus.get('no_data')?.km).toBeCloseTo(1.5, 3);

    const pctSum = summary.items.reduce((acc, i) => acc + i.pct, 0);
    expect(pctSum).toBeCloseTo(100, 4);
  });

  it('reports hasActiveData=false when all segments are no_data or empty', () => {
    const pts = makeRoutePoints(5);
    const summary = summarizeTrafficByStatus(pts, []);
    expect(summary.totalKm).toBeCloseTo(5, 4);
    expect(summary.hasActiveData).toBe(false);
    expect(summary.items.find((i) => i.status === 'no_data')?.pct).toBeCloseTo(100, 4);
  });
});

describe('resolveRoadAlertFocusPoint', () => {
  it('picks midpoint and range for corridor alerts, route point for km alerts, and lat/lng fallback', () => {
    const pts = makeRoutePoints(10);
    const corridor = resolveRoadAlertFocusPoint(
      { routeKm: 2, routeEndKm: 6, lat: 23.5, lng: 120.88 },
      pts,
    );
    expect(corridor).not.toBeNull();
    expect(corridor!.lat).toBeCloseTo(23.5 + 4 * 0.009, 4);
    expect(corridor!.rangeM).toBeGreaterThanOrEqual(4000);

    const kmPoint = resolveRoadAlertFocusPoint(
      { routeKm: 3, routeEndKm: null, lat: null, lng: null },
      pts,
    );
    expect(kmPoint).toEqual({ lat: 23.5 + 3 * 0.009, lng: 120.88, rangeM: 1200 });

    const latLngOnly = resolveRoadAlertFocusPoint(
      { routeKm: null, routeEndKm: null, lat: 24.1, lng: 121.2 },
      pts,
    );
    expect(latLngOnly).toEqual({ lat: 24.1, lng: 121.2, rangeM: 1200 });

    const unlocated = resolveRoadAlertFocusPoint(
      { routeKm: null, routeEndKm: null, lat: null, lng: null },
      pts,
    );
    expect(unlocated).toBeNull();
  });
});
