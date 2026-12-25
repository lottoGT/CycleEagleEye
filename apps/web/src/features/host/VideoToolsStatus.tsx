/**
 * 影片工具（FFmpeg 等，第一次啟動時從 npm 下載）的狀態與重試。
 * 設定頁顯示完整版（大小、來源、授權）；活動頁的紀念影片區塊只在還沒好時顯示精簡版。
 */
import { useCallback, useEffect, useState } from 'react';
import { videoToolsNotReadyMessage, type VideoToolsStatusResponse } from '@cgel/shared';
import { Button, toast } from '../../ui/index.js';
import { errorMessage, hostApi } from './api.js';
import { redirectIfUnauthorized } from './session.js';

export function videoToolsPollMs(resp: VideoToolsStatusResponse | null): number | null {
  if (!resp?.required) return null;
  switch (resp.status.state) {
    case 'ready':
      return null;
    case 'downloading':
    case 'installing':
      return 1000;
    default:
      return 5000;
  }
}

export interface VideoToolsBlockProps {
  resp: VideoToolsStatusResponse | null;
  compact?: boolean;
  busy: boolean;
  onRetry: () => void;
}

export function VideoToolsBlock({ resp, compact = false, busy, onRetry }: VideoToolsBlockProps) {
  if (!resp?.required) return null;
  const st = resp.status;
  if (compact && st.state === 'ready') return null;
  const percent = st.state === 'downloading' ? Math.floor(st.percent) : null;
  const size = `${(resp.downloadBytes / 1024 / 1024).toFixed(1)} MB`;
  return (
    <div className={`host-settings-current${st.state === 'error' ? ' is-error' : ''}`} data-video-tools-state={st.state} role="status">
      <div className="host-settings-row-head">
        <strong>{st.state === 'ready' ? '影片工具已就緒' : st.state === 'error' ? '影片工具下載失敗' : videoToolsNotReadyMessage(st)}</strong>
      </div>
      {st.state === 'error' ? (
        <>
          <p className="host-hint">{st.message}</p>
          <p className="host-hint">{st.next}{st.retryAt !== null ? '；程式稍後也會自動重試。' : ''}</p>
        </>
      ) : null}
      {percent !== null ? (
        <div className="host-pack-progress">
          <div className="host-pack-bar" role="progressbar" aria-label="影片工具下載進度" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
            <div className="host-pack-bar-fill" style={{ width: `${percent}%` }} />
          </div>
        </div>
      ) : null}
      {!compact ? (
        <p className="host-hint">
          產生紀念影片用的 FFmpeg 等工具（版本 {resp.version}，下載約 {size}）不放在安裝包裡，第一次開啟時由這台電腦從 {resp.sourceLabel} 下載。
          <a href={resp.packageUrl} target="_blank" rel="noreferrer">套件頁</a>・
          <a href={resp.licenseUrl} target="_blank" rel="noreferrer">FFmpeg 授權說明</a>
        </p>
      ) : null}
      {st.state === 'error' || st.state === 'missing' ? (
        <div className="host-inline-actions">
          <Button size="sm" variant="primary" busy={busy} onClick={onRetry}>
            重試
          </Button>
        </div>
      ) : null}
    </div>
  );
}

/** 讀狀態並在還沒好時輪詢 */
export function VideoToolsStatus({ compact = false }: { compact?: boolean }) {
  const [resp, setResp] = useState<VideoToolsStatusResponse | null>(null);
  const [busy, setBusy] = useState(false);
  const [tick, setTick] = useState(0);

  const load = useCallback(async (signalAlive: () => boolean) => {
    try {
      const next = await hostApi.videoTools();
      if (signalAlive()) setResp(next);
    } catch (err) {
      redirectIfUnauthorized(err);
    }
  }, []);

  useEffect(() => {
    let alive = true;
    void load(() => alive);
    return () => {
      alive = false;
    };
  }, [load]);

  useEffect(() => {
    const ms = videoToolsPollMs(resp);
    if (ms === null) return;
    let alive = true;
    const timer = setTimeout(() => void load(() => alive).then(() => alive && setTick((n) => n + 1)), ms);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [resp, tick, load]);

  const retry = async () => {
    setBusy(true);
    try {
      setResp(await hostApi.retryVideoTools());
    } catch (err) {
      if (!redirectIfUnauthorized(err)) toast(errorMessage(err), 'error');
    } finally {
      setBusy(false);
    }
  };

  return <VideoToolsBlock resp={resp} compact={compact} busy={busy} onRetry={() => void retry()} />;
}
