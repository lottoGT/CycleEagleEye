/**
 * 騎乘紀錄總覽地圖（Leaflet）：
 * - 底圖沿用專案既有的 BASEMAP_DEFS（CyclOSM／OSM／OpenTopoMap），不直連其他外部服務。
 * - 把所有已結束活動的路線畫在一起，每場不同顏色。
 * - 點地圖上一條路線就高亮並通知外層捲動到列表項目；在列表選取時也會高亮並縮放到該條路線。
 */
import { useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import type { RideLogEntry } from '@cgel/shared';
import { BASEMAP_DEFS, BASEMAP_IDS, type BasemapId } from '../basemaps.js';
import { rideLogColor } from './logic.js';
import { mapPalette } from '../../mapPalette.js';

const TAIWAN_CENTER: L.LatLngTuple = [23.75, 120.95];

export interface RideLogMapProps {
  entries: readonly RideLogEntry[];
  selectedId: string | null;
  /** 當從列表選取某筆時遞增，讓地圖自動縮放到那一條路線 */
  focusSeq: number;
  onSelect: (eventId: string, source: 'map' | 'list') => void;
}

function buildTileLayer(id: BasemapId): L.TileLayer {
  const def = BASEMAP_DEFS[id];
  const opts: L.TileLayerOptions = { maxZoom: def.maxZoom, attribution: def.attributionHtml };
  if (def.subdomains) opts.subdomains = def.subdomains.join('');
  return L.tileLayer(def.url, opts);
}

export function RideLogMap({ entries, selectedId, focusSeq, onSelect }: RideLogMapProps) {
  const divRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const tileRef = useRef<L.TileLayer | null>(null);
  const linesLayerRef = useRef<L.LayerGroup | null>(null);
  const initialFitDoneRef = useRef(false);
  const onSelectRef = useRef(onSelect);
  onSelectRef.current = onSelect;
  const [basemap, setBasemap] = useState<BasemapId>('cyclosm');

  const fitAll = () => {
    const map = mapRef.current;
    if (!map) return;
    const allPts: L.LatLngTuple[] = [];
    for (const e of entries) {
      for (const pt of e.path) allPts.push(pt);
    }
    if (allPts.length >= 2) {
      map.fitBounds(L.latLngBounds(allPts), { padding: [36, 36], maxZoom: 15 });
    } else if (allPts.length === 1) {
      map.setView(allPts[0]!, 14);
    } else {
      map.setView(TAIWAN_CENTER, 8);
    }
  };

  // 初始化地圖一次
  useEffect(() => {
    if (!divRef.current) return;
    const map = L.map(divRef.current, { zoomControl: false, attributionControl: true }).setView(TAIWAN_CENTER, 8);
    map.attributionControl.setPrefix(false);
    L.control.zoom({ position: 'topleft', zoomInTitle: '放大', zoomOutTitle: '縮小' }).addTo(map);
    L.control.scale({ imperial: false, position: 'bottomleft' }).addTo(map);
    linesLayerRef.current = L.layerGroup().addTo(map);
    mapRef.current = map;

    const ro = new ResizeObserver(() => map.invalidateSize());
    ro.observe(divRef.current);
    return () => {
      ro.disconnect();
      map.remove();
      mapRef.current = null;
      tileRef.current = null;
      linesLayerRef.current = null;
    };
  }, []);

  // 切換底圖
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    tileRef.current?.remove();
    tileRef.current = buildTileLayer(basemap).addTo(map);
  }, [basemap]);

  // 繪製所有路線與高亮選中的路線
  useEffect(() => {
    const layer = linesLayerRef.current;
    if (!layer) return;
    layer.clearLayers();
    const hasSelection = selectedId !== null;
    const selectedLines: L.Polyline[] = [];

    entries.forEach((entry, idx) => {
      if (entry.path.length < 2) return;
      const color = rideLogColor(idx);
      const isSelected = entry.eventId === selectedId;

      // 選中時加上深色外框，讓路線在底圖上更醒目
      if (isSelected) {
        const halo = L.polyline(entry.path, {
          color: mapPalette().casing,
          weight: 10,
          opacity: 0.75,
          lineJoin: 'round',
          interactive: false,
        }).addTo(layer);
        selectedLines.push(halo);
      }

      // 較寬的透明點擊感應區，方便點到細線
      const hit = L.polyline(entry.path, {
        color,
        weight: 16,
        opacity: 0,
        interactive: true,
        className: 'rl-line-hit',
      }).addTo(layer);

      const line = L.polyline(entry.path, {
        color,
        weight: isSelected ? 6 : 3.5,
        opacity: isSelected ? 1 : hasSelection ? 0.45 : 0.88,
        lineJoin: 'round',
        interactive: true,
        className: isSelected ? 'rl-line rl-line-selected' : 'rl-line',
      }).addTo(layer);

      const handleClick = (ev: L.LeafletMouseEvent) => {
        L.DomEvent.stop(ev);
        onSelectRef.current(entry.eventId, 'map');
      };
      hit.on('click', handleClick);
      line.on('click', handleClick);
      hit.bindTooltip(entry.title, { sticky: true, direction: 'top', offset: [0, -8] });
      line.bindTooltip(entry.title, { sticky: true, direction: 'top', offset: [0, -8] });

      if (isSelected) selectedLines.push(line);
    });

    for (const l of selectedLines) l.bringToFront();

    if (!initialFitDoneRef.current && entries.some((e) => e.path.length > 0)) {
      initialFitDoneRef.current = true;
      fitAll();
    }
  }, [entries, selectedId]);

  // 從列表點選時，縮放到那一條路線
  useEffect(() => {
    if (focusSeq === 0 || !selectedId) return;
    const map = mapRef.current;
    if (!map) return;
    const entry = entries.find((e) => e.eventId === selectedId);
    if (!entry || entry.path.length === 0) return;
    if (entry.path.length === 1) {
      map.flyTo(entry.path[0]!, 14, { duration: 0.5 });
    } else {
      map.fitBounds(L.latLngBounds(entry.path), { padding: [48, 48], maxZoom: 15 });
    }
  }, [focusSeq, selectedId]);

  const hasAnyPath = entries.some((e) => e.path.length > 0);

  return (
    <section className="rl-map-wrap" aria-label="騎乘總覽地圖">
      <div ref={divRef} className="rl-map-canvas" role="application" aria-label="所有約騎路線地圖" />
      <div className="rl-map-controls">
        <div className="rl-basemap-group" role="group" aria-label="切換底圖">
          {BASEMAP_IDS.map((id) => (
            <button
              key={id}
              type="button"
              className="rl-map-btn"
              aria-pressed={basemap === id}
              onClick={() => setBasemap(id)}
            >
              {BASEMAP_DEFS[id].label}
            </button>
          ))}
        </div>
        {hasAnyPath ? (
          <button type="button" className="rl-map-btn" onClick={fitAll}>
            顯示全部
          </button>
        ) : null}
      </div>
    </section>
  );
}
