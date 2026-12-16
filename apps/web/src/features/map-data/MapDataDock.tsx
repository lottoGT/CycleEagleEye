/**
 * 3D 預覽與觀戰室共用的沿線資料面板（CCTV / 天氣 / 圖層與資料來源）。
 */
import { useMemo, useState } from 'react';
import type { RoutePoint } from '@cgel/shared';
import { LayerToggles } from './LayerToggles.js';
import { NearbyCctvPanel } from './NearbyCctvPanel.js';
import { RouteCctvPanel } from './RouteCctvPanel.js';
import { SourceNotes } from './SourceNotes.js';
import { WeatherPanel } from './WeatherPanel.js';
import { WeatherStrip } from './WeatherStrip.js';
import { layerOfPoi, type LayerKey, type Layers } from './present.js';
import type { MapDataState } from './useMapData.js';
import type { NearbyCctvState } from './useNearbyCctv.js';

export type MapDataTab = 'cctv' | 'weather' | 'layers';

export interface NearbyCctvDockModel {
  riderId: string;
  riderName: string;
  hasPosition: boolean;
  state: NearbyCctvState;
  onRetry?: () => void;
}

export function useLayerCounts(
  mapData: MapDataState,
  roadAlertsCount?: number,
): Partial<Record<LayerKey, number>> {
  return useMemo(() => {
    const counts: Partial<Record<LayerKey, number>> = {};
    if (mapData.pois.data) {
      counts.convenience = 0;
      counts.fuel = 0;
      counts.supply = 0;
      counts.favorite = 0;
      for (const p of mapData.pois.data.pois) {
        const k = layerOfPoi(p);
        counts[k] = (counts[k] ?? 0) + 1;
      }
    }
    if (mapData.cctv.data) counts.cctv = mapData.cctv.data.cameras.length;
    if (mapData.weather.data) counts.weather = mapData.weather.data.samples.length;
    if (mapData.roadLabels.data) counts.roads = mapData.roadLabels.data.roads.length;
    if (roadAlertsCount !== undefined && roadAlertsCount > 0) counts.roadAlerts = roadAlertsCount;
    return counts;
  }, [mapData.pois.data, mapData.cctv.data, mapData.weather.data, mapData.roadLabels.data, roadAlertsCount]);
}

export function MapDataTabBody({
  tab,
  mapData,
  points,
  currentDistM,
  layers,
  onToggleLayer,
  externalPin,
  showWeatherStrip = false,
  nearbyCctv = null,
  trafficAvailable = false,
  roadAlertsCount = 0,
}: {
  tab: MapDataTab;
  mapData: MapDataState;
  points: readonly RoutePoint[];
  currentDistM: number | null;
  layers: Layers;
  onToggleLayer: (key: LayerKey) => void;
  externalPin?: { id: string; key: number } | null;
  showWeatherStrip?: boolean;
  /** 觀戰室關注特定車手時，以車手附近攝影機為主，取代沿線最近攝影機 */
  nearbyCctv?: NearbyCctvDockModel | null;
  /** 路線上至少有一段不是 no_data 時才顯示即時車流圖層開關 */
  trafficAvailable?: boolean;
  /** 路線上可繪製的道路管制／事件數量；為 0 時不顯示「道路管制」開關 */
  roadAlertsCount?: number;
}) {
  const counts = useLayerCounts(mapData, roadAlertsCount);

  if (tab === 'cctv') {
    if (nearbyCctv) {
      return (
        <NearbyCctvPanel
          riderId={nearbyCctv.riderId}
          riderName={nearbyCctv.riderName}
          hasPosition={nearbyCctv.hasPosition}
          state={nearbyCctv.state}
          onRetry={nearbyCctv.onRetry}
        />
      );
    }
    return <RouteCctvPanel slot={mapData.cctv} currentDistM={currentDistM} compact externalPin={externalPin} />;
  }
  if (tab === 'weather') {
    return (
      <div>
        {showWeatherStrip && (mapData.weather.data || mapData.weather.error) ? (
          <div className="md-sp-wx-strip">
            <WeatherStrip points={points} samples={mapData.weather.data?.samples ?? []} currentDistM={currentDistM} />
          </div>
        ) : null}
        <WeatherPanel slot={mapData.weather} points={points} currentDistM={currentDistM} />
      </div>
    );
  }
  return (
    <div className="md-wx-panel">
      <LayerToggles
        layers={layers}
        onToggle={onToggleLayer}
        counts={counts}
        trafficAvailable={trafficAvailable}
        roadAlertsAvailable={roadAlertsCount > 0}
      />
      {mapData.pois.error ? <p className="md-muted">補給點載入失敗：{mapData.pois.error}</p> : null}
      {mapData.roadLabels.error ? <p className="md-muted">路名載入失敗：{mapData.roadLabels.error}</p> : null}
      {mapData.pois.data ? <SourceNotes sources={mapData.pois.data.sources} /> : null}
      {mapData.roadLabels.data ? (
        <SourceNotes sources={mapData.roadLabels.data.sources} onlyProblems={Boolean(mapData.pois.data)} />
      ) : null}
      {mapData.cctv.data ? <SourceNotes sources={mapData.cctv.data.sources} /> : null}
    </div>
  );
}

/** 觀戰室左側浮動面板：桌面預設開啟 CCTV，手機預設收合成一排小按鈕 */
export function SpectatorMapDock({
  mapData,
  points,
  currentDistM,
  layers,
  onToggleLayer,
  narrow,
  externalPin,
  activeTab: controlledTab,
  onTabChange,
  nearbyCctv = null,
  layersLabel = '圖層',
  trafficAvailable = false,
  roadAlertsCount = 0,
}: {
  mapData: MapDataState;
  points: readonly RoutePoint[];
  currentDistM: number | null;
  layers: Layers;
  onToggleLayer: (key: LayerKey) => void;
  narrow: boolean;
  externalPin?: { id: string; key: number } | null;
  activeTab?: MapDataTab | null;
  onTabChange?: (tab: MapDataTab | null) => void;
  nearbyCctv?: NearbyCctvDockModel | null;
  /** 選填：圖層與資料來源按鈕標題（預設「圖層」，觀戰室改用「沿線資訊」避免與底圖按鈕撞名） */
  layersLabel?: string;
  /** 路線上至少有一段不是 no_data 時才顯示即時車流圖層開關 */
  trafficAvailable?: boolean;
  /** 路線上可繪製的道路管制／事件數量；為 0 時不顯示「道路管制」開關 */
  roadAlertsCount?: number;
}) {
  const [internalTab, setInternalTab] = useState<MapDataTab | null>(() => (narrow ? null : 'cctv'));
  const tab = controlledTab !== undefined ? controlledTab : internalTab;
  const setTab = (next: MapDataTab | null) => {
    if (onTabChange) onTabChange(next);
    else setInternalTab(next);
  };
  const toggle = (target: MapDataTab) => setTab(tab === target ? null : target);

  return (
    <aside className="ge-panel md-sp-dock" data-open={tab !== null} aria-label="沿線資訊">
      <div className="md-sp-dock-bar" role="tablist" aria-label="沿線資訊切換">
        <button type="button" className="md-sp-dock-tab" aria-pressed={tab === 'cctv'} onClick={() => toggle('cctv')}>
          CCTV
        </button>
        <button type="button" className="md-sp-dock-tab" aria-pressed={tab === 'weather'} onClick={() => toggle('weather')}>
          天氣
        </button>
        <button type="button" className="md-sp-dock-tab" aria-pressed={tab === 'layers'} onClick={() => toggle('layers')}>
          {layersLabel}
        </button>
        {tab !== null ? (
          <button
            type="button"
            className="md-sp-dock-collapse"
            aria-label="收合面板"
            title="收合"
            onClick={() => setTab(null)}
          >
            收合
          </button>
        ) : null}
      </div>
      {tab ? (
        <div className="md-sp-dock-body">
          <MapDataTabBody
            tab={tab}
            mapData={mapData}
            points={points}
            currentDistM={currentDistM}
            layers={layers}
            onToggleLayer={onToggleLayer}
            externalPin={externalPin}
            showWeatherStrip
            nearbyCctv={nearbyCctv}
            trafficAvailable={trafficAvailable}
            roadAlertsCount={roadAlertsCount}
          />
        </div>
      ) : null}
    </aside>
  );
}

/** 觀戰室無路線（自由騎）時獨立顯示的車手附近 CCTV 浮動面板，沿用相同位置與手機收合行為 */
export function SpectatorNearbyDock({
  nearbyCctv,
  open,
  onOpenChange,
}: {
  nearbyCctv: NearbyCctvDockModel;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <aside className="ge-panel md-sp-dock" data-open={open} aria-label={`${nearbyCctv.riderName} 附近的攝影機`}>
      <div className="md-sp-dock-bar">
        <button
          type="button"
          className="md-sp-dock-tab md-sp-dock-nearby-btn"
          aria-pressed={open}
          aria-expanded={open}
          onClick={() => onOpenChange(!open)}
        >
          <span>CCTV・{nearbyCctv.riderName}</span>
          <span className="md-sp-dock-caret" aria-hidden="true">
            {open ? '收合' : '展開'}
          </span>
        </button>
      </div>
      {open ? (
        <div className="md-sp-dock-body">
          <NearbyCctvPanel
            riderId={nearbyCctv.riderId}
            riderName={nearbyCctv.riderName}
            hasPosition={nearbyCctv.hasPosition}
            state={nearbyCctv.state}
            onRetry={nearbyCctv.onRetry}
          />
        </div>
      ) : null}
    </aside>
  );
}
