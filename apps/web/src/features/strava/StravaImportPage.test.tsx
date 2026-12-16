import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { StravaRoutesResponse } from '@cgel/shared';
import { StravaRoutesSection } from './StravaImportPage.js';
import { DEFAULT_STRAVA_LIST_PREFS, type StravaListPrefs } from './logic.js';

const sampleData: StravaRoutesResponse = {
  fetchedAt: 1_765_000_000_000,
  routes: [
    {
      id: '101',
      name: '瘋系列東三塔550K',
      distanceM: 550_000,
      elevationGainM: 4200,
      kind: 'ride',
      private: false,
      updatedAt: null,
      importedRouteId: 'route-1',
    },
    {
      id: '102',
      name: '北雙塔 520K',
      distanceM: 520_000,
      elevationGainM: 2100,
      kind: 'ride',
      private: true,
      updatedAt: null,
      importedRouteId: null,
    },
    {
      id: '103',
      name: '陽金3P挑戰',
      distanceM: 75_000,
      elevationGainM: 1850,
      kind: 'ride',
      private: false,
      updatedAt: null,
      importedRouteId: null,
    },
  ],
};

function renderSection(opts?: {
  data?: StravaRoutesResponse;
  query?: string;
  prefs?: StravaListPrefs;
}) {
  return renderToStaticMarkup(
    <StravaRoutesSection
      data={opts?.data ?? sampleData}
      query={opts?.query ?? ''}
      prefs={opts?.prefs ?? DEFAULT_STRAVA_LIST_PREFS}
      importingId={null}
      onQueryChange={vi.fn()}
      onSortChange={vi.fn()}
      onOnlyUnimportedChange={vi.fn()}
      onImport={vi.fn()}
    />,
  );
}

describe('StravaRoutesSection', () => {
  it('顯示工具列、排序選項、只顯示未匯入勾選框與筆數', () => {
    const html = renderSection();
    expect(html).toContain('搜尋路線名稱');
    expect(html).toContain('Strava 原順序');
    expect(html).toContain('長度：長 → 短');
    expect(html).toContain('長度：短 → 長');
    expect(html).toContain('爬升：高 → 低');
    expect(html).toContain('爬升：低 → 高');
    expect(html).toContain('只顯示未匯入');
    expect(html).toContain('顯示 3 / 3 條');
    expect(html).toContain('已匯入');
    expect(html).not.toContain('aria-label="清除搜尋"');
  });

  it('搜尋欄有字時顯示清除鈕並即時更新筆數', () => {
    const html = renderSection({ query: '三塔' });
    expect(html).toContain('aria-label="清除搜尋"');
    expect(html).toContain('顯示 1 / 3 條');
    expect(html).toContain('瘋系列東三塔550K');
    expect(html).not.toContain('北雙塔 520K');
  });

  it('找不到符合路線時顯示提示與清除搜尋按鈕', () => {
    const html = renderSection({ query: '不存在的路線' });
    expect(html).toContain('找不到符合『不存在的路線』的路線');
    expect(html).toContain('清除搜尋');
    expect(html).toContain('顯示 0 / 3 條');
  });

  it('只顯示未匯入且全部皆已匯入時顯示對應空狀態', () => {
    const allImported: StravaRoutesResponse = {
      fetchedAt: sampleData.fetchedAt,
      routes: [sampleData.routes[0]!],
    };
    const html = renderSection({
      data: allImported,
      prefs: { sort: 'default', onlyUnimported: true },
    });
    expect(html).toContain('沒有尚未匯入的路線');
    expect(html).toContain('顯示全部路線');
  });
});
