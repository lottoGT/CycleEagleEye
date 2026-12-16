/**
 * 教學影片的時間計算：每個鏡頭的長度 = 前留白 + 旁白長度 + 後留白（至少 `minSeconds`）。
 * 旁白長度優先用 `narration.json` 裡的實際音檔長度；沒有音檔或劇本改過（雜湊不吻合）時，
 * 用字數估算，畫面照樣能預覽，只是沒有聲音。
 * 也負責字幕逐句的出現時間與背景音樂的 ducking 音量曲線。純函式，不依賴 Remotion。
 */
import { toSpokenText } from './pronunciation.js';
import type { NarrationManifest, ShotSpec, SubtitleLine, TutorialScript } from './types.js';

export const TUTORIAL_FPS = 30;
export const TUTORIAL_WIDTH = 1920;
export const TUTORIAL_HEIGHT = 1080;

/** 鏡頭開始到旁白開始的留白 */
export const LEAD_IN_SEC = 0.4;
/** 旁白結束到換鏡的留白 */
export const TAIL_SEC = 0.7;
/** 片頭：第一句旁白前讓音樂先響的時間 */
export const INTRO_SEC = 2.0;
/** 片尾：最後一句旁白後音樂恢復音量的時間 */
export const OUTRO_SEC = 3.5;
/** TTS 一句與一句之間插入的靜音（`tutorial-tts.ts` 也用這個值） */
export const LINE_GAP_SEC = 0.25;

/** 字數估算用的語速：中文字每秒幾個字（Meijia 預設語速約 4.3） */
const EST_CJK_PER_SEC = 4.3;
/** 一個英文單字約等於幾個中文字的時間 */
const EST_WORD_AS_CJK = 1.6;
/** 句中標點的停頓 */
const EST_PAUSE_SEC = 0.18;

export interface TimedLine extends SubtitleLine {
  /** 相對於鏡頭開始的幀 */
  startFrame: number;
  endFrame: number;
}

export interface TimedShot {
  spec: ShotSpec;
  startFrame: number;
  durationInFrames: number;
  /** 旁白音檔在鏡頭內的位置；沒有可用音檔時是 null */
  audio: { file: string; fromFrame: number; durationInFrames: number } | null;
  /** 旁白在鏡頭內的區間（不論有沒有音檔），ducking 用 */
  speechFromFrame: number;
  speechToFrame: number;
  lines: TimedLine[];
  timingSource: 'audio' | 'estimate';
}

export interface TutorialTimeline {
  fps: number;
  shots: TimedShot[];
  totalFrames: number;
}

/** 32 位元 FNV-1a，用來判斷音檔是不是用目前的劇本產生的（瀏覽器與 Node 都能跑） */
export function fnv1a(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

/** 一個鏡頭的唸稿雜湊：聲音、語速、唸稿任何一個改了都會變 */
export function narrationHash(lines: readonly SubtitleLine[], voice: string, rate: number): string {
  return fnv1a([voice, String(rate), ...lines.map((l) => toSpokenText(l.zh))].join('\n'));
}

/** 用字數估算一句旁白的秒數 */
export function estimateSpeechSec(zh: string): number {
  const spoken = toSpokenText(zh);
  const cjk = (spoken.match(/[㐀-鿿]/g) ?? []).length;
  const words = (spoken.match(/[A-Za-z0-9]+/g) ?? []).length;
  const pauses = (spoken.match(/[，、：；,;:]/g) ?? []).length;
  return (cjk + words * EST_WORD_AS_CJK) / EST_CJK_PER_SEC + pauses * EST_PAUSE_SEC;
}

/** 一個鏡頭各句的時間（秒，相對於旁白開始）；有可用音檔用音檔，否則估算 */
function shotSpeech(
  shot: ShotSpec,
  manifest: NarrationManifest | null,
): { source: 'audio' | 'estimate'; file: string | null; totalSec: number; lines: { startSec: number; endSec: number }[] } {
  const entry = manifest?.shots[shot.id];
  if (
    manifest &&
    entry &&
    entry.lines.length === shot.lines.length &&
    entry.textHash === narrationHash(shot.lines, manifest.voice, manifest.rate)
  ) {
    return { source: 'audio', file: entry.file, totalSec: entry.durationSec, lines: entry.lines };
  }
  const lines: { startSec: number; endSec: number }[] = [];
  let t = 0;
  shot.lines.forEach((line, i) => {
    if (i > 0) t += LINE_GAP_SEC;
    const d = estimateSpeechSec(line.zh);
    lines.push({ startSec: t, endSec: t + d });
    t += d;
  });
  return { source: 'estimate', file: null, totalSec: t, lines };
}

export function buildTutorialTimeline(
  script: TutorialScript,
  manifest: NarrationManifest | null,
  fps: number = TUTORIAL_FPS,
): TutorialTimeline {
  const usable = manifest && manifest.videoId === script.id ? manifest : null;
  const shots: TimedShot[] = [];
  let cursor = 0;
  script.shots.forEach((spec, index) => {
    const isFirst = index === 0;
    const isLast = index === script.shots.length - 1;
    const lead = isFirst ? Math.max(LEAD_IN_SEC, INTRO_SEC) : LEAD_IN_SEC;
    const tail = isLast ? Math.max(TAIL_SEC, OUTRO_SEC) : TAIL_SEC;
    const speech = shotSpeech(spec, usable);

    const leadFrames = Math.round(lead * fps);
    const speechFrames = Math.ceil(speech.totalSec * fps);
    const natural = leadFrames + speechFrames + Math.round(tail * fps);
    const durationInFrames = Math.max(natural, Math.round((spec.minSeconds ?? 0) * fps), 1);

    const starts = spec.lines.map((_, i) => leadFrames + Math.round((speech.lines[i]?.startSec ?? 0) * fps));
    const speechToFrame = leadFrames + speechFrames;
    const lines: TimedLine[] = spec.lines.map((line, i) => ({
      ...line,
      startFrame: starts[i] ?? leadFrames,
      // 字幕一直留到下一句開始；最後一句留到旁白結束後一點點，避免空窗閃爍
      endFrame: starts[i + 1] ?? Math.min(durationInFrames, speechToFrame + Math.round(0.5 * fps)),
    }));

    shots.push({
      spec,
      startFrame: cursor,
      durationInFrames,
      audio: speech.file ? { file: speech.file, fromFrame: leadFrames, durationInFrames: speechFrames } : null,
      speechFromFrame: leadFrames,
      speechToFrame,
      lines,
      timingSource: speech.source,
    });
    cursor += durationInFrames;
  });
  return { fps, shots, totalFrames: Math.max(1, cursor) };
}

export interface MusicLevels {
  /** 沒有旁白時的音量 */
  full: number;
  /** 旁白時壓低後的音量 */
  ducked: number;
  /** 壓低／恢復的過渡秒數 */
  rampSec: number;
  fadeInSec: number;
  fadeOutSec: number;
}

export const DEFAULT_MUSIC_LEVELS: MusicLevels = {
  full: 0.6,
  ducked: 0.12,
  rampSec: 0.5,
  fadeInSec: 1.0,
  fadeOutSec: 2.0,
};

/** 背景音樂在某一幀的音量：有旁白時壓低（ducking），片頭淡入、片尾淡出 */
export function musicVolumeAt(
  frame: number,
  timeline: TutorialTimeline,
  levels: MusicLevels = DEFAULT_MUSIC_LEVELS,
): number {
  const { fps, totalFrames } = timeline;
  const ramp = Math.max(1, levels.rampSec * fps);
  let duck = 0;
  for (const shot of timeline.shots) {
    if (shot.speechToFrame <= shot.speechFromFrame) continue;
    const a = shot.startFrame + shot.speechFromFrame;
    const b = shot.startFrame + shot.speechToFrame;
    let d = 0;
    if (frame >= a && frame <= b) d = 1;
    else if (frame < a && frame > a - ramp) d = 1 - (a - frame) / ramp;
    else if (frame > b && frame < b + ramp) d = 1 - (frame - b) / ramp;
    duck = Math.max(duck, d);
  }
  const base = levels.full + (levels.ducked - levels.full) * duck;
  const fadeIn = Math.min(1, Math.max(0, frame / Math.max(1, levels.fadeInSec * fps)));
  const fadeOut = Math.min(1, Math.max(0, (totalFrames - frame) / Math.max(1, levels.fadeOutSec * fps)));
  return base * fadeIn * fadeOut;
}
