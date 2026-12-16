/**
 * 渲染教學影片：`npm run render:tutorial -w @cgel/video -- v1`
 *
 * 先準備素材（不存在的會畫佔位框，渲染不會失敗）：
 *   npx tsx apps/video/scripts/render-v1proto.ts assets
 *   npx tsx apps/video/scripts/prepare-v1-final.ts
 *   npx tsx apps/video/scripts/fetch-tutorial-music.ts
 *   旁白依 v1-final-voice.ts 的 jobs / assemble 用法製作。
 *   TUTORIAL_RENDER_PORT=3850 npm run render:tutorial -w @cgel/video -- v1 --final
 *
 * 選項：--concurrency=2  --name=<檔名，不含 .mp4>  --crf=<18–35，預設 TUTORIAL_CRF>
 *
 * 輸出設定：1920×1080、30 fps，H.264 用 CRF 控制畫質，AAC 128 kbps。
 * 觀眾多用手機或 27 吋螢幕看，目標每分鐘 ≤ 15 MB（2026-12-04 比較 CRF 26／27／28 後選定，見 T-20261204-05 日誌）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { referencedAssets } from '../src/tutorial/assets.js';
import { MUSIC_TRACK } from '../src/tutorial/music.js';
import { TUTORIAL_SCRIPTS, tutorialCompositionId } from '../src/tutorial/scripts/index.js';
import { buildTutorialTimeline, TUTORIAL_FPS } from '../src/tutorial/timing.js';
import type { NarrationManifest } from '../src/tutorial/types.js';
import { bundleTutorial, rendererCommon, resolveOutputDir, syncStoryboardRefs, TUTORIAL_ASSET_DIR } from './tutorial-lib.js';

function arg(name: string): string | undefined {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit?.slice(name.length + 3);
}

/** H.264 CRF：數字越大檔案越小、畫質越低 */
export const TUTORIAL_CRF = 28;
/** 背景音樂與旁白的 AAC 位元率 */
export const TUTORIAL_AUDIO_BITRATE = '128k';

const fmt = (frames: number) => {
  const s = frames / TUTORIAL_FPS;
  return `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, '0')}`;
};

async function main(): Promise<void> {
  const videoId = process.argv.slice(2).find((a) => !a.startsWith('--'));
  const script = videoId ? TUTORIAL_SCRIPTS[videoId] : undefined;
  if (!script) {
    console.error(`用法：render-tutorial.ts <${Object.keys(TUTORIAL_SCRIPTS).join('|')}> [--concurrency=2] [--name=檔名]`);
    process.exit(1);
  }
  const final = process.argv.includes('--final');
  if (final && script.id !== 'v1') throw new Error('--final 目前只適用 V1 定剪');
  const concurrency = Math.max(1, Math.min(4, Number(arg('concurrency') ?? 2) || 2));
  const crf = Math.max(18, Math.min(35, Number(arg('crf') ?? TUTORIAL_CRF) || TUTORIAL_CRF));
  syncStoryboardRefs();

  const manifestPath = path.join(TUTORIAL_ASSET_DIR, script.id, 'narration.json');
  const manifest: NarrationManifest | null = fs.existsSync(manifestPath)
    ? (JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as NarrationManifest)
    : null;
  if (!manifest) console.warn(`[warn] 沒有旁白（${manifestPath}），用估算時間、無聲。先跑 tutorial-tts.ts ${script.id}`);
  if (!fs.existsSync(path.join(TUTORIAL_ASSET_DIR, MUSIC_TRACK.file))) {
    console.warn('[warn] 沒有背景音樂，先跑 fetch-tutorial-music.ts');
  }

  const timeline = buildTutorialTimeline(script, manifest);
  if (final) {
    if (manifest?.voice !== 'BreezyVoice +1 semitone' || timeline.shots.some((shot) => !shot.audio)) {
      throw new Error('定剪需要完整且與劇本相符的升一半音旁白');
    }
    for (const file of [...referencedAssets(script), ...Object.values(manifest.shots).map((shot) => shot.file)]) {
      if (!fs.existsSync(path.join(TUTORIAL_ASSET_DIR, file))) throw new Error(`定剪缺少素材：${file}`);
    }
  }
  console.log(`=== ${script.id} ${script.title}（${fmt(timeline.totalFrames)}，${timeline.totalFrames} 幀）===`);
  for (const shot of timeline.shots) {
    const v = shot.spec.visual;
    const clip = v.kind === 'clip' ? v.clip.src : undefined;
    const clipNote = clip ? ` 片段 ${clip}${fs.existsSync(path.join(TUTORIAL_ASSET_DIR, clip)) ? '' : '（缺，用佔位）'}` : '';
    console.log(
      `  ${shot.spec.id.padEnd(5)} ${fmt(shot.startFrame)}–${fmt(shot.startFrame + shot.durationInFrames)}  ${shot.timingSource === 'audio' ? '旁白' : '估算'}  ${shot.spec.label}${clipNote}`,
    );
  }

  const { dir, onSsd } = resolveOutputDir();
  const name = final ? 'V1-定剪/V1-這是什麼-定剪' : arg('name') ?? `${script.id.toUpperCase()}-預覽`;
  const outFile = path.join(dir, `${name}.mp4`);
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  if (!onSsd) console.warn(`[warn] /Volumes/AI-SSD 沒有掛載，輸出到暫存目錄 ${dir}`);

  const { renderMedia, selectComposition } = await import('@remotion/renderer');
  console.log('[bundle] 打包中…');
  const { serveUrl, cleanup } = await bundleTutorial();
  const staging = final ? fs.mkdtempSync(path.join(path.dirname(outFile), '.render-')) : null;
  const renderingFile = staging ? path.join(staging, 'review.mp4') : outFile;
  try {
    const common = rendererCommon(serveUrl);
    const composition = await selectComposition({ ...common, id: tutorialCompositionId(script.id), inputProps: {} });
    console.log(`[render] ${composition.durationInFrames} 幀 → ${outFile}`);
    const t0 = Date.now();
    let lastPct = -1;
    await renderMedia({
      ...common,
      composition,
      inputProps: composition.props,
      codec: 'h264',
      crf,
      audioCodec: 'aac',
      audioBitrate: TUTORIAL_AUDIO_BITRATE,
      concurrency,
      outputLocation: renderingFile,
      onProgress: ({ progress }) => {
        const pct = Math.floor(progress * 10) * 10;
        if (pct !== lastPct) {
          lastPct = pct;
          console.log(`[render] ${pct}%`);
        }
      },
    });
    const mb = fs.statSync(renderingFile).size / 1_000_000;
    const perMin = mb / (composition.durationInFrames / TUTORIAL_FPS / 60);
    if (final && perMin > 15) throw new Error(`輸出為每分鐘 ${perMin.toFixed(2)} MB，超過定剪上限`);
    if (staging) fs.renameSync(renderingFile, outFile);
    console.log(
      `[done] ${outFile}（${((Date.now() - t0) / 1000).toFixed(0)} 秒，CRF ${crf}，${mb.toFixed(1)} MB，每分鐘 ${perMin.toFixed(1)} MB）`,
    );
  } finally {
    if (staging) fs.rmSync(staging, { recursive: true, force: true });
    cleanup();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
