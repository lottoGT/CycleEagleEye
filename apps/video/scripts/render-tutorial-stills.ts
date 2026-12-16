/**
 * 教學影片靜態截圖：火柴人各動作、或某支影片的代表畫面（每個指定鏡頭的中間幀）。
 *
 * 用法（repo 根目錄）：
 *   npx tsx apps/video/scripts/render-tutorial-stills.ts stickman --out=<資料夾>
 *   npx tsx apps/video/scripts/render-tutorial-stills.ts v1 --out=<資料夾> [--shots=S01,S03,S05b,S06,S08]
 */
import fs from 'node:fs';
import path from 'node:path';
import { STICKMAN_POSES } from '../src/tutorial/StickmanGallery.js';
import { TUTORIAL_SCRIPTS, tutorialCompositionId } from '../src/tutorial/scripts/index.js';
import { buildTutorialTimeline } from '../src/tutorial/timing.js';
import type { NarrationManifest } from '../src/tutorial/types.js';
import { bundleTutorial, rendererCommon, syncStoryboardRefs, TUTORIAL_ASSET_DIR } from './tutorial-lib.js';

function arg(name: string): string | undefined {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit?.slice(name.length + 3);
}

async function main(): Promise<void> {
  const what = process.argv[2];
  const out = arg('out');
  if (!what || !out) {
    console.error('用法：render-tutorial-stills.ts <stickman|v1…> --out=<資料夾> [--shots=S01,S03]');
    process.exit(1);
  }
  fs.mkdirSync(out, { recursive: true });
  syncStoryboardRefs();

  const { renderStill, selectComposition } = await import('@remotion/renderer');
  console.log('[bundle] 打包中…');
  const { serveUrl, cleanup } = await bundleTutorial();
  const common = rendererCommon(serveUrl);
  try {
    if (what === 'stickman') {
      for (const pose of [...STICKMAN_POSES, 'all' as const]) {
        const inputProps = { pose };
        const composition = await selectComposition({ ...common, id: 'tutorial-stickman', inputProps });
        const file = path.join(out, `stickman-${pose}.png`);
        await renderStill({ ...common, composition, inputProps, frame: 45, output: file });
        console.log(`[still] ${file}`);
      }
      return;
    }

    const script = TUTORIAL_SCRIPTS[what];
    if (!script) throw new Error(`沒有這支影片的劇本：${what}`);
    const manifestPath = path.join(TUTORIAL_ASSET_DIR, script.id, 'narration.json');
    const manifest: NarrationManifest | null = fs.existsSync(manifestPath)
      ? (JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as NarrationManifest)
      : null;
    const timeline = buildTutorialTimeline(script, manifest);
    const wanted = (arg('shots') ?? 'S01,S03,S05b,S06,S08').split(',');
    const composition = await selectComposition({ ...common, id: tutorialCompositionId(script.id), inputProps: {} });
    for (const id of wanted) {
      const shot = timeline.shots.find((s) => s.spec.id === id);
      if (!shot) throw new Error(`劇本沒有鏡頭 ${id}`);
      // 取旁白最後一句開始後一點點：動畫與標註大多已出現
      const lastLine = shot.lines[shot.lines.length - 1];
      const frame = shot.startFrame + Math.min(shot.durationInFrames - 1, (lastLine?.startFrame ?? 0) + 15);
      const file = path.join(out, `${script.id.toUpperCase()}-${id}.png`);
      await renderStill({ ...common, composition, inputProps: composition.props, frame, output: file });
      console.log(`[still] ${id} frame ${frame} → ${file}`);
    }
  } finally {
    cleanup();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
