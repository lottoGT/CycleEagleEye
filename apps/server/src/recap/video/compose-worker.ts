/**
 * Remotion 渲染子行程（3D 地圖版 map3d、手繪風公版與個人照片版）。用法：node compose-worker.ts <設定檔.json>
 * 標準輸出：每行 `PROGRESS <0..1>`，失敗時 `ERROR <白話原因>` 並以非 0 結束。
 * 打包結果依 apps/video 與相關契約原始碼的雜湊快取在 cacheDir，同樣的模板不會重新打包。
 *
 * 授權提醒：Remotion 不是 OSI 開源授權（個人、3 人以內公司免費），見 apps/video/src/index.ts。
 */
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { RECAP_VIDEO_FPS, type RecapScene } from '@cgel/shared';
import { MAP3D_RENDER_CRF, MAP3D_RENDER_SCALE } from '../../../../../apps/video/src/map3d/constants.js';
import { bundleTemplate, sourceHash } from './templateBundle.js';
import type { PaintedTimelineSummary, PersonalPhotoPlan, RecapPersonalPhoto } from '../../../../../apps/video/src/painted/types.js';

/** 影片製作套件的安裝位置；有的話用套件裡預先打包的模板與 @remotion/renderer，不即時打包（見 packages/shared/src/videoPack.ts） */
interface PackWorkerFields {
  packDir?: string | null;
}

interface Map3dWorkerConfig extends PackWorkerFields {
  mode: 'map3d';
  privacyEndpointM: number;
  repoRoot: string;
  cacheDir: string;
  chromePath: string;
  sceneFile: string;
  mapFile: string;
  leaderRiderId: string | null;
  riderId: string | null;
  resultFile: string;
  outFile: string;
}

interface WorkerPhotoInput {
  id: string;
  filePath: string;
  routeDistM: number | null;
  takenAt?: number | null;
  caption: string | null;
  uploaderName: string;
}

interface PaintedBaseWorkerConfig extends PackWorkerFields {
  mode: 'painted-base';
  repoRoot: string;
  cacheDir: string;
  chromePath: string;
  ffmpegPath?: string | null;
  sceneFile: string;
  mapFile: string;
  leaderRiderId?: string | null;
  privacyEndpointM?: number;
  photos?: WorkerPhotoInput[];
  resultFile: string;
  outFile: string;
}

interface PaintedPersonalWorkerConfig extends PackWorkerFields {
  mode: 'painted-personal';
  repoRoot: string;
  cacheDir: string;
  chromePath: string;
  ffmpegPath: string | null;
  baseVideoFile: string;
  timeline: PaintedTimelineSummary;
  photos: WorkerPhotoInput[];
  resultFile: string;
  outFile: string;
}

type WorkerConfig = Map3dWorkerConfig | PaintedBaseWorkerConfig | PaintedPersonalWorkerConfig;

const COMPOSITION_MAP3D = 'recap-map3d';
/** 3D 地圖版的 x264 crf：1080p 時 crf 19 每分鐘約 78 MB（T-29-11）、crf 26 約 27 MB；720p 改 28，每分鐘 ≤ 15 MB（量測見 map3d/constants.ts 與任務卡 T-20261201-01） */
const MAP3D_CRF = MAP3D_RENDER_CRF;
/** 3D 地圖版輸出 720×1280（版面仍是 1080×1920 座標，用 Remotion scale 縮放；常數與原因見 apps/video/src/map3d/constants.ts） */
const MAP3D_SCALE = MAP3D_RENDER_SCALE;
const COMPOSITION_PAINTED = 'recap-painted';
const COMPOSITION_PERSONAL = 'recap-personal';
/** 同時最多開一個 headless Chrome，Remotion concurrency 上限為 2 */
const REMOTION_CONCURRENCY = 2;

let activeChild: ChildProcess | null = null;
process.on('SIGTERM', () => {
  if (activeChild && activeChild.exitCode === null) activeChild.kill('SIGTERM');
  process.exit(143);
});

type RendererModule = typeof import('@remotion/renderer');

/**
 * 載入 @remotion/renderer：套件模式從套件自己的 node_modules 載入（不依賴 app 或 repo 的 node_modules），
 * 其他情況照舊用本機安裝的。
 */
async function loadRenderer(cfg: PackWorkerFields): Promise<RendererModule> {
  if (cfg.packDir) {
    const req = createRequire(path.join(cfg.packDir, 'node_modules', 'noop.js'));
    return req('@remotion/renderer') as RendererModule;
  }
  return import('@remotion/renderer');
}

async function ensureBundle(cfg: WorkerConfig): Promise<string> {
  // 套件模式：用建置時預先打包好的模板，跳過即時打包，產出的風格與規則和套件版本固定一致
  if (cfg.packDir) return path.join(cfg.packDir, 'site');
  const { repoRoot, cacheDir } = cfg;
  const hash = sourceHash(repoRoot);
  const bundleDir = path.join(cacheDir, hash);
  if (!fs.existsSync(path.join(bundleDir, 'index.html'))) {
    fs.mkdirSync(cacheDir, { recursive: true });
    const work = `${bundleDir}.tmp-${process.pid}`;
    fs.rmSync(work, { recursive: true, force: true });
    const publicDir = path.join(cacheDir, `${hash}.public-${process.pid}`);
    fs.mkdirSync(publicDir, { recursive: true });
    await bundleTemplate(repoRoot, work, publicDir);
    fs.rmSync(publicDir, { recursive: true, force: true });
    fs.rmSync(bundleDir, { recursive: true, force: true });
    fs.renameSync(work, bundleDir);
    // 舊版本的打包結果清掉
    for (const name of fs.readdirSync(cacheDir)) {
      if (!name.startsWith(hash)) fs.rmSync(path.join(cacheDir, name), { recursive: true, force: true });
    }
  }
  return bundleDir;
}

/** 用硬連結（跨磁碟時複製）把本機檔案暫放進 bundle/public 供 staticFile 讀取（不用 symlink，避免 Remotion 回 404） */
function linkIntoPublic(bundleDir: string, srcPath: string, staticName: string): string {
  const publicDir = path.join(bundleDir, 'public');
  fs.mkdirSync(publicDir, { recursive: true });
  const dst = path.join(publicDir, staticName);
  fs.rmSync(dst, { force: true });
  try {
    fs.linkSync(srcPath, dst);
  } catch {
    fs.copyFileSync(srcPath, dst);
  }
  return dst;
}

/**
 * 套件模式（特別是安裝包內建的唯讀 Resources/video-pack）不可往 packDir/site 寫入暫存檔：
 * 需要把照片或公版 MP4 放進 public/ 時，複製一份輕量的 site/ 到 workDir 底下的可寫暫存目錄，結束後清掉。
 */
function prepareWritableBundle(bundleDir: string, workDir: string, isPackMode: boolean): { dir: string; cleanup?: () => void } {
  if (!isPackMode) return { dir: bundleDir };
  const dir = path.join(workDir, `site-${process.pid}`);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.cpSync(bundleDir, dir, { recursive: true });
  return {
    dir,
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}

async function runMap3d(cfg: Map3dWorkerConfig, bundleDir: string): Promise<void> {
  const { openBrowser, renderMedia, selectComposition } = await loadRenderer(cfg);
  const scene = JSON.parse(fs.readFileSync(cfg.sceneFile, 'utf8')) as RecapScene;
  const map = JSON.parse(fs.readFileSync(cfg.mapFile, 'utf8')) as unknown;
  const inputProps = { scene, map, leaderRiderId: cfg.leaderRiderId, riderId: cfg.riderId, privacyEndpointM: cfg.privacyEndpointM } as unknown as Record<string, unknown>;
  // 全程只開一個 headless Chrome；用 angle 讓 WebGL 走 Metal
  const browser = await openBrowser('chrome', {
    browserExecutable: cfg.chromePath,
    chromeMode: 'chrome-for-testing',
    chromiumOptions: { gl: 'angle' },
  });
  try {
    const composition = await selectComposition({
      serveUrl: bundleDir,
      puppeteerInstance: browser,
      id: COMPOSITION_MAP3D,
      inputProps,
      logLevel: 'warn',
    });
    await renderMedia({
      serveUrl: bundleDir,
      puppeteerInstance: browser,
      composition,
      inputProps,
      codec: 'h264',
      crf: MAP3D_CRF,
      scale: MAP3D_SCALE,
      concurrency: REMOTION_CONCURRENCY,
      outputLocation: cfg.outFile,
      overwrite: true,
      logLevel: 'warn',
      onProgress: ({ progress }) => console.log(`PROGRESS ${progress.toFixed(3)}`),
    });
    fs.writeFileSync(cfg.resultFile, JSON.stringify({ durationMs: Math.round((composition.durationInFrames / composition.fps) * 1000) }));
  } finally {
    await browser.close({ silent: true });
  }
}

async function loadTimelineModule(cfg: { repoRoot: string; packDir?: string | null }): Promise<{
  buildPaintedTimeline: (
    scene: RecapScene,
    fps?: number,
    preAdapted?: unknown,
    opts?: { leaderRiderId?: string | null; riderId?: string | null; freeRide?: boolean; privacyEndpointM?: number },
  ) => { totalFrames: number; totalDurationMs: number };
  toTimelineSummary: (timeline: unknown) => PaintedTimelineSummary;
  buildPersonalPhotoPlan: (timeline: PaintedTimelineSummary, photos: readonly RecapPersonalPhoto[]) => PersonalPhotoPlan;
  applyPhotoPlanToTimelineSummary: (summary: PaintedTimelineSummary, plan: PersonalPhotoPlan) => PaintedTimelineSummary;
}> {
  // 套件模式：套件內預先打包的 timeline.mjs（內容與 apps/video/src/painted/timeline.ts 同一份原始碼）
  const modPath = cfg.packDir
    ? path.join(cfg.packDir, 'worker', 'timeline.mjs')
    : path.join(cfg.repoRoot, 'apps/video/src/painted/timeline.ts');
  return (await import(pathToFileURL(modPath).href)) as {
    buildPaintedTimeline: (
      scene: RecapScene,
      fps?: number,
      preAdapted?: unknown,
      opts?: { leaderRiderId?: string | null; riderId?: string | null; freeRide?: boolean; privacyEndpointM?: number },
    ) => { totalFrames: number; totalDurationMs: number };
    toTimelineSummary: (timeline: unknown) => PaintedTimelineSummary;
    buildPersonalPhotoPlan: (timeline: PaintedTimelineSummary, photos: readonly RecapPersonalPhoto[]) => PersonalPhotoPlan;
    applyPhotoPlanToTimelineSummary: (summary: PaintedTimelineSummary, plan: PersonalPhotoPlan) => PaintedTimelineSummary;
  };
}

async function runPaintedBase(cfg: PaintedBaseWorkerConfig, bundleDir: string): Promise<void> {
  const { openBrowser, renderMedia, selectComposition } = await loadRenderer(cfg);
  const scene = JSON.parse(fs.readFileSync(cfg.sceneFile, 'utf8')) as RecapScene;
  const map = JSON.parse(fs.readFileSync(cfg.mapFile, 'utf8')) as { riderTrails?: unknown };
  const leaderRiderId = cfg.leaderRiderId ?? null;
  const freeRide = Array.isArray(map?.riderTrails);
  const timelineMod = await loadTimelineModule(cfg);
  const timeline = timelineMod.buildPaintedTimeline(scene, RECAP_VIDEO_FPS, undefined, {
    leaderRiderId,
    freeRide,
    privacyEndpointM: cfg.privacyEndpointM,
  });
  const rawSummary = timelineMod.toTimelineSummary(timeline);

  const hostPhotosInput = (cfg.photos ?? []).filter((p) => fs.existsSync(p.filePath));
  const hasHostPhotos = hostPhotosInput.length > 0;
  const workDir = path.dirname(cfg.outFile);
  const rawBaseFile = hasHostPhotos ? path.join(workDir, 'raw-painted-base.mp4') : cfg.outFile;
  const linkedFiles: string[] = [];
  const tempClips: string[] = [];
  let cleanupWritableBundle: (() => void) | undefined;
  if (hasHostPhotos) tempClips.push(rawBaseFile);

  const paintedInputProps = {
    scene,
    map,
    leaderRiderId,
    ...(cfg.privacyEndpointM !== undefined ? { privacyEndpointM: cfg.privacyEndpointM } : {}),
  } as unknown as Record<string, unknown>;

  // 全程僅開啟單一 headless Chrome 實例，若公版有主辦照片則直接共用同一瀏覽器渲染照片停格卡
  const browser = await openBrowser('chrome', {
    browserExecutable: cfg.chromePath,
    chromeMode: 'chrome-for-testing',
    chromiumOptions: { gl: 'angle' },
  });

  try {
    const paintedComp = await selectComposition({
      serveUrl: bundleDir,
      puppeteerInstance: browser,
      id: COMPOSITION_PAINTED,
      inputProps: paintedInputProps,
      logLevel: 'warn',
    });
    const baseProgressScale = hasHostPhotos ? 0.78 : 1;
    await renderMedia({
      serveUrl: bundleDir,
      puppeteerInstance: browser,
      composition: paintedComp,
      inputProps: paintedInputProps,
      codec: 'h264',
      crf: 19,
      concurrency: REMOTION_CONCURRENCY,
      outputLocation: rawBaseFile,
      overwrite: true,
      logLevel: 'warn',
      onProgress: ({ progress }) => console.log(`PROGRESS ${(progress * baseProgressScale).toFixed(3)}`),
    });

    if (!hasHostPhotos) {
      await browser.close({ silent: true });
      const durationMs = Math.round((paintedComp.durationInFrames / paintedComp.fps) * 1000);
      fs.writeFileSync(cfg.resultFile, JSON.stringify({ durationMs, timeline: rawSummary }));
      return;
    }

    const writable = prepareWritableBundle(bundleDir, workDir, Boolean(cfg.packDir));
    cleanupWritableBundle = writable.cleanup;
    const personalBundleDir = writable.dir;

    const baseStaticName = `base-raw-${process.pid}.mp4`;
    linkedFiles.push(linkIntoPublic(personalBundleDir, rawBaseFile, baseStaticName));
    const hostPersonalPhotos: RecapPersonalPhoto[] = hostPhotosInput.map((p, idx) => {
      const staticName = `host-photo-${process.pid}-${idx}.jpg`;
      linkedFiles.push(linkIntoPublic(personalBundleDir, p.filePath, staticName));
      return {
        id: p.id,
        routeDistM: p.routeDistM,
        takenAt: p.takenAt ?? null,
        caption: p.caption,
        uploaderName: p.uploaderName,
        imageUrl: staticName,
      };
    });

    const plan = timelineMod.buildPersonalPhotoPlan(rawSummary, hostPersonalPhotos);
    const ops = buildSegmentOps(plan);
    const freezeOps = ops
      .map((op, index) => ({ op, index }))
      .filter((entry) => entry.op.kind === 'freeze');
    const canFastStitch = Boolean(
      cfg.ffmpegPath &&
        fs.existsSync(cfg.ffmpegPath) &&
        freezeOps.length > 0 &&
        ops.some((o) => o.kind === 'play'),
    );

    const personalInputProps = {
      baseVideoSrc: baseStaticName,
      photos: hostPersonalPhotos,
      timeline: rawSummary,
    } as unknown as Record<string, unknown>;

    const personalComp = await selectComposition({
      serveUrl: personalBundleDir,
      puppeteerInstance: browser,
      id: COMPOSITION_PERSONAL,
      inputProps: personalInputProps,
      logLevel: 'warn',
    });
    const durationFrames = personalComp.durationInFrames;
    const fps = personalComp.fps;
    const freezeClips = new Map<number, string>();

    if (!canFastStitch) {
      await renderMedia({
        serveUrl: personalBundleDir,
        puppeteerInstance: browser,
        composition: personalComp,
        inputProps: personalInputProps,
        codec: 'h264',
        crf: 19,
        concurrency: REMOTION_CONCURRENCY,
        outputLocation: cfg.outFile,
        overwrite: true,
        logLevel: 'warn',
        onProgress: ({ progress }) => console.log(`PROGRESS ${(0.78 + progress * 0.22).toFixed(3)}`),
      });
      await browser.close({ silent: true });
    } else {
      const totalFreezeFrames = freezeOps.reduce((sum, e) => sum + e.op.durationFrames, 0);
      let doneFreezeFrames = 0;
      for (let i = 0; i < freezeOps.length; i++) {
        const { op, index } = freezeOps[i]!;
        const clipPath = path.join(workDir, `host-freeze-${i}.mp4`);
        tempClips.push(clipPath);
        await renderMedia({
          serveUrl: personalBundleDir,
          puppeteerInstance: browser,
          composition: personalComp,
          inputProps: personalInputProps,
          codec: 'h264',
          crf: 18,
          concurrency: REMOTION_CONCURRENCY,
          frameRange: [op.startFrame, op.startFrame + op.durationFrames - 1],
          outputLocation: clipPath,
          overwrite: true,
          logLevel: 'warn',
          onProgress: ({ progress }) => {
            const frac =
              totalFreezeFrames > 0 ? (doneFreezeFrames + progress * op.durationFrames) / totalFreezeFrames : 1;
            console.log(`PROGRESS ${(0.78 + frac * 0.14).toFixed(3)}`);
          },
        });
        doneFreezeFrames += op.durationFrames;
        freezeClips.set(index, clipPath);
      }
      await browser.close({ silent: true });

      await stitchWithFfmpeg({
        ffmpegPath: cfg.ffmpegPath!,
        cwd: cfg.packDir ? path.dirname(cfg.ffmpegPath!) : undefined,
        baseVideoFile: rawBaseFile,
        ops,
        freezeClips,
        fps,
        totalFrames: durationFrames,
        outFile: cfg.outFile,
        onProgress: (f) => console.log(`PROGRESS ${(0.92 + f * 0.08).toFixed(3)}`),
      });
    }

    const shiftedSummary = timelineMod.applyPhotoPlanToTimelineSummary(rawSummary, plan);
    const durationMs = Math.round((durationFrames / fps) * 1000);
    fs.writeFileSync(cfg.resultFile, JSON.stringify({ durationMs, timeline: shiftedSummary }));
  } finally {
    await browser.close({ silent: true }).catch(() => {});
    for (const f of linkedFiles) fs.rmSync(f, { force: true });
    for (const f of tempClips) fs.rmSync(f, { force: true });
    cleanupWritableBundle?.();
  }
}

interface TimelineSegmentOp {
  kind: 'play' | 'freeze';
  /** play: 公版起始格；freeze: recap-personal 的起始格 */
  startFrame: number;
  durationFrames: number;
}

/** 將連續的 freeze 切片合併為單一 Remotion frameRange 區段，減少渲染呼叫次數 */
function buildSegmentOps(plan: PersonalPhotoPlan): TimelineSegmentOp[] {
  const ops: TimelineSegmentOp[] = [];
  for (const slice of plan.slices) {
    if (slice.durationFrames <= 0) continue;
    if (slice.kind === 'play') {
      ops.push({ kind: 'play', startFrame: slice.baseFrame, durationFrames: slice.durationFrames });
    } else {
      const prev = ops[ops.length - 1];
      if (prev && prev.kind === 'freeze' && prev.startFrame + prev.durationFrames === slice.outputStartFrame) {
        prev.durationFrames += slice.durationFrames;
      } else {
        ops.push({ kind: 'freeze', startFrame: slice.outputStartFrame, durationFrames: slice.durationFrames });
      }
    }
  }
  return ops;
}

/** 以單一 ffmpeg filter_complex 精準裁切公版 play 段並拼接 Remotion 渲染好的照片停格段 */
async function stitchWithFfmpeg(params: {
  ffmpegPath: string;
  baseVideoFile: string;
  ops: TimelineSegmentOp[];
  freezeClips: Map<number, string>;
  fps: number;
  totalFrames: number;
  outFile: string;
  onProgress: (f: number) => void;
  /** 套件內附的 ffmpeg 用相對路徑找旁邊的 libav*.dylib，要在它所在的資料夾執行（Remotion 自己也這樣呼叫）；本機 ffmpeg 不需要 */
  cwd?: string;
}): Promise<void> {
  const { ffmpegPath, baseVideoFile, ops, freezeClips, fps, totalFrames, outFile, onProgress } = params;
  const inputArgs: string[] = ['-i', baseVideoFile];
  const freezeInputIndex = new Map<number, number>();
  let nextInputIdx = 1;
  for (const [opIdx, clipPath] of freezeClips.entries()) {
    inputArgs.push('-i', clipPath);
    freezeInputIndex.set(opIdx, nextInputIdx++);
  }

  const filters: string[] = [];
  const labels: string[] = [];
  for (let i = 0; i < ops.length; i++) {
    const op = ops[i]!;
    const lbl = `[s${i}]`;
    labels.push(lbl);
    if (op.kind === 'play') {
      const endFrame = op.startFrame + op.durationFrames;
      filters.push(`[0:v]trim=start_frame=${op.startFrame}:end_frame=${endFrame},setpts=PTS-STARTPTS,fps=${fps},format=yuv420p${lbl}`);
    } else {
      const inIdx = freezeInputIndex.get(i)!;
      filters.push(`[${inIdx}:v]trim=start_frame=0:end_frame=${op.durationFrames},setpts=PTS-STARTPTS,fps=${fps},format=yuv420p${lbl}`);
    }
  }
  filters.push(`${labels.join('')}concat=n=${labels.length}:v=1:a=0[vout]`);

  const args = [
    '-y',
    '-loglevel',
    'error',
    '-progress',
    'pipe:1',
    ...inputArgs,
    '-filter_complex',
    filters.join(';'),
    '-map',
    '[vout]',
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-crf',
    '19',
    '-pix_fmt',
    'yuv420p',
    '-r',
    String(fps),
    '-movflags',
    '+faststart',
    outFile,
  ];

  const ff = spawn(ffmpegPath, args, { stdio: ['ignore', 'pipe', 'pipe'], ...(params.cwd ? { cwd: params.cwd } : {}) });
  activeChild = ff;
  let errTail = '';
  let outBuf = '';
  ff.stdout.on('data', (d: Buffer) => {
    outBuf += d.toString();
    let nl: number;
    while ((nl = outBuf.indexOf('\n')) >= 0) {
      const line = outBuf.slice(0, nl).trim();
      outBuf = outBuf.slice(nl + 1);
      if (line.startsWith('frame=')) {
        const frame = Number(line.slice(6));
        if (Number.isFinite(frame) && totalFrames > 0) {
          onProgress(Math.min(1, Math.max(0, frame / totalFrames)));
        }
      }
    }
  });
  ff.stderr.on('data', (d: Buffer) => (errTail = (errTail + d.toString()).slice(-1500)));
  const code = await new Promise<number>((resolve) => ff.once('exit', (c) => resolve(c ?? -1)));
  activeChild = null;
  if (code !== 0) {
    throw new Error(`ffmpeg 拼接個人版失敗（結束碼 ${code}）${errTail ? `：${errTail.trim().slice(0, 200)}` : ''}`);
  }
  onProgress(1);
}

async function runPaintedPersonal(cfg: PaintedPersonalWorkerConfig, bundleDir: string): Promise<void> {
  const { openBrowser, renderMedia, selectComposition } = await loadRenderer(cfg);
  const linkedFiles: string[] = [];
  const tempClips: string[] = [];
  const workDir = path.dirname(cfg.outFile);
  const writable = prepareWritableBundle(bundleDir, workDir, Boolean(cfg.packDir));
  const serveDir = writable.dir;
  const baseStaticName = `base-${process.pid}.mp4`;
  linkedFiles.push(linkIntoPublic(serveDir, cfg.baseVideoFile, baseStaticName));

  const personalPhotos: RecapPersonalPhoto[] = cfg.photos.map((p, idx) => {
    const staticName = `photo-${process.pid}-${idx}.jpg`;
    linkedFiles.push(linkIntoPublic(serveDir, p.filePath, staticName));
    return {
      id: p.id,
      routeDistM: p.routeDistM,
      takenAt: p.takenAt ?? null,
      caption: p.caption,
      uploaderName: p.uploaderName,
      imageUrl: staticName,
    };
  });

  try {
    const timelineMod = await loadTimelineModule(cfg);
    const plan = timelineMod.buildPersonalPhotoPlan(cfg.timeline, personalPhotos);
    const ops = buildSegmentOps(plan);
    const freezeOps = ops
      .map((op, index) => ({ op, index }))
      .filter((entry) => entry.op.kind === 'freeze');

    const inputProps = {
      baseVideoSrc: baseStaticName,
      photos: personalPhotos,
      timeline: cfg.timeline,
    } as unknown as Record<string, unknown>;

    const canFastStitch = Boolean(cfg.ffmpegPath && fs.existsSync(cfg.ffmpegPath) && freezeOps.length > 0 && ops.some((o) => o.kind === 'play'));

    // 全程共用同一個 headless Chrome 實例，避免多開瀏覽器與重複冷啟動
    const browser = await openBrowser('chrome', {
      browserExecutable: cfg.chromePath,
      chromeMode: 'chrome-for-testing',
      chromiumOptions: { gl: 'angle' },
    });
    let durationFrames = plan.outputTotalFrames;
    let fps = cfg.timeline.fps || RECAP_VIDEO_FPS;
    const freezeClips = new Map<number, string>();
    try {
      const composition = await selectComposition({
        serveUrl: serveDir,
        puppeteerInstance: browser,
        id: COMPOSITION_PERSONAL,
        inputProps,
        logLevel: 'warn',
      });
      durationFrames = composition.durationInFrames;
      fps = composition.fps;

      if (!canFastStitch) {
        await renderMedia({
          serveUrl: serveDir,
          puppeteerInstance: browser,
          composition,
          inputProps,
          codec: 'h264',
          crf: 19,
          concurrency: REMOTION_CONCURRENCY,
          outputLocation: cfg.outFile,
          overwrite: true,
          logLevel: 'warn',
          onProgress: ({ progress }) => console.log(`PROGRESS ${progress.toFixed(3)}`),
        });
      } else {
        // 只用 Remotion 渲染每個照片停格段（每張 60 格），其餘公版段交由 ffmpeg 精準拼接
        const totalFreezeFrames = freezeOps.reduce((sum, e) => sum + e.op.durationFrames, 0);
        let doneFreezeFrames = 0;

        for (let i = 0; i < freezeOps.length; i++) {
          const { op, index } = freezeOps[i]!;
          const clipPath = path.join(workDir, `freeze-${i}.mp4`);
          tempClips.push(clipPath);
          const rangeStart = op.startFrame;
          const rangeEnd = op.startFrame + op.durationFrames - 1;
          await renderMedia({
            serveUrl: serveDir,
            puppeteerInstance: browser,
            composition,
            inputProps,
            codec: 'h264',
            crf: 18,
            concurrency: REMOTION_CONCURRENCY,
            frameRange: [rangeStart, rangeEnd],
            outputLocation: clipPath,
            overwrite: true,
            logLevel: 'warn',
            onProgress: ({ progress }) => {
              const frac = totalFreezeFrames > 0 ? (doneFreezeFrames + progress * op.durationFrames) / totalFreezeFrames : 1;
              console.log(`PROGRESS ${(frac * 0.72).toFixed(3)}`);
            },
          });
          doneFreezeFrames += op.durationFrames;
          freezeClips.set(index, clipPath);
        }
      }
    } finally {
      await browser.close({ silent: true });
    }

    if (canFastStitch && cfg.ffmpegPath) {
      await stitchWithFfmpeg({
        ffmpegPath: cfg.ffmpegPath,
        cwd: cfg.packDir ? path.dirname(cfg.ffmpegPath) : undefined,
        baseVideoFile: cfg.baseVideoFile,
        ops,
        freezeClips,
        fps,
        totalFrames: durationFrames,
        outFile: cfg.outFile,
        onProgress: (f) => console.log(`PROGRESS ${(0.72 + f * 0.28).toFixed(3)}`),
      });
    }

    const durationMs = Math.round((durationFrames / fps) * 1000);
    fs.writeFileSync(cfg.resultFile, JSON.stringify({ durationMs }));
  } finally {
    for (const f of linkedFiles) fs.rmSync(f, { force: true });
    for (const f of tempClips) fs.rmSync(f, { force: true });
    writable.cleanup?.();
  }
}

async function main(): Promise<void> {
  const cfg = JSON.parse(fs.readFileSync(process.argv[2]!, 'utf8')) as WorkerConfig;
  const bundleDir = await ensureBundle(cfg);
  if (cfg.mode === 'painted-base') {
    await runPaintedBase(cfg, bundleDir);
  } else if (cfg.mode === 'painted-personal') {
    await runPaintedPersonal(cfg, bundleDir);
  } else {
    await runMap3d(cfg, bundleDir);
  }
}

main().then(
  () => process.exit(0),
  (err: unknown) => {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(err);
    console.log(`ERROR 影片合成失敗：${msg.split('\n')[0]!.slice(0, 200)}`);
    process.exit(1);
  },
);
