/**
 * 觀戰室電腦寬螢幕戰情室專用面板與底部固定聊天室元件：
 * - WarRoomPane：左右欄內的獨立捲動卡片（支援單標題或多分頁標題，可個別收合把高度讓給同欄另一張卡）
 * - WarRoomChatDock：固定於畫面底部的全寬聊天列，支援拖曳拉高／壓低、鍵盤方向鍵微調、以及收合成單列
 */
import {
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';
import type { IntelPanelId, IntelPanelTone } from '../map-data/intelDashboard.js';

export interface WarRoomPaneTab {
  id: IntelPanelId;
  label: string;
  badge?: string | null;
  tone?: IntelPanelTone;
}

export interface WarRoomPaneProps {
  panelId: IntelPanelId | string;
  role: 'primary' | 'secondary';
  title: string;
  tone?: IntelPanelTone;
  badge?: string | null;
  updatedAtLabel?: string | null;
  tabs?: readonly WarRoomPaneTab[];
  activeTabId?: IntelPanelId;
  onSelectTab?: (tabId: IntelPanelId) => void;
  collapsed: boolean;
  onToggleCollapsed: () => void;
  children: ReactNode;
}

export function WarRoomPane({
  panelId,
  role,
  title,
  tone = 'none',
  badge = null,
  updatedAtLabel = null,
  tabs,
  activeTabId,
  onSelectTab,
  collapsed,
  onToggleCollapsed,
  children,
}: WarRoomPaneProps) {
  const hasTabs = Boolean(tabs && tabs.length > 1 && onSelectTab);

  return (
    <section
      className="id-war-pane"
      data-panel-id={panelId}
      data-pane-role={role}
      data-collapsed={collapsed ? 'true' : 'false'}
      aria-label={title}
    >
      <header className="id-war-pane-head">
        {hasTabs && tabs ? (
          <>
            <div className="id-war-pane-tabs" role="tablist" aria-label={title}>
              {tabs.map((tab) => {
                const selected = tab.id === activeTabId;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={selected}
                    className="id-war-pane-tab"
                    onClick={() => {
                      onSelectTab?.(tab.id);
                      if (collapsed) onToggleCollapsed();
                    }}
                  >
                    {tab.tone ? (
                      <span className="id-status-dot id-status-dot-sm" data-tone={tab.tone} aria-hidden="true" />
                    ) : null}
                    <span>{tab.label}</span>
                    {tab.badge ? <span className="id-war-pane-tab-badge">{tab.badge}</span> : null}
                  </button>
                );
              })}
            </div>
            <button
              type="button"
              className="id-war-pane-collapse-btn"
              aria-expanded={!collapsed}
              aria-label={collapsed ? `展開${title}` : `收合${title}`}
              title={collapsed ? `展開${title}` : `收合${title}`}
              onClick={onToggleCollapsed}
            >
              {collapsed ? '▸' : '▾'}
            </button>
          </>
        ) : (
          <button
            type="button"
            className="id-panel-toggle id-war-pane-toggle"
            aria-expanded={!collapsed}
            onClick={onToggleCollapsed}
          >
            <span className="id-status-dot" data-tone={tone} aria-hidden="true" />
            <span className="id-war-pane-title">{title}</span>
            {badge ? <span className="id-panel-badge">{badge}</span> : null}
            {updatedAtLabel ? <span className="id-panel-time">更新 {updatedAtLabel}</span> : null}
            <span className="id-panel-chevron" aria-hidden="true">
              {collapsed ? '▸' : '▾'}
            </span>
          </button>
        )}
      </header>

      {!collapsed ? <div className="id-war-pane-body">{children}</div> : null}
    </section>
  );
}

export interface WarRoomChatDockProps {
  heightPx: number;
  minPx: number;
  maxPx: number;
  stepPx?: number;
  collapsed: boolean;
  onToggleCollapsed: () => void;
  onChangeHeight: (nextPx: number) => void;
  onCommitHeight: (nextPx: number) => void;
  onDraggingChange?: (dragging: boolean) => void;
  tone?: IntelPanelTone;
  badge?: string | null;
  /** 收合或未檢視期間收到的新訊息數，大於 0 時顯示醒目未讀徽章 */
  unreadCount?: number;
  /** 剛收到新即時訊息時短暫閃爍提示 */
  flashActive?: boolean;
  latestPreview?: ReactNode;
  messages: ReactNode;
  composer?: ReactNode;
}

export function WarRoomChatDock({
  heightPx,
  minPx,
  maxPx,
  stepPx = 24,
  collapsed,
  onToggleCollapsed,
  onChangeHeight,
  onCommitHeight,
  onDraggingChange,
  tone = 'none',
  badge = null,
  unreadCount = 0,
  flashActive = false,
  latestPreview = null,
  messages,
  composer = null,
}: WarRoomChatDockProps) {
  const [dragging, setDragging] = useState(false);
  const dragRef = useRef<{ pointerId: number; startY: number; startH: number; lastH: number } | null>(null);

  const clampH = (raw: number) => Math.round(Math.min(maxPx, Math.max(minPx, raw)));

  const handleKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      const next = clampH(heightPx + stepPx);
      onChangeHeight(next);
      onCommitHeight(next);
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      const next = clampH(heightPx - stepPx);
      onChangeHeight(next);
      onCommitHeight(next);
    }
  };

  return (
    <section
      className="id-war-chat-dock"
      data-collapsed={collapsed ? 'true' : 'false'}
      data-resizing={dragging ? 'true' : undefined}
      data-flash={flashActive ? 'true' : undefined}
      data-has-unread={unreadCount > 0 ? 'true' : undefined}
      style={collapsed ? undefined : { height: `${clampH(heightPx)}px` }}
      aria-label="聊天室"
    >
      {!collapsed ? (
        <div
          role="separator"
          tabIndex={0}
          aria-orientation="horizontal"
          aria-label="拖曳調整聊天室高度"
          aria-valuemin={minPx}
          aria-valuemax={maxPx}
          aria-valuenow={clampH(heightPx)}
          className="id-war-chat-resizer"
          onKeyDown={handleKeyDown}
          onPointerDown={(e: ReactPointerEvent<HTMLDivElement>) => {
            const startH = clampH(heightPx);
            dragRef.current = { pointerId: e.pointerId, startY: e.clientY, startH, lastH: startH };
            setDragging(true);
            onDraggingChange?.(true);
            e.currentTarget.setPointerCapture(e.pointerId);
          }}
          onPointerMove={(e: ReactPointerEvent<HTMLDivElement>) => {
            const st = dragRef.current;
            if (!st || st.pointerId !== e.pointerId) return;
            // 向上拖（clientY 變小）代表把底部聊天欄拉高
            const next = clampH(st.startH + (st.startY - e.clientY));
            st.lastH = next;
            onChangeHeight(next);
          }}
          onPointerUp={(e: ReactPointerEvent<HTMLDivElement>) => {
            const st = dragRef.current;
            if (!st || st.pointerId !== e.pointerId) return;
            dragRef.current = null;
            setDragging(false);
            onDraggingChange?.(false);
            onCommitHeight(st.lastH);
          }}
          onPointerCancel={(e: ReactPointerEvent<HTMLDivElement>) => {
            const st = dragRef.current;
            if (!st || st.pointerId !== e.pointerId) return;
            dragRef.current = null;
            setDragging(false);
            onDraggingChange?.(false);
          }}
        >
          <span className="id-panel-resizer-grip" aria-hidden="true" />
        </div>
      ) : null}

      <header className="id-war-chat-head">
        <div className="id-war-chat-title-group">
          <span className="id-status-dot" data-tone={tone} aria-hidden="true" />
          <strong className="id-war-chat-title">聊天室</strong>
          {badge ? <span className="id-panel-badge">{badge}</span> : null}
          {unreadCount > 0 ? (
            <span className="id-war-chat-unread" role="status" aria-live="polite">
              +{unreadCount} 則新訊息
            </span>
          ) : null}
        </div>

        {collapsed && latestPreview ? (
          <div className="id-war-chat-preview" title="最新訊息">
            {latestPreview}
          </div>
        ) : null}

        <button
          type="button"
          className="id-collapse-btn id-war-chat-toggle"
          aria-expanded={!collapsed}
          onClick={onToggleCollapsed}
          title={collapsed ? '展開聊天室' : '收合成一列'}
        >
          {collapsed ? '展開聊天 ▴' : '收合 ▾'}
        </button>
      </header>

      {!collapsed ? (
        <div className="id-war-chat-body">
          <div className="id-war-chat-messages">{messages}</div>
          {composer ? <div className="id-war-chat-composer">{composer}</div> : null}
        </div>
      ) : null}
    </section>
  );
}
