/**
 * 觀戰室 CCTV 轉播視窗與直式三段拖拉把手：
 * - 橫式：右上小視窗（28–32% 寬），支援 collapsed（收合小標籤）／mini（小視窗）／fullscreen（全畫面），記 localStorage。
 * - 直式：下半部 CCTV 區＋中間可拖拉／點擊切換把手（map-full／half／cctv-full），記 localStorage。
 * - 內容直接重用既有 NearbyCctvPanel（關注車手時）與 RouteCctvPanel（沿路線時），不重寫抓圖與簽章。
 */
import { memo, useEffect, useRef, type PointerEvent as ReactPointerEvent, type RefObject } from 'react';
import type { RouteCctvResponse } from '@cgel/shared';
import type { NearbyCctvDockModel } from '../map-data/MapDataDock.js';
import { NearbyCctvPanel } from '../map-data/NearbyCctvPanel.js';
import { RouteCctvPanel } from '../map-data/RouteCctvPanel.js';
import type { Slot } from '../map-data/useMapData.js';
import {
  cyclePortraitSplit,
  snapPortraitSplit,
  type BroadcastLayoutMode,
  type LandscapeCctvState,
  type PortraitSplitState,
} from './layout.js';

export interface BroadcastCctvWindowProps {
  layout: BroadcastLayoutMode;
  cctvState: LandscapeCctvState;
  onChangeCctvState: (next: LandscapeCctvState) => void;
  portraitSplit: PortraitSplitState;
  onChangePortraitSplit: (next: PortraitSplitState) => void;
  hasRoute: boolean;
  routeCctvSlot: Slot<RouteCctvResponse>;
  currentDistM: number | null;
  externalPin: { id: string; key: number } | null;
  nearbyCctv: NearbyCctvDockModel | null;
}

export const BroadcastCctvWindow = memo(function BroadcastCctvWindow({
  layout,
  cctvState,
  onChangeCctvState,
  portraitSplit,
  onChangePortraitSplit,
  hasRoute,
  routeCctvSlot,
  currentDistM,
  externalPin,
  nearbyCctv,
}: BroadcastCctvWindowProps) {
  // 全畫面時按 Esc 退回小視窗
  useEffect(() => {
    if (layout !== 'landscape' || cctvState !== 'fullscreen') return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onChangeCctvState('mini');
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [layout, cctvState, onChangeCctvState]);

  const cameraCount = nearbyCctv
    ? nearbyCctv.state.data?.cameras.length
    : hasRoute
      ? routeCctvSlot.data?.cameras.length
      : undefined;

  const titleLabel = nearbyCctv ? `CCTV・${nearbyCctv.riderName}` : 'CCTV 路況';

  // 橫式收合：只渲染右上角轉播小標籤
  if (layout === 'landscape' && cctvState === 'collapsed') {
    return (
      <div className="sp-cctv-collapsed-wrap">
        <button
          type="button"
          className="sp-cctv-tag"
          aria-expanded={false}
          aria-label="展開 CCTV 視窗"
          onClick={() => onChangeCctvState('mini')}
        >
          <span className="sp-cctv-tag-dot" aria-hidden="true" />
          <span>{titleLabel}</span>
          {typeof cameraCount === 'number' ? <span className="sp-cctv-tag-count sp-mono">{cameraCount}</span> : null}
          <span className="sp-cctv-tag-caret" aria-hidden="true">
            ▾
          </span>
        </button>
      </div>
    );
  }

  // 直式「地圖全畫面，CCTV 縮成一條」：底部保留精簡資訊列，可點展開
  if (layout === 'portrait' && portraitSplit === 'map-full') {
    return (
      <section className="sp-cctv-window sp-cctv-strip" aria-label="CCTV 路況（已收合）">
        <div className="sp-cctv-strip-row">
          <span className="sp-cctv-tag-dot" aria-hidden="true" />
          <strong className="sp-cctv-strip-title">{titleLabel}</strong>
          {typeof cameraCount === 'number' ? (
            <span className="sp-cctv-strip-meta sp-mono">{cameraCount} 支攝影機</span>
          ) : null}
          <button
            type="button"
            className="sp-cctv-hdr-btn sp-cctv-strip-btn"
            onClick={() => onChangePortraitSplit('half')}
          >
            展開畫面 ▴
          </button>
        </div>
      </section>
    );
  }

  const isFullscreen = layout === 'landscape' && cctvState === 'fullscreen';

  return (
    <section
      className="sp-cctv-window"
      data-state={layout === 'landscape' ? cctvState : portraitSplit}
      aria-label="CCTV 路況畫面"
    >
      <header className="sp-cctv-head">
        <div className="sp-cctv-head-title">
          <span className="sp-cctv-tag-dot" aria-hidden="true" />
          <strong>{titleLabel}</strong>
        </div>
        {layout === 'landscape' ? (
          <div className="sp-cctv-head-actions">
            <button
              type="button"
              className="sp-cctv-hdr-btn"
              aria-pressed={isFullscreen}
              onClick={() => onChangeCctvState(isFullscreen ? 'mini' : 'fullscreen')}
              title={isFullscreen ? '還原小視窗（Esc）' : '放大為全畫面'}
            >
              {isFullscreen ? '小視窗' : '全畫面'}
            </button>
            <button
              type="button"
              className="sp-cctv-hdr-btn"
              aria-label="收合 CCTV 視窗"
              title="收合成小標籤"
              onClick={() => onChangeCctvState('collapsed')}
            >
              ▾
            </button>
          </div>
        ) : (
          <div className="sp-cctv-head-actions">
            {portraitSplit === 'cctv-full' ? (
              <button
                type="button"
                className="sp-cctv-hdr-btn"
                onClick={() => onChangePortraitSplit('half')}
              >
                顯示各半
              </button>
            ) : (
              <button
                type="button"
                className="sp-cctv-hdr-btn"
                onClick={() => onChangePortraitSplit('cctv-full')}
              >
                CCTV 全畫面
              </button>
            )}
          </div>
        )}
      </header>

      <div className="sp-cctv-body">
        {nearbyCctv ? (
          <NearbyCctvPanel
            riderId={nearbyCctv.riderId}
            riderName={nearbyCctv.riderName}
            hasPosition={nearbyCctv.hasPosition}
            state={nearbyCctv.state}
            onRetry={nearbyCctv.onRetry}
          />
        ) : hasRoute ? (
          <RouteCctvPanel
            slot={routeCctvSlot}
            currentDistM={currentDistM}
            compact={!isFullscreen}
            externalPin={externalPin}
          />
        ) : (
          <p className="md-muted sp-cctv-empty">
            這場活動沒有設定路線，目前沒有沿線攝影機。點選名次中的車手即可查看他附近的公開攝影機。
          </p>
        )}
      </div>
    </section>
  );
});

const SPLIT_LABELS: Record<PortraitSplitState, string> = {
  quarter: '1/4 情報（拖拉或點擊切換）',
  'map-full': '地圖全畫面（點此展開 CCTV）',
  half: '各半顯示（拖拉或點擊切換）',
  'cctv-full': 'CCTV 全畫面（點此還原各半）',
};

export interface PortraitSplitHandleProps {
  rootRef: RefObject<HTMLDivElement | null>;
  split: PortraitSplitState;
  onChangeSplit: (next: PortraitSplitState) => void;
  onDragRatio: (ratio: number | null) => void;
}

export const PortraitSplitHandle = memo(function PortraitSplitHandle({
  rootRef,
  split,
  onChangeSplit,
  onDragRatio,
}: PortraitSplitHandleProps) {
  const dragStateRef = useRef<{
    pointerId: number;
    startY: number;
    moved: boolean;
    lastRatio: number;
  } | null>(null);
  const suppressClickRef = useRef(false);

  const computeRatio = (clientY: number): number => {
    const root = rootRef.current;
    if (!root) return 0.52;
    const rect = root.getBoundingClientRect();
    const composerEl = root.querySelector('.sp-composer-slot') as HTMLElement | null;
    const composerH = composerEl ? composerEl.getBoundingClientRect().height : 0;
    const usableH = Math.max(200, rect.height - composerH - 24);
    const raw = (clientY - rect.top) / usableH;
    return Math.min(0.88, Math.max(0.12, raw));
  };

  const onPointerDown = (e: ReactPointerEvent<HTMLButtonElement>) => {
    dragStateRef.current = {
      pointerId: e.pointerId,
      startY: e.clientY,
      moved: false,
      lastRatio: 0.52,
    };
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const onPointerMove = (e: ReactPointerEvent<HTMLButtonElement>) => {
    const st = dragStateRef.current;
    if (!st || st.pointerId !== e.pointerId) return;
    if (!st.moved && Math.abs(e.clientY - st.startY) > 6) {
      st.moved = true;
    }
    if (st.moved) {
      const ratio = computeRatio(e.clientY);
      st.lastRatio = ratio;
      onDragRatio(ratio);
    }
  };

  const finishPointer = (e: ReactPointerEvent<HTMLButtonElement>, cancelled: boolean) => {
    const st = dragStateRef.current;
    if (!st || st.pointerId !== e.pointerId) return;
    dragStateRef.current = null;
    onDragRatio(null);
    if (st.moved && !cancelled) {
      suppressClickRef.current = true;
      onChangeSplit(snapPortraitSplit(st.lastRatio));
    }
  };

  return (
    <button
      type="button"
      className="sp-split-handle"
      aria-label={`調整地圖與 CCTV 比例：目前為${SPLIT_LABELS[split]}`}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={(e) => finishPointer(e, false)}
      onPointerCancel={(e) => finishPointer(e, true)}
      onClick={() => {
        if (suppressClickRef.current) {
          suppressClickRef.current = false;
          return;
        }
        onChangeSplit(cyclePortraitSplit(split));
      }}
    >
      <span className="sp-split-grip" aria-hidden="true" />
      <span className="sp-split-text">{SPLIT_LABELS[split]}</span>
    </button>
  );
});
