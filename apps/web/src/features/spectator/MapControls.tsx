/**
 * 地圖浮動控制（圖層選單＋選用的縮放按鈕），供觀戰室與車手騎乘頁共用。
 * 觀戰室放在地圖右下（預設群組順序 3D → 2D）；車手頁放在地圖右上（群組順序 2D → 3D）。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import type { MapConfig } from '../god-eye/mapConfig.js';
import { availableMapLayers, sameMapLayer, type MapLayerChoice, type MapLayerOption } from '../god-eye/mapLayer.js';

export type MapLayerGroup = '3d' | '2d';

export interface MapLayerButtonLabel {
  /** 桌面與一般版面顯示的按鈕文字（目前 2D →「3D 地圖」，目前 3D →「2D 地圖」） */
  text: string;
  /** 手機／緊湊版面顯示的短字（目前 2D →「3D」，目前 3D →「2D」） */
  shortText: string;
  /** 無障礙標籤（aria-label） */
  ariaLabel: string;
}

export function mapLayerToggleLabel(choice: MapLayerChoice): MapLayerButtonLabel {
  if (choice.kind === '2d') {
    return {
      text: '3D 地圖',
      shortText: '3D',
      ariaLabel: '切換地圖圖層（目前 2D，可切換 3D 地圖）',
    };
  }
  return {
    text: '2D 地圖',
    shortText: '2D',
    ariaLabel: '切換地圖圖層（目前 3D，可切換 2D 地圖）',
  };
}

export interface MapControlsProps {
  config: MapConfig;
  choice: MapLayerChoice;
  onSelectLayer: (choice: MapLayerChoice) => void;
  trailToggle?: { checked: boolean; onToggle: () => void };
  onZoomIn?: () => void;
  onZoomOut?: () => void;
  /** 選單群組順序；觀戰室預設 ['3d', '2d']，車手頁傳 ['2d', '3d'] */
  groupOrder?: readonly MapLayerGroup[];
  /** 是否在圖層按鈕上顯示模式切換文字（觀戰室開啟，車手頁維持純圖示） */
  showModeLabel?: boolean;
  /** 手機或緊湊版面改用短字（「3D」／「2D」），避免擠壓 +／− 與「看全部」 */
  compactModeLabel?: boolean;
  hint?: string;
  onDismissHint?: () => void;
  className?: string;
}

const DEFAULT_GROUP_ORDER: readonly MapLayerGroup[] = ['3d', '2d'];

const GROUP_HEADING: Record<MapLayerGroup, string> = {
  '3d': '3D',
  '2d': '2D 地圖',
};

export function MapControls({
  config,
  choice,
  onSelectLayer,
  trailToggle,
  onZoomIn,
  onZoomOut,
  groupOrder = DEFAULT_GROUP_ORDER,
  showModeLabel = false,
  compactModeLabel = false,
  className,
  hint,
  onDismissHint,
}: MapControlsProps) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const modeLabel = mapLayerToggleLabel(choice);
  const buttonText = showModeLabel ? (compactModeLabel ? modeLabel.shortText : modeLabel.text) : null;
  const buttonAriaLabel = showModeLabel ? modeLabel.ariaLabel : '切換地圖圖層';

  const options = useMemo(() => availableMapLayers(config), [config.googleMapsApiKey, config.cesiumIonToken]);
  const byGroup = useMemo<Record<MapLayerGroup, MapLayerOption[]>>(
    () => ({
      '3d': options.filter((o) => o.group === '3d'),
      '2d': options.filter((o) => o.group === '2d'),
    }),
    [options],
  );

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  return (
    <div className={className ? `sp-map-ctrls ${className}` : 'sp-map-ctrls'} ref={wrapRef}>
      <div className="sp-layer-wrap">
        <button
          type="button"
          className={showModeLabel ? 'ge-panel sp-map-btn sp-map-btn-labeled' : 'ge-panel sp-map-btn'}
          aria-label={buttonAriaLabel}
          aria-expanded={open}
          aria-haspopup="menu"
          data-active={open || undefined}
          onClick={() => {
            if (hint) onDismissHint?.();
            setOpen((o) => !o);
          }}
          title={buttonAriaLabel}
        >
          <svg
            viewBox="0 0 24 24"
            width={showModeLabel ? 18 : 20}
            height={showModeLabel ? 18 : 20}
            fill="none"
            stroke="currentColor"
            strokeWidth="1.9"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <polygon points="12 3 3 8 12 13 21 8 12 3" />
            <polyline points="3 12.5 12 17.5 21 12.5" />
            <polyline points="3 17 12 22 21 17" />
          </svg>
          {buttonText ? <span className="sp-map-btn-label">{buttonText}</span> : null}
        </button>

        {hint && !open && (
          <aside className="ge-panel sp-layer-hint" aria-label="地圖圖層提示">
            <span>{hint}</span>
            <button type="button" onClick={onDismissHint}>知道了</button>
          </aside>
        )}
        {open ? (
          <div className="ge-panel sp-layer-menu" role="menu" aria-label="地圖圖層">
            {trailToggle && (
              <div className="sp-layer-group">
                <button
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={trailToggle.checked}
                  className="sp-layer-item"
                  onClick={trailToggle.onToggle}
                >
                  <span>車友軌跡</span>
                  {trailToggle.checked && <span className="sp-layer-check" aria-hidden="true">✓</span>}
                </button>
              </div>
            )}
            {groupOrder.map((group) => (
              <div className="sp-layer-group" key={group}>
                <div className="sp-layer-heading">{GROUP_HEADING[group]}</div>
                {byGroup[group].map((opt) => {
                  const active = sameMapLayer(opt.choice, choice);
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      role="menuitemradio"
                      aria-checked={active}
                      className="sp-layer-item"
                      data-layer-id={opt.id}
                      onClick={() => {
                        onSelectLayer(opt.choice);
                        setOpen(false);
                      }}
                    >
                      <span>{opt.label}</span>
                      {active ? <span className="sp-layer-check" aria-hidden="true">✓</span> : null}
                    </button>
                  );
                })}
              </div>
            ))}
          </div>
        ) : null}
      </div>

      {onZoomIn && onZoomOut ? (
        <div className="ge-panel sp-zoom-group" role="group" aria-label="地圖縮放">
          <button type="button" className="sp-zoom-btn" aria-label="放大" title="放大" onClick={onZoomIn}>
            ＋
          </button>
          <button type="button" className="sp-zoom-btn" aria-label="縮小" title="縮小" onClick={onZoomOut}>
            －
          </button>
        </div>
      ) : null}
    </div>
  );
}
