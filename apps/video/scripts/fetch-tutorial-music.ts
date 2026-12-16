/**
 * 下載教學影片背景音樂（CC0，授權查證見 src/tutorial/MUSIC_CREDITS.md）。
 *
 * 下載目標：apps/video/public/local-assets/tutorial/music/（gitignore，絕不進 git）
 * 下載後檢查檔案大小與 Commons 記錄一致，並寫出 music/manifest.json（含 sha256）。
 *
 * 用法（repo 根目錄）：
 *   npx tsx apps/video/scripts/fetch-tutorial-music.ts [--force]
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { MUSIC_TRACK } from '../src/tutorial/music.js';
import { TUTORIAL_ASSET_DIR } from './tutorial-lib.js';

const USER_AGENT = 'cycle-god-eye-live-tutorial/0.1 (CC0 music fetcher)';

async function main(): Promise<void> {
  const force = process.argv.includes('--force');
  const dest = path.join(TUTORIAL_ASSET_DIR, MUSIC_TRACK.file);
  fs.mkdirSync(path.dirname(dest), { recursive: true });

  if (!force && fs.existsSync(dest) && fs.statSync(dest).size === MUSIC_TRACK.bytes) {
    console.log(`[music] 已存在：${dest}（加 --force 重新下載）`);
    return;
  }

  console.log(`[music] 下載 ${MUSIC_TRACK.title} — ${MUSIC_TRACK.artist}（${MUSIC_TRACK.license}）`);
  console.log(`        ${MUSIC_TRACK.downloadUrl}`);
  const res = await fetch(MUSIC_TRACK.downloadUrl, { headers: { 'User-Agent': USER_AGENT } });
  if (!res.ok) throw new Error(`下載失敗：HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length !== MUSIC_TRACK.bytes) {
    throw new Error(`檔案大小不符：預期 ${MUSIC_TRACK.bytes}，實際 ${buf.length}。來源檔可能被換掉，請重新查證授權。`);
  }
  const tmp = `${dest}.part`;
  fs.writeFileSync(tmp, buf);
  fs.renameSync(tmp, dest);

  const sha256 = createHash('sha256').update(buf).digest('hex');
  fs.writeFileSync(
    path.join(path.dirname(dest), 'manifest.json'),
    `${JSON.stringify(
      {
        file: MUSIC_TRACK.file,
        title: MUSIC_TRACK.title,
        artist: MUSIC_TRACK.artist,
        license: MUSIC_TRACK.license,
        sourceUrl: MUSIC_TRACK.sourceUrl,
        commonsPage: MUSIC_TRACK.commonsPage,
        bytes: buf.length,
        sha256,
        fetchedAt: new Date().toISOString(),
      },
      null,
      2,
    )}\n`,
  );
  console.log(`[music] 完成：${dest}（${(buf.length / 1024 / 1024).toFixed(1)} MB，sha256 ${sha256.slice(0, 12)}…）`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
