import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { ROAD_ALERTS_ATTRIBUTION, TRAFFIC_ATTRIBUTION, type RouteRoadAlertsResponse, type RouteTrafficResponse } from '@cgel/shared';
import { TrafficOverlay } from './TrafficOverlay.js';

function makeRoadAlerts(overrides: Partial<RouteRoadAlertsResponse> = {}): RouteRoadAlertsResponse {
  return {
    alerts: [],
    routeRoads: ['台21線'],
    routeCounties: ['南投縣'],
    liveAvailable: true,
    liveWarning: null,
    coverageNotices: [],
    sources: [{ source: 'tdx', state: 'ok', fetchedAt: Date.UTC(2026, 11, 7, 2, 15), error: null }],
    attribution: ROAD_ALERTS_ATTRIBUTION,
    ...overrides,
  };
}

function makeTraffic(overrides: Partial<RouteTrafficResponse> = {}): RouteTrafficResponse {
  return {
    segments: [
      {
        startDistM: 0,
        endDistM: 1200,
        status: 'flowing',
        speedKmh: 62,
        volumePerMin: null,
        direction: 'same',
        source: 'live_section',
        updatedAt: Date.UTC(2026, 11, 7, 2, 15), // 10:15 UTC+8
      },
      {
        startDistM: 1200,
        endDistM: 2000,
        status: 'no_data',
        speedKmh: null,
        volumePerMin: null,
        direction: null,
        source: 'none',
        updatedAt: null,
      },
    ],
    updatedAt: Date.UTC(2026, 11, 7, 2, 15),
    liveAvailable: true,
    warning: null,
    sources: [{ source: 'tdx', state: 'ok', fetchedAt: Date.UTC(2026, 11, 7, 2, 15), error: null }],
    attribution: TRAFFIC_ATTRIBUTION,
    ...overrides,
  };
}

describe('TrafficOverlay', () => {
  it('renders legend, required notices, HH:MM update time, and TDX attribution when enabled', () => {
    const html = renderToStaticMarkup(<TrafficOverlay traffic={makeTraffic()} enabled />);
    expect(html).toContain('順暢');
    expect(html).toContain('車多');
    expect(html).toContain('壅塞');
    expect(html).toContain('封閉');
    expect(html).toContain('無資料');
    expect(html).toContain('依 TDX 即時路況模擬示意（非真實車輛位置）');
    expect(html).toContain('灰色路段無資料，不顯示車流');
    expect(html).toContain(TRAFFIC_ATTRIBUTION.text);
    expect(html).toContain('10:15');
    expect(html).toContain('data-open="true"');
  });

  it('collapses legend by default on compact mobile screens while keeping warning visible', () => {
    const html = renderToStaticMarkup(
      <TrafficOverlay
        traffic={makeTraffic({ liveAvailable: false, warning: '車流更新已暫停（本月用量將滿）' })}
        enabled
        compact
      />,
    );
    expect(html).toContain('data-open="false"');
    expect(html).toContain('圖例');
    expect(html).toContain('車流更新已暫停（本月用量將滿）');
  });

  it('shows backend warning even when all segments are no_data and liveAvailable is false', () => {
    const html = renderToStaticMarkup(
      <TrafficOverlay
        traffic={makeTraffic({
          segments: [
            {
              startDistM: 0,
              endDistM: 2000,
              status: 'no_data',
              speedKmh: null,
              volumePerMin: null,
              direction: null,
              source: 'none',
              updatedAt: null,
            },
          ],
          updatedAt: null,
          liveAvailable: false,
          warning: '即時車流暫時無法取得（尚未設定 TDX 金鑰）',
        })}
        enabled
      />,
    );
    expect(html).toContain('即時車流暫時無法取得（尚未設定 TDX 金鑰）');
    expect(html).toContain(TRAFFIC_ATTRIBUTION.text);
  });

  it('renders nothing when disabled or all segments are no_data with liveAvailable true', () => {
    expect(renderToStaticMarkup(<TrafficOverlay traffic={makeTraffic()} enabled={false} />)).toBe('');
    expect(
      renderToStaticMarkup(
        <TrafficOverlay
          traffic={makeTraffic({
            segments: [
              {
                startDistM: 0,
                endDistM: 1000,
                status: 'no_data',
                speedKmh: null,
                volumePerMin: null,
                direction: null,
                source: 'none',
                updatedAt: null,
              },
            ],
          })}
          enabled
        />,
      ),
    ).toBe('');
  });

  it('renders road alerts legend alone with 168 advisory and ROAD_ALERTS_ATTRIBUTION', () => {
    const html = renderToStaticMarkup(
      <TrafficOverlay roadAlerts={makeRoadAlerts()} roadAlertsEnabled drawableAlertCount={2} />,
    );
    expect(html).toContain('道路管制');
    expect(html).toContain('禁止單車');
    expect(html).toContain('單車受限');
    expect(html).toContain('點狀事件');
    expect(html).toContain('僅供參考，出發前以');
    expect(html).toContain('公路局 168');
    expect(html).toContain(ROAD_ALERTS_ATTRIBUTION.text);
  });

  it('coexists with traffic legend, merges attribution, and collapses on mobile compact mode', () => {
    const html = renderToStaticMarkup(
      <TrafficOverlay
        traffic={makeTraffic()}
        enabled
        roadAlerts={makeRoadAlerts()}
        roadAlertsEnabled
        drawableAlertCount={1}
        compact
      />,
    );
    expect(html).toContain('data-open="false"');
    expect(html).toContain('即時車流・道路管制');
    expect(html).toContain('圖例');
  });

  it('shows honest warning when road alerts liveAvailable=false even with 0 drawable alerts, and renders nothing when liveAvailable=true with 0 alerts', () => {
    const warnHtml = renderToStaticMarkup(
      <TrafficOverlay
        roadAlerts={makeRoadAlerts({
          liveAvailable: false,
          liveWarning: '即時事件暫時無法取得（尚未設定 TDX 金鑰，僅顯示固定管制表）',
        })}
        roadAlertsEnabled
        drawableAlertCount={0}
      />,
    );
    expect(warnHtml).toContain('即時事件暫時無法取得，只顯示固定管制');
    expect(warnHtml).toContain(ROAD_ALERTS_ATTRIBUTION.text);

    const emptyHtml = renderToStaticMarkup(
      <TrafficOverlay roadAlerts={makeRoadAlerts({ liveAvailable: true })} roadAlertsEnabled drawableAlertCount={0} />,
    );
    expect(emptyHtml).toBe('');
  });

  it('legendButtonOnly renders only a compact 圖例 pill button when collapsed', () => {
    const html = renderToStaticMarkup(
      <TrafficOverlay traffic={makeTraffic()} enabled legendButtonOnly />,
    );
    expect(html).toContain('md-traffic-hud-pill');
    expect(html).toContain('圖例');
    expect(html).not.toContain('依 TDX 即時路況模擬示意');
  });
});
