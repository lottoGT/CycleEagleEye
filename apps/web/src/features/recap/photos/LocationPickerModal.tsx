/**
 * Leaflet 地圖選點對話框：用於上傳遇 422 photo_needs_location 時補點位置，或修改既有照片位置（PATCH）。
 * 重用全站 BASEMAP_DEFS 與 @cgel/shared 路線投影吸附到路線最近點。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { REGION_BOUNDS, type EventRegion, type LatLng, type Route } from '@cgel/shared';
import { Button } from '../../../ui/index.js';
import { BASEMAP_DEFS, BASEMAP_IDS, type BasemapId } from '../../basemaps.js';
import { snapPointToRoute, type SnappedLocation } from './logic.js';
import { mapPalette } from '../../../mapPalette.js';

export interface LocationPickerModalProps {
  title: string;
  previewUrl?: string;
  fileName?: string;
  route: Route | null;
  region: EventRegion;
  initialLocation?: LatLng | null;
  fallbackCenter?: LatLng | null;
  busy?: boolean;
  onConfirm: (loc: LatLng) => void;
  onCancel: () => void;
}

const TAIWAN_CENTER: L.LatLngTuple = [23.75, 120.95];

function createTileLayer(id: BasemapId): L.TileLayer {
  const def = BASEMAP_DEFS[id];
  const opts: L.TileLayerOptions = { maxZoom: def.maxZoom, attribution: def.attributionHtml };
  if (def.subdomains) opts.subdomains = def.subdomains.join('');
  return L.tileLayer(def.url, opts);
}

function createPinIcon(): L.DivIcon {
  return L.divIcon({
    className: 'rp-photo-pin-wrap',
    html: '<span class="rp-photo-pin" aria-hidden="true"></span>',
    iconSize: [24, 24],
    iconAnchor: [12, 12],
  });
}

export function LocationPickerModal({
  title,
  previewUrl,
  fileName,
  route,
  region,
  initialLocation = null,
  fallbackCenter = null,
  busy = false,
  onConfirm,
  onCancel,
}: LocationPickerModalProps) {
  const hasRoute = Boolean(route && route.points.length >= 2);
  const [basemap, setBasemap] = useState<BasemapId>('cyclosm');
  const [snapEnabled, setSnapEnabled] = useState(hasRoute);
  const [picked, setPicked] = useState<SnappedLocation | null>(() =>
    initialLocation
      ? {
          lat: initialLocation.lat,
          lng: initialLocation.lng,
          snapped: false,
          routeDistM: null,
          offsetM: null,
        }
      : null,
  );

  const divRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const tileRef = useRef<L.TileLayer | null>(null);
  const routeLayerRef = useRef<L.LayerGroup | null>(null);
  const markerRef = useRef<L.Marker | null>(null);
  const snapRef = useRef(snapEnabled);
  snapRef.current = snapEnabled;
  const routeRef = useRef(route);
  routeRef.current = route;
  const initialLocationRef = useRef(initialLocation);
  const fallbackCenterRef = useRef(fallbackCenter);
  const viewInitializedRef = useRef(false);

  // Esc 鍵關閉
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) onCancel();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [busy, onCancel]);

  // 初始化 Leaflet 地圖
  useEffect(() => {
    const el = divRef.current;
    if (!el) return;
    const map = L.map(el, { zoomControl: true, attributionControl: true }).setView(TAIWAN_CENTER, 9);
    map.attributionControl.setPrefix(false);
    routeLayerRef.current = L.layerGroup().addTo(map);

    map.on('click', (e: L.LeafletMouseEvent) => {
      const snapped = snapPointToRoute(
        routeRef.current?.points,
        { lat: e.latlng.lat, lng: e.latlng.lng },
        snapRef.current,
      );
      setPicked(snapped);
    });

    mapRef.current = map;
    viewInitializedRef.current = false;
    const ro = new ResizeObserver(() => map.invalidateSize());
    ro.observe(el);
    return () => {
      ro.disconnect();
      viewInitializedRef.current = false;
      markerRef.current?.remove();
      markerRef.current = null;
      map.remove();
      mapRef.current = null;
    };
  }, []);

  // 底圖切換
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    tileRef.current?.remove();
    tileRef.current = createTileLayer(basemap).addTo(map);
  }, [basemap]);

  // 繪製路線與決定初始視野（只在開窗或路線載入時設一次視野，避免即時位置更新干擾拖動）
  useEffect(() => {
    const map = mapRef.current;
    const layer = routeLayerRef.current;
    if (!map || !layer) return;
    layer.clearLayers();

    const applyInitialView = () => {
      map.invalidateSize({ animate: false });
      const initLoc = initialLocationRef.current;
      if (route && route.points.length >= 2) {
        const coords = route.points.map((p) => [p.lat, p.lng] as L.LatLngTuple);
        if (initLoc) map.setView([initLoc.lat, initLoc.lng], 15);
        else map.fitBounds(L.latLngBounds(coords), { padding: [24, 24], maxZoom: 16 });
        return;
      }
      const fb = fallbackCenterRef.current;
      if (initLoc) {
        map.setView([initLoc.lat, initLoc.lng], 15);
      } else if (fb) {
        map.setView([fb.lat, fb.lng], 14);
      } else {
        const b = REGION_BOUNDS[region] ?? REGION_BOUNDS.TW;
        map.fitBounds(
          [
            [b.south, b.west],
            [b.north, b.east],
          ],
          { padding: [16, 16] },
        );
      }
    };

    if (route && route.points.length >= 2) {
      const coords = route.points.map((p) => [p.lat, p.lng] as L.LatLngTuple);
      L.polyline(coords, { color: mapPalette().casing, weight: 8, opacity: 0.6, interactive: false }).addTo(layer);
      L.polyline(coords, { color: mapPalette().line, weight: 4, opacity: 0.95, interactive: false }).addTo(layer);
      if (!viewInitializedRef.current) {
        viewInitializedRef.current = true;
        applyInitialView();
        requestAnimationFrame(applyInitialView);
      }
      return;
    }

    if (viewInitializedRef.current) return;
    viewInitializedRef.current = true;
    applyInitialView();
    requestAnimationFrame(applyInitialView);
  }, [route, region]);

  // 更新選點圖釘
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (!picked) {
      markerRef.current?.remove();
      markerRef.current = null;
      return;
    }
    if (!markerRef.current) {
      markerRef.current = L.marker([picked.lat, picked.lng], { icon: createPinIcon() }).addTo(map);
    } else {
      markerRef.current.setLatLng([picked.lat, picked.lng]);
    }
  }, [picked]);

  const statusText = useMemo(() => {
    if (!picked) return hasRoute ? '請在地圖或路線上點選拍攝地點' : '請在地圖上點選拍攝地點';
    if (picked.snapped && picked.routeDistM !== null) {
      return `已吸附到路線 ${(picked.routeDistM / 1000).toFixed(2)} km（距點擊處 ${picked.offsetM ?? 0} m）`;
    }
    if (picked.routeDistM !== null) {
      return `位置：${picked.lat.toFixed(5)}, ${picked.lng.toFixed(5)}（路線約 ${(picked.routeDistM / 1000).toFixed(2)} km）`;
    }
    return `位置：${picked.lat.toFixed(5)}, ${picked.lng.toFixed(5)}`;
  }, [picked, hasRoute]);

  return (
    <div
      className="rp-photo-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onClick={(e) => {
        if (e.target === e.currentTarget && !busy) onCancel();
      }}
    >
      <div className="rp-photo-modal">
        <header className="rp-photo-modal-head">
          <div className="rp-photo-modal-title-row">
            {previewUrl ? <img src={previewUrl} alt="" className="rp-photo-modal-thumb" /> : null}
            <div className="rp-photo-modal-titles">
              <h3>{title}</h3>
              {fileName ? <p className="rp-photo-modal-sub">{fileName}</p> : null}
            </div>
          </div>
          <button
            type="button"
            className="rp-photo-close-btn"
            aria-label="關閉"
            disabled={busy}
            onClick={onCancel}
          >
            ✕
          </button>
        </header>

        <div className="rp-photo-picker-toolbar">
          <div className="rp-photo-basemaps" role="group" aria-label="底圖切換">
            {BASEMAP_IDS.map((id) => (
              <button
                key={id}
                type="button"
                className="rp-photo-chip"
                aria-pressed={basemap === id}
                onClick={() => setBasemap(id)}
              >
                {BASEMAP_DEFS[id].label}
              </button>
            ))}
          </div>
          {hasRoute ? (
            <label className="rp-photo-snap-toggle">
              <input
                type="checkbox"
                checked={snapEnabled}
                onChange={(e) => setSnapEnabled(e.target.checked)}
              />
              <span>吸附到路線</span>
            </label>
          ) : null}
        </div>

        <div ref={divRef} className="rp-photo-picker-map" />

        <footer className="rp-photo-modal-foot">
          <p className="rp-photo-picker-status" data-ready={picked ? 'true' : 'false'}>
            {statusText}
          </p>
          <div className="rp-photo-modal-actions">
            <Button variant="ghost" size="sm" disabled={busy} onClick={onCancel}>
              取消
            </Button>
            <Button
              variant="primary"
              size="sm"
              busy={busy}
              disabled={!picked || busy}
              onClick={() => picked && onConfirm({ lat: picked.lat, lng: picked.lng })}
            >
              確定位置
            </Button>
          </div>
        </footer>
      </div>
    </div>
  );
}
