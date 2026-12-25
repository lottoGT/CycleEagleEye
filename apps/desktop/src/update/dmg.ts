/**
 * 掛載下載好的 dmg（唯讀、不顯示）、確認裡面是正確版本且簽章完整的程式，需要時用 ditto 複製出來。
 * 外部指令一律用引數陣列執行。
 */
import fs from 'node:fs';
import path from 'node:path';
import { UpdateError } from './errors.js';

export type RunFn = (command: string, args: string[]) => Promise<string>;

const APP_IN_DMG = 'CycleEagleEye.app';
const BAD_DMG = '安裝映像檔的內容不對，已拒絕';
const LATER = '目前版本照常可用，請稍後再試';

export interface ExtractOptions {
  dmg: string;
  /** 掛載點（會建立，結束後移除） */
  mountDir: string;
  appId: string;
  version: string;
  run: RunFn;
  /** 不給就只驗證不複製 */
  copyTo?: string;
  freeBytes: (dir: string) => number;
  signal?: AbortSignal;
}

/** 回傳新版的執行檔名稱 */
async function verifyApp(app: string, o: ExtractOptions): Promise<string> {
  const st = fs.lstatSync(app, { throwIfNoEntry: false });
  if (!st?.isDirectory()) throw new UpdateError(`${BAD_DMG}（找不到程式）`, LATER);
  let info: Record<string, unknown>;
  try {
    info = JSON.parse(
      await o.run('/usr/bin/plutil', ['-convert', 'json', '-o', '-', '--', path.join(app, 'Contents/Info.plist')]),
    ) as Record<string, unknown>;
  } catch {
    throw new UpdateError(`${BAD_DMG}（讀不到程式資訊）`, LATER);
  }
  const exe = info['CFBundleExecutable'];
  if (info['CFBundleIdentifier'] !== o.appId) throw new UpdateError(`${BAD_DMG}（不是這個程式）`, LATER);
  if (info['CFBundleShortVersionString'] !== o.version) throw new UpdateError(`${BAD_DMG}（版本和清單不符）`, LATER);
  if (typeof exe !== 'string' || !/^[\w][\w .-]*$/.test(exe)) throw new UpdateError(`${BAD_DMG}（執行檔名稱異常）`, LATER);
  try {
    await o.run('/usr/bin/codesign', ['--verify', '--deep', '--strict', app]);
  } catch {
    throw new UpdateError(`${BAD_DMG}（程式簽章檢查沒過）`, LATER);
  }
  return exe;
}

export async function extractApp(o: ExtractOptions): Promise<string> {
  fs.mkdirSync(o.mountDir, { recursive: true });
  try {
    await o.run('/usr/bin/hdiutil', [
      'attach', '-readonly', '-nobrowse', '-noautoopen', '-mountpoint', o.mountDir, o.dmg,
    ]);
  } catch {
    fs.rmdirSync(o.mountDir);
    throw new UpdateError('打不開下載的安裝映像檔', LATER);
  }
  try {
    const source = path.join(o.mountDir, APP_IN_DMG);
    const exe = await verifyApp(source, o);
    if (o.copyTo === undefined) return exe;
    o.signal?.throwIfAborted();
    const kb = Number((await o.run('/usr/bin/du', ['-sk', source])).split(/\s/)[0]);
    const need = kb * 1024 + 200 * 1024 * 1024;
    if (!(o.freeBytes(path.dirname(o.copyTo)) >= need)) {
      throw new UpdateError('硬碟空間不足，無法放入新版', `請清出至少 ${Math.ceil(need / 1024 / 1024)} MB 後再試`);
    }
    await o.run('/usr/bin/ditto', [source, o.copyTo]);
    o.signal?.throwIfAborted();
    // 複製出來的那份再驗一次：之後實際執行的是它
    return await verifyApp(o.copyTo, o);
  } finally {
    await o
      .run('/usr/bin/hdiutil', ['detach', o.mountDir])
      .catch(() => o.run('/usr/bin/hdiutil', ['detach', o.mountDir, '-force']))
      .catch(() => {});
    try {
      fs.rmdirSync(o.mountDir);
    } catch {
      // 卸載失敗時掛載點還有內容，不能硬刪
    }
  }
}
