/**
 * 2D 路線編輯器（Leaflet）的沿線資料圖層：補給點、熱門補給點、CCTV、天氣、沿線路名與鄉鎮市區。
 * 所有動態文字皆用 textContent 建立 DOM，不使用 innerHTML 拼外部字串。
 */
import L from 'leaflet';
import {
  pointAtDistance,
  type BicycleImpact,
  type CctvCamera,
  type FavoritePoi,
  type LatLng,
  type Poi,
  type RoadAlert,
  type RoutePoint,
  type RouteRoadLabelsResponse,
  type WeatherSample,
} from '@cgel/shared';
import { fetchSnapshot } from './api.js';
import { openCctvLightbox } from './CctvLightbox.js';
import type { EditorFavoriteItem } from './logic.js';
import {
  BICYCLE_IMPACT_META,
  alertTypeLabel,
  formatAlertRouteKm,
  safeOfficialUrls,
  sliceRouteByDistM,
} from './roadAlerts.js';
import {
  LEAFLET_DETAIL_MIN_ZOOM,
  LEAFLET_MIN_ZOOM,
  buildRoadLabels,
  type PlacedAreaLabel,
  type PlacedRoadLabel,
} from './roadLabels.js';
import {
  CALM_WIND_COLOR,
  GOOGLE_MAPS_LABEL,
  formatTime,
  googleMapsLink,
  km,
  poiBranchName,
  poiStyle,
  rainDropCount,
  rainLevel,
  tempLevel,
  visiblePois,
  windBlowToDeg,
  windColor,
  windOnRoute,
  type Layers,
  type RainLevel,
  type TempIconKind,
} from './present.js';
import { windDirectionName } from '@cgel/shared';
import { mapPalette, readableText } from '../../mapPalette.js';

export interface LeafletMapDataInput {
  corridorPois: readonly Poi[];
  favorites: readonly EditorFavoriteItem[];
  cameras: readonly CctvCamera[];
  weatherSamples: readonly WeatherSample[];
  roadLabels?: RouteRoadLabelsResponse | null;
  roadAlerts?: readonly RoadAlert[];
  showRoadAlerts?: boolean;
  highlightedAlertId?: string | null;
  routePoints: readonly RoutePoint[];
  layers: Layers;
  onEditFavorite: (fav: FavoritePoi) => void;
  onDeleteFavorite: (fav: FavoritePoi) => void;
}

const PROVIDER_LABEL: Record<CctvCamera['provider'], string> = {
  freeway: '高速公路局',
  thb: '公路局',
  tdx: 'TDX 縣市',
};

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function buildGoogleMapsLink(point: LatLng): HTMLAnchorElement {
  return Object.assign(el('a', undefined, GOOGLE_MAPS_LABEL), googleMapsLink(point));
}

function buildPoiPopup(poi: Poi): HTMLElement {
  const style = poiStyle(poi);
  const box = el('div', 'md-popup');
  const badge = el('span', 'md-popup-badge', style.label);
  badge.style.background = style.bg;
  badge.style.color = style.fg;
  box.append(badge, el('div', 'md-popup-title', poi.name));
  if (poi.note) box.append(el('div', 'md-popup-note', poi.note));
  box.append(el('div', 'md-popup-meta', `里程 ${km(poi.routeDistM)} · 離路線 ${Math.round(poi.offRouteM)} m`));
  box.append(buildGoogleMapsLink(poi));
  return box;
}

function buildFavoritePopup(
  item: EditorFavoriteItem,
  onEdit: (f: FavoritePoi) => void,
  onDelete: (f: FavoritePoi) => void,
  closePopup: () => void,
): HTMLElement {
  const { favorite, corridor } = item;
  const style = poiStyle({ category: 'favorite', brand: null });
  const box = el('div', 'md-popup');
  const badge = el('span', 'md-popup-badge', style.label);
  badge.style.background = style.bg;
  badge.style.color = style.fg;
  box.append(badge, el('div', 'md-popup-title', favorite.name));
  if (favorite.note) box.append(el('div', 'md-popup-note', favorite.note));
  box.append(
    el(
      'div',
      'md-popup-meta',
      corridor ? `里程 ${km(corridor.routeDistM)} · 離路線 ${Math.round(corridor.offRouteM)} m` : '不在目前路線走廊內',
    ),
  );
  const actions = el('div', 'md-popup-actions');
  const editBtn = el('button', 'ui-btn ui-btn-sm', '編輯');
  editBtn.type = 'button';
  editBtn.addEventListener('click', () => {
    closePopup();
    onEdit(favorite);
  });
  const delBtn = el('button', 'ui-btn ui-btn-sm ui-btn-danger', '刪除');
  delBtn.type = 'button';
  delBtn.addEventListener('click', () => {
    closePopup();
    onDelete(favorite);
  });
  actions.append(editBtn, delBtn);
  box.append(actions, buildGoogleMapsLink(favorite));
  return box;
}

function buildCctvPopup(cam: CctvCamera, marker: L.Marker): HTMLElement {
  const box = el('div', 'md-popup md-popup-cctv');
  box.append(
    el('span', 'md-popup-badge', `${PROVIDER_LABEL[cam.provider]} CCTV`),
    el('div', 'md-popup-title', cam.name),
    el('div', 'md-popup-meta', `${cam.road ? `${cam.road} · ` : ''}里程 ${km(cam.routeDistM)}`),
  );
  const frameBtn = el('button', 'md-popup-cctv-btn');
  frameBtn.type = 'button';
  frameBtn.setAttribute('aria-label', `放大檢視 ${cam.name}`);
  frameBtn.addEventListener('click', () => openCctvLightbox(cam));

  const frameBox = el('div', 'md-popup-meta', cam.snapshotUrl ? '載入畫面…' : '目前無法取得畫面（無靜態畫面）');
  const zoomHint = el('span', 'md-cctv-zoom', cam.streamUrl ? '即時放大' : '放大');
  zoomHint.setAttribute('aria-hidden', 'true');
  frameBtn.append(frameBox, zoomHint);
  box.append(frameBtn);

  const timeBox = el('div', 'md-popup-meta');
  box.append(timeBox);

  let activeUrl: string | null = null;
  let ctrl: AbortController | null = null;

  marker.on('popupopen', () => {
    if (!cam.snapshotUrl) return;
    ctrl?.abort();
    ctrl = new AbortController();
    frameBox.textContent = '載入畫面…';
    timeBox.textContent = '';
    void fetchSnapshot(cam.snapshotUrl, ctrl.signal)
      .then((frame) => {
        if (activeUrl) URL.revokeObjectURL(activeUrl);
        activeUrl = frame.objectUrl;
        frameBox.textContent = '';
        const img = document.createElement('img');
        img.className = 'md-popup-img';
        img.src = frame.objectUrl;
        img.alt = `${cam.name} 即時畫面`;
        frameBox.append(img);
        if (frame.capturedAt) {
          timeBox.textContent = `拍攝時間 ${formatTime(frame.capturedAt)}`;
        }
      })
      .catch((err) => {
        if (ctrl?.signal.aborted) return;
        frameBox.textContent = err instanceof Error ? err.message : '目前無法取得畫面';
      });
  });

  marker.on('popupclose', () => {
    ctrl?.abort();
    ctrl = null;
    if (activeUrl) {
      URL.revokeObjectURL(activeUrl);
      activeUrl = null;
    }
  });

  return box;
}

const SVG_NS = 'http://www.w3.org/2000/svg';

function svgEl<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | number>,
): SVGElementTagNameMap[K] {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
  return node;
}

function createTempGlyphSvg(icon: Exclude<TempIconKind, 'none'>, color: string, size: number): SVGSVGElement {
  const svg = svgEl('svg', {
    viewBox: '0 0 16 16',
    width: size,
    height: size,
    'aria-hidden': 'true',
  });
  if (icon === 'snowflake') {
    const g = svgEl('g', {
      fill: 'none',
      stroke: color,
      'stroke-width': 1.7,
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
    });
    g.append(
      svgEl('path', { d: 'M8 1.5v13M2.4 4.75l11.2 6.5M13.6 4.75l-11.2 6.5' }),
      svgEl('path', { d: 'M6.4 3.1L8 4.4l1.6-1.3M6.4 12.9L8 11.6l1.6 1.3' }),
    );
    svg.append(g);
  } else {
    svg.append(
      svgEl('path', {
        d: 'M8.4 1.4c.5 2.4-1.3 3.7-2.2 5-.7 1-1 2.1-.6 3.2-.8-.5-1.3-1.3-1.4-2.3-1.2 1.2-1.8 2.8-1.5 4.4A5.3 5.3 0 0 0 8 15a5.2 5.2 0 0 0 5.3-5.2c0-2.6-1.5-4.9-3.2-6.5-.4-.4-1.1-1.1-1.7-1.9z',
        fill: color,
      }),
      svgEl('path', {
        d: 'M8.1 7.2c.2 1.2-.8 2-.9 3a2.2 2.2 0 0 0 2.2 2.4 2.3 2.3 0 0 0 2.1-2.5c0-1.3-.9-2.3-2.2-3.4-.3-.3-.9-.1-1.2.5z',
        fill: '#fef08a',
      }),
    );
  }
  return svg;
}

function createRainGlyphSvg(rain: RainLevel, precipMm: number | null, size: number): SVGSVGElement {
  const svg = svgEl('svg', {
    viewBox: '0 0 32 26',
    width: size,
    height: Math.round((size * 26) / 32),
    'aria-hidden': 'true',
  });
  if (rain === 'none') {
    const g = svgEl('g', {
      fill: 'none',
      stroke: '#64748b',
      'stroke-width': 1.7,
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
    });
    g.append(
      svgEl('path', { d: 'M16 3.5L11.5 16h9z', fill: 'rgb(100 116 139 / 0.16)' }),
      svgEl('path', { d: 'M16 2.5v17.2a2.1 2.1 0 0 1-4.2 0' }),
    );
    svg.append(g);
  } else if (rain === 'possible') {
    svg.append(
      svgEl('path', {
        d: 'M16 3.5c-4.2 5.4-6.4 8.7-6.4 11.7a6.4 6.4 0 1 0 12.8 0c0-3-2.2-6.3-6.4-11.7z',
        fill: 'rgb(125 211 252 / 0.16)',
        stroke: '#7dd3fc',
        'stroke-width': 1.8,
        'stroke-linejoin': 'round',
      }),
    );
  } else if (rain === 'rain') {
    const drops = rainDropCount(precipMm, rain);
    const g = svgEl('g', { fill: '#38bdf8' });
    if (drops === 1) {
      g.append(svgEl('path', { d: 'M16 3.5c-4 5.2-6 8.3-6 11.3a6 6 0 1 0 12 0c0-3-2-6.1-6-11.3z' }));
    } else if (drops === 2) {
      g.append(
        svgEl('path', { d: 'M11.2 4.5c-3 4-4.4 6.4-4.4 8.7a4.4 4.4 0 1 0 8.8 0c0-2.3-1.4-4.7-4.4-8.7z' }),
        svgEl('path', { d: 'M21 8.2c-2.8 3.7-4.2 5.9-4.2 8.1a4.2 4.2 0 1 0 8.4 0c0-2.2-1.4-4.4-4.2-8.1z' }),
      );
    } else {
      g.append(
        svgEl('path', { d: 'M7.5 6.5c-2.2 3-3.3 4.8-3.3 6.6a3.3 3.3 0 1 0 6.6 0c0-1.8-1.1-3.6-3.3-6.6z' }),
        svgEl('path', { d: 'M16 3.5c-2.4 3.2-3.6 5.2-3.6 7.1a3.6 3.6 0 1 0 7.2 0c0-1.9-1.2-3.9-3.6-7.1z' }),
        svgEl('path', { d: 'M24.5 7.5c-2.2 3-3.3 4.8-3.3 6.6a3.3 3.3 0 1 0 6.6 0c0-1.8-1.1-3.6-3.3-6.6z' }),
      );
    }
    svg.append(g);
  } else {
    svg.append(
      svgEl('path', {
        d: 'M16 3.5c-4.2 5.4-6.4 8.7-6.4 11.7a6.4 6.4 0 1 0 12.8 0c0-3-2.2-6.3-6.4-11.7z',
        fill: 'none',
        stroke: '#64748b',
        'stroke-width': 1.6,
        'stroke-dasharray': '2.5 2',
      }),
    );
  }
  return svg;
}

function buildWeatherPopup(sample: WeatherSample, points: readonly RoutePoint[]): HTMLElement {
  const wind = points.length >= 2 ? windOnRoute(points, sample) : null;
  const rain = rainLevel(sample);
  const color = windColor(wind);
  const temp = tempLevel(sample.tempC);
  const hasSpeed = sample.windSpeedMps !== null;
  const isCalm = wind?.feel === 'calm';
  const blowToDeg = hasSpeed && !isCalm ? windBlowToDeg(sample.windFromDeg) : null;

  const box = el('div', 'md-popup md-popup-wx');
  const sourceLabel = sample.kind === 'observation' ? '中央氣象署測站觀測' : 'Open-Meteo 預報';
  const badge = el('span', 'md-popup-badge md-popup-wx-badge', sourceLabel);
  badge.style.borderColor = color;
  const dot = el('i', 'md-popup-wx-dot');
  dot.style.background = color;
  badge.prepend(dot);
  box.append(badge);

  const title = sample.kind === 'observation' ? sample.stationName ?? '氣象測站' : `路線 ${km(sample.routeDistM)}`;
  box.append(el('div', 'md-popup-title', title));

  // 三欄視覺列：簡化羅盤｜簡化溫度計｜降雨
  const visuals = el('div', 'md-wx-visuals md-wx-visuals-compact');

  // 1. 風羅盤
  const windCell = el('div', 'md-wx-cell is-compact');
  const compass = svgEl('svg', { viewBox: '0 0 56 56', width: 40, height: 40, 'aria-hidden': 'true' });
  compass.append(
    svgEl('circle', {
      cx: 28,
      cy: 28,
      r: 24,
      fill: '#0b1120',
      stroke: hasSpeed ? color : '#334155',
      'stroke-opacity': hasSpeed ? 0.6 : 0.8,
      'stroke-width': 1.8,
    }),
  );
  const nText = svgEl('text', {
    x: 28,
    y: 12,
    'text-anchor': 'middle',
    fill: '#94a3b8',
    'font-size': 8,
    'font-weight': 700,
  });
  nText.textContent = 'N';
  compass.append(nText);
  if (wind) {
    const routeG = svgEl('g', { transform: `rotate(${wind.routeBearingDeg} 28 28)` });
    routeG.append(
      svgEl('line', {
        x1: 28,
        y1: 43,
        x2: 28,
        y2: 15,
        stroke: '#94a3b8',
        'stroke-opacity': 0.42,
        'stroke-width': 1.5,
        'stroke-dasharray': '2.5 2.5',
      }),
      svgEl('path', {
        d: 'M25.2 18.2L28 13.8l2.8 4.4',
        fill: 'none',
        stroke: '#cbd5e1',
        'stroke-opacity': 0.62,
        'stroke-width': 1.5,
        'stroke-linecap': 'round',
        'stroke-linejoin': 'round',
      }),
    );
    compass.append(routeG);
  }
  if (blowToDeg !== null) {
    const arrowG = svgEl('g', { transform: `rotate(${blowToDeg} 28 28)` });
    arrowG.append(
      svgEl('line', { x1: 28, y1: 40, x2: 28, y2: 19, stroke: color, 'stroke-width': 2.5, 'stroke-linecap': 'round' }),
      svgEl('path', { d: 'M28 12.5l5.4 10.6-5.4-2.6-5.4 2.6z', fill: color }),
    );
    compass.append(arrowG);
  } else if (isCalm) {
    compass.append(svgEl('circle', { cx: 28, cy: 28, r: 4.5, fill: CALM_WIND_COLOR }));
  } else {
    compass.append(svgEl('line', { x1: 23, y1: 28, x2: 33, y2: 28, stroke: '#475569', 'stroke-width': 1.8, 'stroke-linecap': 'round' }));
  }
  windCell.append(compass);
  const windRead = el('div', 'md-wx-wind-readout');
  if (!hasSpeed) {
    windRead.append(el('span', 'md-wx-nodata', '無風速'));
  } else if (isCalm) {
    const v = el('span', 'md-wx-val', '無風');
    v.style.color = readableText(CALM_WIND_COLOR);
    windRead.append(v);
  } else {
    const v = el('span', 'md-wx-val', `${sample.windSpeedMps!.toFixed(1)} m/s`);
    if (blowToDeg !== null) v.style.color = readableText(color);
    windRead.append(v);
    if (sample.windGustMps !== null) {
      windRead.append(el('span', 'md-wx-sub', `陣風 ${sample.windGustMps.toFixed(1)}`));
    }
  }
  windCell.append(windRead);

  // 2. 溫度計
  const tempCell = el('div', 'md-wx-cell is-compact');
  const tempTop = el('div', 'md-wx-temp-top');
  const thermo = svgEl('svg', { viewBox: '0 0 18 40', width: 15, height: 34, 'aria-hidden': 'true' });
  thermo.append(
    svgEl('path', {
      d: 'M6.5 5.5a2.5 2.5 0 0 1 5 0v20.3a5.2 5.2 0 1 1-5 0z',
      fill: mapPalette().glyphFill,
      stroke: '#475569',
      'stroke-width': 1.6,
    }),
  );
  if (temp.mercuryRatio !== null) {
    const colH = Math.max(2, temp.mercuryRatio * 21);
    thermo.append(
      svgEl('rect', { x: 7.6, y: 27 - colH, width: 2.8, height: colH + 2, rx: 1.4, fill: temp.color }),
      svgEl('circle', { cx: 9, cy: 31.2, r: 3.4, fill: temp.color }),
    );
  } else {
    thermo.append(svgEl('circle', { cx: 9, cy: 31.2, r: 3, fill: 'none', stroke: '#475569', 'stroke-width': 1.4 }));
  }
  const tempRead = el('div', 'md-wx-temp-readout');
  if (sample.tempC !== null) {
    const v = el('span', 'md-wx-val', `${sample.tempC.toFixed(1)}°`);
    v.style.color = readableText(temp.color);
    tempRead.append(v);
  } else {
    tempRead.append(el('span', 'md-wx-nodata', '無資料'));
  }
  tempTop.append(thermo, tempRead);
  tempCell.append(tempTop);
  if (sample.tempC !== null) {
    if (temp.icon !== 'none') {
      const tag = el('span', 'md-wx-temp-tag');
      tag.style.color = readableText(temp.color);
      tag.style.borderColor = `${temp.color}66`;
      tag.append(createTempGlyphSvg(temp.icon, temp.color, 11), el('span', undefined, temp.label));
      tempCell.append(tag);
    } else {
      tempCell.append(el('span', 'md-wx-sub', temp.label));
    }
  }

  // 3. 降雨
  const rainCell = el('div', 'md-wx-cell is-compact');
  rainCell.append(createRainGlyphSvg(rain, sample.precipMm, 22));
  const rainRead = el('div', 'md-wx-rain-readout');
  const pct = sample.precipProbabilityPct !== null ? `${Math.round(sample.precipProbabilityPct)}%` : null;
  const mm = sample.precipMm !== null ? `${sample.precipMm.toFixed(1)} mm` : null;
  if (rain === 'none') {
    rainRead.append(el('span', 'md-wx-sub', '不會下雨'));
  } else if (rain === 'possible') {
    rainRead.append(el('span', 'md-wx-val md-wx-rain-possible', pct ?? mm ?? '可能'));
  } else if (rain === 'rain') {
    rainRead.append(el('span', 'md-wx-val md-wx-rain-active', mm ?? pct ?? '有雨'));
  } else {
    rainRead.append(el('span', 'md-wx-nodata', '無資料'));
  }
  rainCell.append(rainRead);

  visuals.append(windCell, tempCell, rainCell);
  box.append(visuals);

  // 精簡文字摘要（不靠顏色也能讀懂）
  const parts: string[] = [];
  if (wind) parts.push(wind.text);
  else if (sample.windSpeedMps !== null) parts.push(`風速 ${sample.windSpeedMps.toFixed(1)} m/s`);
  if (sample.windFromDeg !== null) parts.push(windDirectionName(sample.windFromDeg));
  if (parts.length > 0) box.append(el('div', 'md-wx-summary', parts.join(' · ')));

  const timeLabel = sample.kind === 'observation' ? '觀測時間' : '預報時間';
  const distMeta = sample.kind === 'observation' && sample.offRouteM != null ? ` · 離路線 ${km(sample.offRouteM)}` : '';
  box.append(el('div', 'md-popup-meta', `${timeLabel} ${formatTime(sample.time)}${distMeta}`));
  return box;
}

const BRANCH_ZOOM = 16;
const AREA_HIDE_CLOSEUP_ZOOM = 15;
const boundBranchMaps = new WeakSet<L.Map>();

function syncZoomVisibility(layer: L.LayerGroup): void {
  const map = (layer as unknown as { _map?: L.Map })._map;
  if (!map) return;
  const update = () => {
    const z = map.getZoom();
    const cl = map.getContainer().classList;
    cl.toggle('md-show-poi-branch', z >= BRANCH_ZOOM);
    cl.toggle('md-zoom-road-base', z >= LEAFLET_MIN_ZOOM.provincial);
    cl.toggle('md-zoom-road-county', z >= LEAFLET_MIN_ZOOM.county);
    cl.toggle('md-zoom-road-detail', z >= LEAFLET_DETAIL_MIN_ZOOM);
    cl.toggle('md-zoom-road-closeup', z >= AREA_HIDE_CLOSEUP_ZOOM);
  };
  update();
  if (!boundBranchMaps.has(map)) {
    boundBranchMaps.add(map);
    map.on('zoomend', update);
  }
}

function roadTierClass(road: PlacedRoadLabel): string {
  if (road.minZoom >= LEAFLET_DETAIL_MIN_ZOOM) return 'md-road-tier-detail';
  if (road.minZoom >= LEAFLET_MIN_ZOOM.county) return 'md-road-tier-county';
  return 'md-road-tier-base';
}

function buildRoadLabelIcon(road: PlacedRoadLabel): L.DivIcon {
  const rot = road.rotationDeg;
  const wrap = el('div', `md-road-label ${roadTierClass(road)}`);
  wrap.style.transform = `translate(-50%, -50%) rotate(${rot.toFixed(1)}deg)`;

  if (road.shield && road.roadClass !== 'local') {
    const shield = el('span', `md-road-shield md-road-shield-${road.roadClass}`, road.shield);
    // 編號盾牌反向抵銷外層旋轉，保持水平正立
    shield.style.transform = `rotate(${(-rot).toFixed(1)}deg)`;
    wrap.append(shield);
  }

  if (road.streetName) {
    const nameSpan = el(
      'span',
      road.roadClass === 'local' ? 'md-road-street is-local' : 'md-road-street is-highway-name',
      road.streetName,
    );
    wrap.append(nameSpan);
  }

  return L.divIcon({
    className: 'md-road-label-host',
    html: wrap,
    iconSize: [0, 0],
    iconAnchor: [0, 0],
  });
}

function buildAreaLabelIcon(area: PlacedAreaLabel): L.DivIcon {
  const node = el('div', 'md-area-label', area.name);
  return L.divIcon({
    className: 'md-road-label-host',
    html: node,
    iconSize: [0, 0],
    iconAnchor: [0, 0],
  });
}

function badgeWidth(text: string): number {
  let textPx = 0;
  for (const ch of text) textPx += ch.charCodeAt(0) > 127 ? 12 : 6.5;
  return Math.min(56, Math.max(36, Math.round(textPx + 16)));
}

function poiIcon(poi: Pick<Poi, 'category' | 'brand'> & { name?: string }): L.DivIcon {
  const s = poiStyle(poi);
  if (s.badge) {
    const width = badgeWidth(s.badge);
    const wrap = el('div', 'md-poi-marker');
    const badge = el('div', 'md-poi-badge', s.badge);
    badge.style.width = `${width}px`;
    badge.style.background = s.bg;
    badge.style.color = s.fg;
    badge.style.borderColor = s.ring;
    wrap.append(badge);
    const branch = poi.name ? poiBranchName({ name: poi.name, brand: poi.brand }) : null;
    if (branch) {
      const shortBranch = branch.length > 10 ? `${branch.slice(0, 9)}…` : branch;
      wrap.append(el('span', 'md-poi-branch', shortBranch));
    }
    return L.divIcon({
      className: '',
      html: wrap.outerHTML,
      iconSize: [width, 24],
      iconAnchor: [width / 2, 12],
      popupAnchor: [0, -12],
    });
  }
  const div = el('div', 'md-poi-pin', s.glyph);
  div.style.background = s.bg;
  div.style.color = s.fg;
  div.style.borderColor = s.ring;
  return L.divIcon({
    className: '',
    html: div.outerHTML,
    iconSize: [28, 28],
    iconAnchor: [14, 14],
    popupAnchor: [0, -14],
  });
}

const CCTV_SVG =
  '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><rect x="2" y="4.5" width="8.5" height="7" rx="1.5" fill="currentColor"/><path d="M10.5 6.8L14 4.8v6.4l-3.5-2z" fill="currentColor"/></svg>';

function cctvIcon(): L.DivIcon {
  return L.divIcon({
    className: '',
    html: `<div class="md-cctv-pin">${CCTV_SVG}</div>`,
    iconSize: [24, 24],
    iconAnchor: [12, 12],
    popupAnchor: [0, -12],
  });
}

function weatherIcon(sample: WeatherSample, points: readonly RoutePoint[]): L.DivIcon {
  const wind = points.length >= 2 ? windOnRoute(points, sample) : null;
  const rain = rainLevel(sample);
  const color = windColor(wind);
  const temp = tempLevel(sample.tempC);
  const hasSpeed = sample.windSpeedMps !== null;
  const isCalm = wind?.feel === 'calm';
  const blowToDeg = hasSpeed && !isCalm ? windBlowToDeg(sample.windFromDeg) : null;

  const pin = el('div', 'md-wx-pin');
  pin.style.borderColor = color;

  if (blowToDeg !== null) {
    const arrow = svgEl('svg', {
      viewBox: '0 0 16 16',
      width: 12,
      height: 12,
      'aria-hidden': 'true',
    });
    arrow.style.transform = `rotate(${blowToDeg}deg)`;
    arrow.append(svgEl('path', { d: 'M8 2l4 10-4-2.5L4 12z', fill: color }));
    pin.append(arrow);
  } else if (isCalm) {
    const dot = el('span', 'md-wx-pin-calm');
    dot.style.background = CALM_WIND_COLOR;
    pin.append(dot);
  }

  const label = el(
    'span',
    'md-wx-pin-temp',
    sample.tempC !== null ? `${Math.round(sample.tempC)}°` : sample.kind === 'observation' ? '站' : '氣',
  );
  pin.append(label);

  if (rain === 'rain' || rain === 'possible') {
    const drop = svgEl('svg', { viewBox: '0 0 12 14', width: 8, height: 10, 'aria-hidden': 'true' });
    drop.append(
      svgEl('path', {
        d: 'M6 1.2C3.5 4.5 2 6.6 2 8.7a4 4 0 1 0 8 0c0-2.1-1.5-4.2-4-7.5z',
        fill: rain === 'rain' ? '#38bdf8' : 'none',
        stroke: rain === 'rain' ? '#38bdf8' : '#7dd3fc',
        'stroke-width': 1.6,
      }),
    );
    pin.append(drop);
  }

  if (temp.icon !== 'none') {
    const corner = el('span', 'md-wx-pin-corner');
    corner.style.borderColor = temp.color;
    corner.append(createTempGlyphSvg(temp.icon, temp.color, 10));
    pin.append(corner);
  }

  return L.divIcon({
    className: 'md-wx-pin-host',
    html: pin.outerHTML,
    iconSize: [0, 0],
    iconAnchor: [0, 0],
    popupAnchor: [0, -14],
  });
}

const ALERT_SEGMENT_COLOR: Record<BicycleImpact, string> = {
  prohibited: '#dc2626',
  restricted: '#d97706',
  caution: '#f59e0b',
  unaffected: '#2563eb',
};

function roadAlertIcon(alert: Pick<RoadAlert, 'bicycleImpact' | 'kind'>, highlighted = false): L.DivIcon {
  const glyph = alert.bicycleImpact === 'prohibited' ? '禁' : alert.kind === 'fixed' ? '管' : '!';
  const div = el('div', `md-alert-pin is-${alert.bicycleImpact}${highlighted ? ' is-highlighted' : ''}`, glyph);
  return L.divIcon({
    className: '',
    html: div.outerHTML,
    iconSize: [26, 26],
    iconAnchor: [13, 13],
    popupAnchor: [0, -13],
  });
}

function buildRoadAlertPopup(alert: RoadAlert): HTMLElement {
  const box = el('div', 'md-popup');
  const impact = BICYCLE_IMPACT_META[alert.bicycleImpact];
  const badge = el('span', 'md-popup-badge', `${alertTypeLabel(alert)} · ${impact.label}`);
  badge.style.background = ALERT_SEGMENT_COLOR[alert.bicycleImpact];
  badge.style.color = alert.bicycleImpact === 'caution' ? '#1c1002' : '#ffffff';
  box.append(badge);
  box.append(el('div', 'md-popup-title', `${alert.road}${alert.mileageRange ? `（${alert.mileageRange}）` : ''}`));
  box.append(el('div', 'md-popup-note', alert.title));
  box.append(el('div', 'md-popup-meta', `適用時段：${alert.schedule.summary}`));
  box.append(el('div', 'md-popup-meta', formatAlertRouteKm(alert)));
  if (alert.kind === 'fixed' && alert.lastVerified) {
    box.append(el('div', 'md-popup-meta', `最後確認：${alert.lastVerified}`));
  }
  const urls = safeOfficialUrls(alert);
  if (urls.length > 0) {
    const linkRow = el('div', 'md-popup-actions');
    const a = el('a', 'md-alert-ext', '官方來源 ↗');
    a.href = urls[0]!;
    a.target = '_blank';
    a.rel = 'noreferrer noopener';
    linkRow.append(a);
    box.append(linkRow);
  }
  return box;
}

/** 把沿線資料畫到 Leaflet LayerGroup 裡 */
export function renderLeafletMapData(layer: L.LayerGroup, input: LeafletMapDataInput): void {
  layer.clearLayers();
  syncZoomVisibility(layer);
  const {
    corridorPois,
    favorites,
    cameras,
    weatherSamples,
    roadLabels,
    roadAlerts,
    showRoadAlerts,
    highlightedAlertId,
    routePoints,
    layers,
    onEditFavorite,
    onDeleteFavorite,
  } = input;

  // 0. 沿線路名與鄉鎮市區（放在最底層且 interactive: false，不阻擋路線雙擊插點或其他標記點擊）
  if (layers.roads && roadLabels) {
    const placed = buildRoadLabels(routePoints, roadLabels);
    for (const area of placed.areas) {
      L.marker([area.lat, area.lng], {
        icon: buildAreaLabelIcon(area),
        interactive: false,
        keyboard: false,
        zIndexOffset: -500,
      }).addTo(layer);
    }
    for (const road of placed.roads) {
      L.marker([road.lat, road.lng], {
        icon: buildRoadLabelIcon(road),
        interactive: false,
        keyboard: false,
        zIndexOffset: -400,
      }).addTo(layer);
    }
  }

  // 1. OSM 沿線補給點（非熱門）
  const osmPois = visiblePois(
    corridorPois.filter((p) => p.origin !== 'favorite'),
    layers,
  );
  for (const poi of osmPois) {
    const m = L.marker([poi.lat, poi.lng], {
      icon: poiIcon(poi),
      title: poi.name,
      bubblingMouseEvents: false,
    }).addTo(layer);
    m.bindPopup(buildPoiPopup(poi), { maxWidth: 260 });
  }

  // 2. 主辦人熱門補給點（全站清單，走廊內的帶里程）
  if (layers.favorite) {
    for (const item of favorites) {
      const m = L.marker([item.favorite.lat, item.favorite.lng], {
        icon: poiIcon({ category: 'favorite', brand: null }),
        title: item.favorite.name,
        zIndexOffset: 200,
        bubblingMouseEvents: false,
      }).addTo(layer);
      m.bindPopup(
        buildFavoritePopup(item, onEditFavorite, onDeleteFavorite, () => m.closePopup()),
        { maxWidth: 260 },
      );
    }
  }

  // 3. CCTV
  if (layers.cctv) {
    const icon = cctvIcon();
    for (const cam of cameras) {
      const m = L.marker([cam.lat, cam.lng], {
        icon,
        title: cam.name,
        zIndexOffset: 100,
        bubblingMouseEvents: false,
      }).addTo(layer);
      m.bindPopup(() => buildCctvPopup(cam, m), { maxWidth: 300 });
    }
  }

  // 4. 天氣（預報與 CWA 測站）
  if (layers.weather) {
    for (const s of weatherSamples) {
      const m = L.marker([s.lat, s.lng], {
        icon: weatherIcon(s, routePoints),
        title: s.stationName ?? `天氣 ${km(s.routeDistM)}`,
        zIndexOffset: 50,
        bubblingMouseEvents: false,
      }).addTo(layer);
      m.bindPopup(() => buildWeatherPopup(s, routePoints), { maxWidth: 280 });
    }
  }

  // 5. 道路管制與即時事件（區間折線採 interactive: false，不阻擋路線雙擊插點）
  if (showRoadAlerts !== false && roadAlerts && roadAlerts.length > 0) {
    for (const alert of roadAlerts) {
      const isHighlighted = Boolean(highlightedAlertId && highlightedAlertId === alert.id);
      if (alert.routeKm !== null && alert.routeEndKm !== null && alert.routeEndKm > alert.routeKm && routePoints.length >= 2) {
        const seg = sliceRouteByDistM(routePoints, alert.routeKm * 1000, alert.routeEndKm * 1000);
        if (seg.length >= 2) {
          const coords = seg.map((p) => [p.lat, p.lng] as L.LatLngTuple);
          if (isHighlighted) {
            L.polyline(coords, {
              color: '#fef08a',
              weight: 16,
              opacity: 0.92,
              interactive: false,
            }).addTo(layer);
          }
          L.polyline(coords, {
            color: ALERT_SEGMENT_COLOR[alert.bicycleImpact],
            weight: isHighlighted ? 8 : 9,
            opacity: isHighlighted ? 1 : 0.55,
            dashArray: isHighlighted ? undefined : '10 6',
            interactive: false,
          }).addTo(layer);
        }
      }
      let lat = alert.lat;
      let lng = alert.lng;
      if ((lat == null || lng == null) && isHighlighted && alert.routeKm !== null && routePoints.length >= 2) {
        const pt = pointAtDistance(routePoints, alert.routeKm * 1000);
        if (pt) {
          lat = pt.lat;
          lng = pt.lng;
        }
      }
      if (lat != null && lng != null) {
        if (isHighlighted) {
          L.circleMarker([lat, lng], {
            radius: 22,
            color: '#ffffff',
            weight: 3,
            fillColor: ALERT_SEGMENT_COLOR[alert.bicycleImpact],
            fillOpacity: 0.28,
            interactive: false,
          }).addTo(layer);
        }
        const m = L.marker([lat, lng], {
          icon: roadAlertIcon(alert, isHighlighted),
          title: `${alert.road}：${alert.title}`,
          zIndexOffset: isHighlighted ? 650 : 250,
          bubblingMouseEvents: false,
        }).addTo(layer);
        m.bindPopup(() => buildRoadAlertPopup(alert), { maxWidth: 290 });
      }
    }
  }
}
