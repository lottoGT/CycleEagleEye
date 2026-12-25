/**
 * Remotion 渲染：
 * - map3d：由 RecapScene 與 RecapMapLayer 渲染 3D 地圖版（recap-map3d）；公版跟領騎人，個人版整段重新渲染、跟車手
 * - cute 公版：直接由 RecapScene 渲染 3D 手繪風（recap-painted）
 * - cute 個人版：公版 MP4＋個人照片停格合成（recap-personal ＋ ffmpeg 加速拼接）
 *
 * 打包與渲染皆在獨立的子行程（compose-worker.ts）跑，並用 nice 降低優先權；
 * 子行程裡 Remotion 開的 Chrome 與 ffmpeg 會繼承這個優先權，不拖慢正式服務。
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from '../../config.js';
import { videoRuntime, type VideoRuntime } from '../../videoPack/runtime.js';
import {
  VideoError,
  type Map3dRenderer,
  type Map3dRequest,
  type Map3dResult,
  type PaintedBaseRequest,
  type PaintedBaseResult,
  type PaintedPersonalRequest,
  type PaintedPersonalResult,
  type PaintedRenderer,
} from './types.js';

const WORKER = fileURLToPath(new URL('./compose-worker.ts', import.meta.url));

export interface RemotionComposerOptions {
  dataDir: string;
  chromePath?: string;
  ffmpegPath?: string;
}

/**
 * 這次渲染要用的環境：有影片製作套件就用套件（預先打包的模板、headless Chrome、內附 ffmpeg），
 * 否則用本機環境（即時打包、系統 Chrome、Homebrew ffmpeg）。測試可以用 opts 覆寫 Chrome 與 ffmpeg。
 * 設了 VIDEO_PACK_DIR 但套件無效時不退回本機環境（安裝包裡沒有 Remotion 打包器，退回也跑不起來）。
 */
function resolveRuntime(opts: RemotionComposerOptions): VideoRuntime {
  const rt = videoRuntime();
  if (!rt) throw new VideoError('還沒安裝影片製作套件，請先到設定頁下載');
  return {
    ...rt,
    chromePath: opts.chromePath ?? rt.chromePath,
    ffmpegPath: opts.ffmpegPath ?? rt.ffmpegPath,
  };
}

function chromeMissingMessage(rt: VideoRuntime, what: string): string {
  return rt.packDir ? '影片製作套件缺少 Chrome，請到設定頁重新下載套件' : `主機找不到 Chrome，無法產生${what}`;
}

async function runWorker(
  cfgFile: string,
  signal: AbortSignal,
  onProgress: (fraction: number) => void,
  workerFile: string = WORKER,
): Promise<void> {
  const nice = Math.max(0, Math.min(19, Number.isFinite(config.recapVideoNice) ? config.recapVideoNice : 10));
  const child = spawn('/usr/bin/nice', ['-n', String(nice), process.execPath, ...process.execArgv, workerFile, cfgFile], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const onAbort = () => child.kill('SIGTERM');
  signal.addEventListener('abort', onAbort);
  let failure = '';
  let tail = '';
  let buf = '';
  child.stdout.on('data', (d: Buffer) => {
    buf += d.toString();
    let nl: number;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (line.startsWith('PROGRESS ')) onProgress(Number(line.slice(9)));
      else if (line.startsWith('ERROR ')) failure = line.slice(6);
    }
  });
  child.stderr.on('data', (d: Buffer) => (tail = (tail + d.toString()).slice(-1500)));
  const code = await new Promise<number>((resolve) => child.once('exit', (c) => resolve(c ?? -1)));
  signal.removeEventListener('abort', onAbort);
  if (signal.aborted) throw new VideoError('影片工作已取消');
  if (code !== 0) {
    if (tail) console.error('[recap-video] compose worker stderr:', tail);
    throw new VideoError(failure || `影片合成失敗（結束碼 ${code}）`);
  }
}

export class RemotionMap3dRenderer implements Map3dRenderer {
  constructor(private readonly opts: RemotionComposerOptions) {}

  async render(req: Map3dRequest): Promise<Map3dResult> {
    const rt = resolveRuntime(this.opts);
    const chromePath = rt.chromePath;
    if (!fs.existsSync(chromePath)) throw new VideoError(chromeMissingMessage(rt, '3D 地圖版影片'));
    const dir = path.dirname(req.outFile);
    const sceneFile = path.join(dir, 'scene.json');
    const mapFile = path.join(dir, 'map.json');
    const resultFile = path.join(dir, 'result.json');
    const cfgFile = path.join(dir, 'map3d.json');
    fs.writeFileSync(sceneFile, JSON.stringify(req.scene));
    fs.writeFileSync(mapFile, JSON.stringify(req.map));
    fs.writeFileSync(
      cfgFile,
      JSON.stringify({
        mode: 'map3d',
        packDir: rt.packDir,
        binariesDirectory: rt.binariesDirectory,
        repoRoot: config.repoRoot,
        cacheDir: path.join(this.opts.dataDir, 'recap', 'video-bundle'),
        chromePath,
        sceneFile,
        mapFile,
        leaderRiderId: req.leaderRiderId,
        privacyEndpointM: req.privacyEndpointM,
        riderId: req.riderId,
        resultFile,
        outFile: req.outFile,
      }),
    );
    await runWorker(cfgFile, req.signal, req.onProgress, rt.workerFile ?? WORKER);
    if (!fs.existsSync(resultFile)) throw new VideoError('3D 地圖版缺少輸出資訊');
    return JSON.parse(fs.readFileSync(resultFile, 'utf8')) as Map3dResult;
  }
}

export class RemotionPaintedRenderer implements PaintedRenderer {
  constructor(private readonly opts: RemotionComposerOptions) {}

  async renderBase(req: PaintedBaseRequest): Promise<PaintedBaseResult> {
    const rt = resolveRuntime(this.opts);
    const { chromePath, ffmpegPath } = rt;
    if (!fs.existsSync(chromePath)) throw new VideoError(chromeMissingMessage(rt, '手繪風影片'));
    const dir = path.dirname(req.outFile);
    const sceneFile = path.join(dir, 'scene.json');
    const mapFile = path.join(dir, 'map.json');
    const resultFile = path.join(dir, 'result.json');
    const cfgFile = path.join(dir, 'painted-base.json');
    fs.writeFileSync(sceneFile, JSON.stringify(req.scene));
    fs.writeFileSync(mapFile, JSON.stringify(req.map));
    fs.writeFileSync(
      cfgFile,
      JSON.stringify({
        mode: 'painted-base',
        packDir: rt.packDir,
        binariesDirectory: rt.binariesDirectory,
        repoRoot: config.repoRoot,
        cacheDir: path.join(this.opts.dataDir, 'recap', 'video-bundle'),
        chromePath,
        ffmpegPath: fs.existsSync(ffmpegPath) ? ffmpegPath : null,
        sceneFile,
        mapFile,
        leaderRiderId: req.leaderRiderId ?? null,
        ...(req.privacyEndpointM !== undefined ? { privacyEndpointM: req.privacyEndpointM } : {}),
        photos: req.photos ?? [],
        resultFile,
        outFile: req.outFile,
      }),
    );
    await runWorker(cfgFile, req.signal, req.onProgress, rt.workerFile ?? WORKER);
    if (!fs.existsSync(resultFile)) throw new VideoError('手繪風公版缺少輸出資訊');
    return JSON.parse(fs.readFileSync(resultFile, 'utf8')) as PaintedBaseResult;
  }

  async renderPersonal(req: PaintedPersonalRequest): Promise<PaintedPersonalResult> {
    const rt = resolveRuntime(this.opts);
    const { chromePath, ffmpegPath } = rt;
    if (!fs.existsSync(chromePath)) throw new VideoError(chromeMissingMessage(rt, '個人照片版影片'));
    const dir = path.dirname(req.outFile);
    const resultFile = path.join(dir, 'result.json');
    const cfgFile = path.join(dir, 'painted-personal.json');
    fs.writeFileSync(
      cfgFile,
      JSON.stringify({
        mode: 'painted-personal',
        packDir: rt.packDir,
        binariesDirectory: rt.binariesDirectory,
        repoRoot: config.repoRoot,
        cacheDir: path.join(this.opts.dataDir, 'recap', 'video-bundle'),
        chromePath,
        ffmpegPath: fs.existsSync(ffmpegPath) ? ffmpegPath : null,
        baseVideoFile: req.baseVideoFile,
        timeline: req.timeline,
        photos: req.photos,
        resultFile,
        outFile: req.outFile,
      }),
    );
    await runWorker(cfgFile, req.signal, req.onProgress, rt.workerFile ?? WORKER);
    if (!fs.existsSync(resultFile)) throw new VideoError('個人照片版缺少輸出資訊');
    return JSON.parse(fs.readFileSync(resultFile, 'utf8')) as PaintedPersonalResult;
  }
}
