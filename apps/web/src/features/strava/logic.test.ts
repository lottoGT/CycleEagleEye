import { describe, expect, it } from 'vitest';
import type { StravaRouteSummary } from '@cgel/shared';
import {
  DEFAULT_STRAVA_LIST_PREFS,
  STRAVA_LIST_PREFS_STORAGE_KEY,
  filterAndSortStravaRoutes,
  loadStravaListPrefs,
  saveStravaListPrefs,
} from './logic.js';

function route(overrides: Partial<StravaRouteSummary> & Pick<StravaRouteSummary, 'id' | 'name'>): StravaRouteSummary {
  return {
    distanceM: 50_000,
    elevationGainM: 500,
    kind: 'ride',
    private: false,
    updatedAt: null,
    importedRouteId: null,
    ...overrides,
  };
}

describe('filterAndSortStravaRoutes', () => {
  const sample: StravaRouteSummary[] = [
    route({ id: '101', name: 'Taipei West Coast 100K', distanceM: 100_000, elevationGainM: 320 }),
    route({ id: '102', name: '瘋系列東三塔550K', distanceM: 550_000, elevationGainM: 4200, importedRouteId: 'r-1' }),
    route({ id: '103', name: '瘋系列東三塔550K', distanceM: 550_000, elevationGainM: 4200 }),
    route({ id: '104', name: '北雙塔 520K 練習', distanceM: 210_000, elevationGainM: 1850 }),
    route({ id: '105', name: '陽金3P挑戰', distanceM: 75_000, elevationGainM: 1850 }),
    route({ id: '106', name: '河濱輕鬆騎', distanceM: 32_000, elevationGainM: null, importedRouteId: 'r-2' }),
  ];

  it('預設排序維持 Strava 原順序，且不改變傳入陣列', () => {
    const before = sample.map((r) => r.id);
    const out = filterAndSortStravaRoutes(sample, {
      query: '',
      sort: 'default',
      onlyUnimported: false,
    });
    expect(out.map((r) => r.id)).toEqual(before);
    expect(out).not.toBe(sample);
  });

  it('依名稱搜尋不分大小寫且支援中文子字串', () => {
    expect(
      filterAndSortStravaRoutes(sample, {
        query: '三塔',
        sort: 'default',
        onlyUnimported: false,
      }).map((r) => r.id),
    ).toEqual(['102', '103']);

    expect(
      filterAndSortStravaRoutes(sample, {
        query: 'west coast',
        sort: 'default',
        onlyUnimported: false,
      }).map((r) => r.id),
    ).toEqual(['101']);
  });

  it('多個空白分隔關鍵字需全部符合（AND）', () => {
    expect(
      filterAndSortStravaRoutes(sample, {
        query: '  東三塔   550k ',
        sort: 'default',
        onlyUnimported: false,
      }).map((r) => r.id),
    ).toEqual(['102', '103']);

    expect(
      filterAndSortStravaRoutes(sample, {
        query: '三塔 北雙塔',
        sort: 'default',
        onlyUnimported: false,
      }),
    ).toEqual([]);
  });

  it('只顯示未匯入會過濾掉 importedRouteId 非 null 的路線', () => {
    expect(
      filterAndSortStravaRoutes(sample, {
        query: '',
        sort: 'default',
        onlyUnimported: true,
      }).map((r) => r.id),
    ).toEqual(['101', '103', '104', '105']);
  });

  it('依長度長到短、短到長排序，相同時依名稱與 id 固定排序', () => {
    const tied: StravaRouteSummary[] = [
      route({ id: '20', name: 'B 路線', distanceM: 80_000 }),
      route({ id: '10', name: 'A 路線', distanceM: 80_000 }),
      route({ id: '30', name: 'A 路線', distanceM: 80_000 }),
      route({ id: '40', name: '長路線', distanceM: 120_000 }),
    ];

    expect(
      filterAndSortStravaRoutes(tied, {
        query: '',
        sort: 'distance-desc',
        onlyUnimported: false,
      }).map((r) => r.id),
    ).toEqual(['40', '10', '30', '20']);

    expect(
      filterAndSortStravaRoutes(tied, {
        query: '',
        sort: 'distance-asc',
        onlyUnimported: false,
      }).map((r) => r.id),
    ).toEqual(['10', '30', '20', '40']);
  });

  it('依爬升高到低、低到高排序，無爬升資料一律排在最後，相同爬升依名稱排序', () => {
    expect(
      filterAndSortStravaRoutes(sample, {
        query: '',
        sort: 'elevation-desc',
        onlyUnimported: false,
      }).map((r) => r.id),
    ).toEqual(['102', '103', '104', '105', '101', '106']);

    expect(
      filterAndSortStravaRoutes(sample, {
        query: '',
        sort: 'elevation-asc',
        onlyUnimported: false,
      }).map((r) => r.id),
    ).toEqual(['101', '104', '105', '102', '103', '106']);
  });

  it('反轉輸入順序後，相同條件的排序結果完全一致', () => {
    const reversed = [...sample].reverse();
    const a = filterAndSortStravaRoutes(sample, {
      query: '',
      sort: 'elevation-desc',
      onlyUnimported: false,
    }).map((r) => r.id);
    const b = filterAndSortStravaRoutes(reversed, {
      query: '',
      sort: 'elevation-desc',
      onlyUnimported: false,
    }).map((r) => r.id);
    expect(a).toEqual(b);
  });
});

describe('Strava list prefs localStorage', () => {
  function memoryStorage() {
    const map = new Map<string, string>();
    return {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => {
        map.set(k, v);
      },
    };
  }

  it('讀取與儲存排序與只顯示未匯入，壞資料退回預設值', () => {
    const s = memoryStorage();
    expect(loadStravaListPrefs(s)).toEqual(DEFAULT_STRAVA_LIST_PREFS);

    saveStravaListPrefs({ sort: 'elevation-desc', onlyUnimported: true }, s);
    expect(loadStravaListPrefs(s)).toEqual({ sort: 'elevation-desc', onlyUnimported: true });

    s.setItem(STRAVA_LIST_PREFS_STORAGE_KEY, '{bad-json');
    expect(loadStravaListPrefs(s)).toEqual(DEFAULT_STRAVA_LIST_PREFS);

    s.setItem(STRAVA_LIST_PREFS_STORAGE_KEY, JSON.stringify({ sort: 'unknown', onlyUnimported: 'yes' }));
    expect(loadStravaListPrefs(s)).toEqual(DEFAULT_STRAVA_LIST_PREFS);
  });

  it('storage 拋錯時不會中斷', () => {
    const broken = {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('quota');
      },
    };
    expect(loadStravaListPrefs(broken)).toEqual(DEFAULT_STRAVA_LIST_PREFS);
    expect(() => saveStravaListPrefs({ sort: 'distance-asc', onlyUnimported: true }, broken)).not.toThrow();
  });
});
