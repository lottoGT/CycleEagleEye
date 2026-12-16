import type * as Electron from 'electron';

declare const require: (id: 'electron') => typeof Electron;
const { contextBridge, ipcRenderer } = require('electron');

const IPC_PICK_FOLDER = 'cgel:pick-folder';
const IPC_REVEAL_IN_FINDER = 'cgel:reveal-in-finder';
const IPC_RETRY_BROUTER_DOWNLOAD = 'cgel:retry-brouter-download';
const IPC_RESET_PASSCODE = 'cgel:reset-passcode';
const IPC_CLOSE_RESET_DIALOG = 'cgel:close-reset-dialog';

function getLocation(): { protocol?: string; hostname?: string; href?: string } | undefined {
  return (globalThis as { location?: { protocol?: string; hostname?: string; href?: string } }).location;
}

function isLocalHttpPage(): boolean {
  const loc = getLocation();
  if (!loc) return false;
  return loc.protocol === 'http:' && (loc.hostname === '127.0.0.1' || loc.hostname === 'localhost');
}

function isInternalDataPage(): boolean {
  const loc = getLocation();
  if (!loc) return false;
  return loc.protocol === 'data:' && typeof loc.href === 'string' && loc.href.startsWith('data:text/html;');
}

if (isLocalHttpPage()) {
  contextBridge.exposeInMainWorld('cgelDesktop', {
    pickFolder: (defaultPath?: string): Promise<string | null> =>
      ipcRenderer.invoke(IPC_PICK_FOLDER, defaultPath),
    revealInFinder: (targetPath: string): Promise<boolean> =>
      ipcRenderer.invoke(IPC_REVEAL_IN_FINDER, targetPath),
    retryBrouterDownload: (): Promise<{ ok: boolean; message?: string }> =>
      ipcRenderer.invoke(IPC_RETRY_BROUTER_DOWNLOAD),
  });
} else if (isInternalDataPage()) {
  // 僅暴露給 App 自己的狀態頁 / 重設密碼對話框，網頁內容（dashboard）拿不到這個 API
  contextBridge.exposeInMainWorld('cgelDesktopInternal', {
    findPort: (): Promise<number | null> => ipcRenderer.invoke('cgel:find-port'),
    changePort: (port: number): Promise<{ ok: boolean; message?: string }> =>
      ipcRenderer.invoke('cgel:change-port', port),
    resetPasscode: (
      passcode: unknown,
      confirm: unknown,
    ): Promise<{ ok: boolean; message: string }> =>
      ipcRenderer.invoke(IPC_RESET_PASSCODE, { passcode, confirm }),
    closeResetDialog: (): Promise<void> =>
      ipcRenderer.invoke(IPC_CLOSE_RESET_DIALOG),
  });
}
