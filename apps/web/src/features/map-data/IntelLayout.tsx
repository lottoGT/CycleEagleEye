/**
 * 戰情儀表板共用版面骨架（路線預覽與觀戰室共用）：
 * - 電腦寬螢幕戰情室（>= 1200 px 橫式，觀戰室選用）：左欄（名次／道路情報）+ 中央 3D 地圖 + 右欄（CCTV／天氣）+ 下方固定聊天欄
 * - 桌面版（>= 1100 px）：左側 3D 地圖 + 可拖拉分隔線（360–760 px，預設 38%）+ 右側可收起情報欄
 * - 窄螢幕／手機版（< 1100 px）：上下分割（地圖舞台 + 三段式拖拉把手 + 下半部分頁面板）
 * - 地圖 `mapStage` 永遠維持在 `.id-workspace` 的第 1 個子節點，切換寬度、收合或斷點時絕不重建 GodEyeViewer。
 */
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import {
  PORTRAIT_RATIO_KEY_STEP,
  clampPortraitRatio,
  cyclePortraitSplit,
  loadPortraitRatio,
  savePortraitRatio,
  shouldSnapPortraitSplit,
  snapPortraitSplit,
  stepPortraitRatio,
  type PortraitSplitState,
} from '../spectator/layout.js';
import { LayerToggles } from './LayerToggles.js';
import { SourceNotes } from './SourceNotes.js';
import {
  INTEL_SIDEBAR_MAX_PX,
  INTEL_SIDEBAR_MIN_PX,
  clampSidebarWidth,
  resolveIntelLayoutMode,
  type IntelLayoutMode,
  type IntelPanelId,
  type IntelPanelTone,
} from './intelDashboard.js';
import type { LayerKey, Layers } from './present.js';
import type { MapDataState } from './useMapData.js';
import './intelDashboard.css';

export function useIntelViewport(): { viewportWidth: number; mode: IntelLayoutMode } {
  const [viewportWidth, setViewportWidth] = useState(() =>
    typeof window === 'undefined' ? 1440 : window.innerWidth,
  );

  useEffect(() => {
    const update = () => setViewportWidth(window.innerWidth);
    window.addEventListener('resize', update);
    window.addEventListener('orientationchange', update);
    return () => {
      window.removeEventListener('resize', update);
      window.removeEventListener('orientationchange', update);
    };
  }, []);

  return {
    viewportWidth,
    mode: resolveIntelLayoutMode(viewportWidth),
  };
}

export interface IntelPanelResizeHeight {
  heightPx: number;
  minPx: number;
  maxPx: number;
  stepPx?: number;
  onChange: (nextPx: number) => void;
  onCommit: (nextPx: number) => void;
}

export interface IntelPanelCardProps {
  panelId: IntelPanelId;
  title: string;
  tone?: IntelPanelTone;
  badge?: string | null;
  updatedAtLabel?: string | null;
  collapsed: boolean;
  onToggleCollapsed: () => void;
  headerActions?: ReactNode;
  resizableHeight?: IntelPanelResizeHeight;
  children: ReactNode;
}

export function IntelPanelCard({
  panelId,
  title,
  tone = 'none',
  badge = null,
  updatedAtLabel = null,
  collapsed,
  onToggleCollapsed,
  headerActions = null,
  resizableHeight,
  children,
}: IntelPanelCardProps) {
  const [draggingHeight, setDraggingHeight] = useState(false);
  const heightDragRef = useRef<{ pointerId: number; startY: number; startH: number; lastH: number } | null>(null);

  const clampHeight = (raw: number) => {
    if (!resizableHeight) return Math.round(raw);
    return Math.round(Math.min(resizableHeight.maxPx, Math.max(resizableHeight.minPx, raw)));
  };

  const handleHeightKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!resizableHeight) return;
    const step = resizableHeight.stepPx ?? 24;
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      const next = clampHeight(resizableHeight.heightPx - step);
      resizableHeight.onChange(next);
      resizableHeight.onCommit(next);
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      const next = clampHeight(resizableHeight.heightPx + step);
      resizableHeight.onChange(next);
      resizableHeight.onCommit(next);
    }
  };

  return (
    <section
      className="id-panel"
      data-panel-id={panelId}
      data-collapsed={collapsed ? 'true' : 'false'}
      data-resizing={draggingHeight ? 'true' : undefined}
      aria-label={title}
    >
      <header className="id-panel-head">
        <button
          type="button"
          className="id-panel-toggle"
          aria-expanded={!collapsed}
          onClick={onToggleCollapsed}
        >
          <span className="id-status-dot" data-tone={tone} aria-hidden="true" />
          <span className="id-panel-title">{title}</span>
          {badge ? <span className="id-panel-badge">{badge}</span> : null}
          {updatedAtLabel ? <span className="id-panel-time">更新 {updatedAtLabel}</span> : null}
          <span className="id-panel-chevron" aria-hidden="true">
            {collapsed ? '▸' : '▾'}
          </span>
        </button>
        {headerActions ? <div className="id-panel-actions">{headerActions}</div> : null}
      </header>
      {!collapsed ? (
        <>
          <div
            className={resizableHeight ? 'id-panel-body id-panel-body-resizable' : 'id-panel-body'}
            style={resizableHeight ? { height: `${resizableHeight.heightPx}px` } : undefined}
          >
            {children}
          </div>
          {resizableHeight ? (
            <div
              role="separator"
              tabIndex={0}
              aria-orientation="horizontal"
              aria-label={`調整${title}高度`}
              aria-valuemin={resizableHeight.minPx}
              aria-valuemax={resizableHeight.maxPx}
              aria-valuenow={resizableHeight.heightPx}
              className="id-panel-resizer"
              onKeyDown={handleHeightKeyDown}
              onPointerDown={(e: ReactPointerEvent<HTMLDivElement>) => {
                heightDragRef.current = {
                  pointerId: e.pointerId,
                  startY: e.clientY,
                  startH: resizableHeight.heightPx,
                  lastH: resizableHeight.heightPx,
                };
                setDraggingHeight(true);
                e.currentTarget.setPointerCapture(e.pointerId);
              }}
              onPointerMove={(e: ReactPointerEvent<HTMLDivElement>) => {
                const st = heightDragRef.current;
                if (!st || st.pointerId !== e.pointerId) return;
                const next = clampHeight(st.startH + (e.clientY - st.startY));
                st.lastH = next;
                resizableHeight.onChange(next);
              }}
              onPointerUp={(e: ReactPointerEvent<HTMLDivElement>) => {
                const st = heightDragRef.current;
                if (!st || st.pointerId !== e.pointerId) return;
                heightDragRef.current = null;
                setDraggingHeight(false);
                resizableHeight.onCommit(st.lastH);
              }}
              onPointerCancel={(e: ReactPointerEvent<HTMLDivElement>) => {
                const st = heightDragRef.current;
                if (!st || st.pointerId !== e.pointerId) return;
                heightDragRef.current = null;
                setDraggingHeight(false);
              }}
            >
              <span className="id-panel-resizer-grip" aria-hidden="true" />
            </div>
          ) : null}
        </>
      ) : null}
    </section>
  );
}

export interface IntelTabItem {
  id: IntelPanelId;
  label: string;
  badge?: string | null;
  tone?: IntelPanelTone;
}

const STACKED_SPLIT_LABELS: Record<PortraitSplitState, string> = {
  quarter: '1/4 情報（拖拉或點擊切換）',
  'map-full': '全地圖（點此展開情報）',
  half: '各半顯示（拖拉或點擊切換）',
  'cctv-full': '情報全畫面（點此還原各半）',
};

function readPointerMedia(): { finePointer: boolean; coarsePointer: boolean } {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return { finePointer: false, coarsePointer: false };
  }
  return {
    finePointer: window.matchMedia('(pointer: fine)').matches,
    coarsePointer: window.matchMedia('(pointer: coarse)').matches,
  };
}

export function isCoarseOnlyPointer(): boolean {
  const { finePointer, coarsePointer } = readPointerMedia();
  return coarsePointer && !finePointer;
}

function formatStackedRatioLabel(ratio: number): string {
  const mapPct = Math.round(clampPortraitRatio(ratio) * 100);
  const intelPct = 100 - mapPct;
  return `地圖 ${mapPct}% · 情報 ${intelPct}%（拖拉調整／點擊切換）`;
}

function StackedSplitHandle({
  splitAreaRef,
  split,
  customRatio,
  displayRatio,
  compactQuarter,
  onChangeSplit,
  onDragRatio,
  onCommitRatio,
  mobileSpectator,
}: {
  splitAreaRef: RefObject<HTMLDivElement | null>;
  split: PortraitSplitState;
  customRatio: number | null;
  displayRatio: number | null;
  compactQuarter: boolean;
  onChangeSplit: (next: PortraitSplitState) => void;
  mobileSpectator: boolean;
  onDragRatio: (ratio: number | null) => void;
  onCommitRatio: (ratio: number) => void;
}) {
  const dragRef = useRef<{
    pointerId: number;
    startY: number;
    grabOffsetY: number;
    moved: boolean;
    snap: boolean;
    lastRatio: number;
  } | null>(null);
  const suppressClickRef = useRef(false);

  const computeRatio = (clientY: number, grabOffsetY: number, snap: boolean) => {
    const area = splitAreaRef.current;
    if (!area) return 0.5;
    const rect = area.getBoundingClientRect();
    const usableH = Math.max(200, rect.height);
    const raw = (clientY - grabOffsetY - rect.top) / usableH;
    if (!snap) return clampPortraitRatio(raw);
    return mobileSpectator ? Math.min(1, Math.max(0.5, raw)) : Math.min(0.88, Math.max(0.14, raw));
  };

  const handleKeyDown = (e: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault();
      const next = stepPortraitRatio(
        customRatio,
        split,
        e.key === 'ArrowUp' ? 'up' : 'down',
        PORTRAIT_RATIO_KEY_STEP,
        compactQuarter,
      );
      onCommitRatio(next);
    }
  };

  const labelText = displayRatio !== null ? formatStackedRatioLabel(displayRatio) : STACKED_SPLIT_LABELS[split];

  return (
    <button
      type="button"
      className="id-stacked-handle"
      aria-label={`調整地圖與情報欄比例：目前為${labelText}`}
      onKeyDown={handleKeyDown}
      onPointerDown={(e: ReactPointerEvent<HTMLButtonElement>) => {
        const media = readPointerMedia();
        const snap = shouldSnapPortraitSplit({
          pointerType: e.pointerType,
          finePointer: media.finePointer,
          coarsePointer: media.coarsePointer,
        });
        const handleRect = e.currentTarget.getBoundingClientRect();
        const grabOffsetY = e.clientY - handleRect.top;
        const initialRatio = computeRatio(e.clientY, grabOffsetY, snap);
        dragRef.current = {
          pointerId: e.pointerId,
          startY: e.clientY,
          grabOffsetY,
          moved: false,
          snap,
          lastRatio: initialRatio,
        };
        e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onPointerMove={(e: ReactPointerEvent<HTMLButtonElement>) => {
        const st = dragRef.current;
        if (!st || st.pointerId !== e.pointerId) return;
        if (!st.moved && Math.abs(e.clientY - st.startY) > 6) st.moved = true;
        if (st.moved) {
          const ratio = computeRatio(e.clientY, st.grabOffsetY, st.snap);
          st.lastRatio = ratio;
          onDragRatio(ratio);
        }
      }}
      onPointerUp={(e: ReactPointerEvent<HTMLButtonElement>) => {
        const st = dragRef.current;
        if (!st || st.pointerId !== e.pointerId) return;
        dragRef.current = null;
        onDragRatio(null);
        if (st.moved) {
          suppressClickRef.current = true;
          if (st.snap) {
            onChangeSplit(snapPortraitSplit(st.lastRatio, mobileSpectator));
          } else {
            onCommitRatio(clampPortraitRatio(st.lastRatio));
          }
        }
      }}
      onPointerCancel={(e: ReactPointerEvent<HTMLButtonElement>) => {
        const st = dragRef.current;
        if (!st || st.pointerId !== e.pointerId) return;
        dragRef.current = null;
        onDragRatio(null);
      }}
      onClick={() => {
        if (suppressClickRef.current) {
          suppressClickRef.current = false;
          return;
        }
        const baseStop = customRatio !== null ? snapPortraitSplit(customRatio, mobileSpectator) : split;
        onChangeSplit(cyclePortraitSplit(baseStop, mobileSpectator));
      }}
    >
      <span className="id-stacked-grip" aria-hidden="true" />
      <span className="id-stacked-text">{labelText}</span>
    </button>
  );
}

export interface IntelWarRoomSlots {
  leftContent: ReactNode;
  rightContent: ReactNode;
  rightToolbarTitle?: string;
  chatDock: ReactNode;
}

export interface IntelDashboardShellProps {
  rootClassName?: string;
  rootRef?: RefObject<HTMLDivElement | null>;
  dataAttrs?: Record<string, string | undefined>;
  layoutMode: IntelLayoutMode;
  /** 選填：電腦寬螢幕戰情室插槽；搭配 layoutMode='war-room' 啟用三欄＋下方固定聊天室 */
  warRoom?: IntelWarRoomSlots;
  /** 外部拖拉中（例如戰情室下方聊天欄拉高）時同步標記 data-dragging，避免地圖吃掉 pointermove */
  externalDragging?: boolean;
  sidebarTitle?: string;
  sidebarWidth: number;
  onChangeSidebarWidth: (widthPx: number) => void;
  onCommitSidebarWidth: (widthPx: number) => void;
  sidebarCollapsed: boolean;
  onToggleSidebarCollapsed: () => void;
  mobileSpectator?: boolean;
  compactQuarter?: boolean;
  stackedSplit: PortraitSplitState;
  onChangeStackedSplit: (next: PortraitSplitState) => void;
  /** 選填：上下分割的自由比例（0.15..0.85）；省略時由殼層自行讀寫 localStorage */
  stackedRatio?: number | null;
  onChangeStackedRatio?: (ratio: number | null) => void;
  /** 選填：手機全地圖模式下在底部把手旁顯示一鍵開聊天室入口 */
  mobileChatQuickOpen?: {
    unreadCount: number;
    messageCount: number;
    flashActive?: boolean;
    onOpenChat: () => void;
  };
  activeMobileTab: IntelPanelId;
  onChangeMobileTab: (tab: IntelPanelId) => void;
  tabs: readonly IntelTabItem[];
  mapStage: ReactNode;
  sidebarContent: ReactNode;
  mobileTabContent: ReactNode;
  footerBar?: ReactNode;
}

export function IntelDashboardShell({
  rootClassName = '',
  rootRef: externalRootRef,
  dataAttrs,
  layoutMode,
  warRoom,
  externalDragging = false,
  sidebarTitle = '戰情情報欄',
  sidebarWidth,
  onChangeSidebarWidth,
  onCommitSidebarWidth,
  sidebarCollapsed,
  onToggleSidebarCollapsed,
  stackedSplit,
  mobileSpectator = false,
  compactQuarter = false,
  onChangeStackedSplit,
  stackedRatio: controlledStackedRatio,
  onChangeStackedRatio,
  mobileChatQuickOpen,
  activeMobileTab,
  onChangeMobileTab,
  tabs,
  mapStage,
  sidebarContent,
  mobileTabContent,
  footerBar = null,
}: IntelDashboardShellProps) {
  const internalRootRef = useRef<HTMLDivElement>(null);
  const rootRef = externalRootRef ?? internalRootRef;
  const splitAreaRef = useRef<HTMLDivElement>(null);
  const [draggingDesktop, setDraggingDesktop] = useState(false);
  const [dragStackedRatio, setDragStackedRatio] = useState<number | null>(null);
  const [uncontrolledStackedRatio, setUncontrolledStackedRatio] = useState<number | null>(() =>
    isCoarseOnlyPointer() ? null : loadPortraitRatio(),
  );
  const desktopDragRef = useRef<{ pointerId: number; lastWidth: number } | null>(null);

  const isControlledRatio = controlledStackedRatio !== undefined;
  const customStackedRatio = isControlledRatio ? controlledStackedRatio : uncontrolledStackedRatio;

  const commitStackedRatio = useCallback(
    (next: number | null) => {
      const normalized = next === null ? null : clampPortraitRatio(next);
      if (isControlledRatio) {
        onChangeStackedRatio?.(normalized);
      } else {
        setUncontrolledStackedRatio(normalized);
        savePortraitRatio(normalized);
      }
    },
    [isControlledRatio, onChangeStackedRatio],
  );

  const handleChangeStackedSplit = useCallback(
    (next: PortraitSplitState) => {
      commitStackedRatio(null);
      onChangeStackedSplit(next);
    },
    [commitStackedRatio, onChangeStackedSplit],
  );

  const computeDesktopWidth = useCallback((clientX: number): number => {
    const area = splitAreaRef.current;
    if (!area) return sidebarWidth;
    const rect = area.getBoundingClientRect();
    return clampSidebarWidth(rect.right - clientX, rect.width);
  }, [sidebarWidth]);

  const handleResizerKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const areaW = splitAreaRef.current?.getBoundingClientRect().width;
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      const next = clampSidebarWidth(sidebarWidth + 24, areaW);
      onChangeSidebarWidth(next);
      onCommitSidebarWidth(next);
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      const next = clampSidebarWidth(sidebarWidth - 24, areaW);
      onChangeSidebarWidth(next);
      onCommitSidebarWidth(next);
    }
  };

  const effectiveMode: IntelLayoutMode =
    layoutMode === 'war-room' && warRoom ? 'war-room' : layoutMode === 'war-room' ? 'desktop' : layoutMode;
  const activeStackedRatio = dragStackedRatio ?? customStackedRatio;
  const stackedStyle =
    effectiveMode === 'stacked' && activeStackedRatio !== null
      ? ({ '--id-stacked-map-pct': `${(activeStackedRatio * 100).toFixed(1)}%` } as React.CSSProperties)
      : undefined;

  const isQuarterCompact =
    compactQuarter && effectiveMode === 'stacked' && activeStackedRatio === null && stackedSplit === 'quarter';
  const resolvedStackedSplitAttr =
    effectiveMode === 'stacked' ? (activeStackedRatio !== null ? 'custom' : stackedSplit) : undefined;
  const showCollapsedStrip = activeStackedRatio === null && stackedSplit === 'map-full';
  const supportsSidebarCollapse = effectiveMode === 'desktop' || effectiveMode === 'war-room';

  return (
    <div
      ref={rootRef}
      className={`ge-root id-root${isQuarterCompact ? ' id-quarter-compact' : ''} ${rootClassName}`.trim()}
      data-intel-mode={effectiveMode}
      data-sidebar-collapsed={supportsSidebarCollapse && sidebarCollapsed ? 'true' : undefined}
      data-stacked-split={resolvedStackedSplitAttr}
      data-dragging={draggingDesktop || dragStackedRatio !== null || externalDragging ? 'true' : undefined}
      style={stackedStyle}
      {...dataAttrs}
    >
      <div className="id-workspace" ref={splitAreaRef}>
        <div className="id-map-stage">
          {mapStage}
          {supportsSidebarCollapse && sidebarCollapsed ? (
            <button
              type="button"
              className="id-sidebar-reopen"
              aria-expanded={false}
              aria-label="展開情報欄"
              onClick={onToggleSidebarCollapsed}
            >
              ‹ 展開情報欄
            </button>
          ) : null}
        </div>

        {effectiveMode === 'war-room' && warRoom ? (
          <>
            <aside className="id-war-rail id-war-left" aria-label="名次與道路情報">
              {warRoom.leftContent}
            </aside>
            <aside className="id-war-rail id-war-right" aria-label="CCTV 與沿線資訊">
              <header className="id-war-rail-top">
                <div className="id-sidebar-title-wrap">
                  <span className="id-sidebar-bar" aria-hidden="true" />
                  <strong className="id-sidebar-heading">{warRoom.rightToolbarTitle ?? sidebarTitle}</strong>
                </div>
                <button
                  type="button"
                  className="id-collapse-btn"
                  aria-expanded={!sidebarCollapsed}
                  onClick={onToggleSidebarCollapsed}
                  title="收起情報欄，顯示全地圖"
                >
                  收起情報欄 / 全地圖
                </button>
              </header>
              <div className="id-war-rail-body">{warRoom.rightContent}</div>
            </aside>
          </>
        ) : null}

        {effectiveMode === 'desktop' && !sidebarCollapsed ? (
          <div
            role="separator"
            tabIndex={0}
            aria-orientation="vertical"
            aria-label="調整地圖與情報欄寬度"
            aria-valuemin={INTEL_SIDEBAR_MIN_PX}
            aria-valuemax={INTEL_SIDEBAR_MAX_PX}
            aria-valuenow={sidebarWidth}
            className="id-resizer"
            onKeyDown={handleResizerKeyDown}
            onPointerDown={(e: ReactPointerEvent<HTMLDivElement>) => {
              desktopDragRef.current = { pointerId: e.pointerId, lastWidth: sidebarWidth };
              setDraggingDesktop(true);
              e.currentTarget.setPointerCapture(e.pointerId);
            }}
            onPointerMove={(e: ReactPointerEvent<HTMLDivElement>) => {
              const st = desktopDragRef.current;
              if (!st || st.pointerId !== e.pointerId) return;
              const next = computeDesktopWidth(e.clientX);
              st.lastWidth = next;
              onChangeSidebarWidth(next);
            }}
            onPointerUp={(e: ReactPointerEvent<HTMLDivElement>) => {
              const st = desktopDragRef.current;
              if (!st || st.pointerId !== e.pointerId) return;
              desktopDragRef.current = null;
              setDraggingDesktop(false);
              onCommitSidebarWidth(st.lastWidth);
            }}
            onPointerCancel={(e: ReactPointerEvent<HTMLDivElement>) => {
              const st = desktopDragRef.current;
              if (!st || st.pointerId !== e.pointerId) return;
              desktopDragRef.current = null;
              setDraggingDesktop(false);
            }}
          >
            <span className="id-resizer-grip" aria-hidden="true" />
          </div>
        ) : null}

        {effectiveMode === 'desktop' && !sidebarCollapsed ? (
          <aside
            className="id-sidebar"
            style={{ width: `${sidebarWidth}px` }}
            data-wide={sidebarWidth >= 560 ? 'true' : undefined}
            aria-label={sidebarTitle}
          >
            <header className="id-sidebar-top">
              <div className="id-sidebar-title-wrap">
                <span className="id-sidebar-bar" aria-hidden="true" />
                <strong className="id-sidebar-heading">{sidebarTitle}</strong>
              </div>
              <button
                type="button"
                className="id-collapse-btn"
                aria-expanded={true}
                onClick={onToggleSidebarCollapsed}
                title="收起情報欄，顯示全地圖"
              >
                收起情報欄 / 全地圖
              </button>
            </header>
            <div className="id-sidebar-scroll">{sidebarContent}</div>
          </aside>
        ) : null}

        {effectiveMode === 'stacked' ? (
          <>
            {mobileSpectator && showCollapsedStrip && mobileChatQuickOpen ? (
              <div className="id-mobile-handle-bar">
                <StackedSplitHandle
                  splitAreaRef={splitAreaRef}
                  mobileSpectator={mobileSpectator}
                  split={stackedSplit}
                  customRatio={customStackedRatio}
                  displayRatio={activeStackedRatio}
                  compactQuarter={compactQuarter}
                  onChangeSplit={handleChangeStackedSplit}
                  onDragRatio={setDragStackedRatio}
                  onCommitRatio={commitStackedRatio}
                />
                <button
                  type="button"
                  className="id-mobile-chat-cta"
                  data-flash={mobileChatQuickOpen.flashActive ? 'true' : undefined}
                  data-has-unread={mobileChatQuickOpen.unreadCount > 0 ? 'true' : undefined}
                  onClick={mobileChatQuickOpen.onOpenChat}
                  aria-label={
                    mobileChatQuickOpen.unreadCount > 0
                      ? `開啟聊天室，有 ${mobileChatQuickOpen.unreadCount} 則新訊息`
                      : '開啟聊天室'
                  }
                >
                  <span aria-hidden="true">💬</span>
                  <span>聊天</span>
                  {mobileChatQuickOpen.unreadCount > 0 ? (
                    <span className="id-mobile-chat-cta-badge">+{mobileChatQuickOpen.unreadCount}</span>
                  ) : mobileChatQuickOpen.messageCount > 0 ? (
                    <span className="id-mobile-chat-cta-count">{mobileChatQuickOpen.messageCount}</span>
                  ) : null}
                </button>
              </div>
            ) : (
              <StackedSplitHandle
                splitAreaRef={splitAreaRef}
                mobileSpectator={mobileSpectator}
                split={stackedSplit}
                customRatio={customStackedRatio}
                displayRatio={activeStackedRatio}
                compactQuarter={compactQuarter}
                onChangeSplit={handleChangeStackedSplit}
                onDragRatio={setDragStackedRatio}
                onCommitRatio={commitStackedRatio}
              />
            )}
            <section className="id-stacked-pane" aria-label={sidebarTitle}>
              {showCollapsedStrip ? (
                <div className="id-stacked-strip">
                  <span className="id-sidebar-bar" aria-hidden="true" />
                  <strong className="id-stacked-strip-title">{sidebarTitle}</strong>
                  <button
                    type="button"
                    className="id-collapse-btn"
                    onClick={() => handleChangeStackedSplit(mobileSpectator ? 'quarter' : 'half')}
                  >
                    展開情報 ▴
                  </button>
                </div>
              ) : (
                <>
                  <div className="id-mobile-tabs" role="tablist" aria-label="情報欄分頁">
                    {tabs.map((tab) => {
                      const active = tab.id === activeMobileTab;
                      return (
                        <button
                          key={tab.id}
                          type="button"
                          role="tab"
                          aria-selected={active}
                          className="id-mobile-tab"
                          onClick={() => onChangeMobileTab(tab.id)}
                        >
                          {tab.tone ? (
                            <span className="id-status-dot id-status-dot-sm" data-tone={tab.tone} aria-hidden="true" />
                          ) : null}
                          <span>{tab.label}</span>
                          {tab.badge ? <span className="id-mobile-tab-badge">{tab.badge}</span> : null}
                        </button>
                      );
                    })}
                  </div>
                  <div className="id-stacked-body" role="tabpanel">
                    {mobileTabContent}
                  </div>
                </>
              )}
            </section>
          </>
        ) : null}
      </div>

      {effectiveMode === 'war-room' && warRoom ? warRoom.chatDock : null}
      {footerBar ? <div className="id-footer-bar">{footerBar}</div> : null}
    </div>
  );
}

export function IntelLayerPopover({
  layers,
  onToggleLayer,
  counts,
  trailsAvailable = false,
  routeLayersAvailable = true,
  trafficAvailable = false,
  roadAlertsCount = 0,
  mapData,
  label,
}: {
  layers: Layers;
  onToggleLayer: (key: LayerKey) => void;
  counts: Partial<Record<LayerKey, number>>;
  trailsAvailable?: boolean;
  routeLayersAvailable?: boolean;
  trafficAvailable?: boolean;
  roadAlertsCount?: number;
  mapData: MapDataState;
  label?: string;
}) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <div className="id-map-layers-wrap" ref={wrapRef}>
      <button
        type="button"
        className="id-map-layers-btn"
        aria-expanded={open}
        aria-label={label ?? '切換地圖圖層'}
        onClick={() => setOpen((v) => !v)}
      >
        <span>{label ?? '圖層'}</span>
      </button>
      {open ? (
        <div className="id-map-layers-popover" role="dialog" aria-label="地圖圖層開關">
          <LayerToggles
            layers={layers}
            onToggle={onToggleLayer}
            counts={counts}
            trailsAvailable={trailsAvailable}
            routeLayersAvailable={routeLayersAvailable}
            trafficAvailable={trafficAvailable}
            roadAlertsAvailable={roadAlertsCount > 0}
          />
          {mapData.pois.error ? <p className="md-muted">補給點載入失敗：{mapData.pois.error}</p> : null}
          {mapData.roadLabels.error ? <p className="md-muted">路名載入失敗：{mapData.roadLabels.error}</p> : null}
          {mapData.pois.data ? <SourceNotes sources={mapData.pois.data.sources} /> : null}
          {mapData.roadLabels.data ? (
            <SourceNotes sources={mapData.roadLabels.data.sources} onlyProblems={Boolean(mapData.pois.data)} />
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
