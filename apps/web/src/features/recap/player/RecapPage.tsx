/**
 * 回顧頁面的三種身分入口與 ?render=1 錄影橋接（window.__recapRender）。
 *
 * 路由：
 * - /ride/:eventId/recap        車手（從 localStorage 讀取 riderToken）
 * - /watch/:token/recap         觀戰者（團體版）
 * - /host/events/:eventId/recap 主辦人（cookie，可加 ?riderId= 看指定車手個人版）
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { RECAP_RENDER_TOKEN_PARAM, RECAP_VIDEO_FPS } from '@cgel/shared';
import { Link, useParams } from '../../../router.js';
import { Notice, Spinner } from '../../../ui/index.js';
import { useMapConfig } from '../../god-eye/mapConfig.js';
import { loadRider } from '../../rider/storage.js';
import { isLinkExpiredError, LINK_EXPIRED_BODY, LINK_EXPIRED_TITLE } from '../../spectator/linkExpired.js';
import { isRecapVideoVisible, useRecapVideoFlag } from '../video/index.js';
import { fetchRecapData, type RecapPageData, type RecapSource } from './api.js';
import { RecapPlayer, type RecapPlayerVideoPanel, type RecapRenderController, type RecapSeekResult } from './RecapPlayer.js';
import './recap.css';

export interface RecapRenderBridge {
  durationMs: number;
  fps: number;
  /** 回傳這一格有沒有載完（complete）；沒載完時錄影器要重試 */
  seek: (ms: number) => Promise<RecapSeekResult>;
  ready: Promise<void>;
}

declare global {
  interface Window {
    __recapRender?: RecapRenderBridge;
  }
}

interface SearchOptions {
  renderMode: boolean;
  imageryParam: string | null;
  riderId: string | null;
  renderToken: string | null;
}

function readSearchOptions(): SearchOptions {
  if (typeof window === 'undefined') {
    return { renderMode: false, imageryParam: null, riderId: null, renderToken: null };
  }
  const sp = new URLSearchParams(window.location.search);
  return {
    renderMode: sp.get('render') === '1',
    imageryParam: sp.get('imagery'),
    riderId: sp.get('riderId'),
    renderToken: sp.get(RECAP_RENDER_TOKEN_PARAM),
  };
}

type LoadState =
  | { kind: 'loading' }
  | { kind: 'error'; title: string; message: string; expired?: boolean }
  | { kind: 'ready'; data: RecapPageData };

function RecapShell({
  source,
  missingError,
  backHref,
}: {
  source: RecapSource | null;
  missingError?: { title: string; message: string };
  backHref: string | null;
}) {
  const opts = useMemo(() => readSearchOptions(), []);
  const config = useMapConfig();
  const recapVideoFlag = useRecapVideoFlag(opts.renderMode);
  const [load, setLoad] = useState<LoadState>(() =>
    source
      ? { kind: 'loading' }
      : {
          kind: 'error',
          title: missingError?.title ?? '無法開啟活動回顧',
          message: missingError?.message ?? '缺少存取憑證。',
        },
  );

  // ?render=1 時立即建立 window.__recapRender 橋接，避免呼叫端提早存取出現 race condition
  const readyResolveRef = useRef<(() => void) | null>(null);
  const readyRejectRef = useRef<((err: Error) => void) | null>(null);
  const bridgeRef = useRef<RecapRenderBridge | null>(null);

  useEffect(() => {
    if (!opts.renderMode) return;
    let settled = false;
    const ready = new Promise<void>((resolve, reject) => {
      readyResolveRef.current = () => {
        if (settled) return;
        settled = true;
        resolve();
      };
      readyRejectRef.current = (err: Error) => {
        if (settled) return;
        settled = true;
        reject(err);
      };
    });
    const bridge: RecapRenderBridge = {
      durationMs: 0,
      fps: RECAP_VIDEO_FPS,
      seek: async () => {
        await ready;
        return bridge.seek(0);
      },
      ready,
    };
    bridgeRef.current = bridge;
    window.__recapRender = bridge;

    return () => {
      if (window.__recapRender === bridge) {
        delete window.__recapRender;
      }
      bridgeRef.current = null;
      readyResolveRef.current = null;
      readyRejectRef.current = null;
    };
  }, [opts.renderMode]);

  const sourceKey = source
    ? source.kind === 'rider'
      ? `rider:${source.eventId}:${source.riderToken}`
      : source.kind === 'spectator'
        ? `spectator:${source.token}`
        : source.kind === 'render'
          ? `render:${source.eventId}:${source.renderToken}`
          : `host:${source.eventId}:${source.riderId ?? ''}`
    : 'none';

  useEffect(() => {
    if (!source) {
      if (opts.renderMode) {
        readyRejectRef.current?.(new Error(missingError?.message ?? '缺少存取憑證'));
      }
      return;
    }
    const ctrl = new AbortController();
    setLoad({ kind: 'loading' });
    fetchRecapData(source, ctrl.signal)
      .then((data) => {
        if (ctrl.signal.aborted) return;
        setLoad({ kind: 'ready', data });
      })
      .catch((err: unknown) => {
        if (ctrl.signal.aborted) return;
        const expired = isLinkExpiredError(err);
        const message = expired ? LINK_EXPIRED_BODY : err instanceof Error ? err.message : String(err);
        setLoad({
          kind: 'error',
          title: expired ? LINK_EXPIRED_TITLE : '無法載入活動回顧',
          message,
          expired,
        });
        if (opts.renderMode) {
          readyRejectRef.current?.(new Error(message));
        }
      });
    return () => ctrl.abort();
  }, [sourceKey]);

  useEffect(() => {
    if (config.state === 'error' && opts.renderMode) {
      readyRejectRef.current?.(new Error(`無法取得地圖設定：${config.message}`));
    }
  }, [config.state, opts.renderMode]);

  useEffect(() => {
    document.title = load.kind === 'ready' ? `活動回顧・${load.data.event.title}` : '活動回顧';
  }, [load]);

  const handleRenderReady = useCallback((controller: RecapRenderController) => {
    const bridge = bridgeRef.current;
    if (!bridge) return;
    bridge.durationMs = controller.durationMs;
    bridge.seek = controller.seek;
    readyResolveRef.current?.();
  }, []);

  const videoPanel = useMemo<RecapPlayerVideoPanel | null>(() => {
    if (!isRecapVideoVisible(recapVideoFlag) || opts.renderMode || load.kind !== 'ready' || !source) return null;
    if (source.kind === 'rider') {
      return {
        cred: { kind: 'rider', riderToken: source.riderToken },
        riderId: load.data.focusRiderId,
        targetLabel: '個人版',
      };
    }
    if (source.kind === 'spectator') {
      return {
        cred: { kind: 'spectator', token: source.token },
        riderId: null,
        targetLabel: '公版下載',
      };
    }
    if (source.kind === 'host') {
      const targetRiderId = source.riderId ?? null;
      const riderName = targetRiderId
        ? load.data.riders.find((r) => r.id === targetRiderId)?.name ?? '個人版'
        : '團體版';
      return {
        cred: { kind: 'host' },
        riderId: targetRiderId,
        targetLabel: riderName,
      };
    }
    return null;
  }, [recapVideoFlag, opts.renderMode, load, source]);

  if (load.kind === 'error' || config.state === 'error') {
    const title = load.kind === 'error' ? load.title : '無法取得地圖設定';
    const message =
      load.kind === 'error'
        ? load.message
        : config.state === 'error'
          ? config.message
          : '未知錯誤';
    return (
      <main className="rc-root">
        <div className="rc-center">
          <Notice tone="error" title={title}>
            <p>{message}</p>
            {backHref && !(load.kind === 'error' && load.expired) ? (
              <p>
                <Link href={backHref} className="ui-btn ui-btn-sm">
                  返回活動
                </Link>
              </p>
            ) : null}
          </Notice>
        </div>
      </main>
    );
  }

  if (load.kind === 'loading' || config.state === 'loading') {
    return (
      <main className="rc-root">
        <div className="rc-center">
          <Spinner label="載入活動回顧…" />
        </div>
      </main>
    );
  }

  return (
    <RecapPlayer
      data={load.data}
      config={config.value}
      renderMode={opts.renderMode}
      imageryParam={opts.imageryParam}
      backHref={backHref}
      videoPanel={videoPanel}
      onRenderReady={handleRenderReady}
    />
  );
}

export function RiderRecapPage() {
  const { eventId = '' } = useParams<{ eventId: string }>();
  const stored = useMemo(() => loadRider(eventId), [eventId]);
  const source = useMemo<RecapSource | null>(
    () => (stored ? { kind: 'rider', eventId, riderToken: stored.riderToken } : null),
    [eventId, stored?.riderToken],
  );
  return (
    <RecapShell
      source={source}
      missingError={{
        title: '這支手機還沒加入這個活動',
        message: '請用原本加入活動的瀏覽器開啟回顧連結，才能查看你的個人回顧與成績卡。',
      }}
      backHref={`/ride/${encodeURIComponent(eventId)}`}
    />
  );
}

export function SpectatorRecapPage() {
  const { token = '' } = useParams<{ token: string }>();
  const source = useMemo<RecapSource | null>(
    () => (token ? { kind: 'spectator', token } : null),
    [token],
  );
  return <RecapShell source={source} backHref={`/watch/${encodeURIComponent(token)}`} />;
}

export function HostRecapPage() {
  const { eventId = '' } = useParams<{ eventId: string }>();
  const opts = useMemo(() => readSearchOptions(), []);
  const source = useMemo<RecapSource | null>(
    () =>
      eventId
        ? opts.renderToken
          ? { kind: 'render', eventId, renderToken: opts.renderToken }
          : { kind: 'host', eventId, riderId: opts.riderId }
        : null,
    [eventId, opts.riderId, opts.renderToken],
  );
  return <RecapShell source={source} backHref={`/host/events/${encodeURIComponent(eventId)}`} />;
}

export default HostRecapPage;
