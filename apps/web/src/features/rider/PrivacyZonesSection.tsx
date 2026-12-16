/**
 * 車手騎乘頁設定內的「隱私區」區塊與地圖選點對話框。
 * - 透過 GET／PUT API.riderPrivacyZones（車手 Bearer）存取，只有本人看得到。
 * - 支援用目前位置或在地圖上點選圓心，選半徑（100–1000 m），最多 3 個，可加標籤。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import {
  PRIVACY_ZONES_MAX,
  REGION_BOUNDS,
  type EventRegion,
  type LatLng,
  type PrivacyZone,
  type RideEvent,
  type Route,
} from '@cgel/shared';
import { Button, confirmDialog, Field, Spinner, TextInput, toast } from '../../ui/index.js';
import { BASEMAP_DEFS, BASEMAP_IDS, type BasemapId } from '../basemaps.js';
import { errorMessage, riderApi } from './api.js';
import {
  type CenterMethod,
  HOME_RADII,
  PRIVACY_LABEL_MAX_CHARS,
  PRIVACY_RADIUS_DEFAULT_M,
  PRIVACY_RADIUS_MAX_M,
  PRIVACY_RADIUS_MIN_M,
  PRIVACY_RADIUS_PRESETS_M,
  clampPrivacyRadius,
  endpointPrivacyCopy,
  privacyExplanation,
  removePrivacyZone,
  upsertPrivacyZone,
  validatePrivacyZoneDraft,
  zoneDisplayName,
} from './privacyZones.js';
import { PrivacyCenterInput, centerMethods } from './PrivacyCenterInput.js';
import { mapPalette } from '../../mapPalette.js';

const TAIWAN_CENTER: L.LatLngTuple = [23.75, 120.95];

function createTileLayer(id: BasemapId): L.TileLayer {
  const def = BASEMAP_DEFS[id];
  const opts: L.TileLayerOptions = { maxZoom: def.maxZoom, attribution: def.attributionHtml };
  if (def.subdomains) opts.subdomains = def.subdomains.join('');
  return L.tileLayer(def.url, opts);
}

function requestCurrentPosition(): Promise<LatLng> {
  return new Promise((resolve, reject) => {
    if (typeof navigator === 'undefined' || !('geolocation' in navigator)) {
      reject(new Error('這個瀏覽器不支援定位，請直接在地圖上點選。'));
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => resolve({ lat: pos.coords.latitude, lng: pos.coords.longitude }),
      (err) => {
        if (err.code === err.PERMISSION_DENIED) {
          reject(new Error('沒有定位權限，請改用地圖點選或開啟定位權限。'));
        } else if (err.code === err.TIMEOUT) {
          reject(new Error('定位逾時，請改用地圖點選或稍後再試。'));
        } else {
          reject(new Error('目前抓不到位置，請改用地圖點選。'));
        }
      },
      { enableHighAccuracy: true, timeout: 10_000, maximumAge: 30_000 },
    );
  });
}

export interface PrivacyZonesSectionProps {
  onZoneCount: (count: number) => void;
  eventId: string;
  riderToken: string;
  event: RideEvent;
  route: Route | null;
  currentPos: LatLng | null;
}

type ModalState =
  | { kind: 'closed' }
  | { kind: 'open'; editIndex: number | null; initialLocation: LatLng | null; initialRadiusM: number; initialLabel: string };

export function PrivacyZonesSection({
  onZoneCount,
  eventId,
  riderToken,
  event,
  route,
  currentPos,
}: PrivacyZonesSectionProps) {
  const [zones, setZones] = useState<PrivacyZone[] | null>(null);
  const [hideStart, setHideStart] = useState(true);
  const [hideEnd, setHideEnd] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [locating, setLocating] = useState(false);
  const [modal, setModal] = useState<ModalState>({ kind: 'closed' });

  const copy = endpointPrivacyCopy(event);

  useEffect(() => {
    if (zones) onZoneCount(zones.length);
  }, [zones, onZoneCount]);

  const loadZones = useCallback(() => {
    setLoadError(null);
    riderApi
      .privacyZones(eventId, riderToken)
      .then((res) => {
        setZones(res.zones);
        setHideStart(res.hideStart ?? true);
        setHideEnd(res.hideEnd ?? true);
      })
      .catch((err) => setLoadError(errorMessage(err)));
  }, [eventId, riderToken]);

  useEffect(() => {
    loadZones();
  }, [loadZones]);

  const persist = async (next: PrivacyZone[], successMsg: string): Promise<boolean> => {
    setSaving(true);
    try {
      const saved = await riderApi.savePrivacyZones(eventId, riderToken, { zones: next });
      setZones(saved.zones);
      setHideStart(saved.hideStart ?? hideStart);
      setHideEnd(saved.hideEnd ?? hideEnd);
      toast(successMsg, 'ok');
      return true;
    } catch (err) {
      toast(`隱私區儲存失敗：${errorMessage(err)}`, 'error');
      return false;
    } finally {
      setSaving(false);
    }
  };

  const toggleEndpoint = async (field: 'hideStart' | 'hideEnd', next: boolean) => {
    if (zones === null || copy.disabled) return;
    const prevStart = hideStart;
    const prevEnd = hideEnd;
    if (field === 'hideStart') setHideStart(next);
    else setHideEnd(next);
    setSaving(true);
    try {
      const saved = await riderApi.savePrivacyZones(eventId, riderToken, {
        zones,
        [field]: next,
      });
      setZones(saved.zones);
      setHideStart(saved.hideStart ?? prevStart);
      setHideEnd(saved.hideEnd ?? prevEnd);
      const msg =
        field === 'hideStart'
          ? next
            ? '已開啟隱藏起點'
            : '已關閉隱藏起點'
          : next
            ? '已開啟隱藏終點'
            : '已關閉隱藏終點';
      toast(msg, 'ok');
    } catch (err) {
      setHideStart(prevStart);
      setHideEnd(prevEnd);
      toast(`設定沒有改成功：${errorMessage(err)}`, 'error');
    } finally {
      setSaving(false);
    }
  };

  const openAddOnMap = () => {
    setModal({
      kind: 'open',
      editIndex: null,
      initialLocation: null,
      initialRadiusM: PRIVACY_RADIUS_DEFAULT_M,
      initialLabel: '',
    });
  };

  const openAddCurrentPos = async () => {
    if (currentPos) {
      setModal({
        kind: 'open',
        editIndex: null,
        initialLocation: currentPos,
        initialRadiusM: PRIVACY_RADIUS_DEFAULT_M,
        initialLabel: '',
      });
      return;
    }
    setLocating(true);
    try {
      const loc = await requestCurrentPosition();
      setModal({
        kind: 'open',
        editIndex: null,
        initialLocation: loc,
        initialRadiusM: PRIVACY_RADIUS_DEFAULT_M,
        initialLabel: '',
      });
    } catch (err) {
      toast(errorMessage(err), 'error');
    } finally {
      setLocating(false);
    }
  };

  const openEdit = (index: number) => {
    const z = zones?.[index];
    if (!z) return;
    setModal({
      kind: 'open',
      editIndex: index,
      initialLocation: { lat: z.lat, lng: z.lng },
      initialRadiusM: z.radiusM,
      initialLabel: z.label ?? '',
    });
  };

  const handleDelete = async (index: number) => {
    if (!zones) return;
    const target = zones[index];
    if (!target) return;
    const ok = await confirmDialog({
      title: `刪除「${zoneDisplayName(target, index)}」？`,
      message: '刪除後這個地點不會再被隱藏，之前的回顧與重播也會立即更新。',
      confirmLabel: '刪除',
      danger: true,
    });
    if (!ok) return;
    await persist(removePrivacyZone(zones, index), '已刪除隱私區');
  };

  const handleConfirmModal = async (zone: PrivacyZone) => {
    if (!zones || modal.kind !== 'open') return;
    const next = upsertPrivacyZone(zones, zone, modal.editIndex);
    if (!next) {
      toast(`最多只能設定 ${PRIVACY_ZONES_MAX} 個隱私區`, 'error');
      return;
    }
    const ok = await persist(next, modal.editIndex === null ? '已新增隱私區' : '已更新隱私區');
    if (ok) setModal({ kind: 'closed' });
  };

  const canAdd = zones !== null && zones.length < PRIVACY_ZONES_MAX;
  const switchDisabled = copy.disabled || zones === null || saving;
  const shownStart = copy.disabled ? false : hideStart;
  const shownEnd = copy.disabled ? false : hideEnd;

  return (
    <div className="rd-profile rd-privacy" id="rider-privacy">
      <h3 className="rd-profile-head">位置隱私</h3>
      {copy.disabledNotice ? <p className="rd-hint">{copy.disabledNotice}</p> : null}

      <label className="rd-switch-row" data-disabled={copy.disabled ? 'true' : undefined}>
        <span>
          <strong>{copy.startLabel}</strong>
          <span className="rd-hint">{copy.startHint}</span>
        </span>
        <input
          type="checkbox"
          role="switch"
          aria-checked={shownStart}
          className="rd-switch"
          checked={shownStart}
          disabled={switchDisabled}
          aria-busy={saving || undefined}
          onChange={(e) => void toggleEndpoint('hideStart', e.target.checked)}
        />
      </label>

      <label className="rd-switch-row rd-switch-divider" data-disabled={copy.disabled ? 'true' : undefined}>
        <span>
          <strong>{copy.endLabel}</strong>
          <span className="rd-hint">{copy.endHint}</span>
        </span>
        <input
          type="checkbox"
          role="switch"
          aria-checked={shownEnd}
          className="rd-switch"
          checked={shownEnd}
          disabled={switchDisabled}
          aria-busy={saving || undefined}
          onChange={(e) => void toggleEndpoint('hideEnd', e.target.checked)}
        />
      </label>

      <div className="rd-privacy-sub">
        <div className="rd-privacy-head">
          <h4 className="rd-privacy-subhead">自訂隱私區</h4>
          {zones !== null ? (
            <span className="rd-tag">
              {zones.length} / {PRIVACY_ZONES_MAX}
            </span>
          ) : null}
        </div>
        <p className="rd-hint">{privacyExplanation(event)}</p>

      {loadError ? (
        <div className="rd-privacy-error">
          <p className="rd-error-text">無法載入隱私區：{loadError}</p>
          <Button type="button" size="sm" onClick={loadZones}>
            重試
          </Button>
        </div>
      ) : zones === null ? (
        <div className="rd-privacy-loading">
          <Spinner label="載入隱私區" />
        </div>
      ) : (
        <>
          {zones.length === 0 ? (
            <p className="rd-hint rd-privacy-empty">尚未設定自訂隱私區。可以加上住家或公司等常出入地點。</p>
          ) : (
            <ul className="rd-privacy-list">
              {zones.map((z, idx) => (
                <li key={idx} className="rd-privacy-item">
                  <div className="rd-privacy-item-main">
                    <span className="rd-privacy-item-title">
                      <strong>{zoneDisplayName(z, idx)}</strong>
                      <span className="rd-tag">半徑 {z.radiusM} m</span>
                    </span>
                    <span className="rd-privacy-coords">
                      {z.lat.toFixed(4)}, {z.lng.toFixed(4)}
                    </span>
                  </div>
                  <div className="rd-privacy-item-actions">
                    <Button type="button" size="sm" variant="ghost" disabled={saving} onClick={() => openEdit(idx)}>
                      編輯
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="rd-privacy-del"
                      disabled={saving}
                      onClick={() => void handleDelete(idx)}
                    >
                      刪除
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          )}

          {canAdd ? (
            <div className="rd-privacy-actions">
              <Button
                type="button"
                size="sm"
                variant="primary"
                busy={locating}
                disabled={saving}
                onClick={() => void openAddCurrentPos()}
              >
                用目前位置新增
              </Button>
              <Button type="button" size="sm" disabled={saving || locating} onClick={openAddOnMap}>
                在地圖上點選
              </Button>
            </div>
          ) : (
            <p className="rd-hint">已達上限（最多 {PRIVACY_ZONES_MAX} 個），可編輯或刪除既有隱私區。</p>
          )}
        </>
      )}
      </div>

      {modal.kind === 'open' && zones !== null ? (
        <PrivacyZonePickerModal
          eventId={eventId}
          riderToken={riderToken}
          title={modal.editIndex === null ? '新增隱私區' : '編輯隱私區'}
          route={route}
          region={event.region}
          existingZones={zones.filter((_, i) => i !== modal.editIndex)}
          initialLocation={modal.initialLocation}
          initialRadiusM={modal.initialRadiusM}
          initialLabel={modal.initialLabel}
          fallbackCenter={currentPos}
          busy={saving}
          onConfirm={(zone) => void handleConfirmModal(zone)}
          onCancel={() => !saving && setModal({ kind: 'closed' })}
        />
      ) : null}
    </div>
  );
}

/** 加入時與住家隱私區共用一份最新設定，避免開關用舊列表覆寫隱私區。 */
export function JoinEndpointPrivacyCard({ event, hideStart = true, hideEnd = true, saving, toggle }: {
  event: RideEvent;
  hideStart?: boolean;
  hideEnd?: boolean;
  saving: boolean;
  toggle: (field: 'hideStart' | 'hideEnd', next: boolean) => void;
}) {
  const copy = endpointPrivacyCopy(event);
  if (copy.disabled) return null;
  return (
    <section className="rd-section">
      <h2>起終點隱藏</h2>
      <label className="rd-switch-row">
        <span>
          <strong>{copy.startLabel}</strong>
          <span className="rd-hint">{copy.startHint}</span>
        </span>
        <input
          type="checkbox"
          role="switch"
          aria-checked={hideStart}
          className="rd-switch"
          checked={hideStart}
          disabled={saving}
          onChange={(e) => void toggle('hideStart', e.target.checked)}
        />
      </label>
      <label className="rd-switch-row rd-switch-divider">
        <span>
          <strong>{copy.endLabel}</strong>
          <span className="rd-hint">{copy.endHint}</span>
        </span>
        <input
          type="checkbox"
          role="switch"
          aria-checked={hideEnd}
          className="rd-switch"
          checked={hideEnd}
          disabled={saving}
          onChange={(e) => void toggle('hideEnd', e.target.checked)}
        />
      </label>
      <p className="rd-hint">之後也可在騎乘頁的「設定」修改，或新增自訂隱私區。</p>
    </section>
  );
}

interface PrivacyZonePickerModalProps {
  eventId: string;
  riderToken: string;
  joinMethod?: CenterMethod;
  title: string;
  route: Route | null;
  region: EventRegion;
  existingZones: readonly PrivacyZone[];
  initialLocation: LatLng | null;
  initialRadiusM: number;
  initialLabel: string;
  fallbackCenter: LatLng | null;
  busy: boolean;
  onConfirm: (zone: PrivacyZone) => void;
  onCancel: () => void;
}

export function PrivacyZonePickerModal({
  eventId,
  riderToken,
  joinMethod,
  title,
  route,
  region,
  existingZones,
  initialLocation,
  initialRadiusM,
  initialLabel,
  fallbackCenter,
  busy,
  onConfirm,
  onCancel,
}: PrivacyZonePickerModalProps) {
  const [method, setMethod] = useState<CenterMethod>(joinMethod ?? 'map');
  const [basemap, setBasemap] = useState<BasemapId>(joinMethod ? 'osm' : 'cyclosm');
  const [location, setLocation] = useState<LatLng | null>(initialLocation);
  const [radiusM, setRadiusM] = useState<number>(() => clampPrivacyRadius(initialRadiusM));
  const [label, setLabel] = useState<string>(initialLabel);
  const [locating, setLocating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const divRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const tileRef = useRef<L.TileLayer | null>(null);
  const baseLayerRef = useRef<L.LayerGroup | null>(null);
  const activeCircleRef = useRef<L.Circle | null>(null);
  const activeDotRef = useRef<L.Marker | null>(null);
  const requestId = useRef(0);
  const pick = useCallback((pos: LatLng | null) => {
    requestId.current++;
    setLocating(false);
    setLocation(pos);
    setError(null);
    if (pos) setMethod('map');
  }, []);
  const initialLocationRef = useRef(initialLocation);
  const fallbackCenterRef = useRef(fallbackCenter);
  const viewInitializedRef = useRef(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) onCancel();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [busy, onCancel]);

  useEffect(() => {
    const el = divRef.current;
    if (!el) return;
    const map = L.map(el, { zoomControl: true, attributionControl: true, zoomAnimation: false }).setView(TAIWAN_CENTER, 9);
    map.attributionControl.setPrefix(false);
    baseLayerRef.current = L.layerGroup().addTo(map);
    map.on('click', (e: L.LeafletMouseEvent) => {
      pick({ lat: e.latlng.lat, lng: e.latlng.lng });
    });
    mapRef.current = map;
    viewInitializedRef.current = false;
    const ro = new ResizeObserver(() => map.invalidateSize());
    ro.observe(el);
    return () => {
      ro.disconnect();
      viewInitializedRef.current = false;
      activeCircleRef.current?.remove();
      activeCircleRef.current = null;
      activeDotRef.current?.remove();
      activeDotRef.current = null;
      map.remove();
      mapRef.current = null;
      requestId.current++;
    };
  }, [pick]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || method !== 'map') return;
    tileRef.current?.remove();
    tileRef.current = createTileLayer(basemap).addTo(map);
  }, [basemap, method]);

  useEffect(() => {
    const map = mapRef.current;
    const layer = baseLayerRef.current;
    if (!map || !layer || method !== 'map') return;
    layer.clearLayers();

    if (route && route.points.length >= 2) {
      const coords = route.points.map((p) => [p.lat, p.lng] as L.LatLngTuple);
      L.polyline(coords, { color: mapPalette().casing, weight: 6, opacity: 0.45, interactive: false }).addTo(layer);
      L.polyline(coords, { color: mapPalette().line, weight: 3, opacity: 0.75, interactive: false }).addTo(layer);
    }

    for (const z of existingZones) {
      L.circle([z.lat, z.lng], {
        radius: z.radiusM,
        color: '#94a3b8',
        weight: 1.5,
        dashArray: '5 5',
        fillColor: '#94a3b8',
        fillOpacity: 0.14,
        interactive: false,
      }).addTo(layer);
    }

    if (viewInitializedRef.current) return;
    viewInitializedRef.current = true;
    map.invalidateSize({ animate: false });
    const initLoc = initialLocationRef.current;
    const fb = fallbackCenterRef.current;
    if (initLoc) {
      map.setView([initLoc.lat, initLoc.lng], 15);
    } else if (fb) {
      map.setView([fb.lat, fb.lng], 15);
    } else if (route && route.points.length >= 2) {
      const coords = route.points.map((p) => [p.lat, p.lng] as L.LatLngTuple);
      map.fitBounds(L.latLngBounds(coords), { padding: [24, 24], maxZoom: 15 });
    } else {
      const b = REGION_BOUNDS[region] ?? REGION_BOUNDS.TW;
      map.fitBounds(
        [
          [b.south, b.west],
          [b.north, b.east],
        ],
        { padding: [16, 16], animate: false },
      );
    }
  }, [route, region, existingZones, method]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (!location) {
      activeCircleRef.current?.remove();
      activeCircleRef.current = null;
      activeDotRef.current?.remove();
      activeDotRef.current = null;
      return;
    }
    if (!activeCircleRef.current) {
      activeCircleRef.current = L.circle([location.lat, location.lng], {
        radius: radiusM,
        color: mapPalette().accent,
        weight: 2,
        fillColor: mapPalette().accent,
        fillOpacity: 0.24,
        interactive: false,
      }).addTo(map);
    } else {
      activeCircleRef.current.setLatLng([location.lat, location.lng]);
      activeCircleRef.current.setRadius(radiusM);
    }
    if (!activeDotRef.current) {
      const marker = L.marker(location, {
        draggable: true,
        title: '拖動圖針調整圓心',
        icon: L.divIcon({ className: 'rd-home-pin', iconSize: [28, 28], iconAnchor: [14, 14] }),
      }).addTo(map);
      marker.on('drag', () => activeCircleRef.current?.setLatLng(marker.getLatLng()));
      marker.on('dragend', () => {
        const { lat, lng } = marker.getLatLng();
        pick({ lat, lng });
      });
      activeDotRef.current = marker;
    } else {
      activeDotRef.current.setLatLng(location);
    }
    map.invalidateSize({ animate: false });
    map.fitBounds(L.latLng(location).toBounds(radiusM * 2), { padding: [10, 10], maxZoom: 17, animate: false });
  }, [location, radiusM, pick]);

  const locateMe = useCallback(async () => {
    const id = ++requestId.current;
    setLocating(true);
    try {
      const loc = fallbackCenter ?? await requestCurrentPosition();
      if (id === requestId.current) pick(loc);
    } catch {
      if (id === requestId.current) {
        setLocating(false);
        setError('無法取得目前位置，請在地圖上點選，或改用地址、座標。');
      }
    }
  }, [fallbackCenter, pick]);

  useEffect(() => {
    if (joinMethod === 'map' && !initialLocation) void locateMe();
  }, [joinMethod, initialLocation, locateMe]);

  const submit = () => {
    const validated = validatePrivacyZoneDraft({ location, radiusM, label });
    if (!validated.ok) {
      setError(validated.message);
      return;
    }
    onConfirm(validated.zone);
  };

  return (
    <div
      className="rd-privacy-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onClick={(e) => {
        if (e.target === e.currentTarget && !busy) onCancel();
      }}
    >
      <div className="rd-privacy-modal">
        <header className="rd-privacy-modal-head">
          <h3>{title}</h3>
          <button
            type="button"
            className="rd-privacy-close"
            aria-label="關閉"
            disabled={busy}
            onClick={onCancel}
          >
            ✕
          </button>
        </header>

        <div className="rd-center-methods" role="group" aria-label="設定圓心">
          {(Object.keys(centerMethods) as CenterMethod[]).map((key) => (
            <button key={key} type="button" aria-pressed={method === key} disabled={busy}
              onClick={() => {
                if (key === method) return;
                setMethod(key);
                pick(null);
                if (key === 'map') void locateMe();
              }}>
              {centerMethods[key]}
            </button>
          ))}
        </div>
        {method !== 'map' ? (
          <PrivacyCenterInput key={method} method={method} eventId={eventId} riderToken={riderToken}
            onPick={pick} onEdit={() => pick(null)} />
        ) : (
          <div className="rd-privacy-toolbar">
            <div className="rd-privacy-basemaps" role="group" aria-label="底圖切換">
              {BASEMAP_IDS.map((id) => (
                <button
                  key={id}
                  type="button"
                  className="rd-privacy-chip"
                  aria-pressed={basemap === id}
                  onClick={() => setBasemap(id)}
                >
                  {BASEMAP_DEFS[id].label}
                </button>
              ))}
            </div>
            <Button type="button" size="sm" variant="ghost" busy={locating} onClick={() => void locateMe()}>
              移到目前位置
            </Button>
          </div>
        )}

        <div ref={divRef} className="rd-privacy-map" hidden={method !== 'map'} />

        {method === 'map' && <p className="rd-privacy-status">
          {locating ? '正在取得目前位置…' : location
            ? '拖動圖針或點地圖調整圓心。圓內的位置不會公開。'
            : '請選擇圓心，也可以直接點地圖插針。'}
        </p>}

        <div className="rd-privacy-form">
          <div className="rd-privacy-radius-row">
            <label htmlFor={joinMethod ? undefined : "rd-privacy-radius"} className="rd-privacy-radius-label">
              隱藏半徑：<strong>{radiusM} 公尺</strong>
            </label>
            <div className="rd-privacy-presets" role="group" aria-label="常用半徑">
              {(joinMethod ? HOME_RADII : PRIVACY_RADIUS_PRESETS_M).map((m) => (
                <button
                  key={m}
                  type="button"
                  className="rd-privacy-chip"
                  aria-pressed={radiusM === m}
                  onClick={() => setRadiusM(m)}
                >
                  {m} m
                </button>
              ))}
            </div>
          </div>
          {!joinMethod && <input
            id="rd-privacy-radius"
            type="range"
            className="rd-privacy-range"
            min={PRIVACY_RADIUS_MIN_M}
            max={PRIVACY_RADIUS_MAX_M}
            step={50}
            value={radiusM}
            onChange={(e) => setRadiusM(clampPrivacyRadius(Number(e.target.value)))}
          />}
          <Field label="標籤（選填，只有你自己看得到）">
            <TextInput
              value={label}
              maxLength={PRIVACY_LABEL_MAX_CHARS}
              autoComplete="off"
              spellCheck={false}
              placeholder="例如：家、公司"
              onChange={(e) => {
                setLabel(e.target.value);
                setError(null);
              }}
            />
          </Field>
          {error ? <p className="rd-error-text">{error}</p> : null}
        </div>

        <footer className="rd-privacy-modal-foot">
          <Button type="button" variant="ghost" disabled={busy} onClick={onCancel}>
            取消
          </Button>
          <Button type="button" variant="primary" busy={busy} disabled={!location || locating} onClick={submit}>
            儲存隱私區
          </Button>
        </footer>
      </div>
    </div>
  );
}
