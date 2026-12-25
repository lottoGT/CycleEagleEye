/** 手繪版照片穿插：用一次 ffmpeg filter_complex 把公版的 play 段與 Remotion 渲染好的停格段接起來 */

export interface TimelineSegmentOp {
  kind: 'play' | 'freeze';
  /** play: 公版起始格；freeze: recap-personal 的起始格 */
  startFrame: number;
  durationFrames: number;
}

/**
 * 影片工具裡的 FFmpeg 是 Remotion 的精簡版（--disable-filters），沒有 setpts、fps 這些濾鏡，
 * 這裡只能用 trim、format、concat。播放段的起點改用輸入端的 -ss：公版每段各開一次，
 * FFmpeg 會精準定位到那一幀並把時間戳歸零。各輸入都是我們自己用同一個 fps 渲染的，不需要轉 fps。
 *
 * freezeClips 的 key 是該停格段在 ops 裡的索引。
 */
export function stitchArgs({ baseVideoFile, ops, freezeClips, fps, outFile }: {
  baseVideoFile: string;
  ops: TimelineSegmentOp[];
  freezeClips: Map<number, string>;
  fps: number;
  outFile: string;
}): string[] {
  const inputArgs: string[] = [];
  const filters: string[] = [];
  const labels: string[] = [];
  ops.forEach((op, i) => {
    if (op.kind === 'play') {
      // 無條件捨去到微秒：四捨五入進位會跳過起始那一幀
      const seek = Math.floor((op.startFrame / fps) * 1e6) / 1e6;
      inputArgs.push('-ss', seek.toFixed(6), '-i', baseVideoFile);
    } else {
      inputArgs.push('-i', freezeClips.get(i)!);
    }
    labels.push(`[s${i}]`);
    filters.push(`[${i}:v]trim=end_frame=${op.durationFrames},format=yuv420p[s${i}]`);
  });
  filters.push(`${labels.join('')}concat=n=${labels.length}:v=1:a=0[vout]`);

  return [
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
}
