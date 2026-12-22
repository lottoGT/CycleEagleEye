/**
 * 觀戰室轉播版面骨架（橫式／直式共用單一 DOM 結構）。
 *
 * 重要約束：
 * - `viewer` 永遠渲染在第 1 個子容器 `.sp-map-stage > .sp-viewer-host` 內，
 *   轉動手機或切換 CCTV／把手狀態時只透過 data attribute 與 CSS 改變尺寸與定位，
 *   絕不卸載或重建 `GodEyeViewer` 與 WebSocket。
 * - `chat` 與 `composer` 為 T-24-09 聊天室預留的選填插槽；傳 `null` 時不渲染節點，空間完全歸還地圖／CCTV。
 */
import { useEffect, useState, type CSSProperties, type ReactNode, type RefObject } from 'react';
import type { EventStatus } from '@cgel/shared';
import {
  resolveBroadcastLayout,
  type BroadcastLayoutMode,
  type LandscapeCctvState,
  type PortraitSplitState,
} from './layout.js';

export function useBroadcastViewport() {
  const [vp, setVp] = useState(() =>
    resolveBroadcastLayout({ width: window.innerWidth, height: window.innerHeight }),
  );
  useEffect(() => {
    const update = () => {
      const next = resolveBroadcastLayout({ width: window.innerWidth, height: window.innerHeight });
      setVp((prev) =>
        prev.layout === next.layout && prev.compactLandscape === next.compactLandscape && prev.warRoom === next.warRoom
          ? prev
          : next,
      );
    };
    window.addEventListener('resize', update);
    window.addEventListener('orientationchange', update);
    window.visualViewport?.addEventListener('resize', update);
    return () => {
      window.removeEventListener('resize', update);
      window.removeEventListener('orientationchange', update);
      window.visualViewport?.removeEventListener('resize', update);
    };
  }, []);
  return vp;
}

export interface SpectatorBroadcastLayoutProps {
  rootRef?: RefObject<HTMLDivElement | null>;
  status: EventStatus;
  layout: BroadcastLayoutMode;
  compactLandscape: boolean;
  cctvState: LandscapeCctvState;
  portraitSplit: PortraitSplitState;
  /** 直式拖拉把手進行中的臨時地圖比例（0.12..0.88）；放開後回 null */
  dragMapRatio?: number | null;
  /** 手機橫放點擊聊天輸入框時收起名次與 CCTV，只留聊天與輸入框 */
  keyboardOpen?: boolean;
  viewer: ReactNode;
  titleBar: ReactNode;
  homeScreenHint?: ReactNode;
  cameraBanner?: ReactNode;
  statusBanner?: ReactNode;
  mechanicalAlert?: ReactNode;
  danmaku?: ReactNode;
  rankingCard: ReactNode;
  mapTools: ReactNode;
  replayBar?: ReactNode;
  bottomBar?: ReactNode;
  celebration?: ReactNode;
  splitHandle?: ReactNode;
  cctvWindow: ReactNode;
  /** 聊天訊息串插槽：橫式在右側中間（CCTV 下方），直式浮在 CCTV 上；null 時不佔空間 */
  chat?: ReactNode;
  /** 對話輸入欄插槽：最下方橫條；null 時不佔空間 */
  composer?: ReactNode;
}

export function SpectatorBroadcastLayout({
  rootRef,
  status,
  layout,
  compactLandscape,
  cctvState,
  portraitSplit,
  dragMapRatio = null,
  keyboardOpen = false,
  viewer,
  titleBar,
  homeScreenHint = null,
  cameraBanner = null,
  statusBanner = null,
  mechanicalAlert = null,
  danmaku = null,
  rankingCard,
  mapTools,
  replayBar = null,
  bottomBar = null,
  celebration = null,
  splitHandle = null,
  cctvWindow,
  chat = null,
  composer = null,
}: SpectatorBroadcastLayoutProps) {
  const hasChat = chat !== null && chat !== undefined;
  const hasComposer = composer !== null && composer !== undefined;
  const rootStyle: CSSProperties | undefined =
    layout === 'portrait' && dragMapRatio !== null
      ? ({ '--sp-drag-map-pct': `${(dragMapRatio * 100).toFixed(1)}%` } as CSSProperties)
      : undefined;

  return (
    <div
      className="ge-root sp-root"
      ref={rootRef}
      style={rootStyle}
      data-status={status}
      data-layout={layout}
      data-compact={compactLandscape ? 'true' : undefined}
      data-cctv-state={cctvState}
      data-portrait-split={portraitSplit}
      data-dragging={dragMapRatio !== null ? 'true' : undefined}
      data-has-chat={hasChat ? 'true' : undefined}
      data-has-composer={hasComposer ? 'true' : undefined}
      data-keyboard-open={keyboardOpen ? 'true' : undefined}
    >
      <div className="sp-map-stage">
        <div className="sp-viewer-host">{viewer}</div>
        {titleBar}
        {homeScreenHint}
        {cameraBanner}
        {statusBanner}
        {mechanicalAlert}
        {danmaku}
        <div className="sp-map-overlays">
          {rankingCard}
          {mapTools}
          {replayBar}
          {bottomBar}
        </div>
        {celebration}
      </div>

      {splitHandle}

      <div className="sp-secondary-pane">
        {cctvWindow}
        {hasChat ? (
          <div className="sp-chat-slot" data-slot="chat">
            {chat}
          </div>
        ) : null}
      </div>

      {hasComposer ? (
        <div className="sp-composer-slot" data-slot="composer">
          {composer}
        </div>
      ) : null}
    </div>
  );
}
