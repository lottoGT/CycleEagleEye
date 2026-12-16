import fs from 'node:fs';
import path from 'node:path';
import { BrowserWindow, type IpcMain, type OpenDialogOptions } from 'electron';
import { validateNewPasscode, writeAdminPasscodeEnvFile } from './envPasscode.js';
import { findFreePort, isValidPort } from './ports.js';
import { isAllowedLocalOrigin } from './navigation.js';
import { ATTACHED_RESET_MESSAGE, RESET_SUCCESS_MESSAGE } from './resetDialogPage.js';

export const IPC_FIND_PORT = 'cgel:find-port';
export const IPC_CHANGE_PORT = 'cgel:change-port';
export const IPC_PICK_FOLDER = 'cgel:pick-folder';
export const IPC_REVEAL_IN_FINDER = 'cgel:reveal-in-finder';
export const IPC_RETRY_BROUTER_DOWNLOAD = 'cgel:retry-brouter-download';
export const IPC_RESET_PASSCODE = 'cgel:reset-passcode';
export const IPC_CLOSE_RESET_DIALOG = 'cgel:close-reset-dialog';

export interface BrouterDownloadIpcResult {
  ok: boolean;
  message?: string;
}

export type DesktopMode = 'checking' | 'managed' | 'attached' | 'blocked';

export interface IpcFsOps {
  existsSync: (targetPath: string) => boolean;
  statSync: (targetPath: string) => { isDirectory: () => boolean };
}

const defaultFsOps: IpcFsOps = {
  existsSync: (p) => fs.existsSync(p),
  statSync: (p) => fs.statSync(p),
};

function hasParentTraversal(rawPath: string): boolean {
  return rawPath.split(/[\\/]/).includes('..');
}

/**
 * 解析 `pickFolder(defaultPath)` 的起始目錄：
 * 必須是不含 NUL / `..` 的絕對路徑；若目錄尚未建立，往上找最接近的已存在資料夾。
 */
export function resolveDefaultFolderPath(
  rawDefaultPath: unknown,
  fsOps: IpcFsOps = defaultFsOps,
): string | undefined {
  if (typeof rawDefaultPath !== 'string' || rawDefaultPath.includes('\0')) return undefined;
  const trimmed = rawDefaultPath.trim();
  if (!trimmed || !path.isAbsolute(trimmed) || hasParentTraversal(trimmed)) return undefined;

  let cur = path.resolve(trimmed);
  while (true) {
    try {
      if (fsOps.existsSync(cur) && fsOps.statSync(cur).isDirectory()) {
        return cur;
      }
    } catch {
      // 無法存取時繼續往上一層找
    }
    const parent = path.dirname(cur);
    if (parent === cur) return undefined;
    cur = parent;
  }
}

/**
 * 驗證 `revealInFinder(targetPath)` 的路徑：
 * 必須是不含 NUL / `..` 的絕對路徑，且該路徑必須存在並為資料夾，否則回傳 null。
 */
export function validateRevealFolderPath(
  rawPath: unknown,
  fsOps: IpcFsOps = defaultFsOps,
): string | null {
  if (typeof rawPath !== 'string' || rawPath.includes('\0')) return null;
  const trimmed = rawPath.trim();
  if (!trimmed || !path.isAbsolute(trimmed) || hasParentTraversal(trimmed)) return null;

  const resolved = path.resolve(trimmed);
  try {
    if (!fsOps.existsSync(resolved)) return null;
    if (!fsOps.statSync(resolved).isDirectory()) return null;
    return resolved;
  } catch {
    return null;
  }
}

/**
 * 檢查是否為 App 自己建立的內部狀態頁 / 對話框 URL（只接受主行程登記的 data:text/html; URL）。
 * 網頁內容（http://localhost / http://127.0.0.1）、外部網址、或未經登記的 data: URL 一律拒絕。
 */
export function isAllowedInternalPageUrl(
  rawUrl: string,
  allowedInternalUrls: readonly string[],
): boolean {
  if (typeof rawUrl !== 'string' || !rawUrl.startsWith('data:text/html;')) return false;
  return allowedInternalUrls.includes(rawUrl);
}

/**
 * 用 Finder 顯示 .env；若 .env 尚未建立，先確保所在資料夾存在再打開資料夾。
 */
export async function revealEnvLocation(
  envFile: string,
  deps: {
    existsSync: (p: string) => boolean;
    mkdirSync: (p: string, opts: { recursive: boolean }) => unknown;
    showItemInFolder: (p: string) => void;
    openPath: (p: string) => Promise<string>;
  },
): Promise<void> {
  if (deps.existsSync(envFile)) {
    deps.showItemInFolder(envFile);
    return;
  }
  const dir = path.dirname(envFile);
  deps.mkdirSync(dir, { recursive: true });
  await deps.openPath(dir);
}

export interface ResetPasscodeHandlerDeps {
  getMode: () => DesktopMode;
  getAllowedInternalUrls: () => readonly string[];
  isAllowedInternalSenderId?: (senderId: number) => boolean;
  getEnvPaths: () => { envFile: string; exampleFile?: string };
  writePasscode?: (opts: { envPath: string; examplePath?: string; passcode: string }) => void;
  restartServer: () => Promise<{ ok: boolean; message?: string }>;
  closeDialog?: () => void;
  log?: (message: string) => void;
}

/** 由主行程綁定當前衝突頁及寫入目標，renderer 不傳設定鍵或路徑。 */
export interface PortConflictPage {
  url: string;
  senderId: number;
  isFree: (port: number) => Promise<boolean>;
  apply: (port: number) => Promise<void>;
}

interface PortRequest {
  senderUrl: string;
  senderId: number;
  args: unknown[];
}

export interface DesktopIpcDeps {
  getPortConflict?: () => PortConflictPage | null;
  getPort: () => number;
  showOpenDialog: (
    win: BrowserWindow | null,
    options: OpenDialogOptions,
  ) => Promise<{ canceled: boolean; filePaths: string[] }>;
  openPath: (targetPath: string) => Promise<string>;
  retryBrouterDownload?: () => Promise<BrouterDownloadIpcResult>;
  fsOps?: IpcFsOps;
  resetPasscode?: ResetPasscodeHandlerDeps;
}

export function createDesktopIpcHandlers(deps: DesktopIpcDeps) {
  const fsOps = deps.fsOps ?? defaultFsOps;

  function assertAllowedSender(senderUrl: string): void {
    if (!isAllowedLocalOrigin(senderUrl, deps.getPort())) {
      throw new Error('不允許的頁面來源');
    }
  }

  function assertAllowedInternalSender(senderUrl: string, senderId?: number): ResetPasscodeHandlerDeps {
    const internal = deps.resetPasscode;
    if (!internal || !isAllowedInternalPageUrl(senderUrl, internal.getAllowedInternalUrls())) {
      throw new Error('不允許的頁面來源');
    }
    if (internal.isAllowedInternalSenderId) {
      if (typeof senderId !== 'number' || !internal.isAllowedInternalSenderId(senderId)) {
        throw new Error('不允許的頁面來源');
      }
    }
    return internal;
  }

  function assertConflictPage(input: PortRequest): PortConflictPage {
    const page = deps.getPortConflict?.();
    if (!page || page.senderId !== input.senderId || !isAllowedInternalPageUrl(input.senderUrl, [page.url])) {
      throw new Error('不允許的頁面來源');
    }
    return page;
  }

  return {
    async findPort(input: PortRequest) {
      const page = assertConflictPage(input);
      if (input.args.length !== 0) throw new Error('不接受參數');
      return findFreePort(page.isFree);
    },

    async changePort(input: PortRequest) {
      const page = assertConflictPage(input);
      const [port] = input.args;
      if (input.args.length !== 1 || !isValidPort(port)) {
        return { ok: false, message: '請輸入 1024 到 65535 之間的整數。' };
      }
      if (!(await page.isFree(port))) {
        return { ok: false, message: '埠 ' + port + ' 已被佔用，請換一個埠號。' };
      }
      // 等待檢查時可能已關閉、重啟，或有另一筆送出先完成。
      if (assertConflictPage(input) !== page) throw new Error('狀態頁已過期');
      await page.apply(port);
      return { ok: true };
    },

    async pickFolder(input: {
      senderUrl: string;
      win: BrowserWindow | null;
      defaultPath?: unknown;
    }): Promise<string | null> {
      assertAllowedSender(input.senderUrl);
      const defaultPath = resolveDefaultFolderPath(input.defaultPath, fsOps);
      const options: OpenDialogOptions = {
        properties: ['openDirectory', 'createDirectory'],
        ...(defaultPath ? { defaultPath } : {}),
      };
      const result = await deps.showOpenDialog(input.win, options);
      if (result.canceled || result.filePaths.length === 0) return null;
      const chosen = result.filePaths[0];
      return chosen && path.isAbsolute(chosen) ? chosen : null;
    },

    async revealInFinder(input: {
      senderUrl: string;
      targetPath: unknown;
    }): Promise<boolean> {
      assertAllowedSender(input.senderUrl);
      const validPath = validateRevealFolderPath(input.targetPath, fsOps);
      if (!validPath) return false;
      const errorMessage = await deps.openPath(validPath);
      return errorMessage === '';
    },

    async retryBrouterDownload(input: { senderUrl: string }): Promise<BrouterDownloadIpcResult> {
      assertAllowedSender(input.senderUrl);
      if (!deps.retryBrouterDownload) {
        return { ok: false, message: '目前模式不支援在視窗內下載路網，請在終端機執行 npm run brouter:setup。' };
      }
      return deps.retryBrouterDownload();
    },

    async resetPasscode(input: {
      senderUrl: string;
      senderId?: number;
      payload: unknown;
    }): Promise<{ ok: boolean; message: string }> {
      const internal = assertAllowedInternalSender(input.senderUrl, input.senderId);

      const currentMode = internal.getMode();
      if (currentMode === 'attached') {
        return { ok: false, message: ATTACHED_RESET_MESSAGE };
      }
      if (currentMode === 'checking') {
        return { ok: false, message: '伺服器還在檢查中，請稍候再試' };
      }

      const body = typeof input.payload === 'object' && input.payload !== null
        ? (input.payload as { passcode?: unknown; confirm?: unknown })
        : {};
      const validation = validateNewPasscode(body.passcode, body.confirm);
      if (!validation.ok) {
        return { ok: false, message: validation.message };
      }

      const { envFile, exampleFile } = internal.getEnvPaths();
      const writeFn = internal.writePasscode ?? writeAdminPasscodeEnvFile;
      try {
        writeFn({
          envPath: envFile,
          ...(exampleFile ? { examplePath: exampleFile } : {}),
          passcode: validation.passcode,
        });
      } catch (err) {
        internal.log?.(`重設主辦人密碼寫檔失敗：${err instanceof Error ? err.message : String(err)}`);
        return { ok: false, message: '無法寫入設定檔（.env），請確認檔案權限' };
      }

      internal.log?.('已寫入新的主辦人密碼，正在重新啟動伺服器…');
      const restarted = await internal.restartServer();
      if (!restarted.ok) {
        return {
          ok: false,
          message: restarted.message ?? '密碼已寫入 .env，但伺服器重新啟動失敗，請查看主視窗錯誤說明',
        };
      }
      internal.log?.('已重設主辦人密碼並完成伺服器重新啟動');
      return { ok: true, message: RESET_SUCCESS_MESSAGE };
    },

    closeResetDialog(input: { senderUrl: string; senderId?: number }): void {
      const internal = assertAllowedInternalSender(input.senderUrl, input.senderId);
      internal.closeDialog?.();
    },
  };
}

export function registerDesktopIpc(ipcMain: IpcMain, deps: DesktopIpcDeps): void {
  const handlers = createDesktopIpcHandlers(deps);

  for (const [channel, handler] of [
    [IPC_FIND_PORT, handlers.findPort],
    [IPC_CHANGE_PORT, handlers.changePort],
  ] as const) {
    ipcMain.handle(channel, (event, ...args: unknown[]) => {
      if (!event.senderFrame || event.senderFrame !== event.sender.mainFrame) throw new Error('不允許的頁面來源');
      return handler({ senderUrl: event.senderFrame.url, senderId: event.sender.id, args });
    });
  }

  ipcMain.handle(IPC_PICK_FOLDER, (event, defaultPath: unknown) => {
    const senderUrl = event.senderFrame?.url ?? '';
    const win = BrowserWindow.fromWebContents(event.sender);
    return handlers.pickFolder({ senderUrl, win, defaultPath });
  });

  ipcMain.handle(IPC_REVEAL_IN_FINDER, (event, targetPath: unknown) => {
    const senderUrl = event.senderFrame?.url ?? '';
    return handlers.revealInFinder({ senderUrl, targetPath });
  });

  ipcMain.handle(IPC_RETRY_BROUTER_DOWNLOAD, (event) => {
    const senderUrl = event.senderFrame?.url ?? '';
    return handlers.retryBrouterDownload({ senderUrl });
  });

  ipcMain.handle(IPC_RESET_PASSCODE, (event, payload: unknown) => {
    const senderUrl = event.senderFrame?.url ?? '';
    return handlers.resetPasscode({ senderUrl, senderId: event.sender.id, payload });
  });

  ipcMain.handle(IPC_CLOSE_RESET_DIALOG, (event) => {
    const senderUrl = event.senderFrame?.url ?? '';
    handlers.closeResetDialog({ senderUrl, senderId: event.sender.id });
  });
}
