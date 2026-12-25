/** 更新用的檔案操作：下載與驗證、判斷能不能就地替換、備份資料庫。不依賴 electron。 */
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { UpdateError } from './errors.js';

/** 下載前除了檔案本身另外保留的空間 */
const SPACE_MARGIN = 200 * 1024 * 1024;

export function freeBytesAt(dir: string): number {
  const s = fs.statfsSync(dir);
  return s.bavail * s.bsize;
}

export interface DownloadOptions {
  url: string;
  dest: string;
  size: number;
  sha256: string;
  fetch: (url: string, init: { signal: AbortSignal }) => Promise<Response>;
  signal: AbortSignal;
  freeBytes: (dir: string) => number;
  onProgress: (receivedBytes: number) => void;
}

/** 下載到 <dest>.part，大小與 SHA-256 都對了才改名成 dest；任何失敗都清掉半成品 */
export async function downloadDmg(o: DownloadOptions): Promise<void> {
  const need = o.size + SPACE_MARGIN;
  if (o.freeBytes(path.dirname(o.dest)) < need) {
    throw new UpdateError('硬碟空間不足，無法下載更新', `請清出至少 ${Math.ceil(need / 1024 / 1024)} MB 後再試`);
  }
  const part = `${o.dest}.part`;
  try {
    const res = await o.fetch(o.url, { signal: o.signal });
    if (!res.ok || !res.body) throw new UpdateError(`下載更新失敗（HTTP ${res.status}）`, '請稍後再試');
    const hash = createHash('sha256');
    let received = 0;
    const meter = new Transform({
      transform: (chunk: Buffer, _enc, cb) => {
        received += chunk.length;
        if (received > o.size) return cb(new UpdateError('下載的檔案大小和清單不符', '請稍後再試'));
        hash.update(chunk);
        o.onProgress(received);
        cb(null, chunk);
      },
    });
    await pipeline(
      Readable.fromWeb(res.body as import('node:stream/web').ReadableStream<Uint8Array>),
      meter,
      fs.createWriteStream(part),
      { signal: o.signal },
    );
    if (received !== o.size) throw new UpdateError('下載的檔案大小和清單不符（可能中途斷線）', '請確認網路後再試');
    if (hash.digest('hex') !== o.sha256) throw new UpdateError('下載的檔案校驗失敗（SHA-256 不符）', '請稍後再試');
    fs.renameSync(part, o.dest);
  } catch (err) {
    fs.rmSync(part, { force: true });
    throw err;
  }
}

export function appPathFromExecPath(execPath: string): string | null {
  const m = /^(.*\.app)\/Contents\/MacOS\/[^/]+$/.exec(execPath);
  return m ? m[1]! : null;
}

/** 能不能把新版換到目前 .app 的位置。實際建一個檔測試可寫（唯讀磁碟映像也會在這裡失敗） */
export function checkReplaceable(appPath: string): { ok: true } | { ok: false; reason: string } {
  if (appPath.includes('/AppTranslocation/')) {
    return { ok: false, reason: 'macOS 目前是從暫時位置執行這個程式（還沒移到「應用程式」）' };
  }
  const parent = path.dirname(appPath);
  const probe = path.join(parent, `.cgel-probe-${randomBytes(6).toString('hex')}`);
  try {
    fs.accessSync(appPath, fs.constants.W_OK);
    fs.writeFileSync(probe, '', { flag: 'wx' });
    fs.rmSync(probe);
    return { ok: true };
  } catch {
    return { ok: false, reason: `沒有權限寫入「${parent}」` };
  }
}

const BACKUP_DIR_RE = /^db-(\d+)$/;

/**
 * 把 dataDir 根層的 *.sqlite（含 -wal、-shm）複製到 <backupRoot>/db-<時間>，只保留最近 2 份。
 * 要在 server 停掉之後呼叫。回傳新備份的路徑。
 */
export function backupDatabases(dataDir: string, backupRoot: string, now: number): string {
  const dest = path.join(backupRoot, `db-${now}`);
  fs.mkdirSync(dest, { recursive: true });
  const names = fs.existsSync(dataDir) ? fs.readdirSync(dataDir) : [];
  for (const name of names) {
    if (/\.sqlite(-wal|-shm)?$/.test(name) && fs.statSync(path.join(dataDir, name)).isFile()) {
      fs.copyFileSync(path.join(dataDir, name), path.join(dest, name));
    }
  }
  const old = fs
    .readdirSync(backupRoot)
    .filter((n) => BACKUP_DIR_RE.test(n))
    .sort((a, b) => Number(BACKUP_DIR_RE.exec(b)![1]) - Number(BACKUP_DIR_RE.exec(a)![1]))
    .slice(2);
  for (const name of old) fs.rmSync(path.join(backupRoot, name), { recursive: true, force: true });
  return dest;
}
