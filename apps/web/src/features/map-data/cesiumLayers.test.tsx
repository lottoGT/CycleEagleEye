import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { RoadAlert } from '@cgel/shared';
import { SelectedMapItemCard } from './cesiumLayers.js';

describe('SelectedMapItemCard (poi)', () => {
  it.each(['convenience', 'fuel', 'bike_shop', 'water', 'favorite'] as const)(
    '%s 卡片提供只含座標的 Google 地圖新分頁連結',
    (category) => {
      const html = renderToStaticMarkup(
        <SelectedMapItemCard
          item={{
            kind: 'poi',
            poi: {
              id: 'poi-1', category, origin: category === 'favorite' ? 'favorite' : 'osm',
              name: '補給 & 休息', brand: null, note: '測試備註',
              lat: 24.12345, lng: 120.67, routeDistM: 29100, offRouteM: 82,
            },
          }}
          routePoints={[]}
          onClose={() => {}}
        />,
      );
      expect(html).toContain('href="https://www.google.com/maps/search/?api=1&amp;query=24.12345%2C120.67"');
      expect(html).toContain('target="_blank"');
      expect(html).toContain('rel="noopener noreferrer"');
      expect(html).toContain('在 Google 地圖打開 ↗</a>');
    },
  );
});

const sampleAlert: RoadAlert = {
  id: 'fixed-t21-night-closure',
  kind: 'fixed',
  road: '台21線',
  mileageRange: '110K–144K（草坪頭–塔塔加）',
  title: '台21線新中橫常態夜間封閉',
  description: '每日 17:30 至翌日 07:00 預警性封閉',
  schedule: {
    kind: 'daily_window',
    dailyWindows: [{ start: '17:30', end: '07:00' }],
    summary: '每日 17:30 至翌日 07:00',
  },
  affectsBicycle: true,
  bicycleImpact: 'prohibited',
  bicycleNote: '夜間禁止通行（包含自行車）',
  officialUrl: 'https://www.ysnp.gov.tw/Announcement/C001000',
  source: 'fixed_table',
  lastVerified: '2026-12-07',
  routeKm: 32.4,
  routeEndKm: 66.2,
  matchConfidence: 'exact',
  matchNote: null,
  lat: 23.513,
  lng: 120.884,
  eventCategory: '固定管制',
  aiAssessment: {
    onRouteProb: 0.94,
    affectsCyclingProb: 0.91,
    model: 'gemini-decision-1',
  },
};

describe('SelectedMapItemCard (roadAlert)', () => {
  it('顯示類型、單車影響、道路里程、時段衝突、路線公里、最後確認日、AI 判讀、官方連結與關閉按鈕', () => {
    const html = renderToStaticMarkup(
      <SelectedMapItemCard
        item={{ kind: 'roadAlert', alert: sampleAlert, inEventWindow: true }}
        routePoints={[]}
        onClose={() => {}}
      />,
    );
    expect(html).toContain('固定管制');
    expect(html).toContain('禁止單車');
    expect(html).toContain('⚠ 活動時間在管制時段內');
    expect(html).toContain('台21線');
    expect(html).toContain('110K–144K（草坪頭–塔塔加）');
    expect(html).toContain('每日 17:30 至翌日 07:00');
    expect(html).toContain('路線第 32.4–66.2 公里');
    expect(html).toContain('2026-12-07');
    expect(html).toContain('AI 判讀：影響單車 91%');
    expect(html).toContain('target="_blank"');
    expect(html).toContain('官方來源');
    expect(html).toContain('aria-label="關閉"');
  });
});
