/**
 * V1 角色雛形（T-20261205-04）：素材準備、角色一覽 PNG、單格檢查、預覽 MP4。
 *
 * 用法（repo 根目錄；渲染埠預設 3631，不碰 3300）：
 *   npx tsx apps/video/scripts/render-v1proto.ts assets                  # 複製分鏡參考圖、裁出觀戰室錄影逐格 JPG
 *   npx tsx apps/video/scripts/render-v1proto.ts lineup --out=<資料夾>   # 角色一覽 PNG（1920×1080）
 *   npx tsx apps/video/scripts/render-v1proto.ts still <composition> <frame,frame…> --out=<資料夾>
 *   npx tsx apps/video/scripts/render-v1proto.ts preview --out=<資料夾>  # 預覽 MP4（1080p、CRF 28）
 *
 * 觀戰室錄影：V1 舊預覽（`教學影片/V1-預覽.mp4`）裡 S02 的觀戰室實錄全程燒了字幕，
 * 這裡取 14.0–18.6 秒（標題已淡出、紅框標註還沒出現；後段是觀戰室自動導播的淡入換鏡），裁掉下方字幕與版權列，只留右上 1424×800（16:9）。
 * 版權標示由模板重新燒在畫面上。
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { COMPOSITION_V1_CHARACTERS } from '../src/tutorial/characters/CharacterLineup.js';
import { COMPOSITION_V1_PROTO, SPECTATOR_FRAME_COUNT, SPECTATOR_FRAMES_DIR } from '../src/tutorial/v1proto/constants.js';
import { bundleTutorial, rendererCommon, SSD_OUTPUT_DIR, syncStoryboardRefs, TUTORIAL_ASSET_DIR } from './tutorial-lib.js';

/** 這張卡指定的渲染埠（tutorial-lib 預設 3620，這裡改用 3631） */
const RENDER_PORT = Number(process.env.V1PROTO_RENDER_PORT ?? 3631);

export const V1_PREVIEW_SOURCE = path.join(SSD_OUTPUT_DIR, 'V1-預覽.mp4');
export const V1_PROTO_OUT_DIR = path.join(SSD_OUTPUT_DIR, 'V1-雛形');
const CLIP_FROM_SEC = 14.0;
const CLIP_CROP = { w: 1424, h: 800, x: 496, y: 0 };

function arg(name: string): string | undefined {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit?.slice(name.length + 3);
}

function prepareAssets(): void {
  const n = syncStoryboardRefs();
  console.log(`[assets] 分鏡參考圖 ${n} 張 → ${path.join(TUTORIAL_ASSET_DIR, 'refs')}`);
  if (!fs.existsSync(V1_PREVIEW_SOURCE)) {
    console.warn(`[assets] 找不到 ${V1_PREVIEW_SOURCE}；S03 螢幕會改用 refs/spectator-live.jpg 靜態圖`);
    return;
  }
  const dir = path.join(TUTORIAL_ASSET_DIR, SPECTATOR_FRAMES_DIR);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const { w, h, x, y } = CLIP_CROP;
  execFileSync('ffmpeg', [
    '-v', 'error', '-y',
    '-ss', String(CLIP_FROM_SEC), '-i', V1_PREVIEW_SOURCE,
    '-frames:v', String(SPECTATOR_FRAME_COUNT),
    '-vf', `crop=${w}:${h}:${x}:${y}`,
    '-q:v', '3',
    path.join(dir, 'f%03d.jpg'),
  ]);
  const count = fs.readdirSync(dir).filter((f) => f.endsWith('.jpg')).length;
  console.log(`[assets] 觀戰室錄影 ${count} 格（${(count / 30).toFixed(1)} 秒，${w}×${h}）→ ${dir}`);
  if (count !== SPECTATOR_FRAME_COUNT) throw new Error(`逐格數量不對：${count}，預期 ${SPECTATOR_FRAME_COUNT}`);
}

async function main(): Promise<void> {
  const what = process.argv[2];
  if (what === 'assets') {
    prepareAssets();
    return;
  }
  const out = arg('out') ?? V1_PROTO_OUT_DIR;
  const { renderStill, renderMedia, selectComposition } = await import('@remotion/renderer');
  console.log('[bundle] 打包中…');
  const { serveUrl, cleanup } = await bundleTutorial();
  const common = { ...rendererCommon(serveUrl), port: RENDER_PORT };
  try {
    if (what === 'still') {
      const id = process.argv[3];
      const frames = (process.argv[4] ?? '0').split(',').map(Number);
      if (!id) throw new Error('用法：still <composition> <frame[,frame…]> --out=<資料夾>');
      const composition = await selectComposition({ ...common, id, inputProps: {} });
      fs.mkdirSync(out, { recursive: true });
      for (const frame of frames) {
        const file = path.join(out, `${id}-${frame}.png`);
        await renderStill({ ...common, composition, inputProps: composition.props, frame, output: file });
        console.log(`[still] ${id} frame ${frame}/${composition.durationInFrames} → ${file}`);
      }
      return;
    }
    if (what === 'lineup') {
      fs.mkdirSync(out, { recursive: true });
      const composition = await selectComposition({ ...common, id: COMPOSITION_V1_CHARACTERS, inputProps: {} });
      const file = path.join(out, 'V1-角色一覽.png');
      await renderStill({ ...common, composition, inputProps: {}, frame: 20, output: file });
      console.log(`[lineup] ${file}`);
      return;
    }
    if (what === 'preview') {
      fs.mkdirSync(out, { recursive: true });
      const composition = await selectComposition({ ...common, id: COMPOSITION_V1_PROTO, inputProps: {} });
      const file = path.join(out, 'V1-雛形預覽.mp4');
      const started = Date.now();
      let lastPct = -10;
      await renderMedia({
        ...common,
        composition,
        inputProps: composition.props,
        codec: 'h264',
        crf: 28,
        audioCodec: 'aac',
        audioBitrate: '128k',
        concurrency: 2,
        outputLocation: file,
        onProgress: ({ progress }) => {
          const pct = Math.floor(progress * 100);
          if (pct >= lastPct + 10) {
            lastPct = pct;
            console.log(`[preview] ${pct}%`);
          }
        },
      });
      const mb = fs.statSync(file).size / 1024 / 1024;
      const sec = composition.durationInFrames / composition.fps;
      console.log(
        `[preview] ${file}：${sec.toFixed(1)} 秒、${mb.toFixed(1)} MB（每分鐘 ${((mb / sec) * 60).toFixed(1)} MB），花 ${((Date.now() - started) / 1000).toFixed(0)} 秒`,
      );
      return;
    }
    throw new Error('用法：render-v1proto.ts <assets|lineup|still|preview> [--out=…]');
  } finally {
    cleanup();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
