import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { ROAD_ALERTS_ATTRIBUTION, type RoadAlert, type RouteRoadAlertsResponse } from '@cgel/shared';
import { RoadAlertsPanel } from './RoadAlertsPanel.js';

const taipei = (iso: string) => Date.parse(`${iso}+08:00`);

const fixedNightAlert: RoadAlert = {
  id: 'fixed-t21-night-closure',
  kind: 'fixed',
  road: '台21線',
  mileageRange: '110K–144K（草坪頭–塔塔加，新中橫）',
  title: '台21線新中橫（草坪頭–塔塔加）常態夜間封閉',
  description: '每日 17:30 至翌日 07:00 實施常態夜間預警性封閉，禁止所有車輛通行。',
  schedule: {
    kind: 'daily_window',
    dailyWindows: [{ start: '17:30', end: '07:00' }],
    summary: '每日 17:30 至翌日 07:00 常態夜間預警性封閉',
  },
  affectsBicycle: true,
  bicycleImpact: 'prohibited',
  bicycleNote: '每日 17:30–07:00 夜間全面禁止通行（包含自行車）',
  officialUrl: 'https://www.ysnp.gov.tw/Announcement/C001000',
  officialUrls: ['https://www.ysnp.gov.tw/Announcement/C001000'],
  source: 'fixed_table',
  lastVerified: '2026-12-07',
  routeKm: 32.4,
  routeEndKm: 66.2,
  matchConfidence: 'exact',
  matchNote: '固定管制表（最後確認 2026-12-07）',
  lat: 23.513,
  lng: 120.884,
  eventCategory: '固定管制',
};

const liveEventAlert: RoadAlert = {
  id: 'tdx-event-101',
  kind: 'live',
  road: '台21線',
  mileageRange: '122K+500',
  title: '台21線 122K 邊坡施工單線雙向通行',
  description: '邊坡清理施工，現場交管輪放。',
  schedule: {
    kind: 'date_range',
    startAt: '2026-12-07T08:00:00+08:00',
    endAt: '2026-12-07T17:00:00+08:00',
    summary: '2026-12-07 08:00 ～ 17:00',
  },
  affectsBicycle: true,
  bicycleImpact: 'restricted',
  bicycleNote: '需依現場交管人員引導通行',
  officialUrl: 'https://168.thb.gov.tw/',
  source: 'tdx',
  lastVerified: null,
  routeKm: 41.2,
  routeEndKm: null,
  matchConfidence: 'exact',
  matchNote: '距離路線 15 m',
  lat: 23.53,
  lng: 120.885,
  eventCategory: '施工',
};

const newsAlert: RoadAlert = {
  id: 'tdx-news-99',
  kind: 'live',
  road: '台21線',
  mileageRange: null,
  title: '台21線信義路段路面刨鋪公告',
  description: '請用路人依現場標誌行駛。',
  schedule: {
    kind: 'date_range',
    startAt: null,
    endAt: null,
    summary: '最新消息公告（詳見說明）',
  },
  affectsBicycle: true,
  bicycleImpact: 'caution',
  bicycleNote: '行經請注意安全',
  officialUrl: 'https://www.thb.gov.tw/news',
  source: 'tdx',
  lastVerified: null,
  routeKm: null,
  routeEndKm: null,
  matchConfidence: 'possible',
  matchNote: 'TDX 最新消息無座標，依路線道路「台21線」比對為可能相關',
  lat: null,
  lng: null,
  eventCategory: '最新消息',
};

function makeResp(overrides: Partial<RouteRoadAlertsResponse> = {}): RouteRoadAlertsResponse {
  return {
    alerts: [],
    routeRoads: ['台21線'],
    routeCounties: ['南投縣'],
    liveAvailable: true,
    liveWarning: null,
    coverageNotices: [],
    sources: [{ source: 'tdx', state: 'ok', fetchedAt: 1_700_000_000_000, error: null }],
    attribution: ROAD_ALERTS_ATTRIBUTION,
    ...overrides,
  };
}

describe('RoadAlertsPanel', () => {
  it('台中港相同施工區間只列一次，點第二份公告也會展開，保留時段、位置及衝突', () => {
    const base = { ...liveEventAlert, road: '台61', title: '施工', mileageRange: '156K~152K', routeKm: 13.2 };
    const second = {
      ...base, id: 'tdx-event-102', routeKm: 16.8, description: '另一日的路燈汰換。',
      schedule: { ...base.schedule, startAt: '2026-12-13', endAt: '2026-12-14', summary: '12 月 13 日' },
    };
    const possible = {
      ...base, matchConfidence: 'possible' as const, mileageRange: '130K+860~163K+508', routeKm: null,
    };
    const html = renderToStaticMarkup(
      <RoadAlertsPanel
        compact
        highlightedAlert={{ id: second.id, key: 1 }}
        eventWindow={{ startsAt: taipei('2026-12-13T14:00:00'), endsAt: taipei('2026-12-13T16:00:00') }}
        slot={{ loading: false, error: null, data: makeResp({ alerts: [
          base, second, { ...base, id: 'tdx-event-103', mileageRange: '147K~146K+500', routeKm: 22.7 },
          { ...possible, id: 'tdx-event-104' }, { ...possible, id: 'tdx-event-105', description: '垃圾撿拾' },
        ] }) }}
      />,
    );
    expect(html.match(/class="md-alert-card"/g)).toHaveLength(3);
    expect(html).toContain('3 筆');
    expect(html).toContain('路線第 13.2、16.8 公里');
    expect(html).toContain('路線第 22.7 公里');
    expect(html.match(/130K\+860~163K\+508/g)).toHaveLength(1);
    expect(html).toContain('⚠ 時段衝突');
    expect(html).toContain(base.description);
    expect(html).toContain(second.description);
    expect(html).toContain(second.schedule.summary);
    expect(html).toContain('data-highlighted="true"');
  });

  it('顯示固定管制、即時事件、可能相關新聞、禁止單車紅色標籤、路線公里、最後確認日、活動撞期警告與授權標示', () => {
    const html = renderToStaticMarkup(
      <RoadAlertsPanel
        slot={{
          loading: false,
          error: null,
          data: makeResp({ alerts: [fixedNightAlert, liveEventAlert, newsAlert] }),
        }}
        eventWindow={{
          startsAt: taipei('2026-12-08T16:00:00'),
          endsAt: taipei('2026-12-08T19:00:00'),
        }}
      />,
    );
    expect(html).toContain('固定管制');
    expect(html).toContain('禁止單車');
    expect(html).toContain('data-impact="prohibited"');
    expect(html).toContain('路線第 32.4–66.2 公里');
    expect(html).toContain('最後確認：2026-12-07');
    expect(html).toContain('⚠ 你的活動時間在管制時段內');
    expect(html).toContain('target="_blank"');
    expect(html).toContain('可能相關新聞');
    expect(html).toContain(ROAD_ALERTS_ATTRIBUTION.text);
  });

  it('沒有任何 alert 且 liveAvailable=true 時顯示 168 路況確認訊息', () => {
    const html = renderToStaticMarkup(
      <RoadAlertsPanel slot={{ loading: false, error: null, data: makeResp() }} />,
    );
    expect(html).toContain('目前查不到路線上的管制。出發前請到');
    expect(html).toContain('https://168.thb.gov.tw/');
    expect(html).toContain('公路局 168 路況');
  });

  it('liveAvailable=false 時顯示後端 liveWarning，不能顯示成沒有管制或沒有事件', () => {
    const html = renderToStaticMarkup(
      <RoadAlertsPanel
        slot={{
          loading: false,
          error: null,
          data: makeResp({
            liveAvailable: false,
            liveWarning: '即時事件暫時無法取得（TDX 逾時，僅顯示固定管制表）',
          }),
        }}
      />,
    );
    expect(html).toContain('即時事件暫時無法取得（TDX 逾時，僅顯示固定管制表）');
    expect(html).not.toContain('目前查不到路線上的管制');
    expect(html).not.toContain('沒有事件');
    expect(html).not.toContain('AI 判讀');
    expect(html).not.toContain('可能無關（AI 判讀）');
  });

  it('帶 aiAssessment 時顯示「AI 判讀：影響單車 XX%」與 tooltip，低相關新聞收進折疊區且不刪除', () => {
    const assessedLive: RoadAlert = {
      ...liveEventAlert,
      aiAssessment: {
        onRouteProb: 0.91,
        affectsCyclingProb: 0.82,
        model: 'gemini-decision-1',
      },
    };
    const lowRelNews: RoadAlert = {
      ...newsAlert,
      id: 'tdx-news-low',
      title: '台21線國道聯絡道汽車行車宣導',
      aiAssessment: {
        onRouteProb: 0.14,
        affectsCyclingProb: 0.09,
        relevantProb: 0.12,
        model: 'gemini-decision-1',
      },
    };
    const highRelNews: RoadAlert = {
      ...newsAlert,
      id: 'tdx-news-high',
      title: '台21線和社路段施工公告',
      aiAssessment: {
        onRouteProb: 0.88,
        affectsCyclingProb: 0.76,
        relevantProb: 0.85,
        model: 'gemini-decision-1',
      },
    };

    const html = renderToStaticMarkup(
      <RoadAlertsPanel
        slot={{
          loading: false,
          error: null,
          data: makeResp({ alerts: [fixedNightAlert, assessedLive, highRelNews, lowRelNews] }),
        }}
      />,
    );

    expect(html).toContain('4 筆');
    expect(html).toContain('AI 判讀：影響單車 82%');
    expect(html).toContain('Gemini Decision 1 估計的機率，非官方資訊');
    expect(html).toContain('可能無關（AI 判讀）（1 筆）');
    expect(html).toContain('台21線國道聯絡道汽車行車宣導');
    expect(html).toContain('台21線和社路段施工公告');
    // 固定管制表無 aiAssessment，仍正常顯示
    expect(html).toContain('固定管制');
  });

  it('variant="intel" 時套用大字 class、收合完整說明按鈕、保留頂端警告與底部授權', () => {
    const html = renderToStaticMarkup(
      <RoadAlertsPanel
        variant="intel"
        hideHeading
        slot={{
          loading: false,
          error: null,
          data: makeResp({
            liveAvailable: false,
            liveWarning: '即時事件暫時無法取得（TDX 逾時，僅顯示固定管制表）',
            alerts: [fixedNightAlert],
          }),
        }}
      />,
    );
    expect(html).toContain('is-intel');
    expect(html).toContain('展開完整說明');
    expect(html).toContain('即時事件暫時無法取得（TDX 逾時，僅顯示固定管制表）');
    expect(html).toContain(ROAD_ALERTS_ATTRIBUTION.text);
    expect(html).not.toContain('md-alerts-head');
  });

  it('compact 模式預設收合小卡，僅顯示標籤、衝突警示、公里數／無精確位置與道路里程；展開時才顯示完整內容', () => {
    const assessedLive: RoadAlert = {
      ...liveEventAlert,
      aiAssessment: {
        onRouteProb: 0.91,
        affectsCyclingProb: 0.82,
        model: 'gemini-decision-1',
      },
    };
    const collapsedHtml = renderToStaticMarkup(
      <RoadAlertsPanel
        compact
        slot={{
          loading: false,
          error: null,
          data: makeResp({ alerts: [fixedNightAlert, assessedLive, newsAlert] }),
        }}
        eventWindow={{
          startsAt: taipei('2026-12-08T16:00:00'),
          endsAt: taipei('2026-12-08T19:00:00'),
        }}
      />,
    );

    expect(collapsedHtml).toContain('is-compact');
    expect(collapsedHtml).toContain('固定管制');
    expect(collapsedHtml).toContain('禁止單車');
    expect(collapsedHtml).toContain('AI 判讀：影響單車 82%');
    expect(collapsedHtml).toContain('⚠ 時段衝突');
    expect(collapsedHtml).toContain('路線第 32.4–66.2 公里');
    expect(collapsedHtml).toContain('無精確位置');
    expect(collapsedHtml).toContain('台21線');
    expect(collapsedHtml).toContain('110K–144K（草坪頭–塔塔加，新中橫）');
    // 預設收合，不顯示完整詳細欄位與說明
    expect(collapsedHtml).not.toContain('適用時段');
    expect(collapsedHtml).not.toContain('官方來源 ↗');
    expect(collapsedHtml).not.toContain('每日 17:30 至翌日 07:00 實施常態夜間預警性封閉');

    // 指定展開一筆時，只有該筆展開完整內容
    const expandedOneHtml = renderToStaticMarkup(
      <RoadAlertsPanel
        compact
        highlightedAlert={{ id: fixedNightAlert.id, key: 1 }}
        slot={{
          loading: false,
          error: null,
          data: makeResp({ alerts: [fixedNightAlert, assessedLive, newsAlert] }),
        }}
        eventWindow={{
          startsAt: taipei('2026-12-08T16:00:00'),
          endsAt: taipei('2026-12-08T19:00:00'),
        }}
      />,
    );
    expect(expandedOneHtml).toContain('data-expanded="true"');
    expect(expandedOneHtml).toContain('data-expanded="false"');
    expect(expandedOneHtml).toContain('⚠ 你的活動時間在管制時段內');
    expect(expandedOneHtml).toContain('適用時段');
    expect(expandedOneHtml).toContain('官方來源 ↗');
    expect(expandedOneHtml).not.toContain('邊坡清理施工，現場交管輪放。');
  });
});

it('offers a retry after ten seconds even in the spectator panel without a heading', () => {
  const html = renderToStaticMarkup(
    <RoadAlertsPanel slot={{ data: null, loading: true, error: null, slow: true }} hideHeading onReload={() => {}} />,
  );
  expect(html).toContain('仍在查詢…');
  expect(html).toContain('重試');
});
