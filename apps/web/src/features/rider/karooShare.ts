/**
 * Karoo 分享到 Hammerhead App 的純函式工具（檔名清理、分享資料組裝、能力判斷）。
 * 獨立成純函式方便單元測試。
 */
import { API, ROUTE_FILE_MIME, routeToGpx, type ExportableRoute } from '@cgel/shared';

export const KAROO_APK_SHARE_TITLE = 'CycleEagleEye Karoo 擴充';
export const KAROO_APK_COPIED_MESSAGE = '已複製連結，到 Hammerhead App 貼上';

/**
 * 清理活動名稱作為 GPX 檔名：移除不合法字元、前導點與重複 .gpx 副檔名，空白時退回 route.gpx。
 */
export function sanitizeGpxFilename(title: string): string {
  const cleaned = title
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+/, '')
    .replace(/\.gpx$/i, '')
    .replace(/^_+|_+$/g, '')
    .trim();
  const clipped = Array.from(cleaned).slice(0, 80).join('').trim();
  return `${clipped || 'route'}.gpx`;
}

/** 組裝 APK 連結分享資料（navigator.share 用） */
export function buildApkShareData(origin: string): { title: string; url: string } {
  return {
    title: KAROO_APK_SHARE_TITLE,
    url: new URL(API.karooApk, origin).toString(),
  };
}

/** 產生路線 GPX 檔案並組裝檔案分享資料（navigator.share({ files }) 用） */
export function buildRouteShareData(eventTitle: string, route: ExportableRoute): { files: [File] } {
  const gpx = routeToGpx(route);
  const file = new File([gpx], sanitizeGpxFilename(eventTitle), { type: ROUTE_FILE_MIME.gpx });
  return { files: [file] };
}

/** 判斷目前瀏覽器是否支援以 Web Share API 分享這組檔案 */
export function canShareFiles(
  nav: Partial<Pick<Navigator, 'share' | 'canShare'>> | null | undefined,
  data: { files: File[] },
): boolean {
  if (!nav || typeof nav.share !== 'function' || typeof nav.canShare !== 'function') return false;
  try {
    return nav.canShare(data);
  } catch {
    return false;
  }
}

/** 判斷 HEAD API.karooApk 的回應是否代表檔案存在（排除 SPA fallback 的 text/html） */
export function isApkHeadAvailable(res: Pick<Response, 'ok' | 'headers'>): boolean {
  if (!res.ok) return false;
  const ct = (res.headers.get('content-type') ?? '').toLowerCase();
  return !ct.includes('text/html');
}
