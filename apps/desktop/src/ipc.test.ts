import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createDesktopIpcHandlers,
  isAllowedInternalPageUrl,
  resolveDefaultFolderPath,
  revealEnvLocation,
  validateRevealFolderPath,
} from './ipc.js';
import { ATTACHED_RESET_MESSAGE, RESET_SUCCESS_MESSAGE } from './resetDialogPage.js';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cgel-desktop-ipc-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('resolveDefaultFolderPath', () => {
  it('已存在的資料夾回傳解析後路徑，尚未建立的子目錄往回找最近存在的父資料夾', () => {
    const root = makeTempDir();
    const existing = path.join(root, 'existing');
    fs.mkdirSync(existing);

    expect(resolveDefaultFolderPath(existing)).toBe(existing);
    expect(resolveDefaultFolderPath(path.join(existing, 'missing', 'child'))).toBe(existing);
  });

  it('非字串、相對路徑、含 .. 或 NUL 字元時回傳 undefined', () => {
    expect(resolveDefaultFolderPath(undefined)).toBeUndefined();
    expect(resolveDefaultFolderPath(123)).toBeUndefined();
    expect(resolveDefaultFolderPath('')).toBeUndefined();
    expect(resolveDefaultFolderPath('data/recap/videos')).toBeUndefined();
    expect(resolveDefaultFolderPath('/tmp/../etc')).toBeUndefined();
    expect(resolveDefaultFolderPath('/tmp/abc\0def')).toBeUndefined();
  });
});

describe('validateRevealFolderPath', () => {
  it('只接受存在且為資料夾的絕對路徑', () => {
    const root = makeTempDir();
    const file = path.join(root, 'note.txt');
    fs.writeFileSync(file, 'hi');

    expect(validateRevealFolderPath(root)).toBe(root);
    expect(validateRevealFolderPath(file)).toBeNull();
    expect(validateRevealFolderPath(path.join(root, 'not-found'))).toBeNull();
    expect(validateRevealFolderPath('relative/dir')).toBeNull();
    expect(validateRevealFolderPath(`${root}/../${path.basename(root)}`)).toBeNull();
    expect(validateRevealFolderPath(`${root}\0`)).toBeNull();
    expect(validateRevealFolderPath(null)).toBeNull();
  });
});

describe('createDesktopIpcHandlers', () => {
  it('只允許本機 server origin 呼叫，拒絕其他埠、外部網址與 data URL', async () => {
    const root = makeTempDir();
    const showOpenDialog = vi.fn().mockResolvedValue({ canceled: false, filePaths: [root] });
    const openPath = vi.fn().mockResolvedValue('');
    const retryBrouterDownload = vi.fn().mockResolvedValue({ ok: true });
    const handlers = createDesktopIpcHandlers({
      getPort: () => 3750,
      showOpenDialog,
      openPath,
      retryBrouterDownload,
    });

    for (const badOrigin of [
      '',
      'data:text/html,<h1>status</h1>',
      'file:///etc/passwd',
      'https://127.0.0.1:3750/host/settings',
      'https://host.tail123.ts.net/host/setup',
      'http://127.0.0.1:3300/host/settings',
      'http://example.com:3750/host/settings',
      'http://localhost.evil.com:3750/host/settings',
    ]) {
      await expect(
        handlers.pickFolder({ senderUrl: badOrigin, win: null }),
      ).rejects.toThrow('不允許的頁面來源');
      await expect(
        handlers.revealInFinder({ senderUrl: badOrigin, targetPath: root }),
      ).rejects.toThrow('不允許的頁面來源');
      await expect(
        handlers.retryBrouterDownload({ senderUrl: badOrigin }),
      ).rejects.toThrow('不允許的頁面來源');
    }

    expect(showOpenDialog).not.toHaveBeenCalled();
    expect(openPath).not.toHaveBeenCalled();
    expect(retryBrouterDownload).not.toHaveBeenCalled();
  });

  it('retryBrouterDownload 允許本機 127.0.0.1 與 localhost 呼叫，未掛載時回傳終端機指引', async () => {
    const retryBrouterDownload = vi.fn().mockResolvedValue({ ok: true });
    const handlers = createDesktopIpcHandlers({
      getPort: () => 3750,
      showOpenDialog: vi.fn(),
      openPath: vi.fn(),
      retryBrouterDownload,
    });

    await expect(
      handlers.retryBrouterDownload({ senderUrl: 'http://127.0.0.1:3750/host/setup' }),
    ).resolves.toEqual({ ok: true });
    await expect(
      handlers.retryBrouterDownload({ senderUrl: 'http://localhost:3750/host' }),
    ).resolves.toEqual({ ok: true });
    expect(retryBrouterDownload).toHaveBeenCalledTimes(2);

    const noDownloadHandlers = createDesktopIpcHandlers({
      getPort: () => 3750,
      showOpenDialog: vi.fn(),
      openPath: vi.fn(),
    });
    const fallback = await noDownloadHandlers.retryBrouterDownload({
      senderUrl: 'http://127.0.0.1:3750/host/setup',
    });
    expect(fallback.ok).toBe(false);
    expect(fallback.message).toContain('npm run brouter:setup');
  });

  it('pickFolder 使用 openDirectory 與 createDirectory，取消回傳 null，選取回傳絕對路徑', async () => {
    const root = makeTempDir();
    const picked = path.join(root, 'picked');
    fs.mkdirSync(picked);

    const showOpenDialog = vi
      .fn()
      .mockResolvedValueOnce({ canceled: false, filePaths: [picked] })
      .mockResolvedValueOnce({ canceled: true, filePaths: [] });
    const openPath = vi.fn().mockResolvedValue('');
    const handlers = createDesktopIpcHandlers({
      getPort: () => 3750,
      showOpenDialog,
      openPath,
    });

    const res1 = await handlers.pickFolder({
      senderUrl: 'http://127.0.0.1:3750/host/settings',
      win: null,
      defaultPath: path.join(root, 'future-folder'),
    });
    expect(res1).toBe(picked);
    expect(showOpenDialog).toHaveBeenNthCalledWith(1, null, {
      properties: ['openDirectory', 'createDirectory'],
      defaultPath: root,
    });

    const res2 = await handlers.pickFolder({
      senderUrl: 'http://localhost:3750/host/settings',
      win: null,
    });
    expect(res2).toBeNull();
  });

  it('revealInFinder 路徑無效或不存在時不呼叫 shell.openPath，有效資料夾才打開', async () => {
    const root = makeTempDir();
    const openPath = vi.fn().mockResolvedValue('');
    const handlers = createDesktopIpcHandlers({
      getPort: () => 3750,
      showOpenDialog: vi.fn(),
      openPath,
    });

    await expect(
      handlers.revealInFinder({
        senderUrl: 'http://127.0.0.1:3750/host/settings',
        targetPath: 'relative/path',
      }),
    ).resolves.toBe(false);
    await expect(
      handlers.revealInFinder({
        senderUrl: 'http://127.0.0.1:3750/host/settings',
        targetPath: path.join(root, 'missing'),
      }),
    ).resolves.toBe(false);
    expect(openPath).not.toHaveBeenCalled();

    await expect(
      handlers.revealInFinder({
        senderUrl: 'http://127.0.0.1:3750/host/settings',
        targetPath: root,
      }),
    ).resolves.toBe(true);
    expect(openPath).toHaveBeenCalledTimes(1);
    expect(openPath).toHaveBeenCalledWith(root);
  });
});

describe('resetPasscode IPC 與來源檢查', () => {
  const DIALOG_URL = 'data:text/html;charset=utf-8;base64,dGVzdA==';

  it('isAllowedInternalPageUrl 只允許主行程登記過的 data:text/html; URL', () => {
    expect(isAllowedInternalPageUrl(DIALOG_URL, [DIALOG_URL])).toBe(true);
    expect(isAllowedInternalPageUrl('data:text/html;charset=utf-8;base64,Zm9yZ2Vk', [DIALOG_URL])).toBe(false);
    expect(isAllowedInternalPageUrl('http://127.0.0.1:3750/host', [DIALOG_URL])).toBe(false);
    expect(isAllowedInternalPageUrl('file:///tmp/x.html', [DIALOG_URL])).toBe(false);
  });

  it('拒絕來自網頁內容（dashboard）、外部網址、未登記 data URL 與未授權 senderId 的呼叫', async () => {
    const writePasscode = vi.fn();
    const restartServer = vi.fn().mockResolvedValue({ ok: true });
    const closeDialog = vi.fn();
    const handlers = createDesktopIpcHandlers({
      getPort: () => 3750,
      showOpenDialog: vi.fn(),
      openPath: vi.fn(),
      resetPasscode: {
        getMode: () => 'managed',
        getAllowedInternalUrls: () => [DIALOG_URL],
        isAllowedInternalSenderId: (id) => id === 42,
        getEnvPaths: () => ({ envFile: '/tmp/userData/.env' }),
        writePasscode,
        restartServer,
        closeDialog,
      },
    });

    for (const badSender of [
      { url: 'http://127.0.0.1:3750/host', id: 42 },
      { url: 'http://localhost:3750/host/settings', id: 42 },
      { url: 'https://example.com', id: 42 },
      { url: 'file:///etc/passwd', id: 42 },
      { url: '', id: 42 },
      { url: 'data:text/html;charset=utf-8;base64,Zm9yZ2Vk', id: 42 },
      { url: DIALOG_URL, id: 999 },
    ]) {
      await expect(
        handlers.resetPasscode({
          senderUrl: badSender.url,
          senderId: badSender.id,
          payload: { passcode: 'newpass123', confirm: 'newpass123' },
        }),
      ).rejects.toThrow('不允許的頁面來源');

      expect(() =>
        handlers.closeResetDialog({ senderUrl: badSender.url, senderId: badSender.id }),
      ).toThrow('不允許的頁面來源');
    }

    expect(writePasscode).not.toHaveBeenCalled();
    expect(restartServer).not.toHaveBeenCalled();
    expect(closeDialog).not.toHaveBeenCalled();
  });

  it('attached 模式不寫檔也不重啟，回傳外部 server 提示', async () => {
    const writePasscode = vi.fn();
    const restartServer = vi.fn().mockResolvedValue({ ok: true });
    const handlers = createDesktopIpcHandlers({
      getPort: () => 3750,
      showOpenDialog: vi.fn(),
      openPath: vi.fn(),
      resetPasscode: {
        getMode: () => 'attached',
        getAllowedInternalUrls: () => [DIALOG_URL],
        isAllowedInternalSenderId: (id) => id === 10,
        getEnvPaths: () => ({ envFile: '/tmp/userData/.env' }),
        writePasscode,
        restartServer,
      },
    });

    const res = await handlers.resetPasscode({
      senderUrl: DIALOG_URL,
      senderId: 10,
      payload: { passcode: 'newpass123', confirm: 'newpass123' },
    });

    expect(res).toEqual({ ok: false, message: ATTACHED_RESET_MESSAGE });
    expect(writePasscode).not.toHaveBeenCalled();
    expect(restartServer).not.toHaveBeenCalled();
  });

  it('密碼太短或兩次不一致時拒絕且不寫檔，合法時寫入 .env、重啟 server 且 log 不含密碼', async () => {
    const root = makeTempDir();
    const envPath = path.join(root, '.env');
    fs.writeFileSync(envPath, '# keep comment\nPORT=3750\nADMIN_PASSCODE=oldpass123\n', 'utf8');

    const restartServer = vi.fn().mockResolvedValue({ ok: true });
    const logs: string[] = [];
    const handlers = createDesktopIpcHandlers({
      getPort: () => 3750,
      showOpenDialog: vi.fn(),
      openPath: vi.fn(),
      resetPasscode: {
        getMode: () => 'managed',
        getAllowedInternalUrls: () => [DIALOG_URL],
        isAllowedInternalSenderId: (id) => id === 7,
        getEnvPaths: () => ({ envFile: envPath }),
        restartServer,
        log: (msg) => logs.push(msg),
      },
    });

    const tooShort = await handlers.resetPasscode({
      senderUrl: DIALOG_URL,
      senderId: 7,
      payload: { passcode: '1234567', confirm: '1234567' },
    });
    expect(tooShort.ok).toBe(false);
    expect(restartServer).not.toHaveBeenCalled();

    const mismatch = await handlers.resetPasscode({
      senderUrl: DIALOG_URL,
      senderId: 7,
      payload: { passcode: 'validpass1', confirm: 'validpass2' },
    });
    expect(mismatch.ok).toBe(false);
    expect(restartServer).not.toHaveBeenCalled();
    expect(fs.readFileSync(envPath, 'utf8')).toContain('ADMIN_PASSCODE=oldpass123');

    const secret = 'SuperSecretPass99';
    const okRes = await handlers.resetPasscode({
      senderUrl: DIALOG_URL,
      senderId: 7,
      payload: { passcode: `  ${secret}  `, confirm: secret },
    });
    expect(okRes).toEqual({ ok: true, message: RESET_SUCCESS_MESSAGE });
    expect(restartServer).toHaveBeenCalledTimes(1);
    expect(fs.readFileSync(envPath, 'utf8')).toBe(
      `# keep comment\nPORT=3750\nADMIN_PASSCODE=${secret}\n`,
    );
    expect(logs.join('\n')).not.toContain(secret);
  });

  it('revealEnvLocation：.env 存在時用 showItemInFolder，不存在時建立資料夾並用 openPath', async () => {
    const root = makeTempDir();
    const existingEnv = path.join(root, '.env');
    fs.writeFileSync(existingEnv, 'PORT=3300\n', 'utf8');

    const showItemInFolder = vi.fn();
    const openPath = vi.fn().mockResolvedValue('');
    await revealEnvLocation(existingEnv, {
      existsSync: fs.existsSync,
      mkdirSync: fs.mkdirSync,
      showItemInFolder,
      openPath,
    });
    expect(showItemInFolder).toHaveBeenCalledWith(existingEnv);
    expect(openPath).not.toHaveBeenCalled();

    const missingDir = path.join(root, 'fresh-user-data');
    const missingEnv = path.join(missingDir, '.env');
    showItemInFolder.mockClear();
    await revealEnvLocation(missingEnv, {
      existsSync: fs.existsSync,
      mkdirSync: fs.mkdirSync,
      showItemInFolder,
      openPath,
    });
    expect(showItemInFolder).not.toHaveBeenCalled();
    expect(fs.existsSync(missingDir)).toBe(true);
    expect(openPath).toHaveBeenCalledWith(missingDir);
  });
});

describe('改埠 IPC', () => {
  const senderUrl = 'data:text/html;charset=utf-8;base64,abc';
  const sender = { senderId: 42, senderUrl };
  function setupConflict() {
    const apply = vi.fn(async (_port: number) => {});
    const isFree = vi.fn(async (port: number) => port !== 3900);
    const page = { url: senderUrl, senderId: 42, apply, isFree };
    const getPortConflict = vi.fn<() => typeof page | null>(() => page);
    const handlers = createDesktopIpcHandlers({
      getPort: () => 3900, getPortConflict, showOpenDialog: vi.fn(), openPath: vi.fn(),
    });
    return { ...handlers, getPortConflict, apply, isFree };
  }

  it('只接受目前衝突狀態頁的 URL 和 webContents ID', async () => {
    const h = setupConflict();
    for (const bad of [
      { ...sender, senderUrl: 'http://127.0.0.1:3900' },
      { ...sender, senderUrl: senderUrl + 'other' },
      { ...sender, senderId: 7 },
    ]) {
      await expect(h.findPort({ ...bad, args: [] })).rejects.toThrow('不允許');
      await expect(h.changePort({ ...bad, args: [3901] })).rejects.toThrow('不允許');
    }
    expect(h.isFree).not.toHaveBeenCalled();
    expect(h.apply).not.toHaveBeenCalled();
  });

  it('不接受路徑、鍵名、額外參數或非整數，且寫入前會再試埠', async () => {
    const h = setupConflict();
    await expect(h.findPort({ ...sender, args: [3901] })).rejects.toThrow('不接受');
    for (const args of [[], ['3901'], [{ port: 3901 }], [3901, 'PORT'], [3901, '/tmp'], [3901.5], [65536]]) {
      expect(await h.changePort({ ...sender, args })).toMatchObject({ ok: false });
    }
    expect(h.isFree).not.toHaveBeenCalled();
    expect(await h.findPort({ ...sender, args: [] })).toBe(3301);
    expect(await h.changePort({ ...sender, args: [3900] })).toMatchObject({ ok: false });
    expect(h.apply).not.toHaveBeenCalled();
    expect(await h.changePort({ ...sender, args: [3901] })).toEqual({ ok: true });
    expect(h.apply).toHaveBeenCalledWith(3901);
  });

  it('等候埠號檢查時頁面失效就不再寫入', async () => {
    const h = setupConflict();
    const pending = h.changePort({ ...sender, args: [3901] });
    h.getPortConflict.mockReturnValue(null);
    await expect(pending).rejects.toThrow('不允許');
    expect(h.apply).not.toHaveBeenCalled();
  });
});
