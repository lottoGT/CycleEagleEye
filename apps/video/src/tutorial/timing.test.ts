import { describe, expect, it } from 'vitest';
import { referencedAssets } from './assets.js';
import { kenBurnsTransform, fitContain, lerpKenBurns } from './layout.js';
import { PRONUNCIATION_RULES, toSpokenText } from './pronunciation.js';
import { TUTORIAL_SCRIPTS } from './scripts/index.js';
import { V1_V2_NARRATION, toBreezyText } from './v1proto/narration.js';
import { V1_SCRIPT } from './scripts/v1.js';
import {
  buildTutorialTimeline,
  DEFAULT_MUSIC_LEVELS,
  estimateSpeechSec,
  INTRO_SEC,
  LEAD_IN_SEC,
  musicVolumeAt,
  narrationHash,
  OUTRO_SEC,
  TAIL_SEC,
  type TimedShot,
} from './timing.js';
import type { NarrationManifest, TutorialScript } from './types.js';

const FPS = 30;

const tinyScript: TutorialScript = {
  id: 'vt',
  title: 'test',
  shots: [
    {
      id: 'A',
      label: 'a',
      visual: { kind: 'title', title: 't', sub: 's' },
      lines: [
        { zh: '第一句，', en: 'one' },
        { zh: '第二句。', en: 'two' },
      ],
    },
    {
      id: 'B',
      label: 'b',
      visual: { kind: 'title', title: 't', sub: 's' },
      minSeconds: 6,
      lines: [{ zh: '短。', en: 'short' }],
    },
    {
      id: 'C',
      label: 'c',
      visual: { kind: 'title', title: 't', sub: 's' },
      lines: [{ zh: '最後一句話。', en: 'last' }],
    },
  ],
};

function manifestFor(script: TutorialScript, durations: Record<string, number[]>): NarrationManifest {
  const voice = 'Meijia';
  const rate = 190;
  const shots: NarrationManifest['shots'] = {};
  for (const shot of script.shots) {
    const ds = durations[shot.id];
    if (!ds) continue;
    let t = 0;
    const lines = ds.map((d, i) => {
      if (i > 0) t += 0.25;
      const line = { startSec: t, endSec: t + d };
      t += d;
      return line;
    });
    shots[shot.id] = {
      file: `${script.id}/${shot.id}.wav`,
      textHash: narrationHash(shot.lines, voice, rate),
      durationSec: t,
      lines,
    };
  }
  return { videoId: script.id, voice, rate, shots };
}

describe('V1 劇本資料', () => {
  it('鏡號依序且不重複，含使用者追加的 S05b', () => {
    expect(V1_SCRIPT.shots.map((s) => s.id)).toEqual([
      'S01', 'S02', 'S03', 'S04', 'S04b', 'S05', 'S05b', 'S06', 'S07', 'S08',
    ]);
    expect(TUTORIAL_SCRIPTS.v1).toBe(V1_SCRIPT);
  });

  it('保留原試配音檔的逐句索引，只有 S03 第一句換成新品牌', () => {
    for (const original of V1_V2_NARRATION) {
      const final = V1_SCRIPT.shots.find((s) => s.id === original.id)!;
      if (original.id === 'S03') {
        expect(toBreezyText(final.lines[0]!.zh)).toContain('Cycle Eagle Eye');
        expect(final.lines.slice(1)).toEqual(original.lines.slice(1));
      } else {
        expect(final.lines).toEqual(original.lines);
      }
    }
    const traffic = V1_SCRIPT.shots.find((s) => s.id === 'S04b')!;
    expect(traffic.visual).toEqual({ kind: 'scene', scene: 'traffic-preview' });
    expect(traffic.lines[0]!.zh).not.toContain('未來');
    expect(traffic.lines[0]!.zh).toContain('模擬車流');
    expect(traffic.lines[1]!.zh).toContain('管制路段和時段');
  });

  it('雙行字幕的中文長度有上限，每句都有英文', () => {
    for (const shot of V1_SCRIPT.shots) {
      for (const line of shot.lines) {
        const width = line.zh.replace(/[A-Za-z0-9' ]+/g, 'W').length;
        expect(width, `${shot.id}: ${line.zh}`).toBeLessThanOrEqual(40);
        expect(line.en.trim().length).toBeGreaterThan(0);
      }
    }
  });

  it('定剪能在渲染前發現缺少的螢幕貼圖、觀戰室或聊天素材', () => {
    const files = referencedAssets(V1_SCRIPT);
    expect(files.filter((file) => file.startsWith('v1proto/spectator-frames/'))).toHaveLength(138);
    expect(files).toEqual(expect.arrayContaining(['v1/screen/broadcast.mp4', 'v1/screen/chat.mp4',
      'v1/screen/rank.png', 'v1/screen/camera.png', 'v1/screen/elevation.png',
      'v1/screen/traffic-live.mp4', 'v1/screen/road-alerts.png']));
    expect(files.some((file) => file.startsWith('refs/'))).toBe(false);
  });

  it('用估算時間時總長接近劇本的 90 秒（60–115 秒）', () => {
    const tl = buildTutorialTimeline(V1_SCRIPT, null, FPS);
    const sec = tl.totalFrames / FPS;
    expect(sec).toBeGreaterThan(60);
    expect(sec).toBeLessThan(115);
  });
});

describe('讀音修正', () => {
  it('英文品牌與縮寫換成好唸的寫法，中文不動', () => {
    expect(toSpokenText('Karoo 和 Garmin 車錶')).toBe('卡魯 和 嘎民 車錶');
    expect(toSpokenText('看 CCTV、下載 GPX、Strava 路線')).toBe('看 C C T V、下載 G P X、斯垂瓦 路線');
    expect(toSpokenText("用 CycleEagleEye，")).toBe('用 Cycle Eagle Eye，');
  });

  it('只比對整個英文單字', () => {
    expect(toSpokenText('MacBook 與 Apple')).toBe('MacBook 與 Apple');
    expect(toSpokenText('Mac 上的 App')).toBe('麥克 上的 APP');
  });

  it('修正表沒有重複的詞', () => {
    const keys = PRONUNCIATION_RULES.map((r) => r.match);
    expect(new Set(keys).size).toBe(keys.length);
  });
});

describe('時間計算', () => {
  it('沒有音檔時用字數估算，長度 = 留白 + 旁白，並尊重 minSeconds', () => {
    const tl = buildTutorialTimeline(tinyScript, null, FPS);
    const [a, b, c] = tl.shots as [TimedShot, TimedShot, TimedShot];
    expect(a.timingSource).toBe('estimate');
    expect(a.audio).toBeNull();
    const speechA = estimateSpeechSec('第一句，') + 0.25 + estimateSpeechSec('第二句。');
    expect(a.durationInFrames).toBe(
      Math.round(INTRO_SEC * FPS) + Math.ceil(speechA * FPS) + Math.round(TAIL_SEC * FPS),
    );
    expect(b.durationInFrames).toBe(6 * FPS);
    expect(c.durationInFrames).toBeGreaterThanOrEqual(Math.round((LEAD_IN_SEC + OUTRO_SEC) * FPS));
    expect(b.startFrame).toBe(a.durationInFrames);
    expect(c.startFrame).toBe(a.durationInFrames + b.durationInFrames);
    expect(tl.totalFrames).toBe(c.startFrame + c.durationInFrames);
  });

  it('有吻合的音檔時，鏡頭長度與字幕跟著音檔走', () => {
    const manifest = manifestFor(tinyScript, { A: [2, 3], B: [1], C: [4] });
    const tl = buildTutorialTimeline(tinyScript, manifest, FPS);
    const [a, b, c] = tl.shots as [TimedShot, TimedShot, TimedShot];
    expect(a.timingSource).toBe('audio');
    expect(a.audio).toEqual({ file: 'vt/A.wav', fromFrame: 60, durationInFrames: Math.ceil(5.25 * FPS) });
    expect(a.durationInFrames).toBe(60 + Math.ceil(5.25 * FPS) + 21);
    // 第二句在音檔 2.25 秒處開始，字幕第一句留到第二句開始
    expect(a.lines[1]!.startFrame).toBe(60 + Math.round(2.25 * FPS));
    expect(a.lines[0]!.endFrame).toBe(a.lines[1]!.startFrame);
    expect(b.durationInFrames).toBe(6 * FPS);
    expect(c.durationInFrames).toBe(12 + 4 * FPS + Math.round(OUTRO_SEC * FPS));
  });

  it('劇本改過（雜湊不吻合）或句數不同時，不用舊音檔', () => {
    const manifest = manifestFor(tinyScript, { A: [2, 3] });
    manifest.shots.A!.textHash = 'deadbeef';
    const tl = buildTutorialTimeline(tinyScript, manifest, FPS);
    expect(tl.shots[0]!.timingSource).toBe('estimate');
    expect(tl.shots[0]!.audio).toBeNull();

    const other = manifestFor(tinyScript, { A: [2, 3] });
    other.videoId = 'v9';
    expect(buildTutorialTimeline(tinyScript, other, FPS).shots[0]!.audio).toBeNull();
  });

  it('換聲音或語速會讓雜湊改變', () => {
    const lines = tinyScript.shots[0]!.lines;
    expect(narrationHash(lines, 'Meijia', 190)).not.toBe(narrationHash(lines, 'Flo', 190));
    expect(narrationHash(lines, 'Meijia', 190)).not.toBe(narrationHash(lines, 'Meijia', 200));
  });

  it('字幕時間不重疊、在鏡頭範圍內', () => {
    const tl = buildTutorialTimeline(V1_SCRIPT, null, FPS);
    for (const shot of tl.shots) {
      shot.lines.forEach((line, i) => {
        expect(line.startFrame).toBeLessThan(line.endFrame);
        expect(line.endFrame).toBeLessThanOrEqual(shot.durationInFrames);
        if (i > 0) expect(line.startFrame).toBeGreaterThanOrEqual(shot.lines[i - 1]!.endFrame);
      });
    }
  });
});

describe('背景音樂 ducking', () => {
  const manifest = manifestFor(tinyScript, { A: [2, 3], B: [1], C: [4] });
  const tl = buildTutorialTimeline(tinyScript, manifest, FPS);
  const L = DEFAULT_MUSIC_LEVELS;

  it('片頭從 0 淡入、片尾淡出到 0', () => {
    expect(musicVolumeAt(0, tl)).toBe(0);
    expect(musicVolumeAt(tl.totalFrames, tl)).toBe(0);
  });

  it('旁白前是正常音量，旁白中壓低', () => {
    // 片頭留白（淡入結束後、旁白開始前的 ramp 之前）
    expect(musicVolumeAt(Math.round(L.fadeInSec * FPS), tl)).toBeCloseTo(L.full, 5);
    const a = tl.shots[0]!;
    expect(musicVolumeAt(a.startFrame + a.speechFromFrame + 10, tl)).toBeCloseTo(L.ducked, 5);
  });

  it('片尾旁白結束後音量恢復', () => {
    const c = tl.shots[2]!;
    const after = c.startFrame + c.speechToFrame + Math.ceil(L.rampSec * FPS) + 1;
    expect(after).toBeLessThan(tl.totalFrames - L.fadeOutSec * FPS);
    expect(musicVolumeAt(after, tl)).toBeCloseTo(L.full, 5);
  });

  it('音量曲線連續（相鄰幀差距小）', () => {
    let prev = musicVolumeAt(0, tl);
    for (let f = 1; f <= tl.totalFrames; f++) {
      const v = musicVolumeAt(f, tl);
      expect(Math.abs(v - prev)).toBeLessThan(0.04);
      prev = v;
    }
  });
});

describe('截圖推移版面', () => {
  it('contain 置中', () => {
    expect(fitContain(16 / 9, 1920, 1080)).toEqual({ left: 0, top: 0, width: 1920, height: 1080 });
    const tall = fitContain(9 / 16, 1920, 1080);
    expect(tall.height).toBe(1080);
    expect(tall.left).toBeCloseTo((1920 - 607.5) / 2, 5);
  });

  it('放大後平移夾在素材範圍內，不露白邊', () => {
    expect(kenBurnsTransform({ cx: 0.5, cy: 0.5, zoom: 1 })).toEqual({ scale: 1, tx: 0, ty: 0 });
    const t = kenBurnsTransform({ cx: 0.95, cy: 0.05, zoom: 2 });
    expect(t.tx).toBe(-1);
    expect(t.ty).toBe(0);
    const mid = kenBurnsTransform({ cx: 0.5, cy: 0.5, zoom: 2 });
    expect(mid.tx).toBe(-0.5);
  });

  it('插值端點正確', () => {
    const a = { cx: 0, cy: 0, zoom: 1 };
    const b = { cx: 1, cy: 1, zoom: 2 };
    expect(lerpKenBurns(a, b, 0)).toEqual(a);
    expect(lerpKenBurns(a, b, 1)).toEqual(b);
    expect(lerpKenBurns(a, b, 0.5).zoom).toBe(1.5);
  });
});
