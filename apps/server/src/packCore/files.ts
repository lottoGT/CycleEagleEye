/** 各種資料包（影片製作套件、離線地圖資料包）共用的檔案工具 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';

/** 串流算 SHA256（資料庫檔幾百 MB，不能整包吃進記憶體） */
export async function sha256File(file: string): Promise<string> {
  const h = createHash('sha256');
  await pipeline(fs.createReadStream(file), h);
  return h.digest('hex');
}

/** 遞歸列出 dir 下所有檔案的相對路徑；不允許符號連結與特殊檔案 */
export function listFilesRel(dir: string, base = dir, label = '套件', out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isSymbolicLink()) throw new Error(`${label}裡不可有符號連結：${path.relative(base, p)}`);
    if (e.isDirectory()) listFilesRel(p, base, label, out);
    else if (e.isFile()) out.push(path.relative(base, p).split(path.sep).join('/'));
    else throw new Error(`${label}裡有不支援的項目：${path.relative(base, p)}`);
  }
  return out;
}
