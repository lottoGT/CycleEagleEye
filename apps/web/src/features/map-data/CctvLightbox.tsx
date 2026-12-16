/**
 * CCTV 放大檢視（Lightbox）：全螢幕半透明遮罩 + 中央 16:9 畫面。
 * - 有 streamUrl 時以 <img src> 播伺服器轉送的即時 MJPEG，左上角標「即時」
 * - 沒有串流、載入失敗或連線結束時退回每 5 秒單張更新，標「每 5 秒更新」
 * - 連線結束時顯示「點一下繼續看」，點了重新開一條即時串流
 * - 關閉時立刻清掉 img.src 以中斷瀏覽器的串流連線
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { CCTV_REFRESH_MS, type CctvCamera } from '@cgel/shared';
import { useCctvFrame } from './RouteCctvPanel.js';
import { formatTime } from './present.js';
import './mapData.css';

/** 伺服器單次串流連線上限 10 分鐘；時間到伺服器結束回應，前端切回每 5 秒更新並顯示「點一下繼續看」 */
const CLIENT_LIVE_MAX_MS = 10 * 60 * 1000;

export type LightboxMode =
  | { kind: 'live'; attempt: number; loaded: boolean }
  | { kind: 'snapshot'; reason: 'no_stream' | 'error' | 'ended'; attempt: number };

export function initialLightboxMode(streamUrl: string | null): LightboxMode {
  return streamUrl
    ? { kind: 'live', attempt: 1, loaded: false }
    : { kind: 'snapshot', reason: 'no_stream', attempt: 0 };
}

/** 重試時加上不影響簽章驗證（exp/sig）的查詢參數，讓瀏覽器建立新連線 */
export function streamSrcForAttempt(streamUrl: string, attempt: number): string {
  if (attempt <= 1) return streamUrl;
  return `${streamUrl}${streamUrl.includes('?') ? '&' : '?'}_r=${attempt}`;
}

/** Lightbox 實際用到的攝影機欄位，同時相容 CctvCamera 與 NearbyCctvCamera */
export type CctvLightboxCamera = Pick<CctvCamera, 'id' | 'name' | 'road' | 'snapshotUrl' | 'streamUrl'>;

export function adjacentLightboxCamera<T extends Pick<CctvLightboxCamera, 'id'>>(
  cameras: readonly T[],
  currentId: string,
  delta: -1 | 1,
): T | null {
  if (cameras.length <= 1) return null;
  const idx = cameras.findIndex((c) => c.id === currentId);
  if (idx < 0) return cameras[0] ?? null;
  const nextIdx = (idx + delta + cameras.length) % cameras.length;
  return cameras[nextIdx] ?? null;
}

function SnapshotStage({ camera }: { camera: CctvLightboxCamera }) {
  const frame = useCctvFrame(camera.snapshotUrl, CCTV_REFRESH_MS);
  return (
    <>
      {frame.kind === 'ok' ? <img className="md-lb-img" src={frame.url} alt={`${camera.name} 畫面`} /> : null}
      {frame.kind === 'loading' ? <span className="md-lb-status">載入畫面…</span> : null}
      {frame.kind === 'error' ? <span className="md-cctv-error">{frame.message}</span> : null}
      {frame.kind === 'ok' && frame.capturedAt ? <span className="md-cctv-time">{formatTime(frame.capturedAt)}</span> : null}
    </>
  );
}

export interface CctvLightboxProps {
  camera: CctvLightboxCamera;
  /** 傳入多支攝影機清單時，全畫面檢視可左右切換 */
  cameras?: readonly CctvLightboxCamera[];
  onSelectCamera?: (camera: CctvLightboxCamera) => void;
  onClose: () => void;
}

export function CctvLightbox({ camera: initialCamera, cameras, onSelectCamera, onClose }: CctvLightboxProps) {
  const [internalCamId, setInternalCamId] = useState<string | null>(null);
  const camera =
    (internalCamId && cameras?.find((c) => c.id === internalCamId)) ||
    initialCamera;

  useEffect(() => {
    setInternalCamId(null);
  }, [initialCamera.id]);

  const list = cameras && cameras.length > 1 ? cameras : null;
  const currentIndex = list ? list.findIndex((c) => c.id === camera.id) : -1;

  const stepCamera = useCallback(
    (delta: -1 | 1) => {
      if (!list) return;
      const next = adjacentLightboxCamera(list, camera.id, delta);
      if (!next) return;
      if (onSelectCamera) {
        onSelectCamera(next);
      } else {
        setInternalCamId(next.id);
      }
    },
    [list, camera.id, onSelectCamera],
  );

  const [mode, setMode] = useState<LightboxMode>(() => initialLightboxMode(camera.streamUrl));
  const imgRef = useRef<HTMLImageElement | null>(null);

  // 切換不同攝影機時重置狀態
  useEffect(() => {
    setMode(initialLightboxMode(camera.streamUrl));
  }, [camera.id, camera.streamUrl]);

  // 按 Esc 關閉，左右鍵切換攝影機
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      } else if (list && e.key === 'ArrowLeft') {
        e.preventDefault();
        stepCamera(-1);
      } else if (list && e.key === 'ArrowRight') {
        e.preventDefault();
        stepCamera(1);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, list, stepCamera]);

  const liveSrc = mode.kind === 'live' && camera.streamUrl ? streamSrcForAttempt(camera.streamUrl, mode.attempt) : null;

  const fallBackToSnapshot = useCallback((reason: 'error' | 'ended') => {
    setMode((prev) => {
      if (prev.kind !== 'live') return prev;
      return { kind: 'snapshot', reason, attempt: prev.attempt };
    });
  }, []);

  // 啟動即時串流；關閉大圖或離開即時模式時清掉 img.src 立刻中斷連線（同時相容 React StrictMode 重掛）
  useEffect(() => {
    if (mode.kind !== 'live' || !liveSrc) return;
    const img = imgRef.current;
    if (!img) return;

    let active = true;
    let loaded = false;

    const onLoad = () => {
      if (!active) return;
      loaded = true;
      setMode((prev) => (prev.kind === 'live' && !prev.loaded ? { ...prev, loaded: true } : prev));
    };
    const onError = () => {
      if (!active) return;
      fallBackToSnapshot(loaded ? 'ended' : 'error');
    };

    img.addEventListener('load', onLoad);
    img.addEventListener('error', onError);
    img.src = liveSrc;

    const maxTimer = window.setTimeout(() => {
      if (active) fallBackToSnapshot('ended');
    }, CLIENT_LIVE_MAX_MS);

    return () => {
      active = false;
      window.clearTimeout(maxTimer);
      img.removeEventListener('load', onLoad);
      img.removeEventListener('error', onError);
      img.src = '';
      img.removeAttribute('src');
    };
  }, [mode.kind, liveSrc, fallBackToSnapshot]);

  const resumeLive = () => {
    if (!camera.streamUrl) return;
    setMode((prev) => ({ kind: 'live', attempt: prev.attempt + 1, loaded: false }));
  };

  const dialog = (
    <div
      className="md-lb-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={`${camera.name} 放大畫面`}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="md-lb-dialog">
        <header className="md-lb-head">
          <div className="md-lb-title">
            <strong>{camera.name}</strong>
            {camera.road ? <span className="md-lb-road">{camera.road}</span> : null}
            {list && currentIndex >= 0 ? (
              <span className="md-lb-counter">
                {currentIndex + 1} / {list.length}
              </span>
            ) : null}
          </div>
          <div className="md-lb-head-actions">
            {list ? (
              <>
                <button
                  type="button"
                  className="md-lb-nav-btn"
                  aria-label="上一支攝影機"
                  onClick={() => stepCamera(-1)}
                >
                  ‹ 上一台
                </button>
                <button
                  type="button"
                  className="md-lb-nav-btn"
                  aria-label="下一支攝影機"
                  onClick={() => stepCamera(1)}
                >
                  下一台 ›
                </button>
              </>
            ) : null}
            <button type="button" className="md-lb-close" aria-label="關閉" onClick={onClose}>
              ✕
            </button>
          </div>
        </header>

        <div className="md-lb-stage" data-mode={mode.kind}>
          {list ? (
            <>
              <button
                type="button"
                className="md-lb-stage-arrow md-lb-stage-prev"
                aria-label="上一支攝影機"
                onClick={() => stepCamera(-1)}
              >
                ‹
              </button>
              <button
                type="button"
                className="md-lb-stage-arrow md-lb-stage-next"
                aria-label="下一支攝影機"
                onClick={() => stepCamera(1)}
              >
                ›
              </button>
            </>
          ) : null}
          {mode.kind === 'live' && liveSrc ? (
            <>
              <img ref={imgRef} className="md-lb-img" alt={`${camera.name} 即時畫面`} />
              {!mode.loaded ? <span className="md-lb-status">連線即時畫面…</span> : null}
              <span className="md-lb-badge md-lb-badge-live">
                <span className="md-lb-dot" aria-hidden="true" />
                即時
              </span>
            </>
          ) : (
            <>
              <SnapshotStage camera={camera} />
              <span className="md-lb-badge md-lb-badge-snap">每 5 秒更新</span>
              {mode.kind === 'snapshot' && mode.reason === 'ended' && camera.streamUrl ? (
                <button type="button" className="md-lb-resume" onClick={resumeLive}>
                  點一下繼續看
                </button>
              ) : null}
              {mode.kind === 'snapshot' && mode.reason === 'error' && camera.streamUrl ? (
                <button type="button" className="md-lb-retry" onClick={resumeLive}>
                  重試即時
                </button>
              ) : null}
            </>
          )}
        </div>
      </div>
    </div>
  );

  return typeof document === 'undefined' ? dialog : createPortal(dialog, document.body);
}

let activePortal: { host: HTMLDivElement; root: Root } | null = null;

/** 給非 React 程式碼（例如 Leaflet 彈出視窗）呼叫，共用同一個 CctvLightbox 元件 */
export function openCctvLightbox(camera: CctvLightboxCamera): () => void {
  if (typeof document === 'undefined') return () => undefined;
  if (activePortal) {
    activePortal.root.unmount();
    activePortal.host.remove();
    activePortal = null;
  }
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const close = () => {
    if (activePortal?.root === root) activePortal = null;
    root.unmount();
    host.remove();
  };
  activePortal = { host, root };
  root.render(<CctvLightbox camera={camera} onClose={close} />);
  return close;
}
