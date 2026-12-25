/**
 * 主辦人活動詳細頁的「紀念影片」區塊：
 * - 列出全部工作（風格徽章、車手名字或公版／團體版、狀態、下載／分享／重新產生）
 * - 「產生手繪版公版」與「產生 3D 地圖版公版」按鈕
 */
import { useMemo } from 'react';
import type { HostRider, RecapVideoJob } from '@cgel/shared';
import { Button, Notice, Panel, Spinner } from '../../../ui/index.js';
import {
  RECAP_PAINTED_INFO_TEXT,
  formatQueuePosition,
  formatRenderPercent,
  formatVideoBytes,
  formatVideoDuration,
  recapVideoStatusLabel,
  videoTargetLabel,
  videoTemplateBadge,
} from './logic.js';
import { MapWaitBlock, RecapVideoDownloadActions } from './RecapVideoCard.js';
import { VideoToolsStatus } from '../../host/VideoToolsStatus.js';
import { useRecapVideos, videoSubmittingKey } from './useRecapVideos.js';
import './video.css';

const HOST_VIDEO_CRED = { kind: 'host' as const };

export interface RecapVideoHostPanelProps {
  eventId: string;
  eventTitle?: string;
  riders: readonly HostRider[];
}

export function RecapVideoHostPanel({ eventId, eventTitle, riders }: RecapVideoHostPanelProps) {
  const videos = useRecapVideos(eventId, HOST_VIDEO_CRED);
  const riderMap = useMemo(
    () => new Map(riders.map((r) => [r.id, r])),
    [riders],
  );

  const submittingCuteBase = videos.submittingKey === videoSubmittingKey(null, 'cute');
  const submittingMap3dBase = videos.submittingKey === videoSubmittingKey(null, 'map3d');

  return (
    <Panel
      title={
        <>
          紀念影片
          {videos.jobs.length > 0 ? (
            <span className="host-muted host-title-extra">・{videos.jobs.length} 支</span>
          ) : null}
        </>
      }
      actions={
        <div className="rv-host-actions">
          <Button
            size="sm"
            variant="primary"
            busy={submittingCuteBase}
            disabled={videos.submittingKey !== null}
            onClick={() => void videos.generate(null, 'cute')}
          >
            產生手繪版公版
          </Button>
          <Button
            size="sm"
            variant="default"
            busy={submittingMap3dBase}
            disabled={videos.submittingKey !== null}
            onClick={() => void videos.generate(null, 'map3d')}
          >
            產生 3D 地圖版公版
          </Button>
        </div>
      }
    >
      <div className="rv-host-wrap">
        <p className="host-hint">{RECAP_PAINTED_INFO_TEXT}</p>
        <VideoToolsStatus compact />

        {videos.actionError ? (
          <Notice tone="error">
            <p>{videos.actionError}</p>
          </Notice>
        ) : null}

        {videos.lastNotice ? <p className="rv-notice-inline">{videos.lastNotice}</p> : null}

        {videos.loading ? (
          <div className="rv-loading">
            <Spinner label="讀取紀念影片工作列表" />
            <span className="rv-hint">載入中…</span>
          </div>
        ) : videos.loadError ? (
          <Notice tone="error" title="無法載入紀念影片">
            <p>{videos.loadError}</p>
            <div className="rv-retry-row">
              <Button size="sm" onClick={() => void videos.refresh()}>
                重試
              </Button>
            </div>
          </Notice>
        ) : videos.jobs.length === 0 ? (
          <p className="host-muted rv-host-empty">
            還沒有影片工作。活動結束後可按「產生手繪版公版」或「產生 3D 地圖版公版」，或到回顧頁為個別車手產生個人版。
          </p>
        ) : (
          <ul className="rv-host-list" aria-label="紀念影片工作列表">
            {videos.jobs.map((job) => (
              <HostVideoRow
                key={job.id}
                job={job}
                rider={job.riderId ? riderMap.get(job.riderId) ?? null : null}
                riderMap={riderMap}
                eventTitle={eventTitle}
                retrying={videos.submittingKey === videoSubmittingKey(job.riderId, job.template)}
                disableRetry={videos.submittingKey !== null}
                onRetry={() => void videos.generate(job.riderId, job.template)}
                onCancel={() => void videos.cancel(job.id)}
                cancelling={videos.cancellingId === job.id}
              />
            ))}
          </ul>
        )}
      </div>
    </Panel>
  );
}

function HostVideoRow({
  job,
  rider,
  riderMap,
  eventTitle,
  retrying,
  disableRetry,
  onRetry,
  onCancel,
  cancelling,
}: {
  job: RecapVideoJob;
  rider: HostRider | null;
  riderMap: ReadonlyMap<string, { name: string }>;
  eventTitle?: string;
  retrying: boolean;
  disableRetry: boolean;
  onRetry: () => void;
  onCancel: () => void;
  cancelling: boolean;
}) {
  const waitingMap = job.status === 'waiting_map' || ((job.status === 'queued' || job.status === 'rendering') && Boolean(job.mapWait));
  const label = videoTargetLabel(job.riderId, riderMap);
  const badge = videoTemplateBadge(job);
  const pct = formatRenderPercent(job.progress);

  return (
    <li className="rv-host-item" data-status={job.status} data-template={job.template}>
      <div className="rv-host-item-top">
        <div className="rv-host-target">
          <span className={job.template === 'cute' ? 'rv-badge rv-badge-cute' : 'rv-badge rv-badge-team'}>
            {badge}
          </span>
          {job.riderId !== null ? (
            <span className="rv-rider-name">
              {rider ? (
                <span className="host-swatch" style={{ background: rider.color }} aria-hidden />
              ) : null}
              <strong>{label}</strong>
            </span>
          ) : null}
        </div>
        <span className="rv-status-pill" data-status={job.status}>
          {waitingMap ? '等待地圖資料' : recapVideoStatusLabel(job)}
        </span>
      </div>

      {waitingMap ? (
        <MapWaitBlock job={job} onCancel={onCancel} cancelling={cancelling} />
      ) : job.status === 'queued' ? (
        <div className="rv-host-cancelable">
          <p className="rv-hint">{formatQueuePosition(job.queuePosition)}</p>
          <Button size="sm" variant="ghost" busy={cancelling} disabled={cancelling} onClick={onCancel}>
            取消
          </Button>
        </div>
      ) : job.status === 'rendering' ? (
        <div className="rv-host-cancelable">
          <div
            className="rv-progress-track"
            role="progressbar"
            aria-label={`${job.riderId === null ? badge : label} 錄製進度`}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={pct}
          >
            <div className="rv-progress-fill" style={{ width: `${pct}%` }} />
          </div>
          <Button size="sm" variant="ghost" busy={cancelling} disabled={cancelling} onClick={onCancel}>
            取消
          </Button>
        </div>
      ) : job.status === 'done' ? (
        <div className="rv-host-done">
          <span className="rv-done-meta">
            <span>片長 {formatVideoDuration(job.durationMs)}</span>
            <span>·</span>
            <span>檔案 {formatVideoBytes(job.sizeBytes)}</span>
          </span>
          <RecapVideoDownloadActions
            job={job}
            cred={HOST_VIDEO_CRED}
            eventTitle={eventTitle}
            downloadLabel={job.template === 'cute' && job.riderId === null ? '下載公版' : '下載影片'}
            onRetry={onRetry}
            retrying={retrying}
          />
        </div>
      ) : (
        <div className="rv-host-failed">
          <p className="rv-error-text">{job.error ?? '發生未知錯誤'}</p>
          <Button size="sm" variant="primary" busy={retrying} disabled={disableRetry} onClick={onRetry}>
            重新產生
          </Button>
        </div>
      )}
    </li>
  );
}
