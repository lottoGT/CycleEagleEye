/**
 * TDX 靜態路況圖資（Section、SectionShape、VD）快取載入器：
 * - 每個縣市／省道只抓一次並快取 24 小時（TRAFFIC_STATIC_TTL_MS），多場活動共用
 * - 透過 OData $select 只取必要欄位
 * - 寫入快取前就過濾掉國道、快速公路、高架、匝道與引道，大幅縮小 SQLite 快取體積
 */
import { TRAFFIC_STATIC_TTL_MS } from '@cgel/shared';
import { InFlight, UpstreamError, type KvCache } from '../http.js';
import { TdxQuotaExceededError, type TdxClient } from '../tdx/client.js';
import {
  TDX_SELECT_SECTION,
  TDX_SELECT_SECTION_SHAPE,
  TDX_SELECT_VD,
  extractTdxArray,
  tdxScopePath,
} from './catalog.js';
import {
  buildStaticSections,
  buildStaticVds,
  type StaticTrafficSection,
  type StaticTrafficVd,
  type TdxSectionRow,
  type TdxSectionShapeRow,
  type TdxVdRow,
} from './match.js';

export interface StaticFeedResult<T> {
  ok: boolean;
  items: T[];
  fetchedAt: number | null;
  quotaPaused: boolean;
  error: string | null;
}

/** 靜態幾何幾乎不變；上游暫時失敗時最多可沿用 7 天內的舊靜態圖資 */
const MAX_STALE_STATIC_MS = 7 * 24 * 60 * 60_000;

export class TrafficStaticCache {
  private readonly flight = new InFlight<StaticFeedResult<unknown>>();

  constructor(
    private readonly deps: {
      tdx: TdxClient;
      cache: KvCache;
      now: () => number;
    },
  ) {}

  async getSections(scope: string): Promise<StaticFeedResult<StaticTrafficSection>> {
    const cacheKey = `traffic:static:sections:v1:${scope}`;
    const now = this.deps.now();
    const hit = this.deps.cache.get<StaticTrafficSection[]>(cacheKey);
    if (hit && now - hit.fetchedAt < TRAFFIC_STATIC_TTL_MS) {
      return { ok: true, items: hit.value, fetchedAt: hit.fetchedAt, quotaPaused: false, error: null };
    }

    return this.flight.run(cacheKey, async () => {
      const latestNow = this.deps.now();
      const latestHit = this.deps.cache.get<StaticTrafficSection[]>(cacheKey);
      if (latestHit && latestNow - latestHit.fetchedAt < TRAFFIC_STATIC_TTL_MS) {
        return { ok: true, items: latestHit.value, fetchedAt: latestHit.fetchedAt, quotaPaused: false, error: null };
      }

      try {
        const [secRes, shapeRes] = await Promise.all([
          this.deps.tdx.getJson<unknown>(tdxScopePath('Section', scope), {
            label: `TDX 路段定義 (${scope})`,
            select: TDX_SELECT_SECTION,
            category: 'traffic',
            priority: 'normal',
            essential: false,
          }),
          this.deps.tdx.getJson<unknown>(tdxScopePath('SectionShape', scope), {
            label: `TDX 路段線形 (${scope})`,
            select: TDX_SELECT_SECTION_SHAPE,
            category: 'traffic',
            priority: 'normal',
            essential: false,
          }),
        ]);

        const sections = extractTdxArray<TdxSectionRow>(secRes.data, ['Sections', 'value']);
        const shapes = extractTdxArray<TdxSectionShapeRow>(shapeRes.data, ['SectionShapes', 'value']);
        const filtered = buildStaticSections(sections, shapes);
        const fetchedAt = Math.min(secRes.fetchedAt, shapeRes.fetchedAt);
        this.deps.cache.set(cacheKey, filtered, fetchedAt);
        return { ok: true, items: filtered, fetchedAt, quotaPaused: false, error: null };
      } catch (err) {
        const quotaPaused = err instanceof TdxQuotaExceededError;
        const msg = err instanceof UpstreamError ? err.message : `TDX 靜態路段 (${scope}) 載入失敗`;
        if (latestHit && latestNow - latestHit.fetchedAt < MAX_STALE_STATIC_MS) {
          return { ok: true, items: latestHit.value, fetchedAt: latestHit.fetchedAt, quotaPaused, error: msg };
        }
        return { ok: false, items: [], fetchedAt: null, quotaPaused, error: msg };
      }
    }) as Promise<StaticFeedResult<StaticTrafficSection>>;
  }

  async getVds(scope: string): Promise<StaticFeedResult<StaticTrafficVd>> {
    const cacheKey = `traffic:static:vd:v1:${scope}`;
    const now = this.deps.now();
    const hit = this.deps.cache.get<StaticTrafficVd[]>(cacheKey);
    if (hit && now - hit.fetchedAt < TRAFFIC_STATIC_TTL_MS) {
      return { ok: true, items: hit.value, fetchedAt: hit.fetchedAt, quotaPaused: false, error: null };
    }

    return this.flight.run(cacheKey, async () => {
      const latestNow = this.deps.now();
      const latestHit = this.deps.cache.get<StaticTrafficVd[]>(cacheKey);
      if (latestHit && latestNow - latestHit.fetchedAt < TRAFFIC_STATIC_TTL_MS) {
        return { ok: true, items: latestHit.value, fetchedAt: latestHit.fetchedAt, quotaPaused: false, error: null };
      }

      try {
        const res = await this.deps.tdx.getJson<unknown>(tdxScopePath('VD', scope), {
          label: `TDX VD 基本資料 (${scope})`,
          select: TDX_SELECT_VD,
          category: 'traffic',
          priority: 'normal',
          essential: false,
        });
        const vds = extractTdxArray<TdxVdRow>(res.data, ['VDs', 'value']);
        const filtered = buildStaticVds(vds);
        this.deps.cache.set(cacheKey, filtered, res.fetchedAt);
        return { ok: true, items: filtered, fetchedAt: res.fetchedAt, quotaPaused: false, error: null };
      } catch (err) {
        const quotaPaused = err instanceof TdxQuotaExceededError;
        const msg = err instanceof UpstreamError ? err.message : `TDX 靜態 VD (${scope}) 載入失敗`;
        if (latestHit && latestNow - latestHit.fetchedAt < MAX_STALE_STATIC_MS) {
          return { ok: true, items: latestHit.value, fetchedAt: latestHit.fetchedAt, quotaPaused, error: msg };
        }
        return { ok: false, items: [], fetchedAt: null, quotaPaused, error: msg };
      }
    }) as Promise<StaticFeedResult<StaticTrafficVd>>;
  }
}
