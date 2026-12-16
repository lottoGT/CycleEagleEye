/**
 * 產出離線地圖資料包：npm run pack:osm [-- --db <taiwan.sqlite>] [-- --out <資料夾>]
 *
 * 輸出 CycleEagleEye-osm-taiwan-<日期>.zip（裡面是 taiwan.sqlite 與 manifest.json）與同名 .sha256。
 * 內容與格式見 packages/shared/src/osmPack.ts；下載端驗證見 apps/server/src/osmPack/verify.ts。
 * 來源資料庫只讀，不改寫、不刪除。預設放 /Volumes/AI-SSD/God-eye-rider/安裝包/osm-pack/，SSD 沒接就放暫存目錄。
 * 這個腳本不上傳、不建立 GitHub Release；上傳由維護者手動做（tag 與檔名見 osmPackReleaseTag／osmPackFileName）。
 *
 * 打包完會用 server 安裝時同一套程式（extractZip＋verifyStagedPack）解開驗證一次。
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { osmPackFileName, OSM_PACK_DB_FILE, OSM_PACK_MANIFEST_FILE } from '@cgel/shared';
import { OsmReader, SCHEMA_VERSION } from '../../apps/server/src/mapdata/osmLocal/store.js';
import { extractZip } from '../../apps/server/src/packCore/zip.js';
import { sha256File } from '../../apps/server/src/packCore/files.js';
import { verifyStagedPack } from '../../apps/server/src/osmPack/verify.js';
import { buildManifest, formatMb, parseArgs, readDbMeta, resolveOutDir } from './packLib.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const args = parseArgs(process.argv.slice(2));
const dbPath = path.resolve(args.db ?? path.join(repoRoot, 'data', 'osm', OSM_PACK_DB_FILE));
const outDir = resolveOutDir({ out: args.out, tmpDir: os.tmpdir() });
const log = (msg: string) => console.log(`[pack:osm] ${msg}`);
const startedAt = Date.now();

// 1. 讀資料庫的資料日期與格式版本（唯讀）
const meta = readDbMeta((p) => new OsmReader(p), dbPath);
log(`資料庫：${dbPath}`);
log(`  資料日期 ${meta.dataDate}（${meta.dataTimestamp}）`);

// 2. 資料庫的 SHA256 與大小（只讀串流）
log('計算資料庫 SHA256…');
const dbSha256 = await sha256File(dbPath);
const dbSize = fs.statSync(dbPath).size;
log(`  ${formatMb(dbSize)}（${dbSize} 位元組）`);

// 3. manifest 與暫存目錄
const manifest = buildManifest({ dbSchemaVersion: SCHEMA_VERSION, dataDate: meta.dataDate, dbSha256, dbSize, builtAt: new Date().toISOString() });
const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'cgel-osm-pack-stage-'));
try {
  fs.writeFileSync(path.join(stage, OSM_PACK_MANIFEST_FILE), `${JSON.stringify(manifest, null, 2)}\n`);
  fs.cpSync(dbPath, path.join(stage, OSM_PACK_DB_FILE));
  log(`壓縮前大小：${formatMb(dbSize + Buffer.byteLength(JSON.stringify(manifest, null, 2)))}（資料庫＋manifest）`);

  // 4. zip 與 .sha256
  fs.mkdirSync(outDir, { recursive: true });
  const zipName = osmPackFileName(meta.dataDate);
  const zipPath = path.join(outDir, zipName);
  fs.rmSync(zipPath, { force: true });
  fs.rmSync(`${zipPath}.sha256`, { force: true });
  log('壓縮…');
  execFileSync('/usr/bin/zip', ['-q', '-r', '-X', zipPath, '.'], { cwd: stage, stdio: 'inherit' });
  const zipBytes = fs.statSync(zipPath).size;
  const zipSha = await sha256File(zipPath);
  fs.writeFileSync(`${zipPath}.sha256`, `${zipSha}  ${zipName}\n`);
  log(`  壓縮後大小：${formatMb(zipBytes)}（${zipBytes} 位元組）`);

  // 5. 驗收：用 server 安裝時同一套程式解開、驗證
  log('驗證產出的 zip（解壓、SHA256、manifest、資料日期、資料庫格式）…');
  const verifyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cgel-osm-pack-verify-'));
  try {
    await extractZip(zipPath, verifyDir);
    const v = await verifyStagedPack(verifyDir, meta.dataDate);
    if (!v.ok) throw new Error(`產出的資料包驗證失敗：${v.reason}`);
  } finally {
    fs.rmSync(verifyDir, { recursive: true, force: true });
  }

  log(`完成，耗時 ${((Date.now() - startedAt) / 1000).toFixed(1)} 秒`);
  log(`  檔案：${zipPath}`);
  log(`  SHA256：${zipSha}`);
} finally {
  fs.rmSync(stage, { recursive: true, force: true });
}
