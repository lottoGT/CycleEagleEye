/**
 * 設定頁「紀念影片」區塊的顯示邏輯（純函式，測試見 videoPack.test.ts）。
 * 資料來自 GET API.videoPack（VideoPackStatusResponse，契約見 packages/shared/src/videoPack.ts）。
 */
import {
  VIDEO_PACK_LICENSE_ACK_TEXT,
  type VideoPackStatusResponse,
  type VideoPackVerifyStep,
} from '@cgel/shared';
import { formatStorageBytes } from './settings.js';

export const VIDEO_PACK_POLL_MS = 1000;
export const VIDEO_PACK_LICENSE_ACK_LABEL = VIDEO_PACK_LICENSE_ACK_TEXT;
/** 讀不到套件狀態（例如不是從本機開啟設定頁）時的說明 */
export const VIDEO_PACK_UNAVAILABLE_TEXT = '目前無法讀取影片製作套件的狀態；影片套件的下載與移除只能在主辦人電腦上操作。';
export const LOCAL_ENVIRONMENT_TEXT = '已使用本機環境：紀念影片用這台電腦上的 Chrome、ffmpeg 與即時打包，不需要下載影片製作套件。';
export const VIDEO_STYLE_FIXED_TEXT = '套件內的影片風格與版面固定，和教學影片介紹的一樣，不會因為你的電腦環境而不同。';

export type VideoPackViewKind =
  | 'loading'
  | 'unavailable'
  | 'local'
  | 'unsupported'
  | 'no_source'
  | 'not_installed'
  | 'downloading'
  | 'verifying'
  | 'installed'
  | 'incompatible'
  | 'error';

export interface VideoPackView {
  kind: VideoPackViewKind;
  title: string;
  /** 主要說明（可能有多段） */
  lines: string[];
  tone: 'info' | 'error' | 'ok';
  /** 0–100；不知道總量時為 null（顯示不確定進度） */
  progressPercent: number | null;
  progressLabel: string | null;
  /** 影片功能現在是否可用（套件已安裝並通過驗證，或使用本機環境） */
  videoUsable: boolean;
  showLicense: boolean;
  /** 下載／更新按鈕文字 */
  downloadLabel: string;
  /** 有顯示停用的更新按鈕時的原因提示（例如尚未設定或尚未發佈 Release） */
  downloadDisabledHint: string | null;
  actions: { download: boolean; redownload: boolean; cancel: boolean; remove: boolean };
}

const NO_ACTIONS = { download: false, redownload: false, cancel: false, remove: false } as const;

export function verifyStepLabel(step: VideoPackVerifyStep): string {
  switch (step) {
    case 'checksum':
      return '正在比對校驗碼…';
    case 'extract':
      return '正在解壓…';
    case 'manifest':
      return '正在驗證套件內容…';
    case 'swap':
      return '正在安裝…';
  }
}

export function formatDownloadProgress(receivedBytes: number, totalBytes: number | null, percent: number | null): string {
  const got = formatStorageBytes(receivedBytes);
  if (totalBytes === null) return `已下載 ${got}`;
  const pct = percent === null ? '' : `${Math.floor(percent)}%　`;
  return `${pct}${got} / ${formatStorageBytes(totalBytes)}`;
}

/** 這一刻要不要持續輪詢 */
export function shouldPollVideoPack(resp: VideoPackStatusResponse | null): boolean {
  const s = resp?.status.state;
  return s === 'downloading' || s === 'verifying';
}

/** 下載按鈕能不能按：要先勾「我了解」 */
export function canStartVideoPackDownload(view: VideoPackView, accepted: boolean, busy: boolean): boolean {
  return (view.actions.download || view.actions.redownload) && accepted && !busy;
}

export function videoPackView(resp: VideoPackStatusResponse | null, loadFailed = false): VideoPackView {
  const base = {
    progressPercent: null,
    progressLabel: null,
    showLicense: false,
    downloadLabel: '下載影片製作套件',
    downloadDisabledHint: null,
    actions: NO_ACTIONS,
  };
  if (!resp) {
    return loadFailed
      ? { ...base, kind: 'unavailable', title: '影片製作套件', lines: [VIDEO_PACK_UNAVAILABLE_TEXT], tone: 'info', videoUsable: false }
      : { ...base, kind: 'loading', title: '影片製作套件', lines: ['讀取中…'], tone: 'info', videoUsable: false };
  }
  if (resp.mode === 'local') {
    return { ...base, kind: 'local', title: '已使用本機環境', lines: [LOCAL_ENVIRONMENT_TEXT], tone: 'ok', videoUsable: true };
  }
  if (!resp.platformSupported) {
    return {
      ...base,
      kind: 'unsupported',
      title: '這台電腦不能使用影片製作套件',
      lines: ['影片製作套件目前只支援 Apple 晶片（M 系列）的 Mac。'],
      tone: 'error',
      videoUsable: false,
    };
  }
  const st = resp.status;
  const sizeText = `約 ${resp.approxDownloadMb} MB`;
  const licenseLines = [resp.licenseSummary];
  const canDownload = resp.downloadAvailable;
  const noSource = canDownload
    ? []
    : ['這個版本沒有記錄套件的下載位置，暫時無法下載。請改用官方發佈的安裝包，或稍後再試。'];
  switch (st.state) {
    case 'not_installed':
      return {
        ...base,
        kind: canDownload ? 'not_installed' : 'no_source',
        title: '還沒下載影片製作套件',
        lines: [
          `要產生完騎紀念影片，需要下載影片製作套件（${sizeText}），只要下載一次。`,
          VIDEO_STYLE_FIXED_TEXT,
          ...noSource,
        ],
        tone: 'info',
        videoUsable: false,
        showLicense: canDownload,
        actions: { download: canDownload, redownload: false, cancel: false, remove: false },
      };
    case 'downloading':
      return {
        ...base,
        kind: 'downloading',
        title: '正在下載影片製作套件',
        lines: ['下載完成後會自動驗證並安裝。可以先離開這頁，下載會在背景繼續。'],
        tone: 'info',
        progressPercent: st.percent,
        progressLabel: formatDownloadProgress(st.receivedBytes, st.totalBytes, st.percent),
        videoUsable: resp.installedPackVersion !== null,
        actions: { ...NO_ACTIONS, cancel: true },
      };
    case 'verifying':
      return {
        ...base,
        kind: 'verifying',
        title: '正在驗證並安裝',
        lines: ['下載完成，正在確認檔案完整、安全。'],
        tone: 'info',
        progressLabel: verifyStepLabel(st.step),
        videoUsable: resp.installedPackVersion !== null,
        actions: NO_ACTIONS,
      };
    case 'installed': {
      const noReleaseHint = canDownload
        ? null
        : '目前尚未設定可下載的更新版 Release，內建套件仍可正常使用。';
      return {
        ...base,
        kind: 'installed',
        title: `影片製作套件：內建版本 ${st.packVersion}`,
        lines: [
          `Remotion ${st.remotionVersion}，佔用 ${formatStorageBytes(st.installedBytes)}。活動結束後可直接產生紀念影片。`,
          VIDEO_STYLE_FIXED_TEXT,
          ...licenseLines,
          ...(noReleaseHint ? [noReleaseHint] : []),
        ],
        tone: 'ok',
        videoUsable: true,
        showLicense: canDownload,
        downloadLabel: '下載更新版套件',
        downloadDisabledHint: noReleaseHint,
        actions: { download: false, redownload: canDownload, cancel: false, remove: true },
      };
    }
    case 'incompatible':
      return {
        ...base,
        kind: 'incompatible',
        title: st.packVersion ? `影片製作套件（版本 ${st.packVersion}）無法使用` : '影片製作套件無法使用',
        lines: [st.reason, st.next],
        tone: 'error',
        videoUsable: false,
        showLicense: canDownload,
        downloadLabel: '重新下載',
        actions: { download: false, redownload: canDownload, cancel: false, remove: true },
      };
    case 'error': {
      const hasUsablePack = resp.installedPackVersion !== null;
      const keep = hasUsablePack
        ? [`原本安裝的套件（版本 ${resp.installedPackVersion}）沒有被動到，仍可使用。`]
        : [];
      return {
        ...base,
        kind: 'error',
        title: hasUsablePack ? '無法下載更新版影片製作套件' : '影片製作套件安裝失敗',
        lines: [st.message, st.next, ...keep],
        tone: 'error',
        videoUsable: hasUsablePack,
        showLicense: canDownload,
        downloadLabel: hasUsablePack ? '下載更新版套件' : '下載影片製作套件',
        actions: {
          download: canDownload && !hasUsablePack,
          redownload: canDownload && hasUsablePack,
          cancel: false,
          remove: true,
        },
      };
    }
  }
}

/**
 * 設定頁最上方的提示：取代 T-20261206-05 的固定句子「這個版本還不能產生紀念影片…」。
 * 影片功能已經可用（或還在讀取）就不顯示。
 */
export function videoPackNotice(view: VideoPackView, recapVideoFlag: boolean | null): { title: string; text: string } | null {
  if (view.videoUsable || view.kind === 'loading') return null;
  if (recapVideoFlag === true && view.kind === 'unavailable') return null;
  switch (view.kind) {
    case 'not_installed':
      return { title: '還沒有影片製作套件', text: '要產生紀念影片，請先在下方下載影片製作套件；存放位置可以現在先設好。' };
    case 'downloading':
    case 'verifying':
      return { title: '影片製作套件安裝中', text: '安裝完成後就能產生紀念影片。' };
    case 'incompatible':
    case 'error':
      return { title: '紀念影片暫時不能產生', text: '影片製作套件需要重新下載，請看下方說明。' };
    case 'unsupported':
      return { title: '這台電腦不能產生紀念影片', text: '影片製作套件目前只支援 Apple 晶片的 Mac。' };
    case 'no_source':
      return { title: '這個版本暫時不能產生紀念影片', text: '沒有可下載的影片製作套件；存放位置先設好，之後取得套件就能使用。' };
    default:
      return recapVideoFlag === false
        ? { title: '目前版本尚未開放產生紀念影片', text: '存放位置先設好，開放後就會用到。' }
        : null;
  }
}
