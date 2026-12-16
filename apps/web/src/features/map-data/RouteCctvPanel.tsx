/**
 * 沿線 CCTV 面板：顯示目前位置前方最近的攝影機，畫面每 5 秒更新；可以展開看其他沿線攝影機、
 * 點一支固定看它。畫面一律經過伺服器代理；取不到就寫「目前無法取得畫面」，不放假畫面。
 */
import { useEffect, useMemo, useState } from 'react';
import { CCTV_REFRESH_MS, type CctvCamera } from '@cgel/shared';
import { nearestCameraAhead } from '../god-eye/CctvPanel.js';
import { fetchSnapshot } from './api.js';
import { CctvLightbox } from './CctvLightbox.js';
import { formatTime, km } from './present.js';
import type { Slot } from './useMapData.js';
import type { RouteCctvResponse } from '@cgel/shared';
import { SourceNotes } from './SourceNotes.js';

interface Props {
  slot: Slot<RouteCctvResponse>;
  /** 目前位置的路線里程（預覽是光點，觀戰室是鏡頭追的對象）；不知道時為 null */
  currentDistM: number | null;
  /** 預設展開清單 */
  compact?: boolean;
  /** 點清單裡的攝影機時（例如讓地圖飛過去） */
  onPick?: (camera: CctvCamera) => void;
  /** 由外部（例如點了 3D 地圖上的攝影機圖示）指定要固定的攝影機 */
  externalPin?: { id: string; key: number } | null;
}

type FrameState =
  | { kind: 'loading' }
  | { kind: 'ok'; url: string; capturedAt: number | null }
  | { kind: 'error'; message: string; lastUrl: string | null };

/** 定時抓一支攝影機的畫面。下一張載好才換，失敗時保留上一張並標示 */
export function useCctvFrame(url: string | null, refreshMs = CCTV_REFRESH_MS): FrameState {
  const [state, setState] = useState<FrameState>({ kind: 'loading' });
  useEffect(() => {
    if (!url) {
      setState({ kind: 'error', message: '目前無法取得畫面（這支攝影機沒有靜態畫面）', lastUrl: null });
      return;
    }
    let alive = true;
    let current: string | null = null;
    let ctrl: AbortController | null = null;
    setState({ kind: 'loading' });
    const tick = async () => {
      ctrl?.abort();
      ctrl = new AbortController();
      try {
        const frame = await fetchSnapshot(url, ctrl.signal);
        if (!alive) {
          URL.revokeObjectURL(frame.objectUrl);
          return;
        }
        if (current) URL.revokeObjectURL(current);
        current = frame.objectUrl;
        setState({ kind: 'ok', url: frame.objectUrl, capturedAt: frame.capturedAt });
      } catch (err) {
        if (!alive || ctrl.signal.aborted) return;
        setState({ kind: 'error', message: err instanceof Error ? err.message : '目前無法取得畫面', lastUrl: null });
      }
    };
    void tick();
    // 分頁在背景時不更新，省流量也不打來源站
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void tick();
    }, refreshMs);
    return () => {
      alive = false;
      window.clearInterval(timer);
      ctrl?.abort();
      if (current) URL.revokeObjectURL(current);
    };
  }, [url, refreshMs]);
  return state;
}

export function RouteCctvPanel({ slot, currentDistM, compact = false, onPick, externalPin }: Props) {
  const cameras = slot.data?.cameras ?? [];
  const [pinnedId, setPinnedId] = useState<string | null>(null);
  const [listOpen, setListOpen] = useState(!compact);
  const [lightboxCam, setLightboxCam] = useState<CctvCamera | null>(null);
  useEffect(() => {
    if (externalPin) setPinnedId(externalPin.id);
  }, [externalPin]);
  const pinned = pinnedId ? (cameras.find((c) => c.id === pinnedId) ?? null) : null;
  const ahead = useMemo(() => (currentDistM === null ? (cameras[0] ?? null) : nearestCameraAhead(cameras, currentDistM)), [cameras, currentDistM]);
  const cam = pinned ?? ahead;
  const frame = useCctvFrame(cam?.snapshotUrl ?? null);

  if (!slot.data) {
    return (
      <div className="md-cctv">
        <h3>沿線 CCTV</h3>
        <p className="md-muted">{slot.error ? `載入失敗：${slot.error}` : '載入攝影機清單…'}</p>
      </div>
    );
  }

  const metaText = cam
    ? [
        cam.road ?? '',
        currentDistM === null
          ? `里程 ${km(cam.routeDistM)}`
          : cam.routeDistM >= currentDistM
            ? `前方 ${km(cam.routeDistM - currentDistM)}`
            : `後方 ${km(currentDistM - cam.routeDistM)}`,
        pinned ? '已固定' : '',
      ]
        .filter(Boolean)
        .join(' · ')
    : '';

  return (
    <div className="md-cctv">
      <h3>
        沿線 CCTV <span className="md-muted">{cameras.length} 支</span>
      </h3>
      {cam ? (
        <div className="md-cctv-stage">
          <button
            type="button"
            className="md-cctv-frame md-cctv-clickable"
            data-state={frame.kind}
            aria-label={`放大檢視 ${cam.name}`}
            onClick={() => setLightboxCam(cam)}
          >
            {frame.kind === 'ok' ? <img src={frame.url} alt={`${cam.name} 即時畫面`} /> : null}
            {frame.kind === 'loading' ? <span className="md-muted">載入畫面…</span> : null}
            {frame.kind === 'error' ? <span className="md-cctv-error">{frame.message}</span> : null}
            <span className="md-cctv-overlay-top">
              <strong className="md-cctv-cam-name">{cam.name}</strong>
              <span className="md-cctv-cam-meta">{metaText}</span>
            </span>
            <span className="md-cctv-zoom" aria-hidden="true">
              {cam.streamUrl ? '即時放大' : '放大'}
            </span>
            {frame.kind === 'ok' && frame.capturedAt ? <span className="md-cctv-time">{formatTime(frame.capturedAt)}</span> : null}
          </button>
          {cameras.length > 1 || pinned ? (
            <div className="md-cctv-overlay-actions">
              {cameras.length > 1 ? (
                <button
                  type="button"
                  className="md-cctv-chip-btn"
                  aria-expanded={listOpen}
                  aria-label={listOpen ? '收合沿線攝影機' : `看其他沿線攝影機（${cameras.length}）`}
                  onClick={() => setListOpen((o) => !o)}
                >
                  {listOpen ? '收合清單' : `看其他 (${cameras.length})`}
                </button>
              ) : null}
              {pinned ? (
                <button type="button" className="md-cctv-chip-btn" onClick={() => setPinnedId(null)}>
                  改回自動
                </button>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : (
        <p className="md-muted">{cameras.length === 0 ? '這條路線附近沒有公開的路況攝影機' : '前方已經沒有攝影機'}</p>
      )}

      {cameras.length > 1 && listOpen ? (
        <ol className="md-cctv-list">
          {cameras.map((c) => (
            <li key={c.id}>
              <button
                type="button"
                aria-pressed={c.id === cam?.id}
                onClick={() => {
                  setPinnedId(c.id);
                  onPick?.(c);
                }}
              >
                <span className="md-cctv-km">{km(c.routeDistM)}</span>
                <span className="md-cctv-name">{c.name}</span>
              </button>
            </li>
          ))}
        </ol>
      ) : null}
      <SourceNotes sources={slot.data.sources} onlyProblems />
      {lightboxCam ? <CctvLightbox camera={lightboxCam} onClose={() => setLightboxCam(null)} /> : null}
    </div>
  );
}
