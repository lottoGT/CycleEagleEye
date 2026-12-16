/** 離線地圖資料包打包用的純函式與工具（測試見 packLib.test.ts） */
import path from 'node:path';
import fs from 'node:fs';
import { OSM_PACK_DB_FILE, OSM_PACK_LICENSE_SUMMARY, OSM_PACK_LICENSE_URL, type OsmPackManifest } from '@cgel/shared';

export const DEFAULT_SSD_OUT_DIR = '/Volumes/AI-SSD/God-eye-rider/安裝包/osm-pack';

/** 輸出資料夾：--out 優先；否則 SSD 有接就放 SSD，沒接退回暫存目錄（對照 video-pack/packLib.ts） */
export function resolveOutDir(opts: { out?: string | null; tmpDir: string; exists?: (p: string) => boolean }): string {
  if (opts.out) return path.resolve(opts.out);
  const exists = opts.exists ?? ((p: string) => fs.existsSync(p));
  const ssdRoot = DEFAULT_SSD_OUT_DIR.split('/').slice(0, 3).join('/');
  return exists(ssdRoot) ? DEFAULT_SSD_OUT_DIR : path.join(opts.tmpDir, 'cgel-osm-pack-out');
}

export function parseArgs(argv: string[]): { db: string | null; out: string | null } {
  let db: string | null = null;
  let out: string | null = null;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === '--db') db = argv[++i] ?? null;
    else if (a.startsWith('--db=')) db = a.slice(5);
    else if (a === '--out') out = argv[++i] ?? null;
    else if (a.startsWith('--out=')) out = a.slice(6);
    else throw new Error(`不認得的參數：${a}`);
  }
  if (argv.includes('--db') && !db) throw new Error('--db 後面要接資料庫檔案');
  if (argv.includes('--out') && !out) throw new Error('--out 後面要接資料夾');
  return { db, out };
}

export interface DbMetaInfo {
  /** meta 表的資料時間（Geofabrik PBF 的日期時間），例如 2026-11-29T23:00:00Z */
  dataTimestamp: string;
  dataDate: string;
  dbSchemaVersion: number;
}

/**
 * 從資料庫本身讀資料日期與格式版本（唯讀開啟；版號與這個 App 不同就丟錯，不該打包不相容的資料庫）。
 * 抽成函式並可注入開啟函式，方便測試。
 */
export function readDbMeta(open: (dbPath: string) => { meta: { dataTimestamp: string | null; schemaVersion: number }; close: () => void }, dbPath: string): DbMetaInfo {
  if (!fs.existsSync(dbPath)) throw new Error(`找不到資料庫：${dbPath}（請先執行 npm run osm:setup，或用 --db 指定）`);
  const reader = open(dbPath);
  try {
    const ts = reader.meta.dataTimestamp;
    if (!ts) throw new Error('資料庫沒有資料日期（meta 的 dataTimestamp 是空的），無法確定 Geofabrik PBF 的日期');
    return { dataTimestamp: ts, dataDate: ts.slice(0, 10), dbSchemaVersion: reader.meta.schemaVersion };
  } finally {
    reader.close();
  }
}

export interface ManifestInput {
  dbSchemaVersion: number;
  dataDate: string;
  dbSha256: string;
  dbSize: number;
  builtAt: string;
}

/** 組 manifest.json（內容見 packages/shared/src/osmPack.ts）；dbFile 固定 taiwan.sqlite */
export function buildManifest(input: ManifestInput): OsmPackManifest {
  return {
    schemaVersion: 1,
    dbSchemaVersion: input.dbSchemaVersion,
    dataDate: input.dataDate,
    dbFile: OSM_PACK_DB_FILE,
    db: { sha256: input.dbSha256, size: input.dbSize },
    builtAt: input.builtAt,
    license: { summary: OSM_PACK_LICENSE_SUMMARY, url: OSM_PACK_LICENSE_URL },
  };
}

export function formatMb(bytes: number): string {
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
