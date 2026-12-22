/**
 * 戰情情報欄專用 CCTV 面板：
 * - 預設 1 欄大圖；情報欄寬度 >= 560 px 時切換成 2 欄格線
 * - 每張卡片顯示攝影機名稱、路段／里程與更新時間
 * - 點畫面放大成全畫面 CctvLightbox（可左右切換與鍵盤 ←/→ 切換）
 * - 點卡片標題或「定位」按鈕可讓 3D 地圖飛往攝影機位置並高亮
 * - 沒有攝影機或載入失敗時沿用誠實訊息與來源狀態，並放大字級
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import type { CctvCamera, NearbyCctvCamera, RouteCctvResponse } from '@cgel/shared';
import { CctvLightbox, type CctvLightboxCamera } from './CctvLightbox.js';
import type { NearbyCctvDockModel } from './MapDataDock.js';
import { formatNearbyDistance } from './nearbyCctvFollow.js';
import { formatTime, km } from './present.js';
import { useCctvFrame } from './RouteCctvPanel.js';
import { SourceNotes } from './SourceNotes.js';
import type { Slot } from './useMapData.js';

type GridCamera = (CctvCamera | NearbyCctvCamera) & {
  metaText: string;
};

const INITIAL_VISIBLE_CAMERAS = 8;

function CctvGridCard({
  camera,
  highlighted,
  highlightKey,
  onLocate,
  onOpenLightbox,
}: {
  camera: GridCamera;
  highlighted: boolean;
  highlightKey: number;
  onLocate?: (camera: GridCamera) => void;
  onOpenLightbox: (camera: GridCamera) => void;
}) {
  const frame = useCctvFrame(camera.snapshotUrl);
  const cardRef = useRef<HTMLElement>(null);

  useEffect(() => {
    if (!highlighted) return;
    cardRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }, [highlighted, highlightKey]);

  const timeLabel =
    frame.kind === 'ok' && frame.capturedAt
      ? `更新 ${formatTime(frame.capturedAt)}`
      : frame.kind === 'loading'
        ? '載入畫面…'
        : '暫無畫面';

  return (
    <article
      ref={cardRef}
      className="id-cctv-card"
      data-camera-id={camera.id}
      data-highlighted={highlighted ? 'true' : undefined}
    >
      <header className="id-cctv-card-head">
        <button
          type="button"
          className="id-cctv-card-title-btn"
          onClick={() => onLocate?.(camera)}
          title="飛往地圖檢視攝影機位置並高亮"
        >
          <span className="id-cctv-card-name">{camera.name}</span>
          <span className="id-cctv-card-meta">{camera.metaText}</span>
        </button>
        {onLocate ? (
          <button
            type="button"
            className="id-cctv-locate-btn"
            aria-label={`在地圖定位 ${camera.name}`}
            onClick={() => onLocate(camera)}
          >
            定位
          </button>
        ) : null}
      </header>

      <button
        type="button"
        className="id-cctv-card-frame"
        data-state={frame.kind}
        aria-label={`放大檢視 ${camera.name}`}
        onClick={() => {
          onLocate?.(camera);
          onOpenLightbox(camera);
        }}
      >
        {frame.kind === 'ok' ? <img src={frame.url} alt={`${camera.name} 即時畫面`} decoding="async" /> : null}
        {frame.kind === 'loading' ? <span className="id-cctv-empty-msg">載入畫面…</span> : null}
        {frame.kind === 'error' ? <span className="id-cctv-err-msg">{frame.message}</span> : null}
        <span className="id-cctv-card-zoom" aria-hidden="true">
          {camera.streamUrl ? '即時放大' : '放大檢視'}
        </span>
      </button>

      <footer className="id-cctv-card-foot">
        <span>{camera.road || '路況攝影機'}</span>
        <span>{timeLabel}</span>
      </footer>
    </article>
  );
}

export interface IntelCctvPanelProps {
  slot: Slot<RouteCctvResponse>;
  currentDistM: number | null;
  twoColumns: boolean;
  hasRoute?: boolean;
  nearbyCctv?: NearbyCctvDockModel | null;
  highlightedCamera?: { id: string; key: number } | null;
  onSelectCamera?: (camera: { id: string; lat: number; lng: number }) => void;
}

export function IntelCctvPanel({
  slot,
  currentDistM,
  twoColumns,
  hasRoute = true,
  nearbyCctv = null,
  highlightedCamera = null,
  onSelectCamera,
}: IntelCctvPanelProps) {
  const [sourceMode, setSourceMode] = useState<'nearby' | 'route'>(() => (nearbyCctv ? 'nearby' : 'route'));
  const [showAll, setShowAll] = useState(false);
  const [lightboxCam, setLightboxCam] = useState<CctvLightboxCamera | null>(null);

  useEffect(() => {
    if (nearbyCctv) setSourceMode('nearby');
    else setSourceMode('route');
  }, [nearbyCctv?.riderId]);

  const useNearby = Boolean(nearbyCctv && (sourceMode === 'nearby' || !hasRoute));

  const routeCameras = useMemo<GridCamera[]>(() => {
    const raw = slot.data?.cameras ?? [];
    const mapped = raw.map((cam) => {
      const distPart =
        currentDistM === null
          ? `里程 ${km(cam.routeDistM)}`
          : cam.routeDistM >= currentDistM
            ? `前方 ${km(cam.routeDistM - currentDistM)}`
            : `後方 ${km(currentDistM - cam.routeDistM)}`;
      return {
        ...cam,
        metaText: [cam.road ?? '', distPart].filter(Boolean).join(' · '),
      };
    });
    if (currentDistM === null) return mapped;
    return [...mapped].sort((a, b) => {
      const aAhead = a.routeDistM >= currentDistM;
      const bAhead = b.routeDistM >= currentDistM;
      if (aAhead !== bAhead) return aAhead ? -1 : 1;
      return Math.abs(a.routeDistM - currentDistM) - Math.abs(b.routeDistM - currentDistM);
    });
  }, [slot.data?.cameras, currentDistM]);

  const nearbyCameras = useMemo<GridCamera[]>(() => {
    const raw = nearbyCctv?.state.data?.cameras ?? [];
    return raw.map((cam) => ({
      ...cam,
      metaText: [cam.road ?? '', `距離 ${formatNearbyDistance(cam.distanceM)}`].filter(Boolean).join(' · '),
    }));
  }, [nearbyCctv?.state.data?.cameras]);

  const activeCameras = useNearby ? nearbyCameras : routeCameras;

  useEffect(() => {
    if (!highlightedCamera) return;
    const idx = activeCameras.findIndex((c) => c.id === highlightedCamera.id);
    if (idx >= INITIAL_VISIBLE_CAMERAS) setShowAll(true);
  }, [highlightedCamera, activeCameras]);

  const visibleCameras = showAll ? activeCameras : activeCameras.slice(0, INITIAL_VISIBLE_CAMERAS);

  const renderContent = () => {
    if (useNearby && nearbyCctv) {
      if (!nearbyCctv.hasPosition) {
        return <p className="id-cctv-empty-msg">等待 {nearbyCctv.riderName} 回報位置…</p>;
      }
      if (nearbyCctv.state.loading && !nearbyCctv.state.data) {
        return <p className="id-cctv-empty-msg">查詢 {nearbyCctv.riderName} 附近攝影機…</p>;
      }
      if (nearbyCctv.state.error && !nearbyCctv.state.data) {
        return (
          <div>
            <p className="id-cctv-err-msg">查詢失敗：{nearbyCctv.state.error}</p>
            {nearbyCctv.onRetry ? (
              <button type="button" className="md-link" onClick={nearbyCctv.onRetry}>
                重新查詢
              </button>
            ) : null}
          </div>
        );
      }
      if (nearbyCameras.length === 0) {
        return (
          <>
            <p className="id-cctv-empty-msg">{nearbyCctv.riderName} 附近 3 公里內沒有公開攝影機</p>
            {nearbyCctv.state.data ? <SourceNotes sources={nearbyCctv.state.data.sources} onlyProblems /> : null}
          </>
        );
      }
    } else {
      if (!hasRoute) {
        return (
          <p className="id-cctv-empty-msg">
            這場活動沒有設定路線，點選名次中的車手即可查看他附近的公開攝影機。
          </p>
        );
      }
      if (!slot.data) {
        return slot.error ? (
          <p className="id-cctv-err-msg">載入失敗：{slot.error}</p>
        ) : (
          <p className="id-cctv-empty-msg">載入攝影機清單…</p>
        );
      }
      if (routeCameras.length === 0) {
        return (
          <>
            <p className="id-cctv-empty-msg">這條路線附近沒有公開的路況攝影機</p>
            <p className="id-cctv-hint">有攝影機時可點路線旁的攝影機圖示切換，或點選名次中的車手查看附近路況。</p>
            <SourceNotes sources={slot.data.sources} onlyProblems />
          </>
        );
      }
    }

    const sources = useNearby ? nearbyCctv?.state.data?.sources : slot.data?.sources;

    return (
      <>
        {!highlightedCamera && !useNearby ? (
          <p className="id-cctv-hint">
            {currentDistM !== null
              ? '預設顯示最近攝影機，點路線旁的攝影機圖示可切換畫面。'
              : '點路線旁的攝影機圖示可切換畫面，或點卡片放大檢視。'}
          </p>
        ) : null}
        <div className="id-cctv-grid" data-columns={twoColumns ? '2' : '1'}>
          {visibleCameras.map((cam) => (
            <CctvGridCard
              key={cam.id}
              camera={cam}
              highlighted={highlightedCamera?.id === cam.id}
              highlightKey={highlightedCamera?.key ?? 0}
              onLocate={onSelectCamera}
              onOpenLightbox={(c) => setLightboxCam(c)}
            />
          ))}
        </div>
        {activeCameras.length > INITIAL_VISIBLE_CAMERAS && !showAll ? (
          <div className="id-cctv-more-row">
            <button
              type="button"
              className="id-collapse-btn"
              onClick={() => setShowAll(true)}
            >
              顯示全部攝影機（共 {activeCameras.length} 台）
            </button>
          </div>
        ) : null}
        {sources ? <SourceNotes sources={sources} onlyProblems /> : null}
      </>
    );
  };

  return (
    <div className="id-cctv-wrap">
      {nearbyCctv && hasRoute ? (
        <div className="id-cctv-switch" role="group" aria-label="攝影機來源切換">
          <button
            type="button"
            className="md-layer-btn"
            aria-pressed={useNearby}
            onClick={() => setSourceMode('nearby')}
          >
            {nearbyCctv.riderName} 附近（{nearbyCameras.length}）
          </button>
          <button
            type="button"
            className="md-layer-btn"
            aria-pressed={!useNearby}
            onClick={() => setSourceMode('route')}
          >
            沿線攝影機（{routeCameras.length}）
          </button>
        </div>
      ) : null}

      {renderContent()}

      {lightboxCam ? (
        <CctvLightbox
          camera={lightboxCam}
          cameras={activeCameras}
          onSelectCamera={(next) => {
            setLightboxCam(next);
            const found = activeCameras.find((c) => c.id === next.id);
            if (found) onSelectCamera?.(found);
          }}
          onClose={() => setLightboxCam(null)}
        />
      ) : null}
    </div>
  );
}
