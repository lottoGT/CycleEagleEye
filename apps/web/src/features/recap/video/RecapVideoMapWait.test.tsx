import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { RecapVideoJob } from '@cgel/shared';
import { MapWaitBlock } from './RecapVideoCard.js';

const job = (overrides: Partial<RecapVideoJob> = {}): RecapVideoJob => ({
  id: '11111111-2222-3333-4444-555555555555',
  eventId: 'ev-1',
  riderId: null,
  template: 'map3d',
  status: 'waiting_map',
  progress: null,
  queuePosition: null,
  mapWait: {
    attempt: 2,
    nextRetryAt: Date.now() + 65_000,
    message: '公用地圖服務目前忙碌，系統會自動重試，資料齊了就會開始產生影片，不用一直按。',
  },
  error: null,
  createdAt: 1000,
  finishedAt: null,
  downloadUrl: null,
  durationMs: null,
  sizeBytes: null,
  ...overrides,
});

describe('MapWaitBlock（主辦人頁面的等待地圖資料）', () => {
  it('顯示第幾次重試與倒數，以及原因與下一步；不是只有 scene_incomplete', () => {
    const html = renderToStaticMarkup(<MapWaitBlock job={job()} onCancel={vi.fn()} />);
    expect(html).toMatch(/等待地圖資料（第 2 次重試，下次 01:0[0-5] 後）/);
    expect(html).toContain('公用地圖服務目前忙碌，系統會自動重試，資料齊了就會開始產生影片，不用一直按。');
    expect(html).not.toContain('scene_incomplete');
    expect(html).toContain('取消');
  });

  it('沒有取消權限（車手）時不顯示取消按鈕', () => {
    const html = renderToStaticMarkup(<MapWaitBlock job={job()} />);
    expect(html).not.toContain('取消');
    expect(html).toContain('不用一直按');
  });

  it('正在重試時顯示「正在重試取得地圖資料」', () => {
    const html = renderToStaticMarkup(
      <MapWaitBlock job={job({ status: 'queued', mapWait: { attempt: 4, nextRetryAt: null, message: '正在重試取得地圖資料，資料齊了就會開始產生影片，不用一直按。' } })} />,
    );
    expect(html).toContain('正在重試取得地圖資料（第 4 次）');
  });

  it('伺服器沒帶說明時用預設的白話說明', () => {
    const html = renderToStaticMarkup(<MapWaitBlock job={job({ mapWait: null })} />);
    expect(html).toContain('等待地圖資料');
    expect(html).toContain('不用一直按');
  });
});
