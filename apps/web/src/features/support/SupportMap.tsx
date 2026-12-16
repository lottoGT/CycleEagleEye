import { useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import type { LatLng, RoutePoint, SupportPosition } from '@cgel/shared';
import { BASEMAP_DEFS } from '../basemaps.js';
import { renderLeafletMapData } from '../map-data/leafletLayers.js';
import { LAYER_LABEL, SPECTATOR_DEFAULT_LAYERS } from '../map-data/present.js';
import type { MapDataState } from '../map-data/useMapData.js';
import type { NearbyRiders } from './riders.js';

interface Props {
  points: RoutePoint[];
  rows: NearbyRiders;
  full: boolean;
  onToggleFull: () => void;
  offline: boolean;
  focus: LatLng | null;
  data: Pick<MapDataState, 'pois' | 'cctv'>;
  onCamera: (id: string) => void;
  position?: SupportPosition;
}

export default function SupportMap({ points, rows, position, full, onToggleFull, offline, focus, data, onCamera }: Props) {
  const [layers, setLayers] = useState({ convenience: false, fuel: false, cctv: true });
  const { pois, cctv } = data;
  const container = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const manual = useRef(false);
  const fit = useRef<() => void>(() => {});

  useEffect(() => {
    const view = L.map(container.current!, { scrollWheelZoom: false, zoomSnap: 0.25 }).setView([23.75, 120.95], 7);
    map.current = view;
    const base = BASEMAP_DEFS.osm;
    L.tileLayer(base.url, { attribution: base.attributionHtml, maxZoom: base.maxZoom }).addTo(view);
    if (points.length) L.polyline(points, { color: '#215ac8', weight: 5, opacity: 0.8 }).addTo(view);
    view.on('dragstart zoomstart', () => { manual.current = true; });
    const observer = new ResizeObserver(() => {
      view.invalidateSize();
      if (!manual.current) fit.current();
    });
    observer.observe(container.current!);
    return () => {
      observer.disconnect();
      view.remove();
      map.current = null;
    };
  }, [points]);

  useEffect(() => {
    const view = map.current!;
    const markers = L.featureGroup().addTo(view);
    function dot(point: L.LatLngLiteral, name: string, color: string, self: boolean, online: boolean) {
      const label = document.createElement('span');
      label.textContent = name;
      L.circleMarker(point, {
        radius: self ? 10 : 7, color: self ? '#152332' : '#fff', weight: self ? 4 : 2,
        fillColor: color, fillOpacity: online ? 1 : 0.45,
      }).bindTooltip(label, {
        permanent: self || rows.length <= 6, direction: self ? 'bottom' : 'auto',
        offset: self ? [0, 10] : [7, 0], className: 'sv-label',
      }).addTo(markers);
    }
    for (const { state, rider } of rows) {
      if (state) dot(state, rider.name, rider.color, false, state.online);
    }
    if (position) dot(position, '我', '#fff', true, true);
    fit.current = () => {
      const bounds = markers.getBounds();
      if (points.length) bounds.extend(L.latLngBounds(points));
      if (bounds.isValid()) view.fitBounds(bounds, { paddingTopLeft: [56, 56], paddingBottomRight: [56, 80], maxZoom: 16, animate: false });
      manual.current = false;
    };
    if (!manual.current) fit.current();
    return () => { markers.remove(); };
  }, [points, rows, position]);

  // 與路線編輯器共用圖示、分店名與 Google 地圖連結。車手快照更新不重建這層。
  useEffect(() => {
    const group = L.layerGroup().addTo(map.current!);
    renderLeafletMapData(group, {
      corridorPois: pois.data?.pois ?? [], routePoints: points,
      layers: { ...SPECTATOR_DEFAULT_LAYERS, convenience: layers.convenience, fuel: layers.fuel },
      cameras: [], weatherSamples: [], favorites: [], onEditFavorite() {}, onDeleteFavorite() {},
    });
    return () => { group.remove(); };
  }, [points, pois.data, layers.convenience, layers.fuel]);

  useEffect(() => {
    if (!layers.cctv) return;
    const group = L.layerGroup().addTo(map.current!);
    const icon = L.divIcon({
      className: 'sv-camera', iconSize: [30, 30],
      html: '<svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true"><rect x="2" y="5" width="13" height="14" rx="3"/><path d="M17 10l6-4v12l-6-4z"/></svg>',
    });
    for (const camera of cctv.data?.cameras ?? []) {
      L.marker(camera, { icon, title: camera.name, riseOnHover: true })
        .on('click', () => onCamera(camera.id)).addTo(group);
    }
    return () => { group.remove(); };
  }, [points, cctv.data, layers.cctv, onCamera]);

  useEffect(() => {
    if (!focus) return;
    manual.current = true;
    map.current?.setView(focus, 16);
  }, [focus]);

  return (
    <div className="sv-map">
      <div ref={container} aria-label="路線與車手位置" />
      <div className="sv-controls">
        <button type="button" onClick={() => fit.current()}>看全部</button>
        <button type="button" aria-pressed={full} onClick={onToggleFull}>{full ? '退出全螢幕' : '全螢幕'}</button>
      </div>
      {points.length >= 2 && <div className="sv-controls sv-layers" role="group" aria-label="地圖圖層">
        {(['convenience', 'fuel', 'cctv'] as const).map(key => (
          <button key={key} type="button" aria-label={LAYER_LABEL[key]} aria-pressed={layers[key]}
            onClick={() => setLayers(prev => ({ ...prev, [key]: !prev[key] }))}>
            {LAYER_LABEL[key]}
          </button>
        ))}
        {(layers.convenience || layers.fuel) && (pois.loading || pois.error || pois.data?.sources.some(s => s.state !== 'ok')) &&
          <span role="status">{pois.loading ? '查詢補給點…' : '補給點資料可能不完整'}</span>}
      </div>}
      {offline && <span className="sv-connection" role="status">正在連線，車手位置暫停更新…</span>}
    </div>
  );
}
