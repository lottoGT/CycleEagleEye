/**
 * 安全的 zip 解壓（不依賴外部套件，只支援 stored 與 deflate、不支援 zip64 與加密）。
 *
 * 防護：
 * - zip slip：拒絕絕對路徑、`..`、反斜線、NUL、空白段，且最後解出的路徑必須在目標資料夾內
 * - 不解出 symlink、硬連結、裝置檔（unix 模式的檔案型態只允許一般檔與資料夾）
 * - 同一個路徑重複出現、檔案與資料夾同名都拒絕
 * - 解壓大小上限（防 zip bomb），實際解出的大小與 CRC32 必須和 zip 記載的一致
 * - 以 'wx' 建檔，不覆寫既有檔案
 * 失敗時丟 ZipError（message 是給人看的原因）；呼叫端負責清掉目標資料夾。
 */
import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import zlib from 'node:zlib';

export class ZipError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ZipError';
  }
}

export interface ZipEntry {
  name: string;
  isDirectory: boolean;
  method: 0 | 8;
  crc32: number;
  compressedSize: number;
  size: number;
  localOffset: number;
  /** unix 權限位元（0o777 的部分）；zip 不是在 unix 上建的就是 null */
  mode: number | null;
}

const EOCD_SIG = 0x06054b50;
const CEN_SIG = 0x02014b50;
const LOC_SIG = 0x04034b50;
const S_IFMT = 0o170000;
const S_IFREG = 0o100000;
const S_IFDIR = 0o040000;
const MAX_ENTRIES = 60_000;
/** 解壓後總大小上限：套件約 300 MB，留 2 GB 的餘裕但擋掉 zip bomb */
export const ZIP_MAX_TOTAL_BYTES = 2 * 1024 * 1024 * 1024;

/** 把 zip 內的名稱轉成安全的相對路徑片段；不安全就丟錯 */
export function safeEntryPath(name: string): string[] {
  if (name === '' || name.includes('\0') || name.includes('\\') || name.startsWith('/') || /^[a-zA-Z]:/.test(name)) {
    throw new ZipError(`壓縮檔裡有不安全的路徑：${JSON.stringify(name.slice(0, 80))}`);
  }
  const segs = name.endsWith('/') ? name.slice(0, -1).split('/') : name.split('/');
  for (const seg of segs) {
    if (seg === '' || seg === '.' || seg === '..') {
      throw new ZipError(`壓縮檔裡有不安全的路徑：${JSON.stringify(name.slice(0, 80))}`);
    }
  }
  return segs;
}

async function readAt(fh: fs.promises.FileHandle, position: number, length: number): Promise<Buffer> {
  const buf = Buffer.alloc(length);
  let done = 0;
  while (done < length) {
    const { bytesRead } = await fh.read(buf, done, length - done, position + done);
    if (bytesRead === 0) throw new ZipError('壓縮檔不完整（提早結束）');
    done += bytesRead;
  }
  return buf;
}

/** 讀中央目錄 */
export async function readZipEntries(zipFile: string): Promise<ZipEntry[]> {
  const fh = await fs.promises.open(zipFile, 'r');
  try {
    const { size } = await fh.stat();
    if (size < 22) throw new ZipError('不是有效的壓縮檔');
    const tailLen = Math.min(size, 22 + 0xffff);
    const tail = await readAt(fh, size - tailLen, tailLen);
    let eocd = -1;
    for (let i = tail.length - 22; i >= 0; i--) {
      if (tail.readUInt32LE(i) === EOCD_SIG) {
        eocd = i;
        break;
      }
    }
    if (eocd < 0) throw new ZipError('不是有效的壓縮檔');
    const total = tail.readUInt16LE(eocd + 10);
    const cdSize = tail.readUInt32LE(eocd + 12);
    const cdOffset = tail.readUInt32LE(eocd + 16);
    if (total === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) throw new ZipError('不支援 zip64 格式的壓縮檔');
    if (total > MAX_ENTRIES) throw new ZipError('壓縮檔裡的檔案太多');
    if (cdOffset + cdSize > size) throw new ZipError('壓縮檔的目錄損壞');
    const cd = await readAt(fh, cdOffset, cdSize);
    const entries: ZipEntry[] = [];
    let p = 0;
    for (let i = 0; i < total; i++) {
      if (p + 46 > cd.length || cd.readUInt32LE(p) !== CEN_SIG) throw new ZipError('壓縮檔的目錄損壞');
      const madeBy = cd.readUInt16LE(p + 4);
      const flags = cd.readUInt16LE(p + 8);
      const method = cd.readUInt16LE(p + 10);
      const crc32 = cd.readUInt32LE(p + 16);
      const compressedSize = cd.readUInt32LE(p + 20);
      const uncompressedSize = cd.readUInt32LE(p + 24);
      const nameLen = cd.readUInt16LE(p + 28);
      const extraLen = cd.readUInt16LE(p + 30);
      const commentLen = cd.readUInt16LE(p + 32);
      const externalAttr = cd.readUInt32LE(p + 38);
      const localOffset = cd.readUInt32LE(p + 42);
      const name = cd.subarray(p + 46, p + 46 + nameLen).toString('utf8');
      p += 46 + nameLen + extraLen + commentLen;
      if (p > cd.length) throw new ZipError('壓縮檔的目錄損壞');
      if (flags & 1) throw new ZipError('不支援加密的壓縮檔');
      if (method !== 0 && method !== 8) throw new ZipError(`不支援的壓縮方式（${method}）`);
      if (compressedSize === 0xffffffff || uncompressedSize === 0xffffffff || localOffset === 0xffffffff) {
        throw new ZipError('不支援 zip64 格式的壓縮檔');
      }
      const isUnix = madeBy >> 8 === 3;
      const unixMode = isUnix ? (externalAttr >>> 16) & 0xffff : 0;
      const fileType = unixMode & S_IFMT;
      if (isUnix && fileType !== 0 && fileType !== S_IFREG && fileType !== S_IFDIR) {
        throw new ZipError(`壓縮檔裡有不允許的項目類型（符號連結或特殊檔）：${JSON.stringify(name.slice(0, 80))}`);
      }
      const isDirectory = name.endsWith('/') || fileType === S_IFDIR;
      entries.push({
        name,
        isDirectory,
        method: method as 0 | 8,
        crc32,
        compressedSize,
        size: uncompressedSize,
        localOffset,
        mode: isUnix && unixMode !== 0 ? unixMode & 0o777 : null,
      });
    }
    return entries;
  } finally {
    await fh.close();
  }
}

/** 逐段計算 CRC32 並計數的透通 Transform */
class Verify extends Transform {
  crc = 0;
  bytes = 0;
  constructor(private readonly limit: number) {
    super();
  }
  override _transform(chunk: Buffer, _enc: BufferEncoding, cb: (err?: Error | null, data?: Buffer) => void): void {
    this.bytes += chunk.length;
    if (this.bytes > this.limit) {
      cb(new ZipError('壓縮檔解開後的大小與記載不符'));
      return;
    }
    this.crc = zlib.crc32(chunk, this.crc);
    cb(null, chunk);
  }
}

export interface ExtractOptions {
  signal?: AbortSignal;
  maxTotalBytes?: number;
  onProgress?: (doneBytes: number, totalBytes: number) => void;
}

/**
 * 把 zip 解到 destDir（必須是空的或不存在）。回傳解出的檔案相對路徑（不含資料夾）。
 */
export async function extractZip(zipFile: string, destDir: string, opts: ExtractOptions = {}): Promise<string[]> {
  const entries = await readZipEntries(zipFile);
  const maxTotal = opts.maxTotalBytes ?? ZIP_MAX_TOTAL_BYTES;
  const root = path.resolve(destDir);
  fs.mkdirSync(root, { recursive: true });
  if (fs.readdirSync(root).length > 0) throw new ZipError('解壓目的地不是空的');

  // 先全部檢查過一遍再動手，不安全的壓縮檔不會留下半成品
  const seen = new Map<string, 'file' | 'dir'>();
  let totalSize = 0;
  const plan: { entry: ZipEntry; segs: string[]; target: string }[] = [];
  for (const entry of entries) {
    const segs = safeEntryPath(entry.name);
    const target = path.resolve(root, ...segs);
    if (target !== root && !target.startsWith(root + path.sep)) {
      throw new ZipError(`壓縮檔裡有不安全的路徑：${JSON.stringify(entry.name.slice(0, 80))}`);
    }
    const key = segs.join('/');
    const kind = entry.isDirectory ? 'dir' : 'file';
    const prev = seen.get(key);
    if (prev && (prev === 'file' || kind === 'file')) throw new ZipError(`壓縮檔裡有重複的項目：${JSON.stringify(key.slice(0, 80))}`);
    seen.set(key, kind);
    totalSize += entry.size;
    if (totalSize > maxTotal) throw new ZipError('壓縮檔解開後太大');
    plan.push({ entry, segs, target });
  }
  for (const key of seen.keys()) {
    const parts = key.split('/');
    for (let i = 1; i < parts.length; i++) {
      if (seen.get(parts.slice(0, i).join('/')) === 'file') throw new ZipError('壓縮檔裡有檔案與資料夾同名');
    }
  }

  const fh = await fs.promises.open(zipFile, 'r');
  const files: string[] = [];
  let done = 0;
  try {
    for (const { entry, segs, target } of plan) {
      opts.signal?.throwIfAborted();
      if (entry.isDirectory) {
        fs.mkdirSync(target, { recursive: true });
        continue;
      }
      fs.mkdirSync(path.dirname(target), { recursive: true });
      const local = await readAt(fh, entry.localOffset, 30);
      if (local.readUInt32LE(0) !== LOC_SIG) throw new ZipError('壓縮檔的檔案標頭損壞');
      const exec = entry.mode !== null && (entry.mode & 0o111) !== 0;
      if (entry.method === 0 && entry.size === 0) {
        if (entry.crc32 !== 0) throw new ZipError('壓縮檔內容損壞（CRC 不符）');
        fs.writeFileSync(target, '', { flag: 'wx' });
      } else {
        if (entry.compressedSize === 0) throw new ZipError('壓縮檔的檔案標頭損壞');
        const dataStart = entry.localOffset + 30 + local.readUInt16LE(26) + local.readUInt16LE(28);
        const raw = fs.createReadStream(zipFile, { start: dataStart, end: dataStart + entry.compressedSize - 1 });
        const verify = new Verify(entry.size);
        const out = fs.createWriteStream(target, { flags: 'wx', mode: exec ? 0o755 : 0o644 });
        if (entry.method === 8) await pipeline(raw, zlib.createInflateRaw(), verify, out, { signal: opts.signal });
        else await pipeline(raw, verify, out, { signal: opts.signal });
        if (verify.bytes !== entry.size) throw new ZipError('壓縮檔解開後的大小與記載不符');
        if (verify.crc >>> 0 !== entry.crc32) throw new ZipError(`壓縮檔內容損壞（CRC 不符）：${JSON.stringify(segs.join('/').slice(0, 80))}`);
      }
      fs.chmodSync(target, exec ? 0o755 : 0o644);
      files.push(segs.join('/'));
      done += entry.size;
      opts.onProgress?.(done, totalSize);
    }
  } finally {
    await fh.close();
  }
  return files;
}
