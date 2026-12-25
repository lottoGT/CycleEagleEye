/**
 * 影片工作：佇列（一次只渲染一支）、渲染憑證 rt、簽章下載網址、保留期限清理。
 * 實際渲染由 Map3dRenderer（3D 地圖版）與 PaintedRenderer（手繪版）執行，測試傳假的。HTTP 在 routes.ts。
 * 2026-11-29：Cesium 錄影的「衛星空拍版」（realistic）停用，新工作回 400 video_template_unavailable，
 * 已產生的影片照常下載；3D 地圖版（map3d）取代它。
 */
import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import {
  API,
  projectOntoRoute,
  RECAP_PHOTOS_PER_RIDER_LIMIT,
  RECAP_PHOTOS_PER_RIDER_MAX,
  RECAP_RENDER_TOKEN_TTL_MS,
  RECAP_VIDEO_QUEUE_MAX,
  RECAP_VIDEO_RETENTION_MS,
  videoToolsNotReadyMessage,
  type RecapMapLayer,
  type RecapPhoto,
  type RecapScene,
  type RecapVideoJob,
  type RecapVideoMapWait,
  type RecapVideoTemplate,
  type RideEvent,
} from '@cgel/shared';
import type { Clock, EventStore } from '../../events/store.js';
import { isRecapVideoAvailable } from '../../videoPack/runtime.js';
import type { VideoToolsService } from '../../videoTools/service.js';
import { isVolumePathUnmounted } from '../../host/service.js';
import { effectivePrivacyEndpointM } from '../../privacy/filter.js';
import type { RiderStore } from '../../riders/store.js';
import type { RouteProvider } from '../../room/routeProvider.js';
import type { MapLayerService } from '../map/service.js';
import { routeVersionOf, type SceneService } from '../scene/service.js';
import type { RecapService } from '../service.js';
import { VideoStore, type VideoJobRow } from './store.js';
import { MapDataPendingError, VideoError, type Map3dRenderer, type PaintedRenderer, type PaintedTimelineSummary } from './types.js';

const SIGNATURE_TTL_S = 24 * 60 * 60;
/** 目前開放新工作的風格。realistic（Cesium 衛星空拍）已停用，只留下舊影片的下載 */
export const AVAILABLE_TEMPLATES: readonly RecapVideoTemplate[] = ['map3d', 'cute'];
const REALISTIC_RETIRED_MESSAGE = '衛星空拍版已停用，請改用 3D 地圖版';
/** 3D 地圖版沒有照片，同一個領騎人設定只渲染一次 */
// 改變完賽判定與影片結果時換版，既有 MP4 仍可下載，再次產生才建立新版。
const MAP3D_RENDER_VERSION = 4;
/** 手繪風公版不含照片，固定使用同一個 key，確保每場只錄一次 */
const CUTE_BASE_PHOTOS_KEY = 'cute-base';

/** 過濾資料夾與檔名中的不合法字元（含 Windows/exFAT 禁止字元與 ..） */
export function sanitizePathSegment(raw: string, fallback = '未命名'): string {
  const cleaned = raw
    .replace(/[\x00-\x1f\x7f/\\<>:"|?*]+/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[.\s]+|[.\s]+$/g, '')
    .slice(0, 80)
    .replace(/[.\s]+$/g, '');
  return cleaned || fallback;
}

/** 活動日期資料夾前綴（台灣時間 YYYY-MM-DD） */
export function formatEventFolderDate(ms: number): string {
  const d = new Date(ms + 8 * 3600_000);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}`;
}

/** 計算新影片與時間軸 JSON 的目的地完整路徑（同名自動加序號） */
export function buildVideoDestination(
  rootDir: string,
  event: Pick<RideEvent, 'title' | 'startsAt'>,
  riderName: string | null,
  template: RecapVideoTemplate,
): { eventDir: string; mp4Path: string; timelinePath: string } {
  const folderName = `${formatEventFolderDate(event.startsAt)} ${sanitizePathSegment(event.title, '活動')}`;
  const eventDir = path.join(rootDir, folderName);
  const personalLabel = template === 'map3d' ? '個人版' : '照片版';
  const who = riderName === null ? '公版' : `${personalLabel}-${sanitizePathSegment(riderName, '車手')}`;
  const style = template === 'cute' ? '手繪風' : template === 'map3d' ? '3D地圖' : '衛星空拍';
  const baseStem = `${who}-${style}`;

  let index = 1;
  let stem = baseStem;
  while (
    fs.existsSync(path.join(eventDir, `${stem}.mp4`)) ||
    fs.existsSync(path.join(eventDir, `${stem}.timeline.json`))
  ) {
    index++;
    stem = `${baseStem}-${index}`;
  }
  return {
    eventDir,
    mp4Path: path.join(eventDir, `${stem}.mp4`),
    timelinePath: path.join(eventDir, `${stem}.timeline.json`),
  };
}

export interface MoveFileOps {
  renameSync?: (src: string, dst: string) => void;
  copyFileSync?: (src: string, dst: string) => void;
  rmSync?: (target: string, opts: { force: boolean }) => void;
}

/** 搬移檔案；跨磁碟（EXDEV）改用複製到目標暫存檔再改名並刪除來源 */
export function moveFileCrossDevice(src: string, dst: string, ops: MoveFileOps = {}): void {
  const rename = ops.renameSync ?? fs.renameSync;
  const copy = ops.copyFileSync ?? fs.copyFileSync;
  const rm = ops.rmSync ?? fs.rmSync;
  try {
    rename(src, dst);
    return;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | null)?.code;
    if (code !== 'EXDEV') throw err;
  }
  const dstTmp = `${dst}.${process.pid}.${Date.now()}.tmp`;
  try {
    copy(src, dstTmp);
    rename(dstTmp, dst);
    rm(src, { force: true });
  } catch (err) {
    try {
      rm(dstTmp, { force: true });
    } catch {
      // ignore cleanup error
    }
    throw err;
  }
}

function safeRmSync(target: string): void {
  try {
    fs.rmSync(target, { force: true });
  } catch {
    // 外接硬碟已拔除時不要在清理階段拋錯
  }
}

function storageWriteError(targetRoot: string): VideoError {
  return new VideoError(`存放位置無法寫入：${targetRoot}，請確認外接硬碟已連接或到設定更改`);
}

export type CreateResult =
  | { ok: true; job: VideoJobRow; reused: boolean }
  | {
      ok: false;
      code: 'ride_not_ended' | 'video_template_unavailable' | 'video_queue_full' | 'recap_base_not_ready' | 'video_tools_not_ready';
      message: string;
    };

export interface VideoDeps {
  db: DatabaseSync;
  events: EventStore;
  riders: RiderStore;
  recap: RecapService;
  scene?: Pick<SceneService, 'scene'> & Partial<Pick<SceneService, 'routeVersion' | 'deriveNoRouteData'>>;
  routes?: RouteProvider;
  clock: Clock;
  dataDir: string;
  /** 取得目前設定的影片存放資料夾；未傳則用 DATA_DIR/recap/videos */
  getVideoDir?: () => string;
  /** 可覆寫外接磁碟根目錄，測試用（預設 /Volumes） */
  volumesDir?: string;
  /** 3D 地圖版的地圖圖層（Overpass 代理與快取）與渲染器 */
  map?: Pick<MapLayerService, 'layer'>;
  map3d?: Map3dRenderer;
  /** 沒傳（或 autoRun 為 false）時不會自己開始處理佇列 */
  painted?: PaintedRenderer;
  autoRun?: boolean;
  /** 下載來的影片工具：還沒好時不建立新工作，排隊中的等它好了再做 */
  tools?: Pick<VideoToolsService, 'isReady' | 'state'>;
  /** 功能開關（預設即時依 RECAP_VIDEO_ENABLED 與影片製作套件是否安裝） */
  enabled?: boolean;
}

export interface RenderGrant {
  eventId: string;
  riderId: string | null;
}

/** 等待地圖資料時，給主辦人看的原因與下一步（不含網址或內部錯誤） */
export const MAP_WAIT_MESSAGE = '公用地圖服務目前忙碌，系統會自動重試，資料齊了就會開始產生影片，不用一直按。';
export const MAP_RETRYING_MESSAGE = '正在重試取得地圖資料，資料齊了就會開始產生影片，不用一直按。';
export const MAP_WAIT_CANCELLED_MESSAGE = '主辦人已取消這支影片';
/** 重試間隔：30 秒起每次加倍，上限 10 分鐘 */
export const MAP_RETRY_FIRST_MS = 30_000;
export const MAP_RETRY_MAX_MS = 10 * 60_000;
/**
 * 每一次嘗試（第一次與背景重試）取場景與地圖資料的 Overpass 時間預算。已取得的部分有快取，下一次只補缺的，所以不必一次等很久；
 * 站台全部掛掉時，主辦人最慢 4 分鐘就會看到「等待地圖資料」，不會停在「錄製中 0%」十幾分鐘（以前的預算是 12 分鐘）。
 */
export const MAP_ATTEMPT_BUDGET_MS = 4 * 60_000;
/** 等了這麼久還是取不齊就放棄，改成失敗（之後可以重新按產生） */
export const MAP_WAIT_GIVE_UP_MS = 12 * 60 * 60_000;

/** 第 attempt 次重試前要等多久（attempt 從 1 開始）：30 s、60 s、120 s、240 s、480 s、之後固定 600 s */
export function mapRetryDelayMs(attempt: number): number {
  return Math.min(MAP_RETRY_MAX_MS, MAP_RETRY_FIRST_MS * 2 ** Math.max(0, attempt - 1));
}

/**
 * 場景（地名、近景與遠景物件、隧道、行政區、海岸線、地形）沒取齊就不出片：不默默用殘缺的場景冒充完整
 * （T-30-04 發現缺了這些資料的片子「像沒有地圖」）。與地圖的 map_incomplete 對應：scene_incomplete。
 * 沒取齊時丟 MapDataPendingError：工作進入 waiting_map，背景自動重試（已取得的部分有快取，只補缺的），不要求主辦人再按一次。
 */
export function assertSceneComplete(complete: boolean, warnings: readonly string[]): void {
  if (complete) return;
  console.warn('[recap-video] scene_incomplete', warnings.join(' | '));
  throw new MapDataPendingError(MAP_WAIT_MESSAGE, warnings);
}

/** 地圖圖層沒取齊：同上 */
function assertMapComplete(built: { complete: boolean; chunksTotal: number; chunksFailed: number }): void {
  if (built.complete) return;
  console.warn(`[recap-video] map_incomplete ${built.chunksTotal - built.chunksFailed}/${built.chunksTotal}`);
  throw new MapDataPendingError(MAP_WAIT_MESSAGE, [`地圖 ${built.chunksTotal - built.chunksFailed}/${built.chunksTotal} 段`]);
}

export class VideoService {
  readonly store: VideoStore;
  /** 測試或明確指定時的固定值；沒指定（undefined）就即時依 RECAP_VIDEO_ENABLED 與影片製作套件是否安裝決定 */
  private enabledOverride: boolean | undefined;
  get enabled(): boolean {
    return this.enabledOverride ?? isRecapVideoAvailable();
  }
  set enabled(value: boolean) {
    this.enabledOverride = value;
  }
  private readonly secret: Buffer;
  private running: { jobId: string; abort: AbortController } | null = null;
  private idle: Promise<void> = Promise.resolve();
  private pruneTimer: NodeJS.Timeout | null = null;
  private waitTimer: NodeJS.Timeout | null = null;

  constructor(private readonly deps: VideoDeps) {
    this.enabledOverride = deps.enabled;
    this.store = new VideoStore(deps.db);
    let secret = deps.recap.store.kvGet('video-secret');
    if (!secret) {
      secret = randomBytes(32).toString('base64url');
      deps.recap.store.kvSet('video-secret', secret);
    }
    this.secret = Buffer.from(secret, 'base64url');
  }

  /** 有影片正在渲染（安裝或移除影片製作套件前要確認沒有） */
  isRendering(): boolean {
    return this.running !== null;
  }

  private get defaultVideoDir(): string {
    return path.join(this.deps.dataDir, 'recap', 'videos');
  }

  private get volumesDir(): string {
    return this.deps.volumesDir ?? '/Volumes';
  }

  activeVideoDir(): string {
    return this.deps.getVideoDir?.() ?? this.defaultVideoDir;
  }

  private defaultVideoPath(jobId: string): string {
    return path.join(this.defaultVideoDir, `${jobId}.mp4`);
  }

  private defaultTimelinePath(jobId: string): string {
    return path.join(this.defaultVideoDir, `${jobId}.timeline.json`);
  }

  /** 依工作紀錄取得 MP4 完整路徑；舊工作沒有 filePath 時照原本 DATA_DIR 路徑找 */
  resolveVideoPath(row: Pick<VideoJobRow, 'id' | 'filePath'>): string {
    return row.filePath ?? this.defaultVideoPath(row.id);
  }

  /** 依工作紀錄取得時間軸 JSON 完整路徑；與 MP4 放在同一處 */
  resolveTimelinePath(row: Pick<VideoJobRow, 'id' | 'filePath'>): string {
    if (!row.filePath) return this.defaultTimelinePath(row.id);
    return row.filePath.endsWith('.mp4')
      ? `${row.filePath.slice(0, -4)}.timeline.json`
      : `${row.filePath}.timeline.json`;
  }

  /** 檔案路徑：有記錄完整路徑就用記錄，否則回退舊預設路徑 */
  videoPath(jobId: string): string {
    const row = this.store.get(jobId);
    return row ? this.resolveVideoPath(row) : this.defaultVideoPath(jobId);
  }

  /** 手繪風公版的時間軸摘要路徑（供個人照片版停格對齊） */
  timelinePath(jobId: string): string {
    const row = this.store.get(jobId);
    return row ? this.resolveTimelinePath(row) : this.defaultTimelinePath(jobId);
  }

  isStorageVolumeUnavailable(filePath: string): boolean {
    return isVolumePathUnmounted(filePath, this.volumesDir);
  }

  private tmpDir(jobId: string): string {
    return path.join(this.deps.dataDir, 'recap', 'video-tmp', jobId);
  }

  // ───────────── 啟動與恢復 ─────────────

  /** server 啟動：rendering 的工作改回 queued，清掉殘留的暫存目錄，開始處理佇列 */
  start(): void {
    if (!this.enabled) return;
    this.store.requeueRendering();
    this.failRetiredQueued();
    fs.rmSync(path.join(this.deps.dataDir, 'recap', 'video-tmp'), { recursive: true, force: true });
    // 2026-11-26 使用者決定：影片檔保存在本機，不自動刪除；對外下載連結另依 EXTERNAL_LINK_TTL_AFTER_END_MS 失效
    // 重啟前在等地圖資料的工作繼續等（時間到了就重試）
    this.retryDueWaiting();
  }

  dispose(): void {
    if (this.pruneTimer) clearInterval(this.pruneTimer);
    this.pruneTimer = null;
    if (this.waitTimer) clearTimeout(this.waitTimer);
    this.waitTimer = null;
    this.running?.abort.abort();
  }

  /** 測試用：等目前的處理鏈跑完 */
  whenIdle(): Promise<void> {
    return this.idle;
  }

  // ───────────── 渲染憑證 rt ─────────────

  private sign(data: string): string {
    return createHmac('sha256', this.secret).update(data).digest('base64url');
  }

  issueRenderToken(grant: RenderGrant): string {
    const payload = Buffer.from(
      JSON.stringify({ e: grant.eventId, r: grant.riderId, x: this.deps.clock() + RECAP_RENDER_TOKEN_TTL_MS }),
    ).toString('base64url');
    return `${payload}.${this.sign(`rt.${payload}`)}`;
  }

  /** 驗證 rt：簽章、期限、活動與車手還在。回傳授權範圍，否則 null */
  verifyRenderToken(raw: string | undefined | null): RenderGrant | null {
    if (!raw) return null;
    const dot = raw.indexOf('.');
    if (dot <= 0) return null;
    const payload = raw.slice(0, dot);
    const want = Buffer.from(this.sign(`rt.${payload}`));
    const got = Buffer.from(raw.slice(dot + 1));
    if (want.length !== got.length || !timingSafeEqual(want, got)) return null;
    let body: { e?: unknown; r?: unknown; x?: unknown };
    try {
      body = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    } catch {
      return null;
    }
    if (typeof body.e !== 'string' || typeof body.x !== 'number' || (body.r !== null && typeof body.r !== 'string')) return null;
    if (body.x < this.deps.clock()) return null;
    if (!this.deps.events.get(body.e)) return null;
    if (body.r !== null && this.deps.riders.get(body.r)?.eventId !== body.e) return null;
    return { eventId: body.e, riderId: body.r };
  }

  // ───────────── 簽章下載網址 ─────────────

  private signFile(jobId: string, exp: number): string {
    return this.sign(`mp4.${jobId}.${exp}`).slice(0, 32);
  }

  signedDownloadUrl(jobId: string): string {
    const hour = 3600;
    const exp = Math.ceil((this.deps.clock() / 1000 + SIGNATURE_TTL_S) / hour) * hour;
    return `${API.recapVideoFile(jobId)}?exp=${exp}&sig=${this.signFile(jobId, exp)}`;
  }

  verifyDownloadSignature(jobId: string, exp: string | undefined, sig: string | undefined): 'valid' | 'expired' | 'invalid' {
    if (!exp || !sig || !/^\d{1,12}$/.test(exp)) return 'invalid';
    const expN = Number(exp);
    const want = Buffer.from(this.signFile(jobId, expN));
    const got = Buffer.from(sig);
    if (want.length !== got.length || !timingSafeEqual(want, got)) return 'invalid';
    const now = this.deps.clock();
    if (expN * 1000 < now || expN * 1000 > now + (SIGNATURE_TTL_S + 3600) * 1000) return 'expired';
    return 'valid';
  }

  verifyDownload(jobId: string, exp: string | undefined, sig: string | undefined): boolean {
    return this.verifyDownloadSignature(jobId, exp, sig) === 'valid';
  }

  // ───────────── 建立與查詢 ─────────────

  private routeVersionKey(event: RideEvent): string {
    if (this.deps.routes) {
      const route = event.routeId ? this.deps.routes.getRoute(event.routeId) : null;
      return routeVersionOf(route) ?? 'none';
    }
    return this.deps.scene?.routeVersion?.(event) ?? 'none';
  }

  /** 3D 地圖版的去重 key：公版綁領騎人與路線版本，個人版每位車手依路線版本各一部 */
  private map3dKey(event: RideEvent, riderId: string | null): string {
    const rv = this.routeVersionKey(event);
    const subject = riderId === null ? event.leaderRiderId ?? 'auto' : 'rider';
    return `map3d:v${MAP3D_RENDER_VERSION}:${subject}:rv:${rv}`;
  }

  /** 已停用風格（realistic、sunset）還排在佇列的工作直接失敗，不讓它卡住後面的工作 */
  private failRetiredQueued(): void {
    for (const j of this.store.queued()) {
      if (!AVAILABLE_TEMPLATES.includes(j.template)) {
        this.store.markFailed(j.id, this.deps.clock(), REALISTIC_RETIRED_MESSAGE);
      }
    }
  }

  /** 手繪風公版使用的主辦人照片（僅限 uploader.kind === 'host'，絕不混入車手個人照） */
  private hostPhotosForBase(eventId: string): RecapPhoto[] {
    return this.deps.recap
      .listPhotos(eventId)
      .filter((p) => p.uploader.kind === 'host')
      .slice(0, RECAP_PHOTOS_PER_RIDER_LIMIT);
  }

  /** 手繪風公版的去重 key：納入路線版本；無主辦照片時不受車手上傳個人照影響；有主辦照片時綁定主辦照片組 */
  private cuteBasePhotosKey(event: RideEvent): string {
    const rv = this.routeVersionKey(event);
    const hostPhotos = this.hostPhotosForBase(event.id);
    if (hostPhotos.length === 0) return `${CUTE_BASE_PHOTOS_KEY}:rv:${rv}`;
    const parts = hostPhotos.map(
      (p) => `${p.id}:${p.routeDistM ?? 'null'}:${p.takenAt ?? 'null'}:${p.caption ?? ''}`,
    );
    const hash = createHash('sha1').update(parts.join('|')).digest('hex').slice(0, 12);
    return `${CUTE_BASE_PHOTOS_KEY}:${hash}:rv:${rv}`;
  }

  /** 手繪風個人版使用的該車手照片（不超過活動設定的每人張數上限） */
  private riderPhotosForPersonal(event: RideEvent, riderId: string): RecapPhoto[] {
    const maxPhotos = event.recapPhotosPerRider ?? RECAP_PHOTOS_PER_RIDER_MAX;
    if (maxPhotos <= 0) return [];
    return this.deps.recap
      .listPhotos(event.id)
      .filter((p) => p.uploader.kind === 'rider' && p.uploader.riderId === riderId)
      .slice(0, maxPhotos);
  }

  /** 手繪風個人版的去重 key：綁定公版 job id、路線版本與該車手的照片組 */
  private cutePersonalPhotosKey(baseJobId: string, photos: readonly RecapPhoto[], routeVersion: string): string {
    const parts = photos.map(
      (p) => `${p.id}:${p.routeDistM ?? 'null'}:${p.takenAt ?? 'null'}:${p.caption ?? ''}`,
    );
    return createHash('sha1').update(`base:${baseJobId}|rv:${routeVersion}|${parts.join('|')}`).digest('hex').slice(0, 16);
  }

  private cuteBaseMatchesRoute(base: VideoJobRow, event: RideEvent): boolean {
    return base.photosKey.endsWith(`:rv:${this.routeVersionKey(event)}`);
  }

  /** 找最新已完成、符合目前路線版本且 MP4 仍存在於磁碟的手繪風公版 */
  findReadyCuteBase(eventId: string): VideoJobRow | null {
    const base = this.store.findLatestDoneCuteBase(eventId);
    if (!base) return null;
    const event = this.deps.events.get(eventId);
    if (event && !this.cuteBaseMatchesRoute(base, event)) return null;
    if (!fs.existsSync(this.resolveVideoPath(base))) return null;
    return base;
  }

  private readTimeline(row: Pick<VideoJobRow, 'id' | 'filePath'>): PaintedTimelineSummary | null {
    try {
      return JSON.parse(fs.readFileSync(this.resolveTimelinePath(row), 'utf8')) as PaintedTimelineSummary;
    } catch {
      return null;
    }
  }

  private writeTimelineFile(file: string, timeline: PaintedTimelineSummary): void {
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(timeline));
    fs.renameSync(tmp, file);
  }

  create(event: RideEvent, riderId: string | null, template: RecapVideoTemplate): CreateResult {
    if (this.deps.clock() < event.endsAt) {
      return { ok: false, code: 'ride_not_ended', message: '活動還沒結束，結束後才能產生影片' };
    }
    if (!AVAILABLE_TEMPLATES.includes(template)) {
      return { ok: false, code: 'video_template_unavailable', message: '這個影片風格還沒開放' };
    }

    let photosKey: string;
    if (template === 'cute' && riderId === null) {
      photosKey = this.cuteBasePhotosKey(event);
    } else if (template === 'cute' && riderId !== null) {
      const base = this.findReadyCuteBase(event.id);
      if (!base) {
        const latest = this.store.findLatestDoneCuteBase(event.id);
        if (latest && this.cuteBaseMatchesRoute(latest, event) && this.isStorageVolumeUnavailable(this.resolveVideoPath(latest))) {
          return {
            ok: false,
            code: 'recap_base_not_ready',
            message: '手繪風公版影片所在的外接硬碟未連接，請確認硬碟已接上後再試',
          };
        }
        return {
          ok: false,
          code: 'recap_base_not_ready',
          message: '手繪風公版還沒完成，請等主辦人產生公版後再試',
        };
      }
      const riderPhotos = this.riderPhotosForPersonal(event, riderId);
      // 契約：車手沒有照片時直接給公版的下載連結，不重新渲染
      if (riderPhotos.length === 0) {
        return { ok: true, job: base, reused: true };
      }
      photosKey = this.cutePersonalPhotosKey(base.id, riderPhotos, this.routeVersionKey(event));
    } else {
      photosKey = this.map3dKey(event, riderId);
    }

    const existing = this.store.findActive(event.id, riderId, template, photosKey);
    if (existing && (existing.status !== 'done' || fs.existsSync(this.resolveVideoPath(existing)))) {
      return { ok: true, job: existing, reused: true };
    }
    if (this.store.queued().length + this.store.countRendering() >= RECAP_VIDEO_QUEUE_MAX) {
      return { ok: false, code: 'video_queue_full', message: '影片排隊的人太多了，請稍後再試' };
    }
    if (this.deps.tools && !this.deps.tools.isReady()) {
      return { ok: false, code: 'video_tools_not_ready', message: videoToolsNotReadyMessage(this.deps.tools.state()) };
    }
    const job: VideoJobRow = {
      id: randomUUID(),
      eventId: event.id,
      riderId,
      template,
      photosKey,
      status: 'queued',
      progress: null,
      error: null,
      createdAt: this.deps.clock(),
      startedAt: null,
      finishedAt: null,
      durationMs: null,
      sizeBytes: null,
      filePath: null,
      waitAttempt: 0,
      waitNextAt: null,
      waitSince: null,
    };
    this.store.insert(job);
    this.kick();
    return { ok: true, job: this.store.get(job.id)!, reused: false };
  }

  toJob(row: VideoJobRow): RecapVideoJob {
    let queuePosition: number | null = null;
    if (row.status === 'queued') {
      const ahead = this.store.queued().findIndex((q) => q.id === row.id);
      queuePosition = Math.max(0, ahead) + (this.store.countRendering() > 0 ? 1 : 0);
    }
    return {
      id: row.id,
      eventId: row.eventId,
      riderId: row.riderId,
      template: row.template,
      status: row.status,
      progress: row.status === 'rendering' ? (row.progress ?? 0) : null,
      queuePosition,
      mapWait: this.mapWaitOf(row),
      error: row.status === 'failed' ? row.error : null,
      createdAt: row.createdAt,
      finishedAt: row.finishedAt,
      downloadUrl:
        row.status === 'done' && fs.existsSync(this.resolveVideoPath(row)) ? this.signedDownloadUrl(row.id) : null,
      durationMs: row.durationMs,
      sizeBytes: row.sizeBytes,
    };
  }

  /** 等待地圖資料的說明：waiting_map 顯示下次重試時間；重試中（回到排隊或產生中）顯示「正在重試」 */
  private mapWaitOf(row: VideoJobRow): RecapVideoMapWait | null {
    if (row.waitAttempt <= 0) return null;
    if (row.status === 'waiting_map') {
      return { attempt: row.waitAttempt, nextRetryAt: row.waitNextAt, message: MAP_WAIT_MESSAGE };
    }
    if (row.status === 'queued' || row.status === 'rendering') {
      return { attempt: row.waitAttempt, nextRetryAt: null, message: MAP_RETRYING_MESSAGE };
    }
    return null;
  }

  // ───────────── 等待地圖資料：背景重試 ─────────────

  /** 地圖或場景沒取齊：不算失敗，排定下一次重試（退避，上限 10 分鐘）；等太久才放棄 */
  private enterMapWait(job: VideoJobRow, err: MapDataPendingError): void {
    const row = this.store.get(job.id);
    if (!row) return;
    const now = this.deps.clock();
    const since = row.waitSince ?? now;
    if (now - since >= MAP_WAIT_GIVE_UP_MS) {
      this.store.markFailed(
        job.id,
        now,
        '等了很久，公用地圖服務還是沒有回應，已停止等待。請稍後再按一次產生影片（已取得的地圖資料會保留，只補缺的）。',
      );
      return;
    }
    const attempt = row.waitAttempt + 1;
    const nextAt = now + mapRetryDelayMs(attempt);
    this.store.markWaitingMap(job.id, attempt, nextAt, since);
    console.warn(
      `[recap-video] 等待地圖資料：第 ${attempt} 次重試約在 ${Math.round(mapRetryDelayMs(attempt) / 1000)} 秒後` +
        (err.detail.length > 0 ? `（${err.detail.slice(0, 3).join('；')}）` : ''),
    );
    this.armWaitTimer();
  }

  /** 重試時間到的 waiting_map 工作回到排隊並開始處理。計時器與測試都呼叫這個 */
  retryDueWaiting(): void {
    const now = this.deps.clock();
    for (const j of this.store.waiting()) {
      if ((j.waitNextAt ?? 0) <= now) this.store.requeueWaiting(j.id);
    }
    this.armWaitTimer();
    this.kick();
  }

  /** 依最早的下次重試時間排一個計時器；沒有在等的工作就不排 */
  private armWaitTimer(): void {
    if (this.waitTimer) clearTimeout(this.waitTimer);
    this.waitTimer = null;
    const first = this.store.waiting()[0];
    if (!first) return;
    const delay = Math.min(2 ** 31 - 1, Math.max(1000, (first.waitNextAt ?? 0) - this.deps.clock()));
    this.waitTimer = setTimeout(() => {
      this.waitTimer = null;
      this.retryDueWaiting();
    }, delay);
    this.waitTimer.unref();
  }

  /**
   * 主辦人取消：等待地圖資料、排隊或產生中的工作都可以取消。
   * 產生中的會中止渲染；取消後標成失敗並寫明是主辦人取消，不會再自動重試。
   */
  cancel(jobId: string): { ok: true; job: VideoJobRow } | { ok: false; code: 'video_not_found' | 'video_not_cancellable'; message: string } {
    const row = this.store.get(jobId);
    if (!row) return { ok: false, code: 'video_not_found', message: '找不到影片工作' };
    if (row.status === 'done' || row.status === 'failed') {
      return { ok: false, code: 'video_not_cancellable', message: '這支影片已經結束，不能取消' };
    }
    this.store.markFailed(jobId, this.deps.clock(), MAP_WAIT_CANCELLED_MESSAGE);
    if (this.running?.jobId === jobId) this.running.abort.abort();
    this.armWaitTimer();
    return { ok: true, job: this.store.get(jobId)! };
  }

  // ───────────── 佇列處理 ─────────────

  private canRun(job: VideoJobRow): boolean {
    if (job.template === 'map3d') return Boolean(this.deps.map3d && this.deps.map && this.deps.scene);
    if (job.template === 'cute') return Boolean(this.deps.painted && (job.riderId !== null || this.deps.scene));
    return false;
  }

  /** 沒有在錄就開始下一支。一次只跑一支 */
  kick(): void {
    if (!this.enabled || !this.deps.autoRun) return;
    if (this.running) return;
    this.failRetiredQueued();
    const next = this.store.queued()[0];
    if (!next || !this.canRun(next)) return;
    // 工具還沒好：留在佇列，VideoToolsService 就緒時會再呼叫 kick()
    if (this.deps.tools && !this.deps.tools.isReady()) return;
    const abort = new AbortController();
    this.running = { jobId: next.id, abort };
    this.store.markRendering(next.id, this.deps.clock());
    this.idle = this.run(next, abort.signal)
      .catch((err) => console.error('[recap-video] unexpected', err))
      .finally(() => {
        this.running = null;
        this.kick();
      });
  }

  private ensureWritableDestination(targetRoot: string, eventDir: string): void {
    if (this.isStorageVolumeUnavailable(targetRoot)) {
      throw storageWriteError(targetRoot);
    }
    const probe = path.join(eventDir, `.cgel-write-test-${process.pid}-${Date.now()}`);
    try {
      fs.mkdirSync(eventDir, { recursive: true });
      fs.writeFileSync(probe, 'ok');
      fs.rmSync(probe, { force: true });
    } catch {
      safeRmSync(probe);
      throw storageWriteError(targetRoot);
    }
  }

  private async run(job: VideoJobRow, signal: AbortSignal): Promise<void> {
    const event = this.deps.events.get(job.eventId);
    const rider = job.riderId ? this.deps.riders.get(job.riderId) : null;
    const tmp = this.tmpDir(job.id);
    const targetRoot = this.activeVideoDir();
    let finalFile = '';
    let finalTimeline = '';
    try {
      if (!event || (job.riderId && !rider)) throw new VideoError('活動或車手已被刪除');
      const dest = buildVideoDestination(targetRoot, event, rider?.name ?? null, job.template);
      finalFile = dest.mp4Path;
      finalTimeline = dest.timelinePath;
      this.ensureWritableDestination(targetRoot, dest.eventDir);

      fs.rmSync(tmp, { recursive: true, force: true });
      fs.mkdirSync(tmp, { recursive: true });
      const ctx = { jobId: job.id, eventId: job.eventId, riderId: job.riderId, template: job.template };
      const partFile = path.join(tmp, 'final.mp4');
      const report = (lo: number, hi: number) => (f: number) =>
        this.setProgress(job.id, lo + (hi - lo) * Math.min(1, Math.max(0, f)));

      const sceneBudgetMs = MAP_ATTEMPT_BUDGET_MS;
      const mapBudgetMs = MAP_ATTEMPT_BUDGET_MS;
      let durationMs: number;
      let timelineToSave: PaintedTimelineSummary | null = null;

      if (job.template === 'cute' && job.riderId === null) {
        const { scene: sceneSvc, painted } = this.deps;
        if (!sceneSvc || !painted) throw new VideoError('手繪風影片渲染服務未就緒');
        const { scene, complete, warnings } = await sceneSvc.scene(event, { budgetMs: sceneBudgetMs });
        assertSceneComplete(complete, warnings);
        if (signal.aborted) throw new VideoError('影片工作已取消');
        this.setProgress(job.id, 0.03);
        // 手繪版沿線環境（建物、綠地、水域、道路）依真實地圖建模：地圖要取齊才渲染，不拿殘缺的圖冒充；沒有路線就用空圖層
        const map = await this.mapLayerForPainted(event, scene, mapBudgetMs);
        if (signal.aborted) throw new VideoError('影片工作已取消');
        this.store.clearWait(job.id);
        this.setProgress(job.id, 0.08);
        const hostPhotos = this.hostPhotosForBase(event.id)
          .map((p) => {
            let routeDistM = p.routeDistM;
            if (routeDistM === null && !event.routeId && scene.route && scene.route.length >= 2) {
              const proj = projectOntoRoute(scene.route, { lat: p.lat, lng: p.lng }, { ts: 0, maxOffsetM: 120 });
              if (proj) {
                routeDistM = Math.round(proj.routeDistM * 10) / 10;
              }
            }
            return {
              id: p.id,
              filePath: this.deps.recap.photoPath(event.id, p.id),
              routeDistM,
              takenAt: p.takenAt,
              caption: p.caption,
              uploaderName: p.uploader.name,
            };
          })
          .filter((p) => fs.existsSync(p.filePath));
        const res = await painted.renderBase({
          ...ctx,
          privacyEndpointM: effectivePrivacyEndpointM(event),
          scene,
          map,
          leaderRiderId: event.leaderRiderId ?? null,
          photos: hostPhotos,
          outFile: partFile,
          signal,
          onProgress: report(0.08, 1),
        });
        durationMs = res.durationMs;
        timelineToSave = res.timeline;
      } else if (job.template === 'cute' && job.riderId !== null) {
        const { painted } = this.deps;
        if (!painted) throw new VideoError('手繪風影片渲染服務未就緒');
        const base = this.store.findLatestDoneCuteBase(event.id);
        if (!base || !this.cuteBaseMatchesRoute(base, event)) {
          throw new VideoError('手繪風公版影片已不存在，請等主辦人重新產生公版');
        }
        const baseVideoFile = this.resolveVideoPath(base);
        if (!fs.existsSync(baseVideoFile)) {
          if (this.isStorageVolumeUnavailable(baseVideoFile)) {
            throw new VideoError(`無法讀取手繪風公版影片，所在外接硬碟未連接（${baseVideoFile}）`);
          }
          throw new VideoError(`找不到手繪風公版影片（${baseVideoFile}），請等主辦人重新產生公版`);
        }
        const timeline = this.readTimeline(base);
        if (!timeline) {
          throw new VideoError(`找不到手繪風公版的時間軸資料（${this.resolveTimelinePath(base)}），請主辦人重新產生公版`);
        }
        const riderPhotos = this.riderPhotosForPersonal(event, job.riderId)
          .map((p) => ({
            id: p.id,
            filePath: this.deps.recap.photoPath(event.id, p.id),
            routeDistM: p.routeDistM,
            takenAt: p.takenAt,
            caption: p.caption,
            uploaderName: p.uploader.name,
          }))
          .filter((p) => fs.existsSync(p.filePath));
        if (riderPhotos.length === 0) {
          throw new VideoError('目前沒有可合成的個人照片，可以直接下載手繪風公版');
        }
        const res = await painted.renderPersonal({
          ...ctx,
          baseVideoFile,
          timeline,
          photos: riderPhotos,
          outFile: partFile,
          signal,
          onProgress: report(0, 1),
        });
        durationMs = res.durationMs;
      } else if (job.template === 'map3d') {
        const { scene: sceneSvc, map: mapSvc, map3d } = this.deps;
        if (!sceneSvc || !mapSvc || !map3d) throw new VideoError('3D 地圖版影片渲染服務未就緒');
        const noRoute = '這場活動沒有路線，3D 地圖版需要路線';
        if (event.routeId) {
          const { scene, complete, warnings } = await sceneSvc.scene(event, { budgetMs: sceneBudgetMs });
          assertSceneComplete(complete, warnings);
          if (!scene.route || scene.route.length < 2) throw new VideoError(noRoute);
          if (signal.aborted) throw new VideoError('影片工作已取消');
          this.setProgress(job.id, 0.03);
          const built = await mapSvc.layer(event, { budgetMs: mapBudgetMs });
          if (!built) throw new VideoError(noRoute);
          // 不用殘缺的地圖冒充完整：已取得的區段有快取，背景重試只補缺的
          assertMapComplete(built);
          if (signal.aborted) throw new VideoError('影片工作已取消');
          this.store.clearWait(job.id);
          this.setProgress(job.id, 0.08);
          // 公版鏡頭與發光軌跡跟領騎人；個人版（ctx.riderId）整段重新渲染、跟這位車手
          const res = await map3d.render({
            ...ctx,
            privacyEndpointM: effectivePrivacyEndpointM(event),
            scene,
            map: built.layer,
            leaderRiderId: event.leaderRiderId ?? null,
            outFile: partFile,
            signal,
            onProgress: report(0.08, 1),
          });
          durationMs = res.durationMs;
        } else {
          // 無路線活動：從已隱私遮罩的 replay 軌跡推導影片路線（團體版用領騎人／最遠車手，個人版用該車手自己）
          if (!sceneSvc.deriveNoRouteData) throw new VideoError(noRoute);
          const derived = sceneSvc.deriveNoRouteData(event, { riderId: job.riderId });
          if (!derived.ok) throw new VideoError(derived.message);
          const { scene, complete, warnings } = await sceneSvc.scene(event, {
            budgetMs: sceneBudgetMs,
            derivedRoute: derived.derivedRoute,
          });
          assertSceneComplete(complete, warnings);
          if (!scene.route || scene.route.length < 2) throw new VideoError(noRoute);
          if (signal.aborted) throw new VideoError('影片工作已取消');
          this.setProgress(job.id, 0.03);
          const built = await mapSvc.layer(event, {
            budgetMs: mapBudgetMs,
            derivedRoute: { points: derived.derivedRoute.points, cacheKey: derived.derivedRoute.cacheKey },
          });
          if (!built) throw new VideoError(noRoute);
          assertMapComplete(built);
          if (signal.aborted) throw new VideoError('影片工作已取消');
          this.store.clearWait(job.id);
          this.setProgress(job.id, 0.08);
          const mapWithTrails: RecapMapLayer = { ...built.layer, riderTrails: derived.riderTrails };
          const res = await map3d.render({
            ...ctx,
            privacyEndpointM: effectivePrivacyEndpointM(event),
            scene,
            map: mapWithTrails,
            leaderRiderId: event.leaderRiderId ?? null,
            outFile: partFile,
            signal,
            onProgress: report(0.08, 1),
          });
          durationMs = res.durationMs;
        }
      } else {
        throw new VideoError(REALISTIC_RETIRED_MESSAGE);
      }

      if (signal.aborted) throw new VideoError('影片工作已取消');
      if (!fs.existsSync(partFile)) throw new VideoError('影片合成沒有產生檔案');
      let sizeBytes: number;
      try {
        fs.mkdirSync(dest.eventDir, { recursive: true });
        moveFileCrossDevice(partFile, finalFile);
        if (timelineToSave) this.writeTimelineFile(finalTimeline, timelineToSave);
        sizeBytes = fs.statSync(finalFile).size;
      } catch {
        throw storageWriteError(targetRoot);
      }
      if (!this.store.get(job.id)) {
        safeRmSync(finalFile); // 活動在錄影期間被刪除
        safeRmSync(finalTimeline);
        return;
      }
      this.store.markDone(job.id, this.deps.clock(), durationMs, sizeBytes, finalFile);
    } catch (err) {
      if (finalFile) safeRmSync(finalFile);
      if (finalTimeline) safeRmSync(finalTimeline);
      // 主辦人已取消（cancel() 先標成失敗再中止渲染）：保留取消的說明，不再處理
      if (signal.aborted && this.store.get(job.id)?.status === 'failed') return;
      if (err instanceof MapDataPendingError && !signal.aborted) {
        this.enterMapWait(job, err);
        return;
      }
      // 做到一半影片工具壞掉或被刪：回佇列，修好後重做，不算永久失敗
      if (!signal.aborted && this.deps.tools && !this.deps.tools.isReady()) {
        this.store.requeueRendering();
        return;
      }
      const message = err instanceof VideoError ? err.message : '影片產生時發生預期外的錯誤，請稍後再試';
      if (!(err instanceof VideoError)) console.error('[recap-video] job failed', job.id, err);
      if (this.store.get(job.id)) this.store.markFailed(job.id, this.deps.clock(), message);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }

  /** 手繪版公版的地圖圖層：沒有路線或沒設定地圖服務（測試）回空圖層；取不齊就丟「地圖資料還沒取齊」 */
  private async mapLayerForPainted(event: RideEvent, scene: RecapScene, budgetMs: number): Promise<RecapMapLayer> {
    const empty: RecapMapLayer = { buildings: [], areas: [], roads: [], truncated: false, attributions: [] };
    const mapSvc = this.deps.map;
    if (!mapSvc || !scene.route || scene.route.length < 2) return empty;
    const built = await mapSvc.layer(event, { budgetMs });
    if (!built) return empty;
    assertMapComplete(built);
    return built.layer;
  }

  private lastProgressWrite = 0;
  private setProgress(jobId: string, value: number): void {
    const now = Date.now();
    if (value < 1 && now - this.lastProgressWrite < 500) return;
    this.lastProgressWrite = now;
    this.store.setProgress(jobId, Math.round(value * 1000) / 1000);
  }

  // ───────────── 清理 ─────────────

  /** 活動刪除時：刪工作紀錄與影片檔 */
  deleteEvent(eventId: string): void {
    for (const j of this.store.deleteEvent(eventId)) {
      if (this.running?.jobId === j.id) this.running.abort.abort();
      safeRmSync(this.resolveVideoPath(j));
      safeRmSync(this.resolveTimelinePath(j));
    }
  }

  /** 超過保留期限的影片（與失敗紀錄）刪除 */
  prune(now = this.deps.clock()): void {
    for (const j of this.store.expired(now - RECAP_VIDEO_RETENTION_MS)) {
      safeRmSync(this.resolveVideoPath(j));
      safeRmSync(this.resolveTimelinePath(j));
      this.store.deleteJob(j.id);
    }
  }
}
