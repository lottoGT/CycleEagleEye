/**
 * Mac 安裝包：將 `npm run pack:video` 產出的影片製作套件 zip 解壓到打包暫存目錄（Resources/video-pack），
 * 並比對 .sha256 與逐檔驗證 manifest（verifyPackDeep），確保放進 .app 的內建套件完整有效。
 *
 *   node --import tsx scripts/package-mac/stage-video-pack.ts <zipDir> <destDir>
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { VIDEO_PACK_VERSION, videoPackFileName } from '@cgel/shared';
import { extractZip } from '../../apps/server/src/packCore/zip.js';
import { verifyPackDeep } from '../../apps/server/src/videoPack/verify.js';
import { formatMb, sha256OfFile } from '../video-pack/packLib.js';

export interface StageVideoPackOptions {
  zipPath: string;
  shaPath?: string;
  destDir: string;
  appVersion: string;
}

export interface StageVideoPackResult {
  packVersion: string;
  templateHash: string;
  fileCount: number;
  installedBytes: number;
}

function parseSha256File(shaPath: string): string {
  const raw = fs.readFileSync(shaPath, 'utf8').trim();
  const match = /^([0-9a-fA-F]{64})(?:\s|$)/.exec(raw);
  if (!match) throw new Error(`校驗碼檔格式不正確：${shaPath}`);
  return match[1]!.toLowerCase();
}

export async function stageVideoPack(opts: StageVideoPackOptions): Promise<StageVideoPackResult> {
  if (!fs.existsSync(opts.zipPath)) {
    throw new Error(`找不到影片製作套件壓縮檔：${opts.zipPath}（請先執行 npm run pack:video）`);
  }
  const shaPath = opts.shaPath ?? `${opts.zipPath}.sha256`;
  if (!fs.existsSync(shaPath)) {
    throw new Error(`找不到影片製作套件校驗碼檔：${shaPath}`);
  }
  const expectedSha = parseSha256File(shaPath);
  const actualSha = sha256OfFile(opts.zipPath);
  if (actualSha !== expectedSha) {
    throw new Error(`影片製作套件 SHA256 不符（預期 ${expectedSha.slice(0, 12)}…，實際 ${actualSha.slice(0, 12)}…）`);
  }

  fs.rmSync(opts.destDir, { recursive: true, force: true });
  await extractZip(opts.zipPath, opts.destDir);

  const verified = await verifyPackDeep(opts.destDir, opts.appVersion);
  if (!verified.ok) {
    fs.rmSync(opts.destDir, { recursive: true, force: true });
    throw new Error(`內建影片製作套件驗證失敗：${verified.reason}`);
  }

  const { manifest, installedBytes } = verified.inspection;
  return {
    packVersion: manifest.packVersion,
    templateHash: manifest.templateHash,
    fileCount: Object.keys(manifest.files).length,
    installedBytes,
  };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
  const zipDir = path.resolve(process.argv[2] ?? path.join(repoRoot, 'build/package-mac/cache/video-pack'));
  const destDir = path.resolve(process.argv[3] ?? path.join(repoRoot, 'build/package-mac/stage/resources/video-pack'));
  const rootPkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8')) as { version: string };
  const zipPath = path.join(zipDir, videoPackFileName(VIDEO_PACK_VERSION));
  const res = await stageVideoPack({ zipPath, destDir, appVersion: rootPkg.version });
  console.log(
    `==> 內建影片製作套件 v${res.packVersion}（${res.fileCount} 檔，${formatMb(res.installedBytes)}，template ${res.templateHash.slice(0, 8)}）→ ${path.relative(repoRoot, destDir)}`,
  );
}
