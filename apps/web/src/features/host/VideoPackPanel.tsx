import { useCallback, useEffect, useRef, useState } from 'react';
import type { VideoPackStatusResponse } from '@cgel/shared';
import { Button, confirmDialog, Notice, Panel, toast } from '../../ui/index.js';
import { errorMessage, hostApi } from './api.js';
import { redirectIfUnauthorized } from './session.js';
import {
  canStartVideoPackDownload,
  VIDEO_PACK_LICENSE_ACK_LABEL,
  VIDEO_PACK_POLL_MS,
  shouldPollVideoPack,
  videoPackView,
  type VideoPackView,
} from './videoPack.js';

export interface VideoPackSectionProps {
  view: VideoPackView;
  licenseUrl: string;
  accepted: boolean;
  onAcceptedChange: (next: boolean) => void;
  busy: boolean;
  onDownload: () => void;
  onCancel: () => void;
  onRemove: () => void;
}

/** 設定頁的「影片製作套件」區塊（純顯示，狀態由 useVideoPack 提供） */
export function VideoPackSection({
  view,
  licenseUrl,
  accepted,
  onAcceptedChange,
  busy,
  onDownload,
  onCancel,
  onRemove,
}: VideoPackSectionProps) {
  const canDownload = view.actions.download || view.actions.redownload;
  const showDisabledUpdate = !canDownload && view.downloadDisabledHint !== null;
  const removeLabel = view.kind === 'error' && view.videoUsable ? '清除提示' : '移除套件';
  return (
    <Panel title="紀念影片製作套件">
      <div className="host-settings-section" data-video-pack-state={view.kind}>
        <div className={`host-settings-current${view.tone === 'error' ? ' is-error' : ''}`}>
          <div className="host-settings-row-head">
            <strong>{view.title}</strong>
            {view.kind === 'installed' ? <span className="host-tag host-settings-badge-ok">可用</span> : null}
          </div>
          {view.lines.map((line) => (
            <p key={line} className="host-hint">
              {line}
            </p>
          ))}
          {view.kind === 'downloading' || view.kind === 'verifying' ? (
            <div className="host-pack-progress">
              <div
                className={`host-pack-bar${view.progressPercent === null ? ' is-indeterminate' : ''}`}
                role="progressbar"
                aria-label="影片製作套件下載進度"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={view.progressPercent ?? undefined}
              >
                <div className="host-pack-bar-fill" style={view.progressPercent === null ? undefined : { width: `${view.progressPercent}%` }} />
              </div>
              {view.progressLabel ? <span className="host-settings-meta">{view.progressLabel}</span> : null}
            </div>
          ) : null}
        </div>

        {view.showLicense && canDownload ? (
          <label className="host-pack-license">
            <input
              type="checkbox"
              checked={accepted}
              disabled={busy}
              onChange={(e) => onAcceptedChange(e.target.checked)}
            />
            <span>
              {VIDEO_PACK_LICENSE_ACK_LABEL}（個人與 3 人以內公司免費，其他情況請看{' '}
              <a href={licenseUrl} target="_blank" rel="noreferrer">
                remotion.dev/license
              </a>
              ）
            </span>
          </label>
        ) : null}

        {canDownload || showDisabledUpdate || view.actions.cancel || view.actions.remove ? (
        <div className="host-inline-actions">
          {canDownload ? (
            <Button
              variant={view.actions.download ? 'primary' : 'default'}
              busy={busy}
              disabled={!canStartVideoPackDownload(view, accepted, busy)}
              title={!accepted ? '請先勾選「我了解」' : undefined}
              onClick={onDownload}
            >
              {view.downloadLabel}
            </Button>
          ) : null}
          {showDisabledUpdate ? (
            <Button variant="default" disabled title={view.downloadDisabledHint ?? undefined}>
              {view.downloadLabel}
            </Button>
          ) : null}
          {view.actions.cancel ? (
            <Button variant="ghost" onClick={onCancel}>
              取消下載
            </Button>
          ) : null}
          {view.actions.remove ? (
            <Button variant="ghost" disabled={busy} onClick={onRemove}>
              {removeLabel}
            </Button>
          ) : null}
        </div>
        ) : null}
      </div>
    </Panel>
  );
}

export interface UseVideoPackResult {
  resp: VideoPackStatusResponse | null;
  view: VideoPackView;
  accepted: boolean;
  setAccepted: (v: boolean) => void;
  busy: boolean;
  download: () => Promise<void>;
  cancel: () => Promise<void>;
  remove: () => Promise<void>;
}

/** 讀取套件狀態；下載或驗證中每秒輪詢，結束後停止 */
export function useVideoPack(): UseVideoPackResult {
  const [resp, setResp] = useState<VideoPackStatusResponse | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [accepted, setAccepted] = useState(false);
  const [busy, setBusy] = useState(false);
  const alive = useRef(true);

  const load = useCallback(async () => {
    try {
      const next = await hostApi.videoPack();
      if (!alive.current) return;
      setResp(next);
      setLoadFailed(false);
    } catch (err) {
      if (redirectIfUnauthorized(err)) return;
      if (alive.current) setLoadFailed(true);
    }
  }, []);

  useEffect(() => {
    alive.current = true;
    void load();
    return () => {
      alive.current = false;
    };
  }, [load]);

  useEffect(() => {
    if (!shouldPollVideoPack(resp)) return;
    const timer = setInterval(() => void load(), VIDEO_PACK_POLL_MS);
    return () => clearInterval(timer);
  }, [resp, load]);

  const run = async (action: () => Promise<VideoPackStatusResponse>, okMessage?: string) => {
    setBusy(true);
    try {
      const next = await action();
      if (!alive.current) return;
      setResp(next);
      if (okMessage) toast(okMessage, 'ok');
    } catch (err) {
      if (redirectIfUnauthorized(err)) return;
      toast(errorMessage(err), 'error');
      await load();
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  const view = videoPackView(resp, loadFailed);
  return {
    resp,
    view,
    accepted,
    setAccepted,
    busy,
    download: () => run(() => hostApi.startVideoPack()),
    cancel: () => run(() => hostApi.cancelVideoPack()),
    remove: async () => {
      if (view.kind === 'error' && view.videoUsable) {
        await run(() => hostApi.removeVideoPack());
        return;
      }
      const ok = await confirmDialog({
        title: '移除手動下載的影片製作套件？',
        message: '移除後若有安裝包內建套件會恢復使用內建版本；已經產生的影片不受影響。',
        confirmLabel: '移除',
        danger: true,
      });
      if (ok) await run(() => hostApi.removeVideoPack(), '已移除影片製作套件');
    },
  };
}

