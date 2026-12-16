/**
 * Leaflet 地圖。只負責畫與回報事件，狀態都在 RouteEditorPage。
 * 路線依段落分開畫，點路線中段可以在該段插入圖釘。
 */
import { useEffect, useRef } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import type { DetectedClimb, LatLng, PlanRouteResponse, RouteMarker, RouteMarkerKind, RoutePoint, SignalRouteCandidate, Waypoint } from '@cgel/shared';
import { BASEMAP_DEFS, type BasemapId } from '../basemaps.js';
import { renderLeafletMapData, type LeafletMapDataInput } from '../map-data/leafletLayers.js';
import { formatClimbCategory, snapPointToRoute } from './climbUi.js';
import { SIGNAL_COLORS } from './SignalComparison.js';
import { formatKm } from './format.js';
import { pinLabel } from './history.js';
import { mapPalette } from '../../mapPalette.js';

export type { BasemapId };

function toLeafletBasemap(id: BasemapId): { label: string; url: string; options: L.TileLayerOptions } {
  const def = BASEMAP_DEFS[id];
  const options: L.TileLayerOptions = { maxZoom: def.maxZoom, attribution: def.attributionHtml };
  if (def.subdomains) options.subdomains = def.subdomains.join('');
  return { label: def.label, url: def.url, options };
}

export const BASEMAPS: Record<BasemapId, { label: string; url: string; options: L.TileLayerOptions }> = {
  cyclosm: toLeafletBasemap('cyclosm'),
  osm: toLeafletBasemap('osm'),
  topo: toLeafletBasemap('topo'),
};

const TAIWAN_CENTER: L.LatLngTuple = [23.75, 120.95];

export interface MapViewProps {
  basemap: BasemapId;
  waypoints: Waypoint[];
  plan: PlanRouteResponse | null;
  candidates: SignalRouteCandidate[] | null;
  selectedCandidate: number;
  /** 剛算好的路段，短暫加亮 */
  freshLegs: number[];
  /** 規劃失敗時嘗試放的圖釘位置（紅色、半透明），不畫線 */
  failedPins: LatLng[];
  hoverPoint: RoutePoint | null;
  myLocation: (LatLng & { accuracyM: number }) | null;
  readOnly: boolean;
  busy: boolean;
  /** 改變這個值就把視野縮放到整條路線 */
  fitKey: number;
  /** 改變就飛到這個位置 */
  focus: { lat: number; lng: number; zoom?: number; key: number } | null;
  /** 改變就把視野框選到這個路段 */
  focusBounds?: { points: LatLng[]; key: number } | null;
  /** 滑鼠移到爬坡偵測列時高亮那段爬坡與頂點 */
  highlightedClimb?: DetectedClimb | null;
  onMapClick: (p: LatLng) => void;
  onPinMove: (index: number, p: LatLng) => void;
  onPinRemove: (index: number) => void;
  onLegClick: (legIndex: number, p: LatLng) => void;
  onCenterChange: (p: LatLng) => void;
  markers: RouteMarker[];
  markerNames: ReadonlyMap<string, string>;
  addingMarkerKind: RouteMarkerKind | null;
  onAddMarkerAt: (p: LatLng) => void;
  onMarkerMove: (id: string, p: LatLng) => void;
  onMarkerRename: (id: string) => void;
  onMarkerRemove: (id: string) => void;
  mapData?: LeafletMapDataInput & {
    addingFavorite: boolean;
    onAddFavoriteAt: (p: LatLng) => void;
  };
}

const toLatLng = (ll: L.LatLng): LatLng => ({ lat: ll.lat, lng: ll.lng });
const escapeHtml = (raw: string): string =>
  raw.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

export function MapView(props: MapViewProps) {
  const divRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const tileRef = useRef<L.TileLayer | null>(null);
  const routeLayer = useRef<L.LayerGroup | null>(null);
  const pinLayer = useRef<L.LayerGroup | null>(null);
  const markerLayer = useRef<L.LayerGroup | null>(null);
  const ghostLayer = useRef<L.LayerGroup | null>(null);
  const climbLayer = useRef<L.LayerGroup | null>(null);
  const hoverMarker = useRef<L.CircleMarker | null>(null);
  const locLayer = useRef<L.LayerGroup | null>(null);
  const mapDataLayer = useRef<L.LayerGroup | null>(null);
  const cb = useRef(props);
  cb.current = props;

  // 建立地圖（只做一次）
  useEffect(() => {
    if (!divRef.current) return;
    const map = L.map(divRef.current, { zoomControl: false, attributionControl: true, doubleClickZoom: false }).setView(TAIWAN_CENTER, 8);
    map.attributionControl.setPrefix(false);
    L.control.zoom({ position: 'topleft', zoomInTitle: '放大', zoomOutTitle: '縮小' }).addTo(map);
    L.control.scale({ imperial: false, position: 'bottomleft' }).addTo(map);
    routeLayer.current = L.layerGroup().addTo(map);
    climbLayer.current = L.layerGroup().addTo(map);
    ghostLayer.current = L.layerGroup().addTo(map);
    mapDataLayer.current = L.layerGroup().addTo(map);
    locLayer.current = L.layerGroup().addTo(map);
    pinLayer.current = L.layerGroup().addTo(map);
    markerLayer.current = L.layerGroup().addTo(map);
    // 新增站點或熱門補給點都是使用者自己按了按鈕才進入的模式，點一下就放置
    map.on('click', (e: L.LeafletMouseEvent) => {
      if (cb.current.addingMarkerKind) {
        cb.current.onAddMarkerAt(toLatLng(e.latlng));
        return;
      }
      if (cb.current.mapData?.addingFavorite) cb.current.mapData.onAddFavoriteAt(toLatLng(e.latlng));
    });
    // 一般編輯：連點兩下才新增圖釘，避免誤按
    map.on('dblclick', (e: L.LeafletMouseEvent) => {
      if (cb.current.addingMarkerKind || cb.current.mapData?.addingFavorite) return;
      cb.current.onMapClick(toLatLng(e.latlng));
    });
    map.on('moveend', () => cb.current.onCenterChange(toLatLng(map.getCenter())));
    mapRef.current = map;
    if (import.meta.env.DEV) (window as unknown as { __rpMap?: L.Map }).__rpMap = map;
    // 容器大小改變（例如手機抽屜展開）時重新計算
    const ro = new ResizeObserver(() => map.invalidateSize());
    ro.observe(divRef.current);
    return () => {
      ro.disconnect();
      map.remove();
      mapRef.current = null;
      if (import.meta.env.DEV) (window as unknown as { __rpMap?: L.Map }).__rpMap = undefined;
    };
  }, []);

  // 底圖
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    tileRef.current?.remove();
    const b = BASEMAPS[props.basemap];
    tileRef.current = L.tileLayer(b.url, b.options).addTo(map);
  }, [props.basemap]);

  // 路線
  useEffect(() => {
    const layer = routeLayer.current;
    if (!layer) return;
    layer.clearLayers();
    if (props.candidates) {
      const selected = props.selectedCandidate;
      // Draw the selected option last so its shared sections and junction dots stay visible.
      const order = props.candidates.map((_, i) => i).filter(i => i !== selected).concat(selected);
      for (const i of order) {
        const candidate = props.candidates[i];
        if (!candidate) continue;
        const coords = candidate.plan.points.map(p => [p.lat, p.lng] as L.LatLngTuple);
        const active = i === selected;
        L.polyline(coords, {
          color: SIGNAL_COLORS[i], weight: active ? 5 : 4, opacity: active ? 1 : 0.8, interactive: false,
        }).addTo(layer);
        if (active) for (const p of candidate.signals?.positions ?? []) {
          L.circleMarker([p.lat, p.lng], {
            radius: 4, color: '#fff', weight: 1.5, fillColor: SIGNAL_COLORS[i], fillOpacity: 1, interactive: false,
          }).addTo(layer);
        }
      }
      return;
    }
    const plan = props.plan;
    if (!plan || plan.points.length < 2) return;
    const fresh = new Set(props.freshLegs);
    plan.legs.forEach((leg) => {
      const coords = plan.points.slice(leg.startPoint, leg.endPoint + 1).map((p) => [p.lat, p.lng] as L.LatLngTuple);
      if (coords.length < 2) return;
      L.polyline(coords, { color: mapPalette().casing, weight: 9, opacity: 0.55, interactive: false }).addTo(layer);
      const line = L.polyline(coords, {
        color: fresh.has(leg.index) ? mapPalette().lineFresh : mapPalette().line,
        weight: 5,
        opacity: 0.95,
        lineJoin: 'round',
        bubblingMouseEvents: false,
        className: props.readOnly ? 'rp-leg rp-leg-readonly' : 'rp-leg',
      }).addTo(layer);
      // 路線折線攔截了 bubbling，因此不論規劃路線或匯入路線都要轉發新增站點／補給點點擊
      line.on('click', (e: L.LeafletMouseEvent) => {
        L.DomEvent.stop(e);
        if (cb.current.addingMarkerKind) {
          cb.current.onAddMarkerAt(toLatLng(e.latlng));
          return;
        }
        if (cb.current.mapData?.addingFavorite) cb.current.mapData.onAddFavoriteAt(toLatLng(e.latlng));
      });
      if (!props.readOnly) {
        line.bindTooltip('連點兩下在這裡插入圖釘', { sticky: true, direction: 'top', offset: [0, -8] });
        line.on('dblclick', (e: L.LeafletMouseEvent) => {
          L.DomEvent.stop(e);
          if (!cb.current.addingMarkerKind && !cb.current.mapData?.addingFavorite) {
            cb.current.onLegClick(leg.index, toLatLng(e.latlng));
          }
        });
      }
    });
  }, [props.plan, props.freshLegs, props.readOnly, props.candidates, props.selectedCandidate]);

  // 圖釘
  useEffect(() => {
    const layer = pinLayer.current;
    if (!layer) return;
    layer.clearLayers();
    const total = props.waypoints.length;
    props.waypoints.forEach((w, i) => {
      const label = pinLabel(i, total);
      const kind = label === '起' ? 'start' : label === '終' ? 'end' : 'via';
      const marker = L.marker([w.lat, w.lng], {
        draggable: !props.readOnly && !props.busy,
        autoPan: true,
        keyboard: false,
        title: w.name ?? (kind === 'start' ? '起點' : kind === 'end' ? '終點' : `途經點 ${i}`),
        icon: L.divIcon({
          className: '',
          html: `<div class="rp-pin rp-pin-${kind}">${label}</div>`,
          iconSize: [28, 28],
          iconAnchor: [14, 14],
          popupAnchor: [0, -14],
        }),
      }).addTo(layer);
      marker.on('dragend', () => cb.current.onPinMove(i, toLatLng(marker.getLatLng())));
      if (!props.readOnly) {
        const box = document.createElement('div');
        box.className = 'rp-pin-popup';
        const title = document.createElement('strong');
        title.textContent = marker.options.title ?? '';
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'ui-btn ui-btn-sm ui-btn-danger';
        btn.textContent = '刪除圖釘';
        btn.addEventListener('click', () => {
          marker.closePopup();
          cb.current.onPinRemove(i);
        });
        box.append(title, btn);
        marker.bindPopup(box, { closeButton: false, minWidth: 120 });
      }
    });
  }, [props.waypoints, props.readOnly, props.busy]);

  // 登山王／衝刺王站點（任何路線皆可拖曳、改名、刪除）
  useEffect(() => {
    const layer = markerLayer.current;
    if (!layer) return;
    layer.clearLayers();
    for (const m of props.markers) {
      const offRoute = m.distM === null || m.distM === undefined;
      const displayName = props.markerNames.get(m.id) ?? (m.name || (m.kind === 'kom' ? '登山王' : '衝刺'));
      const badgeText = offRoute ? '!' : m.kind === 'kom' ? '登' : '衝';
      const subText = offRoute ? '不在路線上' : formatKm(m.distM!);
      const marker = L.marker([m.lat, m.lng], {
        draggable: !props.busy,
        autoPan: true,
        keyboard: false,
        zIndexOffset: 600,
        title: `${displayName}（${subText}）`,
        icon: L.divIcon({
          className: 'rp-marker-icon',
          html: `<div class="rp-marker rp-marker-${offRoute ? 'off' : m.kind}"><span class="rp-marker-badge">${badgeText}</span><span class="rp-marker-chip"><strong>${escapeHtml(displayName)}</strong><small>${escapeHtml(subText)}</small></span></div>`,
          iconAnchor: [14, 14],
          popupAnchor: [0, -16],
        }),
      }).addTo(layer);

      marker.on('drag', () => {
        const pts = cb.current.plan?.points;
        if (pts && pts.length >= 2) {
          const snapped = snapPointToRoute(pts, toLatLng(marker.getLatLng()));
          if (snapped) marker.setLatLng([snapped.lat, snapped.lng]);
        }
      });

      marker.on('dragend', () => {
        const raw = toLatLng(marker.getLatLng());
        const pts = cb.current.plan?.points;
        const snapped = pts && pts.length >= 2 ? snapPointToRoute(pts, raw) : null;
        const nextPos = snapped ?? raw;
        marker.setLatLng([nextPos.lat, nextPos.lng]);
        cb.current.onMarkerMove(m.id, nextPos);
      });

      const box = document.createElement('div');
      box.className = 'rp-pin-popup';
      const title = document.createElement('strong');
      title.textContent = `${m.kind === 'kom' ? '登山王站點' : '衝刺站點'} · ${displayName}`;
      const meta = document.createElement('span');
      meta.className = offRoute ? 'rp-marker-popup-off' : 'rp-marker-popup-dist';
      meta.textContent = offRoute ? '不在路線上（離路線超過 200 m）' : `里程 ${subText}`;
      const actions = document.createElement('div');
      actions.className = 'rp-marker-popup-actions';
      const renameBtn = document.createElement('button');
      renameBtn.type = 'button';
      renameBtn.className = 'ui-btn ui-btn-sm';
      renameBtn.textContent = '改名';
      renameBtn.addEventListener('click', () => {
        marker.closePopup();
        cb.current.onMarkerRename(m.id);
      });
      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'ui-btn ui-btn-sm ui-btn-danger';
      delBtn.textContent = '刪除';
      delBtn.addEventListener('click', () => {
        marker.closePopup();
        cb.current.onMarkerRemove(m.id);
      });
      actions.append(renameBtn, delBtn);
      box.append(title, meta, actions);
      marker.bindPopup(box, { closeButton: false, minWidth: 156 });
    }
  }, [props.markers, props.markerNames, props.busy]);

  // 失敗的圖釘
  useEffect(() => {
    const layer = ghostLayer.current;
    if (!layer) return;
    layer.clearLayers();
    for (const p of props.failedPins) {
      L.marker([p.lat, p.lng], {
        interactive: false,
        icon: L.divIcon({ className: '', html: '<div class="rp-pin rp-pin-failed">!</div>', iconSize: [28, 28], iconAnchor: [14, 14] }),
      }).addTo(layer);
    }
  }, [props.failedPins]);

  // 剖面圖滑過的位置
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const p = props.hoverPoint;
    if (!p) {
      hoverMarker.current?.remove();
      hoverMarker.current = null;
      return;
    }
    if (!hoverMarker.current) {
      hoverMarker.current = L.circleMarker([p.lat, p.lng], {
        radius: 7,
        color: mapPalette().casing,
        weight: 3,
        fillColor: mapPalette().markerRing,
        fillOpacity: 1,
        interactive: false,
      }).addTo(map);
    } else {
      hoverMarker.current.setLatLng([p.lat, p.lng]);
    }
  }, [props.hoverPoint]);

  // 目前位置
  useEffect(() => {
    const layer = locLayer.current;
    if (!layer) return;
    layer.clearLayers();
    const loc = props.myLocation;
    if (!loc) return;
    L.circle([loc.lat, loc.lng], {
      radius: loc.accuracyM,
      color: mapPalette().accent,
      weight: 1,
      fillOpacity: 0.1,
      interactive: false,
    }).addTo(layer);
    L.circleMarker([loc.lat, loc.lng], {
      radius: 7,
      color: '#ffffff',
      weight: 2,
      fillColor: mapPalette().accent,
      fillOpacity: 1,
      interactive: false,
    }).addTo(layer);
  }, [props.myLocation]);

  // 縮放到整條路線
  useEffect(() => {
    const map = mapRef.current;
    if (!map || props.fitKey === 0) return;
    const pts = props.candidates?.flatMap(c => c.plan.points) ?? (props.plan?.points.length ? props.plan.points : props.waypoints);
    if (pts.length === 0) return;
    if (pts.length === 1) map.setView([pts[0]!.lat, pts[0]!.lng], 14);
    else map.fitBounds(L.latLngBounds(pts.map((p) => [p.lat, p.lng] as L.LatLngTuple)), { padding: [40, 40] });
    // 只在 fitKey 改變時動作，故意不依賴 plan / waypoints
  }, [props.fitKey]);

  useEffect(() => {
    const f = props.focus;
    if (f) mapRef.current?.flyTo([f.lat, f.lng], f.zoom ?? Math.max(mapRef.current.getZoom(), 14), { duration: 0.6 });
  }, [props.focus]);

  useEffect(() => {
    const fb = props.focusBounds;
    const map = mapRef.current;
    if (!fb || !map || fb.points.length === 0) return;
    if (fb.points.length === 1) {
      map.flyTo([fb.points[0]!.lat, fb.points[0]!.lng], Math.max(map.getZoom(), 14), { duration: 0.6 });
      return;
    }
    map.fitBounds(L.latLngBounds(fb.points.map((p) => [p.lat, p.lng] as L.LatLngTuple)), {
      padding: [48, 48],
      maxZoom: 15,
    });
  }, [props.focusBounds]);

  // 爬坡偵測列表高亮路段與頂點
  useEffect(() => {
    const layer = climbLayer.current;
    if (!layer) return;
    layer.clearLayers();
    const climb = props.highlightedClimb;
    const pts = props.plan?.points;
    if (!climb || !pts || pts.length < 2) return;
    const seg = pts.slice(climb.startIndex, climb.summitIndex + 1);
    if (seg.length >= 2) {
      const coords = seg.map((p) => [p.lat, p.lng] as L.LatLngTuple);
      L.polyline(coords, { color: '#ffffff', weight: 12, opacity: 0.85, interactive: false }).addTo(layer);
      L.polyline(coords, { color: '#f97316', weight: 7, opacity: 0.98, lineJoin: 'round', interactive: false }).addTo(layer);
    }
    const ele = climb.summit.eleM !== null ? `${Math.round(climb.summit.eleM)} m` : '';
    const cat = formatClimbCategory(climb.category);
    const label = ele ? `${cat} · ${ele}` : cat;
    L.marker([climb.summit.lat, climb.summit.lng], {
      interactive: false,
      keyboard: false,
      zIndexOffset: 750,
      icon: L.divIcon({
        className: 'rp-climb-summit-icon',
        html: `<div class="rp-climb-summit-pin"><span class="rp-climb-summit-dot">頂</span><span class="rp-climb-summit-chip">${escapeHtml(label)}</span></div>`,
        iconAnchor: [14, 14],
      }),
    }).addTo(layer);
  }, [props.highlightedClimb, props.plan]);

  // 沿線圖層（補給點、熱門補給點、CCTV、天氣）
  useEffect(() => {
    const layer = mapDataLayer.current;
    if (!layer) return;
    if (!props.mapData) {
      layer.clearLayers();
      return;
    }
    renderLeafletMapData(layer, props.mapData);
  }, [props.mapData]);

  // Leaflet 會在自己的容器加上 class；那個 div 的 className 必須固定，否則 React 重繪時會把它們洗掉
  return (
    <div
      className={`rp-map${props.readOnly ? ' rp-map-readonly' : ''}${props.busy ? ' rp-map-busy' : ''}${
        props.mapData?.addingFavorite || props.addingMarkerKind ? ' md-adding-fav rp-adding-marker' : ''
      }`}
    >
      <div ref={divRef} className="rp-map-canvas" role="application" aria-label="路線地圖" />
    </div>
  );
}
