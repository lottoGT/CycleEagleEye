import { describe, expect, it } from 'vitest';
import type { RecapPhoto, RouteVertex } from '@cgel/shared';
import { ApiRequestError } from '../../route-planner/api.js';
import { InvalidPhotoFileError } from './image.js';
import {
  canManageRecapPhoto,
  isPhotoNeedsLocationError,
  placementLabel,
  recapPhotoErrorMessage,
  snapPointToRoute,
  upsertRecapPhoto,
} from './logic.js';

const STRAIGHT_ROUTE: RouteVertex[] = [
  { lat: 25.0, lng: 121.5, distM: 0 },
  { lat: 25.0, lng: 121.51, distM: 1009 },
  { lat: 25.01, lng: 121.51, distM: 2122 },
];

const samplePhoto = (id: string, riderId: string | null, routeDistM: number | null): RecapPhoto => ({
  id,
  eventId: 'ev-1',
  uploader: { kind: riderId ? 'rider' : 'host', riderId, name: riderId ? '阿明' : '主辦' },
  takenAt: 1000,
  lat: 25.0,
  lng: 121.5,
  routeDistM,
  placement: 'gps',
  caption: null,
  imageUrl: `/api/recap/photos/${id}.jpg`,
  width: 800,
  height: 600,
  createdAt: 2000,
});

describe('snapPointToRoute', () => {
  it('有路線且啟用吸附時，會將點擊位置吸附到路線最近點並計算里程', () => {
    const res = snapPointToRoute(STRAIGHT_ROUTE, { lat: 25.002, lng: 121.505 }, true);
    expect(res.snapped).toBe(true);
    expect(res.lat).toBeCloseTo(25.0, 5);
    expect(res.lng).toBeCloseTo(121.505, 5);
    expect(res.routeDistM).toBeGreaterThan(450);
    expect(res.routeDistM).toBeLessThan(550);
    expect(res.offsetM).toBeGreaterThan(150);
  });

  it('關閉吸附或沒有路線時保留原點擊座標', () => {
    const off = snapPointToRoute(STRAIGHT_ROUTE, { lat: 25.002, lng: 121.505 }, false);
    expect(off.snapped).toBe(false);
    expect(off.lat).toBe(25.002);
    expect(off.lng).toBe(121.505);

    const noRoute = snapPointToRoute(null, { lat: 25.002, lng: 121.505 }, true);
    expect(noRoute).toEqual({
      lat: 25.002,
      lng: 121.505,
      snapped: false,
      routeDistM: null,
      offsetM: null,
    });
  });
});

describe('recapPhotoErrorMessage', () => {
  it('將伺服器錯誤碼轉為白話訊息', () => {
    expect(recapPhotoErrorMessage(new ApiRequestError(409, 'ride_not_started', 'x'))).toContain('還沒開始');
    expect(recapPhotoErrorMessage(new ApiRequestError(409, 'recap_closed', 'x'))).toContain('超過 30 天');
    expect(recapPhotoErrorMessage(new ApiRequestError(409, 'photo_limit_reached', '每位車手最多上傳 30 張'))).toContain(
      '張數已滿',
    );
    expect(recapPhotoErrorMessage(new ApiRequestError(413, 'payload_too_large', 'x'))).toContain('檔案太大');
    expect(recapPhotoErrorMessage(new ApiRequestError(400, 'invalid_image', 'x'))).toContain('不是照片');
    expect(recapPhotoErrorMessage(new InvalidPhotoFileError())).toContain('不是照片');
    expect(isPhotoNeedsLocationError(new ApiRequestError(422, 'photo_needs_location', 'x'))).toBe(true);
  });
});

describe('照片權限、標示與排序', () => {
  it('車手只能管理自己的照片，主辦人可管理全部', () => {
    const mine = samplePhoto('p1', 'r1', 100);
    const other = samplePhoto('p2', 'r2', 200);
    const hostPhoto = samplePhoto('p3', null, 50);

    expect(canManageRecapPhoto(mine, { kind: 'rider', riderId: 'r1' })).toBe(true);
    expect(canManageRecapPhoto(other, { kind: 'rider', riderId: 'r1' })).toBe(false);
    expect(canManageRecapPhoto(hostPhoto, { kind: 'rider', riderId: 'r1' })).toBe(false);
    expect(canManageRecapPhoto(other, { kind: 'host' })).toBe(true);
    expect(canManageRecapPhoto(hostPhoto, { kind: 'host' })).toBe(true);
  });

  it('定位方式顯示中文標籤且排序對齊伺服器', () => {
    expect(placementLabel('gps')).toBe('照片座標');
    expect(placementLabel('time')).toBe('依拍攝時間');
    expect(placementLabel('manual')).toBe('手動');

    const sorted = upsertRecapPhoto([samplePhoto('p2', 'r1', 300), samplePhoto('p3', 'r1', null)], samplePhoto('p1', 'r1', 120));
    expect(sorted.map((p) => p.id)).toEqual(['p1', 'p2', 'p3']);
  });
});
