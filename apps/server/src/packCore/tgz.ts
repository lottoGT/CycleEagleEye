/**
 * 安全的 .tgz 解壓（不依賴外部套件，只給固定內容、已通過校驗碼的 npm 套件用）。
 * 只接受一般檔與資料夾：連結、裝置檔、pax／GNU 擴充標頭一律拒絕；路徑必須在指定的 prefix 底下且不可穿越。
 * 整包放記憶體（影片工具解開約 18 MB），超過 maxBytes 就失敗。
 */
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import zlib from 'node:zlib';
import { safeEntryPath } from './zip.js';

const gunzip = promisify(zlib.gunzip);
const BLOCK = 512;

export class TgzError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TgzError';
  }
}

function field(h: Buffer, start: number, length: number): string {
  const raw = h.subarray(start, start + length);
  const end = raw.indexOf(0);
  return raw.subarray(0, end < 0 ? length : end).toString('utf8');
}

/** 解到 destDir（不存在或空的）；回傳解出的檔案相對路徑。權限一律 0644，執行權限由呼叫端決定 */
export async function extractTgz(tgzFile: string, destDir: string, opts: { prefix: string; maxBytes: number }): Promise<string[]> {
  let tar: Buffer;
  try {
    tar = await gunzip(fs.readFileSync(tgzFile), { maxOutputLength: opts.maxBytes });
  } catch (err) {
    const tooBig = (err as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE';
    throw new TgzError(tooBig ? '壓縮檔解開後太大' : '壓縮檔損壞或不完整');
  }

  // 先全部檢查過一遍再寫檔
  const plan: { rel: string; data: Buffer }[] = [];
  const seen = new Set<string>();
  let offset = 0;
  let ended = false;
  while (offset + BLOCK <= tar.length) {
    const h = tar.subarray(offset, offset + BLOCK);
    if (h.every((b) => b === 0)) {
      ended = true;
      break;
    }
    const size = Number.parseInt(field(h, 124, 12).trim() || '0', 8);
    const type = field(h, 156, 1) || '0';
    const prefix = field(h, 345, 155);
    const name = prefix ? `${prefix}/${field(h, 0, 100)}` : field(h, 0, 100);
    if (type !== '0' && type !== '5') throw new TgzError(`壓縮檔裡有不允許的項目類型：${JSON.stringify(name.slice(0, 80))}`);
    if (!Number.isSafeInteger(size) || size < 0 || offset + BLOCK + size > tar.length) throw new TgzError('壓縮檔不完整');
    safeEntryPath(name);
    if (!name.startsWith(opts.prefix) && `${name}/` !== opts.prefix) throw new TgzError(`壓縮檔裡有預期以外的路徑：${JSON.stringify(name.slice(0, 80))}`);
    if (type === '0') {
      const rel = name.slice(opts.prefix.length);
      if (!rel || seen.has(rel)) throw new TgzError('壓縮檔裡有重複的項目');
      seen.add(rel);
      plan.push({ rel, data: tar.subarray(offset + BLOCK, offset + BLOCK + size) });
    }
    offset += BLOCK + Math.ceil(size / BLOCK) * BLOCK;
  }
  if (!ended) throw new TgzError('壓縮檔不完整（提早結束）');

  fs.mkdirSync(destDir, { recursive: true });
  if (fs.readdirSync(destDir).length > 0) throw new TgzError('解壓目的地不是空的');
  for (const { rel, data } of plan) {
    const target = path.join(destDir, ...rel.split('/'));
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, data, { flag: 'wx', mode: 0o644 });
  }
  return plan.map((p) => p.rel);
}
