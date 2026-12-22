/**
 * 團騎紀念片的場景資料 RecapScene（契約見 shared/recapScene.ts）：
 * 把成績序列、重播軌跡、路線、行政區、地名庫、周邊物件、地區分類、地形（近／中／遠）、天氣快照彙整成一份資料。
 *
 * - 活動結束後才有（呼叫端先檢查）；背景計時器會在活動結束後預先建置並存檔到 DATA_DIR/recap/scene/<eventId>.json。
 * - 只有「完整」的結果才存檔：地形、行政區、周邊物件、海岸線、華南路任一失敗時仍回傳已取得的資料（失敗部分為空陣列），但不存檔，下次再試。
 * - 不造假：查不到的地形、天氣、功率是 null；查不到的物件是空陣列。
 * - 截斷只出現在 cuts 與「軌跡被截短」，不對外標示原因。
 */
import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import {
  ELEVATION_HYSTERESIS_M,
  RECAP_BOARD_MAX_ENTRIES,
  RECAP_FAR_FEATURE_MAX_FROM_ROUTE_M,
  RECAP_FEATURE_MAX_COUNT,
  RECAP_FEATURE_MAX_FROM_ROUTE_M,
  RECAP_STREET_FURNITURE_MAX_COUNT,
  RECAP_TERRAIN_FAR_MARGIN_M,
  RECAP_TERRAIN_MID_MARGIN_M,
  RECAP_TERRAIN_NEAR_MARGIN_M,
  RecapScene,
  RouteSideIndex,
  attachAndThinTrack,
  bboxOf,
  buildPlaces,
  buildRecapMapRiderTrails,
  classifyRouteZones,
  computeKomBoard,
  computeTrackCuts,
  deriveVideoRoute,
  detectRouteTunnels,
  gradeLookup,
  matchLinearLandmark,
  selectSceneFeatures,
  selectStreetFurniture,
  thinRoute,
  thinTrailSegment,
  type FeatureCandidate,
  type KomTrackPoint,
  type LandmarkDef,
  type RecapMapRiderTrail,
  type RecapPlaceTitle,
  type RecapSceneFeature,
  type RecapSceneTrackPoint,
  type RecapStreetFurniture,
  type RecapTerrainGrid,
  type RecapTunnelSpan,
  type RecapZoneSpan,
  type RideEvent,
  type Route,
  type RouteArea,
  type RouteRoadSegment,
  type RoutePoint,
  type ZoneFeatureHint,
} from '@cgel/shared';
import type { Clock, EventStore } from '../../events/store.js';
import type { FetchLike } from '../../mapdata/http.js';
import type { MapData } from '../../mapdata/service.js';
import type { PrivacyZoneStore } from '../../privacy/store.js';
import type { ReplayStore } from '../../replay/store.js';
import type { RiderStore } from '../../riders/store.js';
import type { RouteProvider } from '../../room/routeProvider.js';
import { routeSignature } from '../map/service.js';
import type { RecapService } from '../service.js';
import { findTrueRouteEntryIndex, trimRiderTrackForScene } from '../trackTrim.js';
import { applyLandmarkAssets, type LandmarkAssetDef } from './assetMap.js';
import {
  computeEnduranceBoard,
  computeMarkerBoards,
  computePowerBoards,
  hasOnRouteKomMarker,
  markerBoardsSignature,
  type BoardRider,
} from './boards.js';
import { OverpassSceneFetcher, routeOverlapsHuananBox, type SceneOsmFetcher } from './features.js';
import { BLUE_HIGHWAY_NAME, BLUE_HIGHWAY_PRIORITY, LANDMARKS, RECAP_OSM_ATTRIBUTION } from './landmarks.js';
import { TERRAIN_ATTRIBUTION, TerrainTileSource, buildTerrainGrid, expandBounds } from './terrain.js';
import { SNAPSHOT_RETRY_MS, WeatherSnapshotStore, dueSlots, weatherAttribution, weatherKindOf, type SnapshotSlot } from './weather.js';

/** 場景裡的路線最多幾個點（含海拔與里程），影片端用 */
export const SCENE_ROUTE_MAX_POINTS = 2500;
/** 軌跡抽稀：同一位車手相鄰兩點至少隔這麼久 */
export const SCENE_TRACK_MIN_STEP_MS = 10_000;
/** 背景檢查週期（天氣快照 + 活動結束後預先準備場景） */
const TICK_INTERVAL_MS = 60_000;
/** 活動結束後多久內的活動會由背景自動預先準備場景 */
export const SCENE_PREBUILD_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
/** 預先準備失敗或不完整時，同一場活動至少隔這麼久才重試 */
export const SCENE_PREBUILD_RETRY_MS = 10 * 60_000;
/** 背景預先準備每場活動最多重試幾次 */
export const SCENE_PREBUILD_MAX_ATTEMPTS = 5;
/** 單次 build() 的 Overpass 總時間預算，避免公開服務滿載時讓 HTTP 端點無限期等待 */
export const SCENE_OVERPASS_BUDGET_MS = 90_000;
/**
 * 影片工作的 Overpass 總時間預算（與地圖圖層的 MAP_BUDGET_VIDEO_MS 同值）。五種查詢（華南路、隧道、近景、行政區、海岸、遠景）共用同一個預算，
 * 路線長時 90 秒連隧道一種都查不完（T-30-04 實測：89 km 三次都 complete=false，後面的查詢全部「超過時間預算」被略過）。
 */
export const SCENE_BUDGET_VIDEO_MS = 12 * 60_000;

/** 路線版本標記（路線 ID + updatedAt），供場景快取與影片去重比對；沒有路線回 null */
export function routeVersionOf(route: Pick<Route, 'id' | 'updatedAt'> | null | undefined): string | null {
  return route ? `${route.id}:${route.updatedAt}` : null;
}

export interface SceneDeps {
  db: DatabaseSync;
  events: EventStore;
  riders: RiderStore;
  routes: RouteProvider;
  replay: ReplayStore;
  recap: RecapService;
  privacy?: PrivacyZoneStore;
  mapData: MapData;
  clock: Clock;
  dataDir: string;
  terrainFetch?: FetchLike;
  landmarks?: readonly LandmarkDef[];
  landmarkAssets?: readonly LandmarkAssetDef[];
  osmFetcher?: SceneOsmFetcher;
}

export interface DerivedRouteInput {
  points: RoutePoint[];
  /** 快取鍵後綴（例如 'group-r1' 或 'rider-r2'），不可含路徑字元 */
  cacheKey: string;
  /** 路線簽章（點位變動時作廢快取） */
  signature: string;
}

export interface SceneBuildOptions {
  budgetMs?: number;
  /** 無路線活動由遮罩後軌跡推導出的影片路線；有路線活動不傳 */
  derivedRoute?: DerivedRouteInput;
}

export type DeriveNoRouteDataResult =
  | {
      ok: true;
      derivedRoute: DerivedRouteInput;
      riderTrails: RecapMapRiderTrail[];
      sourceRiderId: string;
      sourceReason: 'personal' | 'leader' | 'farthest';
    }
  | {
      ok: false;
      code: 'insufficient_track' | 'rider_track_missing';
      message: string;
    };

export interface BuiltScene {
  scene: RecapScene;
  /** 沒有缺漏（地形、行政區與周邊資料都取到）才為 true；只有 true 的才存檔 */
  complete: boolean;
  /** 內部診斷用警告（不對外輸出） */
  warnings: string[];
}

export class SceneService {
  readonly weather: WeatherSnapshotStore;
  readonly terrain: TerrainTileSource;
  readonly osmFetcher: SceneOsmFetcher;
  private timer: NodeJS.Timeout | null = null;
  private lastAttempt = new Map<string, number>();
  private prebuildState = new Map<string, { lastAt: number; attempts: number }>();
  private ticking = false;
  private inFlight = new Map<string, Promise<BuiltScene>>();
  private cacheGen = new Map<string, number>();

  constructor(private readonly deps: SceneDeps) {
    this.weather = new WeatherSnapshotStore(deps.db);
    this.terrain = new TerrainTileSource(path.join(deps.dataDir, 'recap', 'terrain'), deps.terrainFetch);
    this.osmFetcher = deps.osmFetcher ?? new OverpassSceneFetcher(deps.mapData.overpass, deps.mapData.cache, deps.clock);
  }

  // ───────────── 背景工作：天氣快照與活動結束後預先準備 ─────────────

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.tick(), TICK_INTERVAL_MS);
    this.timer.unref();
  }

  dispose(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /**
   * 檢查所有活動：
   * 1. 進行中的活動依時機取天氣快照；
   * 2. 最近已結束且尚未存檔完整場景的活動，背景預先建置並存檔（每次 tick 最多處理一場，避免短時間大量打 Overpass）。
   */
  async tick(): Promise<void> {
    if (this.ticking) return;
    this.ticking = true;
    try {
      const now = this.deps.clock();
      const events = this.deps.events.list();

      // 1. 天氣快照（進行中的活動）
      for (const event of events) {
        if (!event.routeId || now < event.startsAt) continue;
        for (const slot of dueSlots(event, now)) {
          if (this.weather.has(event.id, slot)) continue;
          const key = `${event.id}:${slot}`;
          const last = this.lastAttempt.get(key);
          if (last !== undefined && now - last < SNAPSHOT_RETRY_MS) continue;
          this.lastAttempt.set(key, now);
          await this.snapshotWeather(event, slot).catch(() => false);
        }
      }

      // 2. 預先準備場景（已結束且在保留窗內、尚未有完整快取的活動，每次最多 1 場）
      for (const event of events) {
        if (now < event.endsAt || now - event.endsAt > SCENE_PREBUILD_WINDOW_MS) continue;
        if (this.inFlight.has(event.id) || this.readCache(event)) continue;
        const st = this.prebuildState.get(event.id);
        if (st && (st.attempts >= SCENE_PREBUILD_MAX_ATTEMPTS || now - st.lastAt < SCENE_PREBUILD_RETRY_MS)) continue;
        this.prebuildState.set(event.id, { lastAt: now, attempts: (st?.attempts ?? 0) + 1 });
        await this.scene(event).catch(() => null);
        break;
      }
    } finally {
      this.ticking = false;
    }
  }

  /** 取一次沿線天氣並存起來；取不到回 false，什麼都不存 */
  async snapshotWeather(event: RideEvent, slot: SnapshotSlot): Promise<boolean> {
    const route = event.routeId ? this.deps.routes.getRoute(event.routeId) : null;
    if (!route || route.points.length < 2) return false;
    const res = await this.deps.mapData.weather(route.points, event.startsAt);
    const kind = weatherKindOf(res.samples);
    if (kind === null) return false;
    this.weather.save(event.id, slot, { kind, capturedAt: this.deps.clock(), attribution: weatherAttribution(res.samples) });
    return true;
  }

  // ───────────── 場景 ─────────────

  private sanitizeCacheKey(key: string): string {
    return key.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 80) || 'derived';
  }

  private cachePath(eventId: string, cacheKey?: string) {
    const file = cacheKey ? `${eventId}.${this.sanitizeCacheKey(cacheKey)}.json` : `${eventId}.json`;
    return path.join(this.deps.dataDir, 'recap', 'scene', file);
  }

  /** 隱私區、起終點隱藏距離或車手完成狀態異動時，作廢既有的場景快取（含無路線衍生快取） */
  invalidate(eventId: string): void {
    this.cacheGen.set(eventId, (this.cacheGen.get(eventId) ?? 0) + 1);
    this.prebuildState.delete(eventId);
    for (const key of [...this.inFlight.keys()]) {
      if (key === eventId || key.startsWith(`${eventId}:`)) this.inFlight.delete(key);
    }
    const dir = path.join(this.deps.dataDir, 'recap', 'scene');
    fs.rmSync(this.cachePath(eventId), { force: true });
    if (fs.existsSync(dir)) {
      const prefix = `${eventId}.`;
      for (const name of fs.readdirSync(dir)) {
        if (name.startsWith(prefix) && name.endsWith('.json')) {
          fs.rmSync(path.join(dir, name), { force: true });
        }
      }
    }
  }

  /** 路線更新時，作廢所有用到這條路線且已結束的活動場景快取；進行中與未開始的活動不受影響 */
  invalidateByRoute(routeId: string): void {
    const now = this.deps.clock();
    for (const event of [...this.deps.events.list(), ...this.deps.events.listTrashed()]) {
      if (event.routeId !== routeId) continue;
      if (now < event.endsAt) continue;
      this.invalidate(event.id);
    }
  }

  deleteEvent(eventId: string): void {
    this.weather.deleteEvent(eventId);
    this.invalidate(eventId);
  }

  /** 目前活動對應的路線版本標記（供影片去重與快取比對）；沒有路線回 null */
  routeVersion(event: RideEvent): string | null {
    const route = event.routeId ? this.deps.routes.getRoute(event.routeId) : null;
    return routeVersionOf(route);
  }

  /**
   * 無路線活動的 3D 地圖版：從已隱私遮罩（起終點＋自訂隱私區）、已截斷並裁剪出發前靜止的 replay 軌跡，
   * 推導出「影片路線」與各車手分段軌跡（riderTrails）。
   */
  deriveNoRouteData(event: RideEvent, opts: { riderId: string | null }): DeriveNoRouteDataResult {
    const { recap, riders: riderStore } = this.deps;
    recap.flush();
    const riders = riderStore.listByEvent(event.id);
    const samples = recap.publicSamplesByRider(event, riders, null);
    const frames = recap.publicFrames(event);
    const cuts = computeTrackCuts(
      riders.map((r) => ({
        riderId: r.id,
        samples: samples.get(r.id)!.map((s) => ({ t: s.t, distM: s.routeDistM, speedKph: s.speedKph })),
      })),
      gradeLookup([]),
    );
    const cutAt = new Map(cuts.map((c) => [c.riderId, c.trackEndsAt]));
    const beforeCut = (riderId: string, t: number) => {
      const end = cutAt.get(riderId);
      return end === null || end === undefined || t < end;
    };
    const known = new Set(riders.map((r) => r.id));
    const fullRaw = new Map<string, KomTrackPoint[]>();
    for (const f of frames) {
      for (const [riderId, lat, lng, distM] of f.p) {
        if (!known.has(riderId) || !beforeCut(riderId, f.t)) continue;
        let list = fullRaw.get(riderId);
        if (!list) fullRaw.set(riderId, (list = []));
        list.push({ t: f.t, lat, lng, distM });
      }
    }
    const tracks: Array<{ riderId: string; points: KomTrackPoint[] }> = [];
    for (const [riderId, pts] of fullRaw) {
      const trimmed = trimRiderTrackForScene(pts, null);
      if (trimmed.length > 0) tracks.push({ riderId, points: trimmed });
    }
    const derived = deriveVideoRoute({
      tracks,
      riderId: opts.riderId,
      leaderRiderId: event.leaderRiderId ?? null,
    });
    if (!derived.ok) return derived;
    const riderTrails = buildRecapMapRiderTrails(tracks);
    const signature = routeSignature(derived.points);
    const cacheKey = opts.riderId ? `rider-${opts.riderId}` : `group-${derived.sourceRiderId}`;
    return {
      ok: true,
      derivedRoute: { points: derived.points, cacheKey, signature },
      riderTrails,
      sourceRiderId: derived.sourceRiderId,
      sourceReason: derived.sourceReason,
    };
  }

  private readCache(event: RideEvent, derivedRoute?: DerivedRouteInput): RecapScene | null {
    try {
      const parsedJson: unknown = JSON.parse(fs.readFileSync(this.cachePath(event.id, derivedRoute?.cacheKey), 'utf8'));
      if (!parsedJson || typeof parsedJson !== 'object' || Array.isArray(parsedJson)) return null;
      const raw = parsedJson as Record<string, unknown>;
      const parsed = RecapScene.safeParse(raw);
      if (!parsed.success) return null;
      const d = parsed.data;
      if (d.event.startsAt !== event.startsAt || d.event.endsAt !== event.endsAt) return null;
      // 舊版沒有 features / zones / terrain.mid / tunnels / areas / boards.markers，自動重建
      // 沒有 areas 的舊場景也重建：影片依里程顯示所在行政區，不可用 places 的 township 去猜
      if (d.features === undefined || d.zones === undefined || d.tunnels === undefined || d.areas === undefined) return null;
      // 沒有 roads 的舊場景也重建：影片要在路線上標路名與道路編號（T-30-05）
      if (d.roads === undefined) return null;
      if (d.streetFurniture === undefined) return null;
      if (d.terrain !== null && d.terrain.mid === undefined) return null;
      if (d.boards.markers === undefined) return null;
      const route = event.routeId ? this.deps.routes.getRoute(event.routeId) : null;
      const expectedRouteVersion =
        !event.routeId && derivedRoute ? `derived:${derivedRoute.signature}` : routeVersionOf(route);
      // 沒有 routeVersion 的舊快取檔直接視為過期，確保舊資料會重建並補寫版本標記
      if (!('routeVersion' in raw) || raw.routeVersion !== expectedRouteVersion) return null;
      // 若主辦人事後新增、修改或刪除了路線站點，自動重建場景
      const routePoints = route && route.points.length >= 2 ? route.points : null;
      const cachedSig = d.boards.markers.map((m) => `${m.markerId}:${m.kind}:${m.name}:${m.distM}`).join('|');
      if (cachedSig !== markerBoardsSignature(routePoints, route?.markers)) return null;
      return d;
    } catch {
      return null;
    }
  }

  /** 取場景：有完整的存檔就直接回；同一個活動同時的請求共用一次計算 */
  async scene(event: RideEvent, opts: SceneBuildOptions = {}): Promise<BuiltScene & { cached: boolean }> {
    const derived = !event.routeId ? opts.derivedRoute : undefined;
    const cached = this.readCache(event, derived);
    if (cached) return { scene: cached, complete: true, warnings: [], cached: true };
    const flightKey = derived ? `${event.id}:${derived.cacheKey}:${derived.signature}` : event.id;
    let p = this.inFlight.get(flightKey);
    if (!p) {
      p = this.build(event, opts).finally(() => this.inFlight.delete(flightKey));
      this.inFlight.set(flightKey, p);
    }
    const built = await p;
    return { ...built, cached: false };
  }

  async build(event: RideEvent, opts: SceneBuildOptions = {}): Promise<BuiltScene> {
    const gen = this.cacheGen.get(event.id) ?? 0;
    const { recap, riders: riderStore } = this.deps;
    recap.flush();
    const route = event.routeId ? this.deps.routes.getRoute(event.routeId) : null;
    const hasPlannedRoute = Boolean(route && route.points.length >= 2);
    const derived = !event.routeId ? opts.derivedRoute : undefined;
    const routeVersion = derived ? `derived:${derived.signature}` : routeVersionOf(route);
    const routePoints: RoutePoint[] | null = hasPlannedRoute
      ? route!.points
      : derived && derived.points.length >= 2
        ? derived.points
        : null;
    const riders = riderStore.listByEvent(event.id);
    const riderById = new Map(riders.map((r) => [r.id, r]));

    // 成績序列（每秒）與重播軌跡（每 5 秒），皆已套用車手位置隱私（起點＋終點＋自訂隱私區）
    const samples = recap.publicSamplesByRider(event, riders, hasPlannedRoute ? routePoints : null);
    const frames = recap.publicFrames(event);

    // 截斷
    const cuts = computeTrackCuts(
      riders.map((r) => ({
        riderId: r.id,
        samples: samples.get(r.id)!.map((s) => ({ t: s.t, distM: s.routeDistM, speedKph: s.speedKph })),
      })),
      gradeLookup(hasPlannedRoute ? (routePoints ?? []) : []),
    );
    const cutAt = new Map(cuts.map((c) => [c.riderId, c.trackEndsAt]));
    const beforeCut = (riderId: string, t: number) => {
      const end = cutAt.get(riderId);
      return end === null || end === undefined || t < end;
    };

    // 截斷後的軌跡（先裁掉出發前靜止飄移與環狀尾端誤吸附，再抽稀並附上區間平均功率；shareMetrics false 全為 null）
    const known = new Set(riders.map((r) => r.id));
    const fullRaw = new Map<string, KomTrackPoint[]>();
    for (const f of frames) {
      for (const [riderId, lat, lng, distM] of f.p) {
        if (!known.has(riderId) || !beforeCut(riderId, f.t)) continue;
        let list = fullRaw.get(riderId);
        if (!list) fullRaw.set(riderId, (list = []));
        list.push({ t: f.t, lat, lng, distM });
      }
    }
    const routeLenM = hasPlannedRoute && routePoints ? routePoints[routePoints.length - 1]!.distM : null;
    const full = new Map<string, KomTrackPoint[]>();
    for (const [riderId, pts] of fullRaw) {
      const trimmed = trimRiderTrackForScene(pts, routeLenM);
      if (trimmed.length > 0) full.set(riderId, trimmed);
    }
    const preCutSamples = new Map(
      riders.map((r) => {
        const minT = full.get(r.id)?.[0]?.t;
        return [
          r.id,
          samples
            .get(r.id)!
            .filter((s) => beforeCut(r.id, s.t) && (minT === undefined || s.t >= minT - SCENE_TRACK_MIN_STEP_MS)),
        ];
      }),
    );
    const tracks = [...full.entries()].map(([riderId, pts]) => {
      const rider = riderById.get(riderId)!;
      return {
        riderId,
        points: attachAndThinTrack(pts, preCutSamples.get(riderId) ?? [], {
          minStepMs: SCENE_TRACK_MIN_STEP_MS,
          shareMetrics: rider.shareMetrics,
        }),
      };
    });

    // 團體榜（只用截斷前的資料）
    const boardRiders: BoardRider[] = riders.map((r) => ({
      riderId: r.id,
      shareMetrics: r.shareMetrics,
      samples: preCutSamples.get(r.id)!,
    }));
    const trackList = [...full.entries()].map(([riderId, points]) => ({ riderId, points }));
    const markerTrackList = [...fullRaw.entries()]
      .map(([riderId, rawPts]) => {
        const entryIdx = findTrueRouteEntryIndex(rawPts, routeLenM);
        return { riderId, points: entryIdx > 0 ? rawPts.slice(entryIdx) : rawPts };
      })
      .filter((t) => t.points.length > 0);
    const markerBoards = computeMarkerBoards(hasPlannedRoute ? routePoints : null, route?.markers, markerTrackList, RECAP_BOARD_MAX_ENTRIES);
    const boards = {
      kom: hasOnRouteKomMarker(markerBoards) ? null : computeKomBoard(hasPlannedRoute ? routePoints : null, trackList, RECAP_BOARD_MAX_ENTRIES),
      markers: markerBoards,
      power: computePowerBoards(boardRiders),
      endurance: computeEnduranceBoard(boardRiders),
    };

    // 地名、周邊物件、地區分類、隧道
    let complete = true;
    const warnings: string[] = [];
    let places: RecapPlaceTitle[] = [];
    let features: RecapSceneFeature[] = [];
    let streetFurniture: RecapStreetFurniture[] = [];
    let zones: RecapZoneSpan[] = [];
    let tunnels: RecapTunnelSpan[] = [];
    let areas: RouteArea[] = [];
    let roads: RouteRoadSegment[] = [];

    if (routePoints) {
      const routeLengthM = routePoints[routePoints.length - 1]!.distM;
      const sideIndex = new RouteSideIndex(routePoints);
      const budget = { deadlineAt: Date.now() + (opts.budgetMs ?? SCENE_OVERPASS_BUDGET_MS) };

      // 1. 華南路（藍色公路，最輕量）：只在路線經過台中大肚／龍井外框時查詢，沿路 ≥ 500 m 才觸發
      let huananHit: { distM: number; lat: number; lng: number } | null = null;
      if (routeOverlapsHuananBox(routePoints)) {
        const huanan = await this.osmFetcher.huananRoad(budget);
        if (!huanan.ok) {
          complete = false;
          warnings.push(`華南路查詢失敗：${huanan.error ?? 'unknown'}`);
        }
        huananHit = matchLinearLandmark(routePoints, huanan.lines);
      }

      // 2. 沿線道路隧道（單塊約 22 km 的輕量查詢，優先於大量建物與遠景）
      if (this.osmFetcher.tunnels) {
        const tunnelRes = await this.osmFetcher.tunnels(routePoints, budget);
        if (!tunnelRes.ok) {
          complete = false;
          warnings.push(`隧道查詢未完整：${tunnelRes.error ?? 'unknown'}`);
        }
        tunnels = detectRouteTunnels(routePoints, tunnelRes.ways);
      }

      // 3. 近景物件（250 m 內超商／檳榔攤／廟宇／加油站／學校／火車站／建物，大站放寬至 500 m）
      const nearRes = await this.osmFetcher.nearFeatures(routePoints, budget);
      if (!nearRes.ok) {
        complete = false;
        warnings.push(`近景物件查詢未完整：${nearRes.error ?? 'unknown'}`);
      }

      // 4. 行政區（與道路查詢拆開，避免被大量道路格拖慢）
      try {
        const res = await this.deps.mapData.areasOnly(routePoints, budget);
        areas = res.areas;
        if (res.status.state !== 'ok') {
          complete = false;
          warnings.push(`行政區查詢未完整：${res.status.error ?? res.status.state}`);
        }
      } catch (err) {
        complete = false;
        warnings.push(`行政區查詢失敗：${err instanceof Error ? err.message : String(err)}`);
      }
      // 4b. 沿線路名與道路編號（路名牌用）：OSM 沒有名字的路段就沒有區段，不猜；與行政區同樣，沒取齊就不完整、不存檔
      try {
        const res = await this.deps.mapData.roadsOnly(routePoints);
        roads = res.roads;
        const st = res.sources[0];
        if (st && st.state !== 'ok') {
          complete = false;
          warnings.push(`路名查詢未完整：${st.error ?? st.state}`);
        }
      } catch (err) {
        complete = false;
        warnings.push(`路名查詢失敗：${err instanceof Error ? err.message : String(err)}`);
      }
      places = buildPlaces(routePoints, areas, this.deps.landmarks ?? LANDMARKS);
      if (huananHit && !places.some((p) => p.name === BLUE_HIGHWAY_NAME)) {
        places = [
          ...places,
          {
            name: BLUE_HIGHWAY_NAME,
            kind: 'landmark' as const,
            distM: huananHit.distM,
            lat: huananHit.lat,
            lng: huananHit.lng,
            priority: BLUE_HIGHWAY_PRIORITY,
          },
        ].sort((a, b) => a.distM - b.distM || b.priority - a.priority);
      }

      // 5. 海岸線（給地區分類用）
      const coastRes = await this.osmFetcher.coastlines(routePoints, budget);
      if (!coastRes.ok) {
        complete = false;
        warnings.push(`海岸線查詢未完整：${coastRes.error ?? 'unknown'}`);
      }

      // 6. 遠景物件（15 km 內山峰／燈塔／觀景點／高塔）
      const farRes = await this.osmFetcher.farFeatures(routePoints, budget);
      if (!farRes.ok) {
        complete = false;
        warnings.push(`遠景物件查詢未完整：${farRes.error ?? 'unknown'}`);
      }

      const candidates: FeatureCandidate[] = [];
      const furnitureCandidates: RecapStreetFurniture[] = [];
      const zoneHints: ZoneFeatureHint[] = [];
      for (const raw of nearRes.items) {
        const hit = sideIndex.locate(raw, raw.maxFromRouteM ?? RECAP_FEATURE_MAX_FROM_ROUTE_M);
        if (!hit) continue;
        const distM = Math.round(hit.distM);
        const sideM = Math.round(hit.sideM * 10) / 10;
        if (raw.kind === 'traffic_signal' || raw.kind === 'street_lamp') {
          furnitureCandidates.push({
            kind: raw.kind,
            lat: raw.lat,
            lng: raw.lng,
            distM,
            sideM,
          });
          continue;
        }
        zoneHints.push({ distM, kind: raw.kind });
        candidates.push({
          kind: raw.kind,
          lat: raw.lat,
          lng: raw.lng,
          distM,
          sideM,
          name: raw.name,
          heightM: raw.heightM,
          eleM: raw.eleM,
          assetId: null,
          areaM2: raw.areaM2,
        });
      }
      for (const raw of farRes.items) {
        const hit = sideIndex.locate(raw, raw.maxFromRouteM ?? RECAP_FAR_FEATURE_MAX_FROM_ROUTE_M);
        if (!hit) continue;
        candidates.push({
          kind: raw.kind,
          lat: raw.lat,
          lng: raw.lng,
          distM: Math.round(hit.distM),
          sideM: Math.round(hit.sideM * 10) / 10,
          name: raw.name,
          heightM: raw.heightM,
          eleM: raw.eleM,
          assetId: null,
          areaM2: raw.areaM2,
        });
      }

      const withAssets = applyLandmarkAssets(candidates, sideIndex, this.deps.landmarkAssets);
      features = selectSceneFeatures(withAssets, routeLengthM, RECAP_FEATURE_MAX_COUNT);
      streetFurniture = selectStreetFurniture(furnitureCandidates, routeLengthM, RECAP_STREET_FURNITURE_MAX_COUNT);
      zones = classifyRouteZones(routePoints, zoneHints, coastRes.lines);
    }

    // 地形（近景 + 中景 + 遠景）
    let terrain: RecapScene['terrain'] = null;
    const bb = routePoints ? bboxOf(routePoints) : null;
    if (bb) {
      const base = { west: bb.minLng, south: bb.minLat, east: bb.maxLng, north: bb.maxLat };
      try {
        const near = await buildTerrainGrid(expandBounds(base, RECAP_TERRAIN_NEAR_MARGIN_M), this.terrain.load);
        const mid = await buildTerrainGrid(expandBounds(base, RECAP_TERRAIN_MID_MARGIN_M), this.terrain.load);
        const far = await buildTerrainGrid(expandBounds(base, RECAP_TERRAIN_FAR_MARGIN_M), this.terrain.load);
        terrain = { near, mid, far };
      } catch (err) {
        complete = false;
        warnings.push(`地形取得失敗：${err instanceof Error ? err.message : String(err)}`);
      }
    }

    const weather = this.weather.resolve(event.id);
    const thin = hasPlannedRoute && route
      ? thinRoutePreservingElevation(route, SCENE_ROUTE_MAX_POINTS)
      : routePoints
        ? thinRoutePointsPreservingElevation(
            terrain
              ? routePoints.map((p) => ({
                  ...p,
                  eleM: p.eleM ?? sampleTerrainGridEle(terrain.near, p.lat, p.lng),
                }))
              : routePoints,
            SCENE_ROUTE_MAX_POINTS,
          )
        : null;
    const attributions = [
      ...(terrain ? [TERRAIN_ATTRIBUTION] : []),
      ...(routePoints ? [RECAP_OSM_ATTRIBUTION] : []),
      ...(weather ? [weather.attribution] : []),
    ];

    const scene: RecapScene = {
      version: 1,
      event: { id: event.id, title: event.title, startsAt: event.startsAt, endsAt: event.endsAt },
      route: thin ? thin.map((p) => ({ lat: p.lat, lng: p.lng, eleM: p.eleM, distM: Math.round(p.distM * 10) / 10 })) : null,
      riders: riders.filter((r) => full.has(r.id)).map((r) => ({ id: r.id, name: r.name, color: r.color })),
      tracks,
      cuts,
      places,
      boards,
      weather,
      terrain,
      features,
      streetFurniture,
      zones,
      tunnels,
      areas,
      roads,
      attributions,
    };
    if (complete && (this.cacheGen.get(event.id) ?? 0) === gen) this.save(scene, routeVersion, derived?.cacheKey);
    return { scene, complete, warnings };
  }

  private save(scene: RecapScene, routeVersion: string | null, cacheKey?: string): void {
    const file = this.cachePath(scene.event.id, cacheKey);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ ...scene, routeVersion }));
    fs.renameSync(tmp, file);
  }
}

/** 由真實 AWS 地形高程格點雙線性內插單一經緯度海拔（公尺，取到 0.1 m）；超出格點範圍回 null */
function sampleTerrainGridEle(grid: RecapTerrainGrid, lat: number, lng: number): number | null {
  if (grid.cols < 2 || grid.rows < 2 || grid.east <= grid.west || grid.north <= grid.south) return null;
  if (lng < grid.west || lng > grid.east || lat < grid.south || lat > grid.north) return null;
  const fx = ((lng - grid.west) / (grid.east - grid.west)) * (grid.cols - 1);
  const fy = ((grid.north - lat) / (grid.north - grid.south)) * (grid.rows - 1);
  const x0 = Math.max(0, Math.min(grid.cols - 2, Math.floor(fx)));
  const y0 = Math.max(0, Math.min(grid.rows - 2, Math.floor(fy)));
  const tx = Math.max(0, Math.min(1, fx - x0));
  const ty = Math.max(0, Math.min(1, fy - y0));
  const h00 = grid.heights[y0 * grid.cols + x0]!;
  const h10 = grid.heights[y0 * grid.cols + x0 + 1]!;
  const h01 = grid.heights[(y0 + 1) * grid.cols + x0]!;
  const h11 = grid.heights[(y0 + 1) * grid.cols + x0 + 1]!;
  const v = h00 * (1 - tx) * (1 - ty) + h10 * tx * (1 - ty) + h01 * (1 - tx) * ty + h11 * tx * ty;
  return Number.isFinite(v) ? Math.round(v * 10) / 10 : null;
}

/** 抽稀由車手軌跡推導出的路線點（≤ maxPoints），同時保留海拔遲滯轉折點 */
function thinRoutePointsPreservingElevation(pts: readonly RoutePoint[], maxPoints: number): RoutePoint[] {
  if (pts.length <= maxPoints) return [...pts];
  const eleTurning = new Set<number>();
  let ref: number | null = null;
  for (let i = 0; i < pts.length; i++) {
    const ele = pts[i]!.eleM;
    if (ele == null) continue;
    if (ref == null) {
      ref = ele;
      eleTurning.add(i);
      continue;
    }
    const diff = ele - ref;
    if (diff >= ELEVATION_HYSTERESIS_M || -diff >= ELEVATION_HYSTERESIS_M) {
      ref = ele;
      eleTurning.add(i);
    }
  }
  const geoBudget = maxPoints - eleTurning.size;
  if (eleTurning.size === 0 || geoBudget < 200) {
    return thinTrailSegment(pts, maxPoints);
  }
  const kept = new Set<RoutePoint>(thinTrailSegment(pts, geoBudget));
  for (const idx of eleTurning) kept.add(pts[idx]!);
  return pts.filter((p) => kept.has(p));
}

/**
 * 抽稀路線供影片場景使用（≤ maxPoints），同時保留海拔遲滯轉折點，
 * 讓影片終點的累計爬升與完整路線的 routeStats.ascentM 一致（誤差 ≤ 1%）。
 */
export function thinRoutePreservingElevation(route: Route, maxPoints: number): RoutePoint[] {
  const pts = route.points;
  if (pts.length <= maxPoints) return pts;

  const eleTurning = new Set<number>();
  let ref: number | null = null;
  for (let i = 0; i < pts.length; i++) {
    const ele = pts[i]!.eleM;
    if (ele == null) continue;
    if (ref == null) {
      ref = ele;
      eleTurning.add(i);
      continue;
    }
    const diff = ele - ref;
    if (diff >= ELEVATION_HYSTERESIS_M || -diff >= ELEVATION_HYSTERESIS_M) {
      ref = ele;
      eleTurning.add(i);
    }
  }

  const geoBudget = maxPoints - eleTurning.size;
  if (eleTurning.size === 0 || geoBudget < 200) {
    return thinRoute(route, maxPoints).points;
  }

  const kept = new Set<RoutePoint>(thinRoute(route, geoBudget).points);
  for (const idx of eleTurning) kept.add(pts[idx]!);
  return pts.filter((p) => kept.has(p));
}

/** 相鄰兩點至少隔 SCENE_TRACK_MIN_STEP_MS；第一點與最後一點一定保留（若帶 powerW 則取區間平均） */
export function thinTrack(points: readonly RecapSceneTrackPoint[]): RecapSceneTrackPoint[] {
  const hasPower = points.some((p) => p.powerW !== undefined);
  if (!hasPower) {
    const out: RecapSceneTrackPoint[] = [];
    for (const p of points) {
      const last = out[out.length - 1];
      if (!last || p.t - last.t >= SCENE_TRACK_MIN_STEP_MS) out.push(p);
    }
    const end = points[points.length - 1];
    if (end && out[out.length - 1] !== end) out.push(end);
    return out;
  }
  return attachAndThinTrack(
    points,
    points.map((p) => ({ t: p.t, powerW: p.powerW ?? null, powerEstimated: p.powerEstimated ?? false })),
    { minStepMs: SCENE_TRACK_MIN_STEP_MS, shareMetrics: true },
  );
}
