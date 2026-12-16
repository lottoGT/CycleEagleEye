import { describe, expect, it } from 'vitest';
import type { RoadAlertSchedule, RoutePoint } from '@cgel/shared';
import {
  BICYCLE_IMPACT_META,
  alertTypeKind,
  alertTypeLabel,
  formatAlertRouteKm,
  isEventInAlertSchedule,
  safeOfficialUrls,
  sliceRouteByDistM,
} from './roadAlerts.js';

const taipei = (iso: string) => Date.parse(`${iso}+08:00`);

describe('isEventInAlertSchedule', () => {
  it('台21線夜間封閉（17:30–07:00 跨日）：夜間與清晨重疊，日間 07:00–17:30 不重疊', () => {
    const nightClosure: RoadAlertSchedule = {
      kind: 'daily_window',
      dailyWindows: [{ start: '17:30', end: '07:00' }],
      summary: '每日 17:30 至翌日 07:00 常態夜間預警性封閉',
    };

    // 07:00–12:00 剛好在封閉結束後，不應觸發
    expect(isEventInAlertSchedule(nightClosure, taipei('2026-12-08T07:00:00'), taipei('2026-12-08T12:00:00'))).toBe(false);
    // 08:00–17:30 剛好在封閉開始前，不應觸發
    expect(isEventInAlertSchedule(nightClosure, taipei('2026-12-08T08:00:00'), taipei('2026-12-08T17:30:00'))).toBe(false);
    // 16:00–18:30 跨進 17:30 以後，應觸發
    expect(isEventInAlertSchedule(nightClosure, taipei('2026-12-08T16:00:00'), taipei('2026-12-08T18:30:00'))).toBe(true);
    // 06:00–10:00 落在清晨 06:00–07:00 封閉時段，應觸發
    expect(isEventInAlertSchedule(nightClosure, taipei('2026-12-08T06:00:00'), taipei('2026-12-08T10:00:00'))).toBe(true);
  });

  it('台20臨105線（每週二、三、四不開放）：依台灣時間星期比對', () => {
    const nanheng: RoadAlertSchedule = {
      kind: 'weekly_closed',
      weekdays: [2, 3, 4],
      summary: '每週二、週三、週四固定不開放',
    };

    // 2026-12-07 為週一，2026-12-08 為週二
    expect(isEventInAlertSchedule(nanheng, taipei('2026-12-07T07:00:00'), taipei('2026-12-07T15:00:00'))).toBe(false);
    expect(isEventInAlertSchedule(nanheng, taipei('2026-12-08T07:00:00'), taipei('2026-12-08T12:00:00'))).toBe(true);
    // 週一深夜跨到週二凌晨
    expect(isEventInAlertSchedule(nanheng, taipei('2026-12-07T22:00:00'), taipei('2026-12-08T02:00:00'))).toBe(true);
    // 週六騎乘不重疊
    expect(isEventInAlertSchedule(nanheng, taipei('2026-12-12T06:00:00'), taipei('2026-12-12T16:00:00'))).toBe(false);
  });

  it('台21線和社明隧道施工：同時比對有效日期起迄與日間時段', () => {
    const heshe: RoadAlertSchedule = {
      kind: 'daytime_window',
      dailyWindows: [{ start: '08:00', end: '17:00' }],
      startAt: '2026-10-31',
      endAt: '2027-02-16',
      summary: '2026-10-31 至 2027-02-16 每日 08:00–17:00',
    };

    // 日期內、時間內
    expect(isEventInAlertSchedule(heshe, taipei('2026-12-10T07:00:00'), taipei('2026-12-10T10:00:00'))).toBe(true);
    // 日期內（含 endAt 當天）、時間內
    expect(isEventInAlertSchedule(heshe, taipei('2027-02-16T09:00:00'), taipei('2027-02-16T11:00:00'))).toBe(true);
    // 日期內、時間外（清晨 05:00–07:30）
    expect(isEventInAlertSchedule(heshe, taipei('2026-12-10T05:00:00'), taipei('2026-12-10T07:30:00'))).toBe(false);
    // 日期外（2027-02-17）
    expect(isEventInAlertSchedule(heshe, taipei('2027-02-17T09:00:00'), taipei('2027-02-17T12:00:00'))).toBe(false);
  });

  it('台18線施工僅限平日（weekdays: 1..5）：週末不重疊，平日日間重疊', () => {
    const alishan: RoadAlertSchedule = {
      kind: 'daytime_window',
      dailyWindows: [{ start: '07:00', end: '17:00' }],
      weekdays: [1, 2, 3, 4, 5],
      startAt: '2026-12-07',
      endAt: '2027-06-22',
      summary: '平日 07:00–17:00',
    };
    // 2026-12-12 週六
    expect(isEventInAlertSchedule(alishan, taipei('2026-12-12T08:00:00'), taipei('2026-12-12T12:00:00'))).toBe(false);
    // 2026-12-11 週五
    expect(isEventInAlertSchedule(alishan, taipei('2026-12-11T08:00:00'), taipei('2026-12-11T12:00:00'))).toBe(true);
  });

  it('台14甲線雪季夜間預警：雪季月份夜間重疊，夏季不重疊', () => {
    const snow: RoadAlertSchedule = {
      kind: 'snow_season',
      dailyWindows: [{ start: '17:00', end: '07:00' }],
      summary: '雪季 17:00–07:00',
    };
    expect(isEventInAlertSchedule(snow, taipei('2026-12-12T06:00:00'), taipei('2026-12-12T11:00:00'))).toBe(true);
    expect(isEventInAlertSchedule(snow, taipei('2026-12-12T08:00:00'), taipei('2026-12-12T15:00:00'))).toBe(false);
    expect(isEventInAlertSchedule(snow, taipei('2026-07-12T18:00:00'), taipei('2026-07-12T21:00:00'))).toBe(false);
  });

  it('全天管制（all_day）與只有班次（releaseTimes）一律重疊；無效時間區間回 false', () => {
    const allDay: RoadAlertSchedule = { kind: 'all_day', summary: '全天分段管制' };
    const zhongheng: RoadAlertSchedule = {
      kind: 'daily_window',
      releaseTimes: ['07:00', '12:00', '16:30'],
      summary: '三班次放行',
    };
    expect(isEventInAlertSchedule(allDay, taipei('2026-12-08T10:00:00'), taipei('2026-12-08T12:00:00'))).toBe(true);
    expect(isEventInAlertSchedule(zhongheng, taipei('2026-12-08T10:00:00'), taipei('2026-12-08T12:00:00'))).toBe(true);
    expect(isEventInAlertSchedule(allDay, null, taipei('2026-12-08T12:00:00'))).toBe(false);
    expect(isEventInAlertSchedule(allDay, taipei('2026-12-08T12:00:00'), taipei('2026-12-08T10:00:00'))).toBe(false);
  });

  it('TDX date_range 事件：比對起迄時間', () => {
    const liveRange: RoadAlertSchedule = {
      kind: 'date_range',
      startAt: '2026-12-08T08:00:00+08:00',
      endAt: '2026-12-08T12:00:00+08:00',
      summary: '08:00 ～ 12:00',
    };
    expect(isEventInAlertSchedule(liveRange, taipei('2026-12-08T07:00:00'), taipei('2026-12-08T09:00:00'))).toBe(true);
    expect(isEventInAlertSchedule(liveRange, taipei('2026-12-08T13:00:00'), taipei('2026-12-08T15:00:00'))).toBe(false);
  });
});

describe('道路管制顯示輔助函式', () => {
  it('區分固定管制、即時事件、可能相關新聞', () => {
    expect(alertTypeKind({ kind: 'fixed', id: 'fixed-t21' })).toBe('fixed');
    expect(alertTypeKind({ kind: 'live', id: 'tdx-event-1' })).toBe('live');
    expect(alertTypeKind({ kind: 'live', id: 'tdx-news-1' })).toBe('news');
    expect(alertTypeLabel({ kind: 'fixed', id: 'fixed-t21', eventCategory: '固定管制' })).toBe('固定管制');
    expect(alertTypeLabel({ kind: 'live', id: 'tdx-news-1', eventCategory: '交通管制' })).toBe('可能相關新聞');
    expect(alertTypeLabel({ kind: 'live', id: 'tdx-event-1', eventCategory: '施工' })).toBe('施工');
  });

  it('單車影響程度與路線里程格式', () => {
    expect(BICYCLE_IMPACT_META.prohibited).toEqual({ label: '禁止單車', tone: 'danger' });
    expect(formatAlertRouteKm({
      routeKm: 13.2, routeEndKm: null,
      routePasses: [{ routeKm: 13.2, routeEndKm: null }, { routeKm: 16.8, routeEndKm: null }],
    })).toBe('路線第 13.2、16.8 公里');
    expect(formatAlertRouteKm({ routeKm: 12.5, routeEndKm: 28.4 })).toBe('路線第 12.5–28.4 公里');
    expect(formatAlertRouteKm({ routeKm: 12.5, routeEndKm: null })).toBe('路線第 12.5 公里');
    expect(formatAlertRouteKm({ routeKm: null, routeEndKm: null })).toBe('未精準定位（依路名比對）');
  });

  it('safeOfficialUrls 只保留 http/https 並去重', () => {
    expect(
      safeOfficialUrls({
        officialUrl: 'https://168.thb.gov.tw/',
        officialUrls: ['https://168.thb.gov.tw/', 'javascript:alert(1)', 'https://www.thb.gov.tw/a'],
      }),
    ).toEqual(['https://168.thb.gov.tw/', 'https://www.thb.gov.tw/a']);
  });

  it('sliceRouteByDistM 依起訖里程精準切出路段座標', () => {
    const pts: RoutePoint[] = [
      { lat: 23.0, lng: 120.0, eleM: 0, distM: 0, gradePct: 0 },
      { lat: 23.1, lng: 120.0, eleM: 0, distM: 10000, gradePct: 0 },
      { lat: 23.2, lng: 120.0, eleM: 0, distM: 20000, gradePct: 0 },
    ];
    const sliced = sliceRouteByDistM(pts, 5000, 15000);
    expect(sliced).toHaveLength(3);
    expect(sliced[0]!.lat).toBeCloseTo(23.05, 5);
    expect(sliced[1]!.lat).toBeCloseTo(23.1, 5);
    expect(sliced[2]!.lat).toBeCloseTo(23.15, 5);
    expect(sliceRouteByDistM(pts, 5000, 5000)).toEqual([]);
  });
});
