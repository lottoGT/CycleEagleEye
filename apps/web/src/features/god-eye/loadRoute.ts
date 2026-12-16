import { API, Route } from '@cgel/shared';

/** 開發用路線的固定 id；只在 Vite 開發模式有效，正式環境照常向 API 要（會得到 404） */
export const DEV_FIXTURE_ROUTE_ID = 'dev-fixture';

export class RouteLoadError extends Error {
  constructor(
    message: string,
    readonly status: number | null,
  ) {
    super(message);
    this.name = 'RouteLoadError';
  }
}

/**
 * 從 API 載入路線。404 與網路錯誤都丟出 RouteLoadError，
 * 呼叫端顯示錯誤；這裡絕不改用 fixture。
 */
export async function fetchRoute(
  routeId: string,
  signal?: AbortSignal,
  fetchImpl: typeof fetch = fetch,
): Promise<Route> {
  let res: Response;
  try {
    res = await fetchImpl(API.route(encodeURIComponent(routeId)), { signal });
  } catch (err) {
    if (signal?.aborted) throw err;
    throw new RouteLoadError('連不上伺服器，請確認網路或稍後再試', null);
  }
  if (res.status === 404) throw new RouteLoadError('找不到這條路線，可能已被刪除或連結有誤', 404);
  if (res.status === 401 || res.status === 403) {
    throw new RouteLoadError('路線預覽需要主辦人登入，請先登入主辦人後台', res.status);
  }
  if (!res.ok) {
    let msg = `伺服器回應 ${res.status}`;
    try {
      const body = (await res.json()) as { error?: { message?: string } };
      if (body.error?.message) msg = body.error.message;
    } catch {
      /* 非 JSON 錯誤內容 */
    }
    throw new RouteLoadError(`路線載入失敗：${msg}`, res.status);
  }
  const parsed = Route.safeParse(await res.json());
  if (!parsed.success) throw new RouteLoadError('伺服器回傳的路線格式不正確', res.status);
  return parsed.data;
}

/** 只在開發模式、且明確走 /routes/dev-fixture/preview 時才載入 fixture */
export async function loadDevFixture(): Promise<Route> {
  // 常數條件讓正式建置把 fixture 整個剔除
  const mod = import.meta.env.DEV
    ? await import('./fixtures/puli-wuling.json')
    : await Promise.reject(new Error('開發用路線只在開發模式提供'));
  return Route.parse(mod.default);
}

export function isDevFixture(routeId: string): boolean {
  return import.meta.env.DEV && routeId === DEV_FIXTURE_ROUTE_ID;
}
