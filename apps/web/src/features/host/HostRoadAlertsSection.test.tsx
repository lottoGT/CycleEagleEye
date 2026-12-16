import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { ROAD_ALERTS_ATTRIBUTION, type RoadAlert, type RouteRoadAlertsResponse } from '@cgel/shared';
import {
  HOST_ROAD_ALERTS_COLLAPSED_KEY,
  HostRoadAlertsSection,
  loadHostRoadAlertsCollapsed,
  saveHostRoadAlertsCollapsed,
  summarizeHostRoadAlerts,
} from './HostRoadAlertsSection.js';

const taipei = (iso: string) => Date.parse(`${iso}+08:00`);

const prohibitedNightAlert: RoadAlert = {
  id: 'fixed-t21-night',
  kind: 'fixed',
  road: '台21線',
  mileageRange: '110K–144K',
  title: '台21線夜間封閉',
  description: '每日 17:30 至翌日 07:00 夜間封閉。',
  schedule: {
    kind: 'daily_window',
    dailyWindows: [{ start: '17:30', end: '07:00' }],
    summary: '每日 17:30–07:00',
  },
  affectsBicycle: true,
  bicycleImpact: 'prohibited',
  bicycleNote: '禁止自行車通行',
  officialUrl: 'https://168.thb.gov.tw/',
  source: 'fixed_table',
  lastVerified: '2026-12-07',
  routeKm: 32.4,
  routeEndKm: 66.2,
  matchConfidence: 'exact',
  matchNote: null,
  lat: 23.513,
  lng: 120.884,
  eventCategory: '固定管制',
};

const cautionAlert: RoadAlert = {
  id: 'tdx-1',
  kind: 'live',
  road: '台14甲線',
  mileageRange: '24K+100',
  title: '台14甲線邊坡施工',
  description: '請依現場指揮通行。',
  schedule: {
    kind: 'date_range',
    startAt: '2026-12-08T08:00:00+08:00',
    endAt: '2026-12-08T17:00:00+08:00',
    summary: '08:00–17:00',
  },
  affectsBicycle: true,
  bicycleImpact: 'caution',
  bicycleNote: '小心通行',
  officialUrl: 'https://168.thb.gov.tw/',
  source: 'tdx',
  lastVerified: null,
  routeKm: 48.2,
  routeEndKm: null,
  matchConfidence: 'exact',
  matchNote: null,
  lat: 24.1,
  lng: 121.2,
  eventCategory: '施工',
};

function makeResp(alerts: RoadAlert[]): RouteRoadAlertsResponse {
  return {
    alerts,
    routeRoads: ['台21線', '台14甲線'],
    routeCounties: ['南投縣'],
    liveAvailable: true,
    liveWarning: null,
    coverageNotices: [],
    sources: [{ source: 'tdx', state: 'ok', fetchedAt: 1_700_000_000_000, error: null }],
    attribution: ROAD_ALERTS_ATTRIBUTION,
  };
}

describe('HostRoadAlertsSection', () => {
  it('persists collapse preference in localStorage', () => {
    const store = new Map<string, string>();
    const mockStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
      removeItem: (k: string) => {
        store.delete(k);
      },
      clear: () => store.clear(),
      key: () => null,
      length: 0,
    } as Storage;

    expect(loadHostRoadAlertsCollapsed(mockStorage)).toBe(false);
    saveHostRoadAlertsCollapsed(true, mockStorage);
    expect(store.get(HOST_ROAD_ALERTS_COLLAPSED_KEY)).toBe('1');
    expect(loadHostRoadAlertsCollapsed(mockStorage)).toBe(true);
    saveHostRoadAlertsCollapsed(false, mockStorage);
    expect(loadHostRoadAlertsCollapsed(mockStorage)).toBe(false);
  });

  it('summarizes counts, prohibited alerts, and event window conflicts', () => {
    const data = makeResp([prohibitedNightAlert, cautionAlert]);
    const summary = summarizeHostRoadAlerts(data, {
      startsAt: taipei('2026-12-08T06:00:00'),
      endsAt: taipei('2026-12-08T10:00:00'),
    });
    expect(summary).toEqual({
      totalCount: 2,
      prohibitedCount: 1,
      conflictCount: 2,
      liveWarning: false,
    });
  });

  it('shows count and red warning badges in header when collapsed, and compact cards when expanded', () => {
    const data = makeResp([prohibitedNightAlert, cautionAlert]);
    const eventWindow = {
      startsAt: taipei('2026-12-08T06:00:00'),
      endsAt: taipei('2026-12-08T07:30:00'),
    };

    const collapsedHtml = renderToStaticMarkup(
      <HostRoadAlertsSection
        slot={{ loading: false, error: null, data }}
        eventWindow={eventWindow}
        onReload={vi.fn()}
        defaultCollapsed
      />,
    );
    expect(collapsedHtml).toContain('data-collapsed="true"');
    expect(collapsedHtml).toContain('2 筆');
    expect(collapsedHtml).toContain('禁止單車 1');
    expect(collapsedHtml).toContain('⚠ 時段衝突 1');
    expect(collapsedHtml).not.toContain('md-alerts-list');

    const expandedHtml = renderToStaticMarkup(
      <HostRoadAlertsSection
        slot={{ loading: false, error: null, data }}
        eventWindow={eventWindow}
        onReload={vi.fn()}
        defaultCollapsed={false}
      />,
    );
    expect(expandedHtml).toContain('data-collapsed="false"');
    expect(expandedHtml).toContain('is-compact');
    expect(expandedHtml).toContain('台21線');
    expect(expandedHtml).not.toContain('每日 17:30 至翌日 07:00 夜間封閉。');
  });
});
