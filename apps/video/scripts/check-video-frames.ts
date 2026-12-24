/**
 * 逐格壞格檢查腳本：
 * 用單次 ffmpeg 解碼整支影片所有畫格（縮放至 180×320 RGB），逐格檢查：
 * 1. 單格突變（temporal_spike）：frame[i] 與前後相鄰格 i-1、i+1 差異均大，但 i-1 與 i+1 幾乎連續；
 *    （正常切鏡／轉場卡片只會有一側大跳動，不會誤報）
 * 2. 畫面重複拼貼（spatial_tiling）：檢查 Chromium ANGLE 壞格常見的「左上角畫面在垂直／水平週期性重複」特徵
 *    （即使連續兩格都壞格也能抓出）。
 *
 * 用法：
 *   node --import tsx apps/video/scripts/check-video-frames.ts <video1.mp4> [video2.mp4 ...] [--json <out.json>]
 */
import fs from 'node:fs';
import { spawn } from 'node:child_process';

const W = 180;
const H = 320;
const FRAME_BYTES = W * H * 3;
const FPS = 30;

export interface BadFrameReport {
  frame: number;
  timeSec: number;
  reasons: string[];
  dPrev: number;
  dNext: number;
  dSkip: number;
  tileMae: number | null;
}

export interface VideoCheckResult {
  file: string;
  frameCount: number;
  badFrames: BadFrameReport[];
}

function frameMae(buf: Buffer, a: number, b: number): number {
  const oa = a * FRAME_BYTES;
  const ob = b * FRAME_BYTES;
  let sum = 0;
  // 每 2 像素抽樣一次兼顧精準與速度
  for (let i = 0; i < FRAME_BYTES; i += 6) {
    sum +=
      Math.abs(buf[oa + i]! - buf[ob + i]!) +
      Math.abs(buf[oa + i + 1]! - buf[ob + i + 1]!) +
      Math.abs(buf[oa + i + 2]! - buf[ob + i + 2]!);
  }
  return sum / (FRAME_BYTES / 2);
}

/**
 * 偵測左上角重複拼貼壞格：
 * 針對 y=4..24 的橫條（寬 0..108），檢查是否有顯著對比（std > 14），
 * 並在垂直偏移 dy ∈ [48..104] 與 2*dy 處同時出現低 MAE（< 8.5）與高相關係數（corr > 0.80），
 * 徹底抓出 Chromium ANGLE 畫面複製壞格，同時避免平滑綠地全覽圖誤報。
 */
function detectVerticalTiling(buf: Buffer, frameIdx: number): number | null {
  const base = frameIdx * FRAME_BYTES;
  const stripH = 18;
  const stripW = 100;
  const y0 = 4;

  const sampleLum = (startY: number): number[] => {
    const out: number[] = [];
    for (let y = startY; y < startY + stripH; y += 2) {
      for (let x = 4; x < 4 + stripW; x += 2) {
        const idx = base + (y * W + x) * 3;
        out.push((buf[idx]! + buf[idx + 1]! + buf[idx + 2]!) / 3);
      }
    }
    return out;
  };

  const lum0 = sampleLum(y0);
  const mean0 = lum0.reduce((a, b) => a + b, 0) / lum0.length;
  const var0 = lum0.reduce((a, v) => a + (v - mean0) ** 2, 0) / lum0.length;
  const std0 = Math.sqrt(var0);
  if (std0 < 14) return null;

  const corr = (a: number[], mA: number, sA: number, b: number[]) => {
    const mB = b.reduce((acc, v) => acc + v, 0) / b.length;
    let cov = 0;
    let varB = 0;
    for (let i = 0; i < a.length; i++) {
      const da = a[i]! - mA;
      const db = b[i]! - mB;
      cov += da * db;
      varB += db * db;
    }
    const sB = Math.sqrt(varB / b.length);
    if (sA < 1e-4 || sB < 1e-4) return 0;
    return cov / a.length / (sA * sB);
  };

  let bestMae = Infinity;
  const mae = (dy: number) => {
    let sum = 0;
    let n = 0;
    for (let y = y0; y < y0 + stripH; y += 2) {
      for (let x = 4; x < 4 + stripW; x += 2) {
        const i = base + (y * W + x) * 3;
        const j = i + dy * W * 3;
        sum += Math.abs(buf[i]! - buf[j]!) +
          Math.abs(buf[i + 1]! - buf[j + 1]!) +
          Math.abs(buf[i + 2]! - buf[j + 2]!);
        n += 3;
      }
    }
    return sum / n;
  };
  // Downscaling rounds each repeated strip independently. A 356 px period
  // at 1/6 scale gives copies at rows 59 and 119, not 59 and 118.
  for (let dy = 48; dy <= 104; dy++) {
    const first = mae(dy);
    if (first >= 8.5 || corr(lum0, mean0, std0, sampleLum(y0 + dy)) <= 0.8) continue;
    for (let copy = 2 * dy - 1; copy <= 2 * dy + 1; copy++) {
      const combined = Math.max(first, mae(copy));
      if (combined < 8.5 && combined < bestMae && corr(lum0, mean0, std0, sampleLum(y0 + copy)) > 0.8) {
        bestMae = combined;
      }
    }
  }
  return bestMae < 8.5 ? Number(bestMae.toFixed(2)) : null;
}

// A 73 km recap exceeds the old 512 MiB decode limit. Keep only three
// adjacent frames, including across arbitrary ffmpeg pipe chunk boundaries.
export async function checkVideoFrames(videoPath: string): Promise<VideoCheckResult> {
  const decoder = spawn('ffmpeg', [
    '-v', 'error', '-xerror', '-i', videoPath, '-vf', `scale=${W}:${H}:flags=area`,
    '-fps_mode', 'passthrough', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1',
  ], { stdio: ['ignore', 'pipe', 'inherit'] });
  const done = new Promise<number | null>((resolve, reject) => {
    decoder.once('error', reject);
    decoder.once('close', resolve);
  });
  const raw = Buffer.alloc(FRAME_BYTES * 3);
  const badFrames: BadFrameReport[] = [];
  let frameCount = 0;
  function inspect(i: number, hasNext: boolean) {
    const current = i % 3, prev = (i + 2) % 3, next = (i + 1) % 3;
    const dPrev = i > 0 ? frameMae(raw, current, prev) : 0;
    const dNext = hasNext ? frameMae(raw, current, next) : 0;
    const dSkip = i > 0 && hasNext ? frameMae(raw, prev, next) : 0;
    const reasons: string[] = [];
    // 1. 單格突變：與前後相鄰兩格都大幅偏離，但前後兩格彼此很接近
    const minAdj = Math.min(dPrev, dNext);
    if (i > 0 && hasNext && minAdj > 11 && dSkip < minAdj * 0.55) {
      reasons.push('temporal_spike');
    }

    // 2. 畫面重複拼貼（左上角反覆複製）
    const tileMae = detectVerticalTiling(raw, current);
    if (tileMae !== null) {
      reasons.push('spatial_tiling');
    }

    if (reasons.length > 0) {
      badFrames.push({
        frame: i,
        timeSec: Number((i / FPS).toFixed(2)),
        reasons,
        dPrev: Number(dPrev.toFixed(2)),
        dNext: Number(dNext.toFixed(2)),
        dSkip: Number(dSkip.toFixed(2)),
        tileMae,
      });
    }
  }

  let filled = 0;
  for await (const chunk of decoder.stdout) {
    for (let pos = 0; pos < chunk.length;) {
      const size = Math.min(FRAME_BYTES - filled, chunk.length - pos);
      chunk.copy(raw, (frameCount % 3) * FRAME_BYTES + filled, pos, pos + size);
      pos += size;
      filled += size;
      if (filled === FRAME_BYTES) {
        if (frameCount) inspect(frameCount - 1, true);
        frameCount++;
        filled = 0;
      }
    }
  }
  if ((await done) !== 0 || filled || !frameCount) throw new Error(`ffmpeg decode failed for ${videoPath}`);
  inspect(frameCount - 1, false);
  return { file: videoPath, frameCount, badFrames };
}

// CLI 入口
if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  let jsonOut: string | null = null;
  const files: string[] = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--json' && args[i + 1]) {
      jsonOut = args[++i]!;
    } else {
      files.push(args[i]!);
    }
  }
  if (!files.length) {
    console.error('Usage: check-video-frames.ts <video.mp4> [...] [--json <out.json>]');
    process.exit(2);
  }
  const results: VideoCheckResult[] = [];
  for (const file of files) results.push(await checkVideoFrames(file));
  for (const r of results) {
    console.log(
      `[check-video-frames] ${r.file}: ${r.frameCount} frames, badFrames=${r.badFrames.length}`,
    );
    for (const b of r.badFrames) {
      console.log(
        `  frame=${b.frame} (${b.timeSec.toFixed(2)}s) reasons=${b.reasons.join(',')} dPrev=${b.dPrev} dNext=${b.dNext} dSkip=${b.dSkip} tileMae=${b.tileMae}`,
      );
    }
  }
  if (jsonOut) {
    fs.writeFileSync(jsonOut, JSON.stringify(results, null, 2));
  }
  const totalBad = results.reduce((acc, r) => acc + r.badFrames.length, 0);
  process.exit(totalBad > 0 ? 1 : 0);
}
