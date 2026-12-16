/**
 * 共用「紀念影片」卡片與播放器控制列收合按鈕：
 * - 手繪版團騎紀念片：
 *   - 主辦人：可按「產生手繪版公版」、查看排隊／進度／下載／失敗重試
 *   - 車友：公版完成後可「下載公版」；有上傳自己的照片時可「產生我的照片版」，沒有照片時只顯示「下載公版」
 * - 3D 地圖版紀念片：個人版／團體版產生、排隊、進度、下載、分享與失敗重試
 */
import { useEffect, useMemo, useState } from 'react';
import type { RecapVideoJob } from '@cgel/shared';
import { Button, Notice, Spinner, toast } from '../../../ui/index.js';
import { fetchRecapVideoBlob, type RecapVideoCredential } from './api.js';
import {
  RECAP_PAINTED_INFO_TEXT,
  RECAP_VIDEO_INFO_TEXT,
  canShareVideoFiles,
  formatMapWaitStatus,
  formatQueuePosition,
  formatRenderPercent,
  formatVideoBytes,
  formatVideoDuration,
  recapVideoErrorMessage,
  recapVideoTriggerLabel,
  selectCuteBaseJob,
  selectCutePersonalJob,
  selectTargetVideoJob,
  videoDownloadFilename,
} from './logic.js';
import { videoSubmittingKey, type UseRecapVideosResult } from './useRecapVideos.js';
import './video.css';

export interface RecapVideoActionsProps {
  job: RecapVideoJob;
  cred: RecapVideoCredential;
  eventTitle?: string;
  downloadLabel?: string;
  onRetry?: () => void;
  retrying?: boolean;
}

export function RecapVideoDownloadActions({
  job,
  cred,
  eventTitle,
  downloadLabel = '下載影片',
  onRetry,
  retrying = false,
}: RecapVideoActionsProps) {
  const [sharing, setSharing] = useState(false);
  const canShare = useMemo(() => canShareVideoFiles(), []);

  if (!job.downloadUrl) {
    return (
      <div className="rv-missing-file">
        <p className="rv-hint">影片檔案已不在主機上，請重新產生。</p>
        {onRetry ? (
          <Button size="sm" variant="primary" busy={retrying} onClick={onRetry}>
            重新產生
          </Button>
        ) : null}
      </div>
    );
  }

  const filename = videoDownloadFilename(job);

  const handleShare = async () => {
    if (!job.downloadUrl) return;
    setSharing(true);
    try {
      const blob = await fetchRecapVideoBlob(job.downloadUrl, cred);
      const file = new File([blob], filename, { type: 'video/mp4' });
      const nav = navigator;
      if (typeof nav.canShare === 'function' && !nav.canShare({ files: [file] })) {
        toast('這個裝置目前不支援直接分享影片檔，請改用下載影片。', 'error');
        return;
      }
      await nav.share({
        files: [file],
        title: eventTitle ? `${eventTitle}・紀念影片` : '紀念影片',
      });
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      toast(recapVideoErrorMessage(err), 'error');
    } finally {
      setSharing(false);
    }
  };

  return (
    <div className="rv-actions">
      <a
        href={job.downloadUrl}
        download={filename}
        className="ui-btn ui-btn-primary ui-btn-sm rv-download-link"
      >
        {downloadLabel}
      </a>
      {canShare ? (
        <Button size="sm" variant="default" busy={sharing} disabled={sharing} onClick={() => void handleShare()}>
          分享／存到相簿
        </Button>
      ) : null}
    </div>
  );
}

/** 每秒更新一次的現在時間（倒數用）；active 為 false 時不跑計時器 */
export function useNowMs(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [active]);
  return now;
}

/**
 * 等待地圖資料：「等待地圖資料（第 N 次重試，下次 mm:ss 後）」＋原因與下一步（server 給的說明），主辦人可以取消。
 * 影片工作不會失敗，系統會在背景重試，資料齊了就自動接著產生。
 */
export function MapWaitBlock({
  job,
  onCancel,
  cancelling = false,
}: {
  job: RecapVideoJob;
  onCancel?: () => void;
  cancelling?: boolean;
}) {
  const now = useNowMs(true);
  return (
    <div className="rv-body rv-map-wait">
      <div className="rv-status-row">
        <Spinner label="等待地圖資料" />
        <strong className="rv-status-text">{formatMapWaitStatus(job.mapWait, now)}</strong>
      </div>
      <p className="rv-hint">
        {job.mapWait?.message ?? '公用地圖服務目前忙碌，系統會自動重試，資料齊了就會開始產生影片，不用一直按。'}
      </p>
      {onCancel ? (
        <div className="rv-actions">
          <Button size="sm" variant="ghost" busy={cancelling} disabled={cancelling} onClick={onCancel}>
            取消
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function JobStatusBlock({
  job,
  cred,
  eventTitle,
  downloadLabel,
  retrying,
  disableAction,
  onRetry,
  extraDoneAction,
  canRetry = true,
  onCancel,
  cancelling = false,
}: {
  job: RecapVideoJob;
  cred: RecapVideoCredential;
  eventTitle?: string;
  downloadLabel?: string;
  retrying: boolean;
  disableAction: boolean;
  onRetry?: () => void;
  extraDoneAction?: { label: string; onClick: () => void; busy: boolean };
  canRetry?: boolean;
  onCancel?: () => void;
  cancelling?: boolean;
}) {
  if (job.status === 'waiting_map' || ((job.status === 'queued' || job.status === 'rendering') && job.mapWait)) {
    return <MapWaitBlock job={job} onCancel={onCancel} cancelling={cancelling} />;
  }
  if (job.status === 'queued') {
    return (
      <div className="rv-body">
        <div className="rv-status-row">
          <Spinner label="排隊中" />
          <strong className="rv-status-text">{formatQueuePosition(job.queuePosition)}</strong>
        </div>
        <p className="rv-hint">主機正在依序錄製，可以先離開，回來再下載。</p>
      </div>
    );
  }
  if (job.status === 'rendering') {
    const pct = formatRenderPercent(job.progress);
    return (
      <div className="rv-body">
        <div className="rv-progress-head">
          <span className="rv-status-text">錄製與合成中</span>
          <strong className="rv-pct">{pct}%</strong>
        </div>
        <div
          className="rv-progress-track"
          role="progressbar"
          aria-label="影片錄製進度"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={pct}
        >
          <div className="rv-progress-fill" style={{ width: `${pct}%` }} />
        </div>
        <p className="rv-hint">錄製中可以離開頁面，完成後回來即可下載。</p>
      </div>
    );
  }
  if (job.status === 'done') {
    return (
      <div className="rv-body">
        <div className="rv-done-meta">
          <span>片長 {formatVideoDuration(job.durationMs)}</span>
          <span>·</span>
          <span>檔案 {formatVideoBytes(job.sizeBytes)}</span>
        </div>
        <div className="rv-actions">
          <RecapVideoDownloadActions
            job={job}
            cred={cred}
            eventTitle={eventTitle}
            downloadLabel={downloadLabel}
            onRetry={canRetry ? onRetry : undefined}
            retrying={retrying}
          />
          {extraDoneAction ? (
            <Button
              size="sm"
              variant="ghost"
              busy={extraDoneAction.busy}
              disabled={disableAction}
              onClick={extraDoneAction.onClick}
            >
              {extraDoneAction.label}
            </Button>
          ) : null}
        </div>
      </div>
    );
  }
  return (
    <div className="rv-body">
      <Notice tone="error" title="影片產生失敗">
        <p>{job.error ?? '發生未知錯誤，請重新產生。'}</p>
      </Notice>
      {canRetry && onRetry ? (
        <div className="rv-actions">
          <Button size="sm" variant="primary" busy={retrying} disabled={disableAction} onClick={onRetry}>
            重新產生
          </Button>
        </div>
      ) : null}
    </div>
  );
}

export interface RecapVideoCardProps {
  cred: RecapVideoCredential;
  riderId: string | null;
  riderPhotoCount?: number;
  targetLabel?: string;
  eventTitle?: string;
  videos: UseRecapVideosResult;
  onClose?: () => void;
}

export function RecapVideoCard({
  cred,
  riderId,
  riderPhotoCount = 0,
  targetLabel,
  eventTitle,
  videos,
  onClose,
}: RecapVideoCardProps) {
  const map3dJob = useMemo(() => selectTargetVideoJob(videos.jobs, riderId, 'map3d'), [videos.jobs, riderId]);
  const cuteBaseJob = useMemo(() => selectCuteBaseJob(videos.jobs), [videos.jobs]);
  const cutePersonalJob = useMemo(() => selectCutePersonalJob(videos.jobs, riderId), [videos.jobs, riderId]);

  const anyBusy = videos.submittingKey !== null;
  const busyCuteBase = videos.submittingKey === videoSubmittingKey(null, 'cute');
  const busyCutePersonal = riderId !== null && videos.submittingKey === videoSubmittingKey(riderId, 'cute');
  const busyMap3d = videos.submittingKey === videoSubmittingKey(riderId, 'map3d');

  const cuteBaseReady = cuteBaseJob?.status === 'done' && Boolean(cuteBaseJob.downloadUrl);
  const isHost = cred.kind === 'host';
  const isSpectator = cred.kind === 'spectator';
  const showPersonalPhotosBlock = !isSpectator && riderId !== null && riderPhotoCount > 0;
  const spectatorMap3dJob = isSpectator
    ? selectTargetVideoJob(videos.jobs, null, 'map3d')
    : null;
  const spectatorMap3dReady = spectatorMap3dJob?.status === 'done' && Boolean(spectatorMap3dJob.downloadUrl);

  return (
    <section className="rv-card" aria-label="紀念影片">
      <header className="rv-card-head">
        <div className="rv-card-title-row">
          <h2 className="rv-card-title">紀念影片</h2>
          {targetLabel ? <span className="rv-badge">{targetLabel}</span> : null}
        </div>
        {onClose ? (
          <button type="button" className="rv-close-btn" aria-label="收起紀念影片" onClick={onClose}>
            ✕
          </button>
        ) : null}
      </header>

      {videos.actionError ? (
        <Notice tone="error">
          <p>{videos.actionError}</p>
        </Notice>
      ) : null}

      {videos.lastNotice ? <p className="rv-notice-inline">{videos.lastNotice}</p> : null}

      {videos.loading ? (
        <div className="rv-loading">
          <Spinner label="讀取紀念影片狀態" />
          <span className="rv-hint">讀取影片狀態中…</span>
        </div>
      ) : videos.loadError ? (
        <Notice tone="error" title="無法讀取影片狀態">
          <p>{videos.loadError}</p>
          <div className="rv-retry-row">
            <Button size="sm" onClick={() => void videos.refresh()}>
              重試
            </Button>
          </div>
        </Notice>
      ) : isSpectator ? (
        <div className="rv-sections">
          {!cuteBaseReady && !spectatorMap3dReady ? (
            <p className="rv-hint">主辦人還沒產生公版影片，完成後就能在這裡下載。</p>
          ) : (
            <>
              {cuteBaseReady && cuteBaseJob ? (
                <div className="rv-section" data-template="cute">
                  <div className="rv-section-head">
                    <strong className="rv-section-title">手繪版紀念片</strong>
                    <span className="rv-badge rv-badge-cute">公版</span>
                  </div>
                  <JobStatusBlock
                    job={cuteBaseJob}
                    cred={cred}
                    eventTitle={eventTitle}
                    downloadLabel="下載公版"
                    retrying={false}
                    disableAction={false}
                    canRetry={false}
                  />
                </div>
              ) : null}
              {spectatorMap3dReady && spectatorMap3dJob ? (
                <div className="rv-section" data-template="map3d">
                  <div className="rv-section-head">
                    <strong className="rv-section-title">3D 地圖版</strong>
                    <span className="rv-badge">公版</span>
                  </div>
                  <JobStatusBlock
                    job={spectatorMap3dJob}
                    cred={cred}
                    eventTitle={eventTitle}
                    downloadLabel="下載公版"
                    retrying={false}
                    disableAction={false}
                    canRetry={false}
                  />
                </div>
              ) : null}
            </>
          )}
        </div>
      ) : (
        <div className="rv-sections">
          {/* 手繪版團騎紀念片 */}
          <div className="rv-section" data-template="cute">
            <div className="rv-section-head">
              <strong className="rv-section-title">手繪版紀念片</strong>
              <span className="rv-badge rv-badge-cute">手繪版</span>
            </div>

            {/* 公版狀態與下載／產生 */}
            {!cuteBaseJob ? (
              <div className="rv-body">
                {isHost ? (
                  <>
                    <p className="rv-desc">{RECAP_PAINTED_INFO_TEXT}</p>
                    <div className="rv-actions">
                      <Button
                        size="sm"
                        variant="primary"
                        busy={busyCuteBase}
                        disabled={anyBusy}
                        onClick={() => void videos.generate(null, 'cute')}
                      >
                        產生手繪版公版
                      </Button>
                    </div>
                  </>
                ) : (
                  <p className="rv-hint">主辦人還沒產生手繪版公版，完成後就能在這裡下載。</p>
                )}
              </div>
            ) : (
              <JobStatusBlock
                job={cuteBaseJob}
                cred={cred}
                eventTitle={eventTitle}
                downloadLabel="下載公版"
                retrying={busyCuteBase}
                disableAction={anyBusy}
                canRetry={isHost}
                onRetry={isHost ? () => void videos.generate(null, 'cute') : undefined}
                onCancel={isHost ? () => void videos.cancel(cuteBaseJob.id) : undefined}
                cancelling={videos.cancellingId === cuteBaseJob.id}
              />
            )}

            {/* 個人照片版：有自己的照片時才顯示「產生我的照片版」，沒有照片時只顯示下載公版 */}
            {riderId !== null ? (
              showPersonalPhotosBlock ? (
                <div className="rv-sub-block">
                  <div className="rv-sub-head">
                    <span className="rv-sub-title">我的照片版（{riderPhotoCount} 張照片）</span>
                  </div>
                  {!cutePersonalJob ? (
                    <div className="rv-body">
                      {cuteBaseReady ? (
                        <>
                          <p className="rv-hint">在手繪版公版中穿插你上傳的照片停格，不重算 3D，合成速度很快。</p>
                          <div className="rv-actions">
                            <Button
                              size="sm"
                              variant="primary"
                              busy={busyCutePersonal}
                              disabled={anyBusy}
                              onClick={() => void videos.generate(riderId, 'cute')}
                            >
                              產生我的照片版
                            </Button>
                          </div>
                        </>
                      ) : (
                        <p className="rv-hint">等手繪版公版完成後，就能產生加入你照片的個人版。</p>
                      )}
                    </div>
                  ) : (
                    <JobStatusBlock
                      job={cutePersonalJob}
                      cred={cred}
                      eventTitle={eventTitle}
                      downloadLabel="下載我的照片版"
                      retrying={busyCutePersonal}
                      disableAction={anyBusy}
                      onRetry={() => void videos.generate(riderId, 'cute')}
                      onCancel={isHost ? () => void videos.cancel(cutePersonalJob.id) : undefined}
                      cancelling={videos.cancellingId === cutePersonalJob.id}
                      extraDoneAction={
                        cuteBaseReady
                          ? {
                              label: '重新產生我的照片版',
                              onClick: () => void videos.generate(riderId, 'cute'),
                              busy: busyCutePersonal,
                            }
                          : undefined
                      }
                    />
                  )}
                </div>
              ) : cuteBaseReady ? (
                <p className="rv-hint">目前沒有你上傳的活動照片，已提供公版下載。</p>
              ) : null
            ) : null}
          </div>

          {/* 3D 地圖版紀念片 */}
          <div className="rv-section" data-template="map3d">
            <div className="rv-section-head">
              <strong className="rv-section-title">3D 地圖版</strong>
              <span className="rv-badge">{riderId === null ? '團體版' : '個人版'}</span>
            </div>
            {!map3dJob ? (
              <div className="rv-body">
                <p className="rv-desc">{RECAP_VIDEO_INFO_TEXT}</p>
                <div className="rv-actions">
                  <Button
                    size="sm"
                    variant="default"
                    busy={busyMap3d}
                    disabled={anyBusy}
                    onClick={() => void videos.generate(riderId, 'map3d')}
                  >
                    產生影片
                  </Button>
                </div>
              </div>
            ) : (
              <JobStatusBlock
                job={map3dJob}
                cred={cred}
                eventTitle={eventTitle}
                retrying={busyMap3d}
                disableAction={anyBusy}
                onRetry={() => void videos.generate(riderId, 'map3d')}
                onCancel={isHost ? () => void videos.cancel(map3dJob.id) : undefined}
                cancelling={videos.cancellingId === map3dJob.id}
              />
            )}
          </div>
        </div>
      )}
    </section>
  );
}

export interface RecapVideoTriggerProps {
  job: RecapVideoJob | null;
  open: boolean;
  spectator?: boolean;
  onToggle: () => void;
}

export function RecapVideoTrigger({ job, open, spectator = false, onToggle }: RecapVideoTriggerProps) {
  const label = recapVideoTriggerLabel(job, spectator);
  const status = job?.status ?? 'none';
  return (
    <Button
      size="sm"
      variant={job?.status === 'done' && job.downloadUrl ? 'primary' : 'default'}
      className="rv-trigger"
      data-status={status}
      aria-expanded={open}
      onClick={onToggle}
    >
      {job?.status === 'queued' || job?.status === 'waiting_map' || job?.status === 'rendering' ? <Spinner /> : null}
      <span>{label}</span>
    </Button>
  );
}
