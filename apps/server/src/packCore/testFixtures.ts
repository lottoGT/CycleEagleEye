/** 資料包測試共用：小型 zip 寫入器（可造出惡意項目）、本機假下載 server。只給 *.test.ts 用；影片製作套件與離線地圖資料包共用。 */
import { createHash } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import zlib from 'node:zlib';

export interface FixtureEntry {
  name: string;
  data?: Buffer | string;
  /** unix 模式（含檔案型態位元），預設一般檔 0o100644、資料夾 0o040755 */
  mode?: number;
  method?: 0 | 8;
  /** 故意寫錯的 CRC，用來測損壞的壓縮檔 */
  badCrc?: boolean;
}

/** 組出一個 zip（全部放記憶體，只給測試用小檔案） */
export function buildZip(entries: FixtureEntry[]): Buffer {
  const parts: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const e of entries) {
    const isDir = e.name.endsWith('/');
    const raw = Buffer.from(e.data ?? '');
    const method = isDir ? 0 : (e.method ?? 8);
    const body = method === 8 ? zlib.deflateRawSync(raw) : raw;
    const crc = e.badCrc ? 0xdeadbeef : isDir ? 0 : zlib.crc32(raw);
    const name = Buffer.from(e.name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(isDir ? 0 : raw.length, 22);
    local.writeUInt16LE(name.length, 26);
    parts.push(local, name, body);
    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(0x02014b50, 0);
    cen.writeUInt16LE((3 << 8) | 20, 4);
    cen.writeUInt16LE(20, 6);
    cen.writeUInt16LE(0x0800, 8);
    cen.writeUInt16LE(method, 10);
    cen.writeUInt32LE(crc, 16);
    cen.writeUInt32LE(body.length, 20);
    cen.writeUInt32LE(isDir ? 0 : raw.length, 24);
    cen.writeUInt16LE(name.length, 28);
    const mode = e.mode ?? (isDir ? 0o040755 : 0o100644);
    cen.writeUInt32LE((mode << 16) >>> 0, 38);
    cen.writeUInt32LE(offset, 42);
    central.push(cen, name);
    offset += local.length + name.length + body.length;
  }
  const cd = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, cd, eocd]);
}

export const sha256 = (b: Buffer | string): string => createHash('sha256').update(b).digest('hex');

export interface FakeDownloadServer {
  url: string;
  close: () => Promise<void>;
  /** 設定要提供的 zip；sha 預設是 zip 的真實 SHA256 */
  serve: (zip: Buffer, opts?: { sha?: string; truncateAt?: number; status?: number; slowMs?: number; waitForRelease?: Promise<void> }) => void;
  requests: string[];
}

/** 本機假的 GitHub Release：GET /pack.zip 與 /pack.zip.sha256 */
export async function startFakeDownloadServer(): Promise<FakeDownloadServer> {
  let zip: Buffer = Buffer.alloc(0);
  let opts: { sha?: string; truncateAt?: number; status?: number; slowMs?: number; waitForRelease?: Promise<void> } = {};
  const requests: string[] = [];
  const server = http.createServer((req, res) => {
    requests.push(req.url ?? '');
    if (opts.status && opts.status !== 200) {
      res.writeHead(opts.status).end('nope');
      return;
    }
    if (req.url === '/pack.zip.sha256') {
      res.writeHead(200, { 'content-type': 'text/plain' }).end(`${opts.sha ?? sha256(zip)}  pack.zip\n`);
      return;
    }
    if (req.url === '/pack.zip') {
      res.writeHead(200, { 'content-type': 'application/zip', 'content-length': String(zip.length) });
      const cut = opts.truncateAt ?? zip.length;
      res.write(zip.subarray(0, Math.min(cut, 1024)));
      const rest = zip.subarray(Math.min(cut, 1024), cut);
      const finish = () => {
        if (res.writableEnded || res.destroyed) return;
        res.write(rest);
        if (cut < zip.length) res.destroy();
        else res.end();
      };
      if (opts.waitForRelease) void opts.waitForRelease.then(finish, finish);
      else if (opts.slowMs) setTimeout(finish, opts.slowMs);
      else finish();
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as AddressInfo).port;
  return {
    url: `http://127.0.0.1:${port}/pack.zip`,
    requests,
    serve: (z, o = {}) => {
      zip = z;
      opts = o;
    },
    close: () =>
      new Promise<void>((r) => {
        server.closeAllConnections();
        server.close(() => r());
      }),
  };
}

export interface TarEntry {
  name: string;
  data?: Buffer | string;
  /** ustar 型態：'0' 一般檔（預設）、'5' 資料夾、'1' 硬連結、'2' 符號連結 */
  type?: string;
  mode?: number;
  linkName?: string;
}

/** 組出一個 .tgz（ustar；全部放記憶體，只給測試用小檔案） */
export function buildTgz(entries: TarEntry[]): Buffer {
  const blocks: Buffer[] = [];
  for (const e of entries) {
    const data = Buffer.from(e.data ?? '');
    const h = Buffer.alloc(512);
    h.write(e.name, 0, 100);
    h.write(`${(e.mode ?? 0o644).toString(8).padStart(7, '0')}\0`, 100);
    h.write('0000000\0', 108);
    h.write('0000000\0', 116);
    h.write(`${data.length.toString(8).padStart(11, '0')}\0`, 124);
    h.write('00000000000\0', 136);
    h.write('        ', 148);
    h.write(e.type ?? '0', 156);
    if (e.linkName) h.write(e.linkName, 157, 100);
    h.write('ustar\0', 257);
    h.write('00', 263);
    let sum = 0;
    for (const b of h) sum += b;
    h.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148);
    blocks.push(h, data, Buffer.alloc((512 - (data.length % 512)) % 512));
  }
  blocks.push(Buffer.alloc(1024));
  return zlib.gzipSync(Buffer.concat(blocks));
}
