/**
 * 活動路線即時車流契約（T4/T5 共用）。不可依賴 Node 或 DOM。
 */
import { z } from 'zod';
import { MapDataSourceStatus } from './mapDataTypes.js';

/** 路況狀態：順暢／車多／壅塞／封閉／無資料 */
export const TrafficStatus = z.enum(['flowing', 'busy', 'congested', 'closed', 'no_data']);
export type TrafficStatus = z.infer<typeof TrafficStatus>;

/** 相對於路線前進方向：same = 同向；opposite = 對向 */
export const TrafficDirection = z.enum(['same', 'opposite']);
export type TrafficDirection = z.infer<typeof TrafficDirection>;

/** 車流資料來源：live_section = TDX 路段路況；vd = TDX VD 偵測器；none = 無資料 */
export const TrafficSource = z.enum(['live_section', 'vd', 'none']);
export type TrafficSource = z.infer<typeof TrafficSource>;

/** 路線上一段路況區間 */
export const RouteTrafficSegment = z.object({
  /** 從路線起點算起的起始距離（公尺） */
  startDistM: z.number(),
  /** 從路線起點算起的結束距離（公尺） */
  endDistM: z.number(),
  status: TrafficStatus,
  /** 車速（km/h）；無資料或封閉時為 null，不可填假值 */
  speedKmh: z.number().nullable(),
  /** 流量（輛／分鐘）；只有 VD 有，無資料時為 null，不可填假值 */
  volumePerMin: z.number().nullable(),
  /** 同向或對向；無資料區間為 null */
  direction: TrafficDirection.nullable(),
  source: TrafficSource,
  /** 這段資料實際更新時間（epoch 毫秒）；無資料為 null */
  updatedAt: z.number().nullable(),
  /** 對應到的道路名稱（選填，供除錯與前端提示） */
  roadName: z.string().nullable().optional(),
});
export type RouteTrafficSegment = z.infer<typeof RouteTrafficSegment>;

/** 授權與資料來源顯名標示（政府資料開放授權條款第 1 版 + TDX 條款） */
export const TrafficAttribution = z.object({
  text: z.string(),
  licenseName: z.string(),
  licenseUrl: z.string(),
  tdxTermsUrl: z.string(),
});
export type TrafficAttribution = z.infer<typeof TrafficAttribution>;

export const TRAFFIC_ATTRIBUTION: TrafficAttribution = {
  text: '交通資料來源：交通部運輸資料流通服務平臺（TDX）、交通部公路局、各縣市政府；依政府資料開放授權條款第 1 版（https://data.gov.tw/license）及 TDX 資料授權利用條款釋出。',
  licenseName: '政府資料開放授權條款－第 1 版',
  licenseUrl: 'https://data.gov.tw/license',
  tdxTermsUrl: 'https://tdx.transportdata.tw/term',
};

/** GET API.eventTraffic 的回應 */
export const RouteTrafficResponse = z.object({
  segments: z.array(RouteTrafficSegment),
  /** 這次回應整體資料的最後更新時間（epoch 毫秒）；完全無即時資料時為 null */
  updatedAt: z.number().nullable(),
  /** false 表示即時車流無法取得（未設金鑰、失敗或配額暫停） */
  liveAvailable: z.boolean(),
  /** 失敗或配額暫停時的提示訊息；正常時為 null */
  warning: z.string().nullable(),
  sources: z.array(MapDataSourceStatus),
  attribution: TrafficAttribution,
});
export type RouteTrafficResponse = z.infer<typeof RouteTrafficResponse>;
