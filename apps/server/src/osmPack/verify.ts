/**
 * 離線地圖資料包的驗證：暫存目錄（解壓後）與已安裝資料庫的檢查。
 * 對照 videoPack/verify.ts：所有失敗都回原因、不丟例外。
 */
import fs from 'node:fs';
import path from 'node:path';
import { OSM_PACK_DB_FILE, OSM_PACK_MANIFEST_FILE, OsmPackManifest } from '@cgel/shared';
import { sha256File } from '../packCore/files.js';
import { OsmReader, SCHEMA_VERSION } from '../mapdata/osmLocal/store.js';

export interface OsmPackStagedCheck {
  ok: boolean;
  reason?: string;
  /** true = 資料庫格式與這個 App 不相容（版號不同），更新 App 才有用；重下載沒用 */
  incompatible?: boolean;
  manifest?: OsmPackManifest;
}

/** 驗證暫存目錄裡的 manifest.json 與 taiwan.sqlite（SHA256、大小、資料日期、資料庫格式版本） */
export async function verifyStagedPack(stagedDir: string, expectedDataDate: string): Promise<OsmPackStagedCheck> {
  const manifestPath = path.join(stagedDir, OSM_PACK_MANIFEST_FILE);
  let raw: string;
  try {
    raw = fs.readFileSync(manifestPath, 'utf8');
  } catch {
    return { ok: false, reason: `資料包缺少 ${OSM_PACK_MANIFEST_FILE}` };
  }
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return { ok: false, reason: `${OSM_PACK_MANIFEST_FILE} 不是有效的 JSON` };
  }
  const parsed = OsmPackManifest.safeParse(json);
  if (!parsed.success) {
    return { ok: false, reason: `${OSM_PACK_MANIFEST_FILE} 格式不正確：${parsed.error.issues[0]?.message ?? '未知'}` };
  }
  const manifest = parsed.data;
  if (manifest.dbSchemaVersion !== SCHEMA_VERSION) {
    return {
      ok: false,
      incompatible: true,
      reason: `資料包的資料庫格式是版本 ${manifest.dbSchemaVersion}，但這個 App 需要版本 ${SCHEMA_VERSION}`,
    };
  }
  if (manifest.dataDate !== expectedDataDate) {
    return { ok: false, reason: `下載到的資料日期是 ${manifest.dataDate}，但這個 App 需要 ${expectedDataDate}` };
  }
  const dbPath = path.join(stagedDir, manifest.dbFile);
  if (!fs.existsSync(dbPath)) return { ok: false, reason: `資料包缺少 ${manifest.dbFile}` };
  const size = fs.statSync(dbPath).size;
  if (size !== manifest.db.size) {
    return { ok: false, reason: `${manifest.dbFile} 大小不符（預計 ${manifest.db.size} 位元組，實際 ${size}）` };
  }
  if ((await sha256File(dbPath)) !== manifest.db.sha256) {
    return { ok: false, reason: `${manifest.dbFile} 的 SHA256 與 manifest 不符` };
  }
  return { ok: true, manifest };
}

export type OsmPackInspection =
  | { kind: 'missing' }
  | { kind: 'ok'; dataDate: string | null; installedBytes: number }
  | { kind: 'incompatible'; reason: string }
  | { kind: 'invalid'; reason: string };

/** 檢查已安裝的資料庫：開起來讀資料日期；版本不符 = incompatible，開不起來 = 損壞 */
export function inspectInstalled(dbPath: string | null): OsmPackInspection {
  if (!dbPath || !fs.existsSync(dbPath)) return { kind: 'missing' };
  try {
    const reader = new OsmReader(dbPath);
    const meta = reader.meta;
    reader.close();
    return { kind: 'ok', dataDate: meta.dataTimestamp ? meta.dataTimestamp.slice(0, 10) : null, installedBytes: fs.statSync(dbPath).size };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes('版本不符')) return { kind: 'incompatible', reason: msg };
    return { kind: 'invalid', reason: msg };
  }
}
