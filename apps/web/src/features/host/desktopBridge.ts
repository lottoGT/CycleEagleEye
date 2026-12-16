import type { RuntimeMode } from '@cgel/shared';

export interface BrouterDownloadTriggerResult {
  ok: boolean;
  message?: string;
}

export interface CgelDesktopBridge {
  pickFolder: (defaultPath?: string) => Promise<string | null>;
  revealInFinder: (path: string) => Promise<boolean>;
  retryBrouterDownload?: () => Promise<BrouterDownloadTriggerResult>;
}

declare global {
  interface Window {
    cgelDesktop?: CgelDesktopBridge;
  }
}

/** 偵測目前是否執行在桌面程式內（Electron preload 已注入 cgelDesktop 橋接） */
export function getDesktopBridge(
  win: unknown = typeof window !== 'undefined' ? window : undefined,
): CgelDesktopBridge | null {
  if (!win || typeof win !== 'object') return null;
  const raw = (win as { cgelDesktop?: unknown }).cgelDesktop;
  if (!raw || typeof raw !== 'object') return null;
  const candidate = raw as Partial<CgelDesktopBridge>;
  if (typeof candidate.pickFolder !== 'function' || typeof candidate.revealInFinder !== 'function') {
    return null;
  }
  return candidate as CgelDesktopBridge;
}

export function isDesktopApp(win?: unknown): boolean {
  return getDesktopBridge(win) !== null;
}

/** 是否可在頁面上直接透過桌面程式 IPC 觸發台灣路網下載（僅限安裝包桌面視窗，不含外部瀏覽器／Funnel） */
export function canTriggerBrouterDownload(bridge: CgelDesktopBridge | null, mode: RuntimeMode): boolean {
  return Boolean(bridge && typeof bridge.retryBrouterDownload === 'function' && mode === 'packaged');
}
