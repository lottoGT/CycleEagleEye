/**
 * 共用的「車手附近 CCTV」面板元件，供觀戰室與車手頁共用。
 * - 標題顯示「{車手名字} 附近的攝影機」
 * - 預設直接顯示最近一支攝影機的單張畫面，點畫面開 CctvLightbox 看即時串流
 * - 其餘攝影機列成可切換的小標籤（名字、距離）
 * - 附近 3 km 內沒有攝影機時顯示明確文字，不顯示假畫面或空白圖；來源錯誤照 sources 顯示原因
 */
import { useEffect, useState } from 'react';
import { CCTV_REFRESH_MS, NEARBY_CCTV_DEFAULT_RADIUS_M, type NearbyCctvCamera } from '@cgel/shared';
import { CctvLightbox } from './CctvLightbox.js';
import { formatNearbyDistance } from './nearbyCctvFollow.js';
import { formatTime } from './present.js';
import { useCctvFrame } from './RouteCctvPanel.js';
import { SourceNotes } from './SourceNotes.js';
import type { NearbyCctvState } from './useNearbyCctv.js';

export interface NearbyCctvPanelProps {
  riderId: string;
  riderName: string;
  hasPosition: boolean;
  state: NearbyCctvState;
  radiusM?: number;
  /** 畫面重新載入間隔（ms），預設沿用 CCTV_REFRESH_MS（5 秒） */
  refreshMs?: number;
  /** 是否顯示收合按鈕（手機觀戰室與車手頁用） */
  collapsible?: boolean;
  collapsed?: boolean;
  onToggleCollapsed?: () => void;
  /** 關閉／取消關注按鈕（選填） */
  onClose?: () => void;
  /** 查詢失敗時重試（選填） */
  onRetry?: () => void;
  /** 視覺樣式變體：dock 嵌入在觀戰室側邊面板內、card 獨立卡片（車手頁） */
  variant?: 'dock' | 'card';
}

function NearbyCctvStage({
  camera,
  refreshMs,
  onOpenLightbox,
}: {
  camera: NearbyCctvCamera;
  refreshMs: number;
  onOpenLightbox: (cam: NearbyCctvCamera) => void;
}) {
  const frame = useCctvFrame(camera.snapshotUrl, refreshMs);

  return (
    <button
      type="button"
      className="md-cctv-frame md-cctv-clickable"
      data-state={frame.kind}
      aria-label={`放大檢視 ${camera.name}`}
      onClick={() => onOpenLightbox(camera)}
    >
      {frame.kind === 'ok' ? (
        <img src={frame.url} alt={`${camera.name} 即時畫面`} decoding="async" />
      ) : null}
      {frame.kind === 'loading' ? <span className="md-muted">載入畫面…</span> : null}
      {frame.kind === 'error' ? <span className="md-cctv-error">{frame.message}</span> : null}
      <span className="md-cctv-zoom" aria-hidden="true">
        {camera.streamUrl ? '即時放大' : '放大'}
      </span>
      {frame.kind === 'ok' && frame.capturedAt ? <span className="md-cctv-time">{formatTime(frame.capturedAt)}</span> : null}
    </button>
  );
}

function radiusKmLabel(radiusM: number): string {
  const km = radiusM / 1000;
  return Number.isInteger(km) ? String(km) : km.toFixed(1);
}

export function NearbyCctvPanel({
  riderId,
  riderName,
  hasPosition,
  state,
  radiusM = NEARBY_CCTV_DEFAULT_RADIUS_M,
  refreshMs = CCTV_REFRESH_MS,
  collapsible = false,
  collapsed = false,
  onToggleCollapsed,
  onClose,
  onRetry,
  variant = 'dock',
}: NearbyCctvPanelProps) {
  const cameras = state.data?.cameras ?? [];
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [lightboxCam, setLightboxCam] = useState<NearbyCctvCamera | null>(null);

  // 換車手時重置選中的攝影機與大圖
  useEffect(() => {
    setSelectedId(null);
    setLightboxCam(null);
  }, [riderId]);

  const activeCam = (selectedId ? cameras.find((c) => c.id === selectedId) : null) ?? cameras[0] ?? null;

  return (
    <section
      className={`md-cctv md-nearby ${variant === 'card' ? 'md-nearby-card' : ''}`}
      data-collapsed={collapsed ? 'true' : 'false'}
      aria-label={`${riderName} 附近的攝影機`}
    >
      <header className="md-nearby-head">
        <div className="md-nearby-heading">
          <h3>{riderName} 附近的攝影機</h3>
          {state.data ? <span className="md-muted">{cameras.length} 支</span> : null}
          {state.loading && state.data ? <span className="md-muted">更新中…</span> : null}
        </div>
        <div className="md-nearby-actions">
          {collapsible && onToggleCollapsed ? (
            <button
              type="button"
              className="md-nearby-btn"
              aria-expanded={!collapsed}
              onClick={onToggleCollapsed}
            >
              {collapsed ? '展開' : '收合'}
            </button>
          ) : null}
          {onClose ? (
            <button
              type="button"
              className="md-nearby-btn md-nearby-close"
              aria-label="關閉附近攝影機"
              title="關閉"
              onClick={onClose}
            >
              ✕
            </button>
          ) : null}
        </div>
      </header>

      {!collapsed ? (
        <div className="md-nearby-body">
          {!hasPosition ? (
            <p className="md-muted">等待 {riderName} 回報位置…</p>
          ) : state.loading && !state.data ? (
            <p className="md-muted">查詢附近攝影機…</p>
          ) : state.error && !state.data ? (
            <div className="md-nearby-err">
              <p className="md-cctv-error">查詢失敗：{state.error}</p>
              {onRetry ? (
                <button type="button" className="md-link" onClick={onRetry}>
                  重新查詢
                </button>
              ) : null}
            </div>
          ) : state.data ? (
            <>
              {activeCam ? (
                <>
                  <div className="md-cctv-title">
                    <strong>{activeCam.name}</strong>
                    <span className="md-muted">
                      {activeCam.road ? `${activeCam.road} · ` : ''}
                      距離 {formatNearbyDistance(activeCam.distanceM)}
                    </span>
                  </div>
                  <NearbyCctvStage camera={activeCam} refreshMs={refreshMs} onOpenLightbox={setLightboxCam} />
                  {cameras.length > 1 ? (
                    <div className="md-nearby-chips" role="group" aria-label="切換附近攝影機">
                      {cameras.map((c) => (
                        <button
                          key={c.id}
                          type="button"
                          className="md-nearby-chip"
                          aria-pressed={c.id === activeCam.id}
                          onClick={() => setSelectedId(c.id)}
                        >
                          <span className="md-nearby-chip-name">{c.name}</span>
                          <span className="md-nearby-chip-dist">{formatNearbyDistance(c.distanceM)}</span>
                        </button>
                      ))}
                    </div>
                  ) : null}
                </>
              ) : (
                <p className="md-muted">附近 {radiusKmLabel(radiusM)} 公里內沒有公開攝影機</p>
              )}
              {state.error ? <p className="md-cctv-error">更新失敗：{state.error}</p> : null}
              <SourceNotes sources={state.data.sources} onlyProblems />
            </>
          ) : null}
        </div>
      ) : null}

      {lightboxCam ? <CctvLightbox camera={lightboxCam} onClose={() => setLightboxCam(null)} /> : null}
    </section>
  );
}
