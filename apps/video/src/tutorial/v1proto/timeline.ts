/**
 * V1 雛形預覽的時間軸：S01（小光騎車）→ S03（阿傑肩後推進螢幕、切全螢幕錄影）→ 角色一覽。
 * 鏡頭長度 = 前留白 + 旁白 + 後留白，且不短於劇本秒數（S01 8 秒、S03 11 秒）。純函式。
 */
import { estimateSpeechSec, LINE_GAP_SEC, narrationHash, type TimedLine } from '../timing.js';
import type { NarrationManifest } from '../types.js';
import { V1_V2_NARRATION } from './narration.js';

export const PROTO_VIDEO_ID = 'v1proto';
export const PROTO_VOICE = 'BreezyVoice';

export const PROTO_SHOTS = [
  { id: 'S01', minSec: 8, leadSec: 0.8, tailSec: 0.8 },
  { id: 'S03', minSec: 11, leadSec: 0.6, tailSec: 0.6 },
] as const;

/** S03 最後切成全螢幕錄影並亮標題的秒數 */
export const S03_FULLSCREEN_SEC = 3.4;
/** 片尾角色一覽卡 */
export const LINEUP_SEC = 3;
/** 預覽上限（任務卡：≤ 30 秒） */
export const PROTO_MAX_SEC = 30;

export interface ProtoShot {
  id: string;
  startFrame: number;
  durationInFrames: number;
  audio: { file: string; fromFrame: number } | null;
  lines: TimedLine[];
  timingSource: 'audio' | 'estimate';
}

export interface ProtoTimeline {
  fps: number;
  shots: ProtoShot[];
  lineup: { startFrame: number; durationInFrames: number };
  totalFrames: number;
}

function shotLines(id: string) {
  const shot = V1_V2_NARRATION.find((s) => s.id === id);
  if (!shot) throw new Error(`劇本沒有 ${id}`);
  return shot.lines;
}

/** 旁白清單裡這個鏡頭的音檔是否對得上目前的劇本（句數與唸稿雜湊） */
export function usableNarration(manifest: NarrationManifest | null, id: string) {
  const entry = manifest?.shots[id];
  if (!manifest || manifest.videoId !== PROTO_VIDEO_ID || !entry) return null;
  const lines = shotLines(id);
  if (entry.lines.length !== lines.length) return null;
  if (entry.textHash !== narrationHash(lines, manifest.voice, manifest.rate)) return null;
  return entry;
}

export function buildV1ProtoTimeline(manifest: NarrationManifest | null, fps: number): ProtoTimeline {
  const shots: ProtoShot[] = [];
  let cursor = 0;
  for (const spec of PROTO_SHOTS) {
    const lines = shotLines(spec.id);
    const entry = usableNarration(manifest, spec.id);
    let spans: { startSec: number; endSec: number }[];
    let speechSec: number;
    if (entry) {
      spans = entry.lines;
      speechSec = entry.durationSec;
    } else {
      spans = [];
      let t = 0;
      lines.forEach((l, i) => {
        if (i > 0) t += LINE_GAP_SEC;
        const d = estimateSpeechSec(l.zh);
        spans.push({ startSec: t, endSec: t + d });
        t += d;
      });
      speechSec = t;
    }
    const leadFrames = Math.round(spec.leadSec * fps);
    const speechFrames = Math.ceil(speechSec * fps);
    const natural = leadFrames + speechFrames + Math.round(spec.tailSec * fps);
    const durationInFrames = Math.max(natural, Math.round(spec.minSec * fps));
    const starts = spans.map((s) => leadFrames + Math.round(s.startSec * fps));
    const timed: TimedLine[] = lines.map((l, i) => ({
      ...l,
      startFrame: starts[i] ?? leadFrames,
      endFrame: starts[i + 1] ?? Math.min(durationInFrames, leadFrames + speechFrames + Math.round(0.5 * fps)),
    }));
    shots.push({
      id: spec.id,
      startFrame: cursor,
      durationInFrames,
      audio: entry ? { file: entry.file, fromFrame: leadFrames } : null,
      lines: timed,
      timingSource: entry ? 'audio' : 'estimate',
    });
    cursor += durationInFrames;
  }
  const lineup = { startFrame: cursor, durationInFrames: Math.round(LINEUP_SEC * fps) };
  return { fps, shots, lineup, totalFrames: cursor + lineup.durationInFrames };
}
