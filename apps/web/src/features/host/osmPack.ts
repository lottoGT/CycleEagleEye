/**
 * 設定頁「離線地圖資料」區塊的顯示邏輯（純函式，測試見 osmPack.test.ts）。
 * 資料來自 GET API.osmPack（OsmPackStatusResponse，契約見 packages/shared/src/osmPack.ts）。
 * 對照 videoPack.ts：顯示狀態全部由這裡決定，元件只照著画。
 */
import {
  OSM_PACK_LICENSE_ACK_TEXT,
  OSM_PACK_STALE_DAYS,
  type OsmPackStatusResponse,
  type OsmPackVerifyStep,
} from '@cgel/shared';
import { formatStorageBytes } from './settings.js';

export const OSM_PACK_POLL_MS = 1000;
export const OSM_PACK_LICENSE_ACK_LABEL = OSM_PACK_LICENSE_ACK_TEXT;
/** 讀不到資料包狀態（例如不是從本機開啟設定頁）時的說明 */
export const OSM_PACK_UNAVAILABLE_TEXT = '目前無法讀取離線地圖資料的狀態；下載只能在主辦人電腦上操作。';
export const LOCAL_ENVIRONMENT_TEXT = '已使用本機環境：地圖資料放在資料目錄，由 npm run osm:setup 建置，不需要下載資料包。';
/** 已安裝資料超過 OSM_PACK_STALE_DAYS 天時的提示（不自動下載） */
export function staleHintText(): string {
  return `已安裝的地圖資料超過 ${OSM_PACK_STALE_DAYS} 天了，可能有更新的版本；需要的話可以重新下載（會蓋掉舊資料）。`;
}

export type OsmPackViewKind =
  | 'loading'
  | 'unavailable'
  | 'local'
  | 'not_installed'
  | 'no_source'
  | 'downloading'
  | 'verifying'
  | 'installing'
  | 'installed'
  | 'stale'
  | 'incompatible'
  | 'error';

export interface OsmPackView {
  kind: OsmPackViewKind;
  title: string;
  /** 主要說明（可能有多段） */
  lines: string[];
  tone: 'info' | 'error' | 'ok';
  /** 0–100；不知道總量時為 null（顯示不確定進度） */
  progressPercent: number | null;
  progressLabel: string | null;
  /** 地圖資料現在是否可用（已安裝且可用，或開發模式用本機資料） */
  mapUsable: boolean;
  showLicense: boolean;
  actions: { download: boolean; redownload: boolean; cancel: boolean; remove: boolean };
}

const NO_ACTIONS = { download: false, redownload: false, cancel: false, remove: false } as const;

export function osmPackVerifyStepLabel(step: OsmPackVerifyStep): string {
  switch (step) {
    case 'checksum':
      return '正在比對校驗碼…';
    case 'extract':
      return '正在解壓…';
    case 'manifest':
      return '正在驗證資料內容…';
    case 'swap':
      return '正在換上新地圖…';
  }
}

/** 這一刻要不要持續輪詢（安裝中的 installing 也很短暫，一併輪詢） */
export function shouldPollOsmPack(resp: OsmPackStatusResponse | null): boolean {
  const s = resp?.status.state;
  return s === 'downloading' || s === 'verifying' || s === 'installing';
}

/** 下載按鈕能不能按：要先勾「我了解」 */
export function canStartOsmPackDownload(view: OsmPackView, accepted: boolean, busy: boolean): boolean {
  return (view.actions.download || view.actions.redownload) && accepted && !busy;
}

export function osmPackView(resp: OsmPackStatusResponse | null, loadFailed = false): OsmPackView {
  const base = { progressPercent: null, progressLabel: null, showLicense: false, actions: NO_ACTIONS };
  if (!resp) {
    return loadFailed
      ? { ...base, kind: 'unavailable', title: '離線地圖資料', lines: [OSM_PACK_UNAVAILABLE_TEXT], tone: 'info', mapUsable: false }
      : { ...base, kind: 'loading', title: '離線地圖資料', lines: ['讀取中…'], tone: 'info', mapUsable: false };
  }
  if (resp.mode === 'local') {
    return { ...base, kind: 'local', title: '已使用本機環境', lines: [LOCAL_ENVIRONMENT_TEXT], tone: 'ok', mapUsable: true };
  }
  const st = resp.status;
  const sizeText = `約 ${resp.approxDownloadMb} MB`;
  const licenseLines = [resp.licenseSummary];
  const canDownload = resp.downloadAvailable;
  const noSource = canDownload
    ? []
    : ['這個版本沒有記錄資料的下載位置，暫時無法下載。請改用官方發佈的安裝包，或稍後再試。'];
  const staleLines = resp.dataStale ? [staleHintText()] : [];
  switch (st.state) {
    case 'not_installed':
      return {
        ...base,
        kind: canDownload ? 'not_installed' : 'no_source',
        title: '還沒下載離線地圖資料',
        lines: [
          `下載後查地圖不用依賴公用資料站，路線載入更快（${sizeText}），只要下載一次。`,
          ...noSource,
        ],
        tone: 'info',
        mapUsable: false,
        showLicense: canDownload,
        actions: { download: canDownload, redownload: false, cancel: false, remove: false },
      };
    case 'downloading':
      return {
        ...base,
        kind: 'downloading',
        title: '正在下載離線地圖資料',
        lines: ['下載完成後會自動驗證並安裝。可以先離開這頁，下載會在背景繼續。'],
        tone: 'info',
        progressPercent: st.percent,
        progressLabel: formatProgress(st.receivedBytes, st.totalBytes, st.percent),
        mapUsable: resp.installedDataDate !== null,
        actions: { ...NO_ACTIONS, cancel: true },
      };
    case 'verifying':
      return {
        ...base,
        kind: 'verifying',
        title: '正在驗證並安裝',
        lines: ['下載完成，正在確認檔案完整、安全。'],
        tone: 'info',
        progressLabel: osmPackVerifyStepLabel(st.step),
        mapUsable: resp.installedDataDate !== null,
        actions: NO_ACTIONS,
      };
    case 'installing':
      return {
        ...base,
        kind: 'installing',
        title: '正在換上新地圖',
        lines: ['驗證通過，正在換上新地圖資料；完成後地圖查詢立刻改用新資料。'],
        tone: 'info',
        progressLabel: '正在安裝…',
        mapUsable: resp.installedDataDate !== null,
        actions: NO_ACTIONS,
      };
    case 'installed':
      return {
        ...base,
        kind: resp.dataStale ? 'stale' : 'installed',
        title: `離線地圖資料已安裝（資料日期 ${st.dataDate}）`,
        lines: [
          `佔用 ${formatStorageBytes(st.installedBytes)}，查地圖直接使用這份資料。`,
          ...staleLines,
          ...licenseLines,
        ],
        tone: resp.dataStale ? 'info' : 'ok',
        mapUsable: true,
        showLicense: canDownload,
        actions: { download: false, redownload: canDownload, cancel: false, remove: true },
      };
    case 'incompatible':
      return {
        ...base,
        kind: 'incompatible',
        title: '離線地圖資料無法使用',
        lines: [st.reason, st.next],
        tone: 'error',
        mapUsable: false,
        showLicense: canDownload,
        actions: { download: false, redownload: canDownload, cancel: false, remove: true },
      };
    case 'error': {
      const keep = resp.installedDataDate
        ? [`原本安裝的地圖資料（資料日期 ${resp.installedDataDate}）沒有被動到，仍可使用。`]
        : [];
      return {
        ...base,
        kind: 'error',
        title: '離線地圖資料安裝失敗',
        lines: [st.message, st.next, ...keep],
        tone: 'error',
        mapUsable: resp.installedDataDate !== null,
        showLicense: canDownload,
        actions: {
          download: canDownload && resp.installedDataDate === null,
          redownload: canDownload && resp.installedDataDate !== null,
          cancel: false,
          remove: true,
        },
      };
    }
  }
}

function formatProgress(receivedBytes: number, totalBytes: number | null, percent: number | null): string {
  const got = formatStorageBytes(receivedBytes);
  if (totalBytes === null) return `已下載 ${got}`;
  const pct = percent === null ? '' : `${Math.floor(percent)}%　`;
  return `${pct}${got} / ${formatStorageBytes(totalBytes)}`;
}
