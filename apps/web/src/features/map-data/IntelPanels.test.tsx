import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  ROAD_ALERTS_ATTRIBUTION,
  TRAFFIC_ATTRIBUTION,
  type CctvCamera,
  type RoutePoint,
  type RouteTrafficResponse,
} from '@cgel/shared';
import { IntelCctvPanel } from './IntelCctvPanel.js';
import { IntelDashboardShell, IntelPanelCard } from './IntelLayout.js';
import { IntelTrafficPanel } from './IntelTrafficPanel.js';

function makePoints(km = 10): RoutePoint[] {
  return Array.from({ length: km + 1 }, (_, i) => ({
    lat: 23.5 + i * 0.009,
    lng: 120.88,
    eleM: 300 + i * 100,
    distM: i * 1000,
    gradePct: 4,
  }));
}

function makeTraffic(): RouteTrafficResponse {
  return {
    segments: [
      {
        startDistM: 0,
        endDistM: 4000,
        status: 'flowing',
        speedKmh: 55,
        volumePerMin: null,
        direction: 'same',
        source: 'live_section',
        updatedAt: Date.UTC(2026, 11, 7, 2, 15),
      },
      {
        startDistM: 4000,
        endDistM: 7000,
        status: 'busy',
        speedKmh: 35,
        volumePerMin: null,
        direction: 'same',
        source: 'live_section',
        updatedAt: Date.UTC(2026, 11, 7, 2, 15),
      },
    ],
    updatedAt: Date.UTC(2026, 11, 7, 2, 15),
    liveAvailable: true,
    warning: null,
    sources: [{ source: 'tdx', state: 'ok', fetchedAt: Date.UTC(2026, 11, 7, 2, 15), error: null }],
    attribution: TRAFFIC_ATTRIBUTION,
  };
}

describe('IntelTrafficPanel', () => {
  it('renders ratio bar, km breakdown, simulation note, road alerts legend, and attribution', () => {
    const html = renderToStaticMarkup(
      <IntelTrafficPanel
        points={makePoints(10)}
        trafficSlot={{ data: makeTraffic(), loading: false, error: null }}
        drawableAlertCount={2}
      />,
    );
    expect(html).toContain('4.0 km');
    expect(html).toContain('3.0 km');
    expect(html).toContain('依 TDX 即時路況模擬示意（非真實車輛位置）');
    expect(html).toContain('禁止單車');
    expect(html).toContain('公路局 168');
    expect(html).toContain(TRAFFIC_ATTRIBUTION.text);
  });

  it('renders honest standalone preview message when trafficSlot is null', () => {
    const html = renderToStaticMarkup(
      <IntelTrafficPanel
        points={makePoints(5)}
        trafficSlot={null}
        isStandalonePreview
      />,
    );
    expect(html).toContain('單純路線預覽未綁定活動');
    expect(html).toContain(ROAD_ALERTS_ATTRIBUTION.text.slice(0, 6));
  });
});

describe('IntelCctvPanel', () => {
  const cams: CctvCamera[] = [
    {
      id: 'cam-1',
      name: '台21線 110K 草坪頭',
      road: '台21線',
      lat: 23.56,
      lng: 120.89,
      routeDistM: 2500,
      offRouteM: 12,
      snapshotUrl: '/api/cctv/cam-1/snapshot',
      streamUrl: null,
      provider: 'thb',
    },
    {
      id: 'cam-2',
      name: '台21線 132K 夫妻樹',
      road: '台21線',
      lat: 23.51,
      lng: 120.88,
      routeDistM: 7500,
      offRouteM: 15,
      snapshotUrl: '/api/cctv/cam-2/snapshot',
      streamUrl: null,
      provider: 'thb',
    },
  ];

  it('renders 2-column grid when twoColumns=true and 1-column when false', () => {
    const html2 = renderToStaticMarkup(
      <IntelCctvPanel
        slot={{
          data: { cameras: cams, sources: [{ source: 'thb', state: 'ok', fetchedAt: 1000, error: null }] },
          loading: false,
          error: null,
        }}
        currentDistM={1000}
        twoColumns
      />,
    );
    expect(html2).toContain('data-columns="2"');
    expect(html2).toContain('台21線 110K 草坪頭');
    expect(html2).toContain('台21線 132K 夫妻樹');

    const html1 = renderToStaticMarkup(
      <IntelCctvPanel
        slot={{
          data: { cameras: cams, sources: [{ source: 'thb', state: 'ok', fetchedAt: 1000, error: null }] },
          loading: false,
          error: null,
        }}
        currentDistM={1000}
        twoColumns={false}
      />,
    );
    expect(html1).toContain('data-columns="1"');
  });

  it('keeps honest empty message when no cameras', () => {
    const html = renderToStaticMarkup(
      <IntelCctvPanel
        slot={{
          data: { cameras: [], sources: [{ source: 'thb', state: 'ok', fetchedAt: 1000, error: null }] },
          loading: false,
          error: null,
        }}
        currentDistM={0}
        twoColumns={false}
      />,
    );
    expect(html).toContain('這條路線附近沒有公開的路況攝影機');
  });
});

describe('IntelDashboardShell quarter compact class', () => {
  const baseProps = {
    sidebarWidth: 420,
    onChangeSidebarWidth: () => {},
    onCommitSidebarWidth: () => {},
    sidebarCollapsed: false,
    onToggleSidebarCollapsed: () => {},
    onChangeStackedSplit: () => {},
    activeMobileTab: 'chat' as const,
    onChangeMobileTab: () => {},
    tabs: [{ id: 'chat' as const, label: '聊天' }],
    mapStage: <div>map</div>,
    sidebarContent: <div>sidebar</div>,
    mobileTabContent: <div>chat</div>,
  };

  it('applies id-quarter-compact only when compactQuarter=true in stacked quarter split', () => {
    const quarterCompactHtml = renderToStaticMarkup(
      <IntelDashboardShell
        {...baseProps}
        layoutMode="stacked"
        stackedSplit="quarter"
        mobileSpectator
        compactQuarter
      />,
    );
    expect(quarterCompactHtml).toContain('id-quarter-compact');

    const halfHtml = renderToStaticMarkup(
      <IntelDashboardShell
        {...baseProps}
        layoutMode="stacked"
        stackedSplit="half"
        mobileSpectator
        compactQuarter={false}
      />,
    );
    expect(halfHtml).not.toContain('id-quarter-compact');

    const desktopHtml = renderToStaticMarkup(
      <IntelDashboardShell
        {...baseProps}
        layoutMode="desktop"
        stackedSplit="quarter"
        compactQuarter={false}
      />,
    );
    expect(desktopHtml).not.toContain('id-quarter-compact');
  });

  it('renders custom stacked ratio without snapping to preset stops and keeps tabs open', () => {
    const customHtml = renderToStaticMarkup(
      <IntelDashboardShell
        {...baseProps}
        layoutMode="stacked"
        stackedSplit="map-full"
        stackedRatio={0.62}
        compactQuarter
      />,
    );
    expect(customHtml).toContain('data-stacked-split="custom"');
    expect(customHtml).toContain('--id-stacked-map-pct:62.0%');
    expect(customHtml).toContain('地圖 62% · 情報 38%');
    expect(customHtml).toContain('role="tabpanel"');
    expect(customHtml).not.toContain('id-stacked-strip');
    expect(customHtml).not.toContain('id-quarter-compact');
  });
});

describe('IntelPanelCard resizableHeight', () => {
  it('renders resizable body height and separator handle when expanded, and hides handle when collapsed', () => {
    const expandedHtml = renderToStaticMarkup(
      <IntelPanelCard
        panelId="chat"
        title="聊天室"
        collapsed={false}
        onToggleCollapsed={() => {}}
        resizableHeight={{
          heightPx: 460,
          minPx: 180,
          maxPx: 960,
          onChange: () => {},
          onCommit: () => {},
        }}
      >
        <div className="id-chat-panel">messages</div>
      </IntelPanelCard>,
    );
    expect(expandedHtml).toContain('id-panel-body-resizable');
    expect(expandedHtml).toContain('height:460px');
    expect(expandedHtml).toContain('role="separator"');
    expect(expandedHtml).toContain('aria-orientation="horizontal"');
    expect(expandedHtml).toContain('aria-valuenow="460"');

    const collapsedHtml = renderToStaticMarkup(
      <IntelPanelCard
        panelId="chat"
        title="聊天室"
        collapsed
        onToggleCollapsed={() => {}}
        resizableHeight={{
          heightPx: 460,
          minPx: 180,
          maxPx: 960,
          onChange: () => {},
          onCommit: () => {},
        }}
      >
        <div className="id-chat-panel">messages</div>
      </IntelPanelCard>,
    );
    expect(collapsedHtml).not.toContain('id-panel-resizer');
  });
});
