import { describe, expect, it } from 'vitest';
import type { RecapVideoJob } from '@cgel/shared';
import { ApiRequestError } from '../../route-planner/api.js';
import {
  canShareVideoFiles,
  countRiderOwnPhotos,
  formatCountdown,
  formatMapWaitStatus,
  formatQueuePosition,
  formatRenderPercent,
  formatVideoBytes,
  formatVideoDuration,
  isRecapVideoVisible,
  isVideoJobCancelable,
  parseRecapVideoEnabled,
  recapVideoErrorMessage,
  recapVideoStatusLabel,
  recapVideoTriggerLabel,
  selectCuteBaseJob,
  selectCutePersonalJob,
  selectTargetVideoJob,
  selectTriggerVideoJob,
  shouldPollRecapVideos,
  shouldScheduleRecapVideoPoll,
  upsertRecapVideoJob,
  videoDownloadFilename,
  videoTargetLabel,
  videoTemplateBadge,
} from './logic.js';

function makeJob(overrides: Partial<RecapVideoJob> = {}): RecapVideoJob {
  return {
    id: '11111111-2222-3333-4444-555555555555',
    eventId: 'ev-1',
    riderId: null,
    template: 'map3d',
    status: 'queued',
    progress: null,
    queuePosition: 1,
    error: null,
    createdAt: 1000,
    finishedAt: null,
    downloadUrl: null,
    durationMs: null,
    sizeBytes: null,
    ...overrides,
  };
}

describe('輪詢開關與排程判斷', () => {
  it('只有存在 queued 或 rendering 工作時才輪詢', () => {
    expect(shouldPollRecapVideos([])).toBe(false);
    expect(shouldPollRecapVideos([makeJob({ status: 'done' }), makeJob({ status: 'failed' })])).toBe(false);
    expect(shouldPollRecapVideos([makeJob({ status: 'done' }), makeJob({ status: 'queued' })])).toBe(true);
    expect(shouldPollRecapVideos([makeJob({ status: 'rendering', progress: 0.4 })])).toBe(true);
  });

  it('分頁在背景時暫停輪詢，回到前景且有進行中工作才排程', () => {
    const active = [makeJob({ status: 'rendering', progress: 0.5 })];
    const doneOnly = [makeJob({ status: 'done' })];

    expect(shouldScheduleRecapVideoPoll(active, 'hidden')).toBe(false);
    expect(shouldScheduleRecapVideoPoll(active, 'visible')).toBe(true);
    expect(shouldScheduleRecapVideoPoll(doneOnly, 'visible')).toBe(false);
  });
});

describe('目標工作挑選與排序', () => {
  it('依 riderId 挑選最新的 3D 地圖版工作，忽略 cute 或其他車手', () => {
    const oldGroup = makeJob({ id: 'g-old', riderId: null, status: 'done', createdAt: 100 });
    const newGroup = makeJob({ id: 'g-new', riderId: null, status: 'rendering', createdAt: 300 });
    const cuteGroup = makeJob({ id: 'g-cute', riderId: null, template: 'cute', status: 'queued', createdAt: 400 });
    const riderJob = makeJob({ id: 'r-1', riderId: 'rider-1', status: 'done', createdAt: 500 });

    const jobs = [oldGroup, cuteGroup, riderJob, newGroup];
    expect(selectTargetVideoJob(jobs, null)?.id).toBe('g-new');
    expect(selectTargetVideoJob(jobs, 'rider-1')?.id).toBe('r-1');
    expect(selectTargetVideoJob(jobs, 'rider-2')).toBeNull();
    expect(selectCuteBaseJob(jobs)?.id).toBe('g-cute');
    expect(selectCutePersonalJob(jobs, 'rider-1')).toBeNull();
    expect(selectCutePersonalJob(jobs, null)).toBeNull();

    const cutePersonal = makeJob({ id: 'r-cute', riderId: 'rider-1', template: 'cute', status: 'rendering', progress: 0.4, createdAt: 600 });
    expect(selectCutePersonalJob([...jobs, cutePersonal], 'rider-1')?.id).toBe('r-cute');
    // Trigger 優先選進行中的工作
    expect(selectTriggerVideoJob([...jobs, cutePersonal], 'rider-1')?.id).toBe('r-cute');
  });

  it('計算車手自己上傳的照片張數，不計主辦人與其他車手', () => {
    const photos = [
      { uploader: { kind: 'rider' as const, riderId: 'r1', name: 'A' } },
      { uploader: { kind: 'rider' as const, riderId: 'r1', name: 'A' } },
      { uploader: { kind: 'rider' as const, riderId: 'r2', name: 'B' } },
      { uploader: { kind: 'host' as const, riderId: null, name: '主辦' } },
    ];
    expect(countRiderOwnPhotos(photos, 'r1')).toBe(2);
    expect(countRiderOwnPhotos(photos, 'r2')).toBe(1);
    expect(countRiderOwnPhotos(photos, 'r3')).toBe(0);
    expect(countRiderOwnPhotos(photos, null)).toBe(0);
  });

  it('upsertRecapVideoJob 會更新同 id 工作並依 createdAt 由新到舊排序', () => {
    const j1 = makeJob({ id: 'a', createdAt: 100, status: 'queued' });
    const j2 = makeJob({ id: 'b', createdAt: 200, status: 'done' });
    const updated = upsertRecapVideoJob([j2, j1], { ...j1, status: 'rendering', progress: 0.25 });

    expect(updated.map((j) => `${j.id}:${j.status}`)).toEqual(['b:done', 'a:rendering']);
  });
});

describe('狀態文字、片長與檔案大小格式', () => {
  it('正確顯示 queued、rendering、done、failed 狀態', () => {
    expect(formatQueuePosition(2)).toBe('排隊中，前面還有 2 支');
    expect(formatQueuePosition(0)).toBe('排隊中，前面還有 0 支');
    expect(formatQueuePosition(null)).toBe('排隊中');

    expect(formatRenderPercent(0)).toBe(0);
    expect(formatRenderPercent(0.456)).toBe(46);
    expect(formatRenderPercent(1.5)).toBe(100);
    expect(formatRenderPercent(null)).toBe(0);

    expect(recapVideoStatusLabel(makeJob({ status: 'queued', queuePosition: 3 }))).toBe('排隊中，前面還有 3 支');
    expect(recapVideoStatusLabel(makeJob({ status: 'rendering', progress: 0.72 }))).toBe('錄製中 72%');
    expect(recapVideoStatusLabel(makeJob({ status: 'done' }))).toBe('已完成');
    expect(recapVideoStatusLabel(makeJob({ status: 'failed', error: '失敗' }))).toBe('產生失敗');

    expect(recapVideoTriggerLabel(null)).toBe('紀念影片');
    expect(recapVideoTriggerLabel(makeJob({ status: 'queued' }))).toBe('排隊中');
    expect(recapVideoTriggerLabel(makeJob({ status: 'rendering', progress: 0.5 }))).toBe('錄製 50%');
    expect(recapVideoTriggerLabel(makeJob({ status: 'done', downloadUrl: '/api/recap/videos/x.mp4' }))).toBe('下載影片');
    expect(recapVideoTriggerLabel(makeJob({ status: 'done', downloadUrl: null }))).toBe('紀念影片');
    expect(recapVideoTriggerLabel(makeJob({ status: 'failed' }))).toBe('產生失敗');
  });

  it('正確格式化片長與檔案大小', () => {
    expect(formatVideoDuration(null)).toBe('—');
    expect(formatVideoDuration(-10)).toBe('—');
    expect(formatVideoDuration(84_000)).toBe('1:24');
    expect(formatVideoDuration(3_665_000)).toBe('1:01:05');

    expect(formatVideoBytes(null)).toBe('—');
    expect(formatVideoBytes(-1)).toBe('—');
    expect(formatVideoBytes(512)).toBe('512 B');
    expect(formatVideoBytes(45 * 1024)).toBe('45 KB');
    expect(formatVideoBytes(35.8 * 1024 * 1024)).toBe('35.8 MB');
    expect(formatVideoBytes(1.25 * 1024 * 1024 * 1024)).toBe('1.25 GB');
  });

  it('產生下載檔名與對象名稱', () => {
    expect(videoDownloadFilename(makeJob({ id: 'abcdef12-0000-0000-0000-000000000000', riderId: null }))).toBe(
      'recap-team-abcdef12.mp4',
    );
    expect(videoDownloadFilename(makeJob({ id: 'abcdef12-0000-0000-0000-000000000000', riderId: 'r1' }))).toBe(
      'recap-rider-abcdef12.mp4',
    );
    expect(videoDownloadFilename(makeJob({ id: 'abcdef12-0000-0000-0000-000000000000', riderId: null, template: 'cute' }))).toBe(
      'recap-painted-base-abcdef12.mp4',
    );
    expect(videoDownloadFilename(makeJob({ id: 'abcdef12-0000-0000-0000-000000000000', riderId: 'r1', template: 'cute' }))).toBe(
      'recap-painted-rider-abcdef12.mp4',
    );
    expect(videoTemplateBadge(makeJob({ template: 'cute', riderId: null }))).toBe('手繪版公版');
    expect(videoTemplateBadge(makeJob({ template: 'cute', riderId: 'r1' }))).toBe('手繪版照片版');
    expect(videoTemplateBadge(makeJob({ template: 'map3d', riderId: null }))).toBe('3D 地圖版公版');
    expect(videoTemplateBadge(makeJob({ template: 'map3d', riderId: 'r1' }))).toBe('3D 地圖版個人版');
    expect(videoTemplateBadge(makeJob({ template: 'realistic', riderId: null }))).toBe('衛星空拍團體版');
    expect(videoTemplateBadge(makeJob({ template: 'realistic', riderId: 'r1' }))).toBe('衛星空拍個人版');

    const riders = new Map([['r1', { name: 'Alex' }]]);
    expect(videoTargetLabel(null, riders)).toBe('團體版');
    expect(videoTargetLabel('r1', riders)).toBe('Alex');
    expect(videoTargetLabel('missing', riders)).toBe('車手個人版');
  });
});

describe('錯誤訊息與檔案分享偵測', () => {
  it('將伺服器錯誤碼與網路錯誤轉為白話訊息', () => {
    expect(recapVideoErrorMessage(new ApiRequestError(404, 'feature_disabled', 'raw'))).toContain('尚未開放');
    expect(recapVideoErrorMessage(new ApiRequestError(409, 'ride_not_ended', 'raw'))).toContain('活動還沒結束');
    expect(recapVideoErrorMessage(new ApiRequestError(409, 'recap_base_not_ready', 'raw'))).toContain('手繪版公版還沒完成');
    expect(recapVideoErrorMessage(new ApiRequestError(429, 'video_queue_full', 'raw'))).toContain('排隊已滿');
    expect(recapVideoErrorMessage(new ApiRequestError(422, 'video_template_unavailable', 'raw'))).toContain('已停用');
    expect(recapVideoErrorMessage(new ApiRequestError(403, 'forbidden', 'raw'))).toContain('沒有權限');
    expect(recapVideoErrorMessage(new ApiRequestError(401, 'unauthorized', 'raw'))).toContain('憑證已失效');
    expect(recapVideoErrorMessage(new ApiRequestError(0, 'network', 'raw'))).toContain('連不上伺服器');
    expect(recapVideoErrorMessage(new Error('自訂錯誤'))).toBe('自訂錯誤');
    expect(recapVideoErrorMessage('unknown')).toContain('失敗');
  });

  it('依 navigator.canShare({ files }) 判斷是否支援分享影片檔', () => {
    expect(canShareVideoFiles(undefined)).toBe(false);
    expect(canShareVideoFiles({})).toBe(false);
    expect(
      canShareVideoFiles({
        share: async () => {},
        canShare: () => false,
      }),
    ).toBe(false);
    expect(
      canShareVideoFiles({
        share: async () => {},
        canShare: ({ files }) => Boolean(files && files.length === 1 && files[0]?.type === 'video/mp4'),
      }),
    ).toBe(true);
    expect(
      canShareVideoFiles({
        share: async () => {},
        canShare: () => {
          throw new Error('not supported');
        },
      }),
    ).toBe(false);
  });
});

describe('recapVideo 功能開關判斷', () => {
  it('parseRecapVideoEnabled 只在 features.recapVideo === true 時回傳 true', () => {
    expect(parseRecapVideoEnabled({ features: { recapVideo: true } })).toBe(true);
    expect(parseRecapVideoEnabled({ features: { recapVideo: false } })).toBe(false);
    expect(parseRecapVideoEnabled({ features: { recapVideo: '1' } })).toBe(false);
    expect(parseRecapVideoEnabled({ features: {} })).toBe(false);
    expect(parseRecapVideoEnabled({})).toBe(false);
    expect(parseRecapVideoEnabled(null)).toBe(false);
    expect(parseRecapVideoEnabled(undefined)).toBe(false);
    expect(parseRecapVideoEnabled('invalid')).toBe(false);
  });

  it('isRecapVideoVisible 在載入中（null/undefined）與 false 時都隱藏', () => {
    expect(isRecapVideoVisible(null)).toBe(false);
    expect(isRecapVideoVisible(undefined)).toBe(false);
    expect(isRecapVideoVisible(false)).toBe(false);
    expect(isRecapVideoVisible(true)).toBe(true);
  });
});

describe('等待地圖資料（waiting_map）', () => {
  const NOW = 1_000_000;
  const waiting = (overrides: Partial<RecapVideoJob> = {}) =>
    makeJob({
      status: 'waiting_map',
      queuePosition: null,
      mapWait: { attempt: 3, nextRetryAt: NOW + 125_000, message: '公用地圖服務目前忙碌，系統會自動重試，資料齊了就會開始產生影片，不用一直按。' },
      ...overrides,
    });

  it('倒數文字 mm:ss，超過一小時加上時，負數與無效值當 0', () => {
    expect(formatCountdown(125_000)).toBe('02:05');
    expect(formatCountdown(600_000)).toBe('10:00');
    expect(formatCountdown(1_001)).toBe('00:02');
    expect(formatCountdown(3_723_000)).toBe('1:02:03');
    expect(formatCountdown(-5)).toBe('00:00');
    expect(formatCountdown(Number.NaN)).toBe('00:00');
  });

  it('狀態文字：等待地圖資料（第 N 次重試，下次 mm:ss 後）', () => {
    expect(formatMapWaitStatus(waiting().mapWait, NOW)).toBe('等待地圖資料（第 3 次重試，下次 02:05 後）');
    expect(recapVideoStatusLabel(waiting(), NOW)).toBe('等待地圖資料（第 3 次重試，下次 02:05 後）');
    // 時間到了還沒開始：不出現負的倒數
    expect(recapVideoStatusLabel(waiting(), NOW + 999_000)).toBe('等待地圖資料（第 3 次重試，下次 00:00 後）');
  });

  it('正在重試（沒有下次時間，狀態回到排隊或產生中）顯示「正在重試取得地圖資料」', () => {
    const retrying = { attempt: 2, nextRetryAt: null, message: 'x' };
    expect(recapVideoStatusLabel(makeJob({ status: 'queued', mapWait: retrying }), NOW)).toBe('正在重試取得地圖資料（第 2 次）');
    expect(recapVideoStatusLabel(makeJob({ status: 'rendering', progress: 0.01, mapWait: retrying }), NOW)).toBe('正在重試取得地圖資料（第 2 次）');
    expect(recapVideoStatusLabel(makeJob({ status: 'rendering', progress: 0.5 }), NOW)).toBe('錄製中 50%');
  });

  it('等待中的工作要持續輪詢、可以取消，播放器按鈕顯示等待地圖資料', () => {
    expect(shouldPollRecapVideos([waiting()])).toBe(true);
    expect(shouldScheduleRecapVideoPoll([waiting()], 'visible')).toBe(true);
    expect(isVideoJobCancelable(waiting())).toBe(true);
    expect(isVideoJobCancelable(makeJob({ status: 'queued' }))).toBe(true);
    expect(isVideoJobCancelable(makeJob({ status: 'rendering' }))).toBe(true);
    expect(isVideoJobCancelable(makeJob({ status: 'done' }))).toBe(false);
    expect(isVideoJobCancelable(makeJob({ status: 'failed' }))).toBe(false);
    expect(recapVideoTriggerLabel(waiting())).toBe('等待地圖資料');
    expect(selectTriggerVideoJob([waiting()], null)?.status).toBe('waiting_map');
  });

  it('取消不了已結束的工作有白話訊息', () => {
    expect(recapVideoErrorMessage(new ApiRequestError(409, 'video_not_cancellable', 'x'))).toBe('這支影片已經結束，不能取消。');
  });
});
