import { describe, expect, it } from 'vitest';
import { narrationHash } from '../timing.js';
import type { NarrationManifest } from '../types.js';
import { durationSec, type PcmAudio } from '../wav.js';
import { buildComparison, normalizePeak, peakOf, resampleLinear } from './audioMix.js';
import {
  distanceToFill,
  s01Camera,
  s03Camera,
  S03_HEAD,
  s03Plan,
  s03PushProgress,
  S03_FOV,
  S03_SCREEN,
  sampleCameraKeys,
  screenFillRatio,
  type CameraKey,
} from './camera.js';
import { breezyJobLines, COMPARE_LINES, findNarrationLine, toBreezyText, V1_V2_NARRATION } from './narration.js';
import { buildV1ProtoTimeline, LINEUP_SEC, PROTO_MAX_SEC, PROTO_VIDEO_ID, PROTO_VOICE } from './timeline.js';

const FPS = 30;

describe('鏡頭關鍵影格', () => {
  const keys: CameraKey[] = [
    { t: 0, position: [0, 0, 0], target: [0, 0, -1], fov: 40 },
    { t: 2, position: [10, 0, 0], target: [0, 0, -1], fov: 30 },
  ];
  it('頭尾之外停住、中點緩入緩出剛好一半', () => {
    expect(sampleCameraKeys(keys, -1).position).toEqual([0, 0, 0]);
    expect(sampleCameraKeys(keys, 5).position).toEqual([10, 0, 0]);
    expect(sampleCameraKeys(keys, 1).position[0]).toBeCloseTo(5);
    expect(sampleCameraKeys(keys, 1).fov).toBeCloseTo(35);
  });
  it('緩入：前 10% 時間只走不到 10% 距離', () => {
    expect(sampleCameraKeys(keys, 0.2).position[0]).toBeLessThan(1);
  });
  it('沒有關鍵影格會丟錯', () => {
    expect(() => sampleCameraKeys([], 0)).toThrow();
  });
});

describe('螢幕填滿距離', () => {
  it('16:9 螢幕、16:9 畫面：剛好填滿時高度比例 = 1', () => {
    const d = distanceToFill(1.6, 0.9, 40, 16 / 9);
    expect(screenFillRatio(0.9, d, 40)).toBeCloseTo(1);
  });
  it('margin 越大越近，填滿比例 = margin', () => {
    const d1 = distanceToFill(1.6, 0.9, 40, 16 / 9, 1);
    const d2 = distanceToFill(1.6, 0.9, 40, 16 / 9, 1.05);
    expect(d2).toBeLessThan(d1);
    expect(screenFillRatio(0.9, d2, 40)).toBeCloseTo(1.05);
  });
  it('螢幕比畫面寬時由高度決定、比畫面窄時由寬度決定（取比較近的距離，兩邊都不露框）', () => {
    const wide = distanceToFill(2, 0.9, 40, 16 / 9);
    const narrow = distanceToFill(1.2, 0.9, 40, 16 / 9);
    expect(narrow).toBeLessThan(wide);
  });
});

describe('S01 鏡頭', () => {
  const head: [number, number, number] = [5, 1.4, 0];
  it('前段側跟：鏡頭 x 跟著小光走', () => {
    const a = s01Camera(1, 8, 0, head);
    const b = s01Camera(2, 8, 3, head);
    expect(b.position[0] - a.position[0]).toBeCloseTo(3);
    expect(a.position[2]).toBeGreaterThan(4);
  });
  it('最後 2 秒推近：結束時鏡頭離頭很近', () => {
    const end = s01Camera(8, 8, 5, head);
    const dist = Math.hypot(end.position[0] - head[0], end.position[1] - head[1], end.position[2] - head[2]);
    expect(dist).toBeLessThan(2.2);
    // 推近前一刻還在側跟位置
    expect(s01Camera(5.9, 8, 5, head).position[2]).toBeCloseTo(4.6);
  });
});

describe('S03 鏡頭', () => {
  const plan = s03Plan(11, 3.4);
  const aspect = 16 / 9;
  it('切全螢幕的時間 = 鏡頭長度 − 全螢幕秒數', () => {
    expect(plan.cutSec).toBeCloseTo(7.6);
    expect(plan.holdSec).toBeGreaterThan(0);
    expect(plan.holdSec).toBeLessThan(plan.cutSec);
  });
  it('開場停在阿傑肩後', () => {
    const a = s03Camera(plan, 0, aspect);
    const b = s03Camera(plan, plan.holdSec, aspect);
    expect(a.position).toEqual(b.position);
    expect(a.position[2]).toBeGreaterThan(0.5);
  });
  it('切的那一刻螢幕在正前方、高與寬都蓋滿畫面', () => {
    const cut = s03Camera(plan, plan.cutSec, aspect);
    const d = cut.position[2] - S03_SCREEN.center[2];
    expect(cut.position[0]).toBeCloseTo(S03_SCREEN.center[0]);
    expect(cut.position[1]).toBeCloseTo(S03_SCREEN.center[1]);
    expect(screenFillRatio(S03_SCREEN.height, d, S03_FOV)).toBeGreaterThanOrEqual(1);
    const viewW = 2 * d * Math.tan((S03_FOV * Math.PI) / 360) * aspect;
    expect(S03_SCREEN.width).toBeGreaterThanOrEqual(viewW);
  });
  it('推進途中不會穿過阿傑的頭（離頭中心 > 0.33）', () => {
    for (let t = 0; t <= plan.cutSec; t += 0.05) {
      const p = s03Camera(plan, t, aspect).position;
      const dist = Math.hypot(p[0] - S03_HEAD[0], p[1] - S03_HEAD[1], p[2] - S03_HEAD[2]);
      expect(dist).toBeGreaterThan(0.33);
    }
  });
  it('推進進度 0→1', () => {
    expect(s03PushProgress(plan, 0)).toBe(0);
    expect(s03PushProgress(plan, plan.cutSec)).toBe(1);
    expect(s03PushProgress(plan, 99)).toBe(1);
  });
});

describe('BreezyVoice 唸稿', () => {
  it('彈幕、Karoo、Garmin 標注音，Connect IQ 保留英文拆字母', () => {
    expect(toBreezyText('變成彈幕飛過')).toBe('變成彈[:ㄉㄢ4]幕飛過');
    expect(toBreezyText('手機、Karoo 和 Garmin')).toBe('手機、卡[:ㄎㄚ3]魯[:ㄌㄨ3] 和 嘎[:ㄍㄚ1]民[:ㄇㄧㄣ2]');
    expect(toBreezyText('從 Connect IQ 商店')).toBe('從 Connect I Q 商店');
  });
  it('英文整字比對：Apple 不會被 App 換掉', () => {
    expect(toBreezyText('Apple App')).toBe('Apple APP');
  });
  it('工作清單涵蓋 S01–S08 每一句，外加 Connect IQ 測試句，代號不重複', () => {
    const jobs = breezyJobLines();
    const total = V1_V2_NARRATION.reduce((n, s) => n + s.lines.length, 0);
    expect(jobs.filter((j) => j.shot !== 'test')).toHaveLength(total);
    expect(new Set(jobs.map((j) => j.id)).size).toBe(jobs.length);
    expect(jobs.some((j) => j.text.includes('Connect I Q'))).toBe(true);
    expect(V1_V2_NARRATION.map((s) => s.id)).toEqual(['S01', 'S02', 'S03', 'S04', 'S05', 'S05b', 'S06', 'S07', 'S08']);
  });
  it('比較用的三句都存在，且包含彈幕與品牌名', () => {
    const lines = COMPARE_LINES.map((c) => findNarrationLine(c.shot, c.line).zh);
    expect(lines).toHaveLength(3);
    expect(lines.join('')).toContain('彈幕');
    expect(lines.join('')).toContain('Karoo');
  });
});

describe('雛形時間軸', () => {
  it('沒有旁白時用估算，S01 ≥ 8 秒、S03 ≥ 11 秒、總長 ≤ 30 秒', () => {
    const tl = buildV1ProtoTimeline(null, FPS);
    expect(tl.shots.map((s) => s.id)).toEqual(['S01', 'S03']);
    expect(tl.shots[0]!.durationInFrames).toBeGreaterThanOrEqual(8 * FPS);
    expect(tl.shots[1]!.durationInFrames).toBeGreaterThanOrEqual(11 * FPS);
    expect(tl.shots[1]!.startFrame).toBe(tl.shots[0]!.durationInFrames);
    expect(tl.lineup.durationInFrames).toBe(LINEUP_SEC * FPS);
    expect(tl.totalFrames).toBeLessThanOrEqual(PROTO_MAX_SEC * FPS);
    expect(tl.shots.every((s) => s.timingSource === 'estimate' && s.audio === null)).toBe(true);
  });
  it('旁白清單吻合時用音檔時間；雜湊不吻合就退回估算', () => {
    const s01 = V1_V2_NARRATION.find((s) => s.id === 'S01')!;
    const manifest: NarrationManifest = {
      videoId: PROTO_VIDEO_ID,
      voice: PROTO_VOICE,
      rate: 0,
      shots: {
        S01: {
          file: 'v1proto/S01.wav',
          textHash: narrationHash(s01.lines, PROTO_VOICE, 0),
          durationSec: 9.5,
          lines: [
            { startSec: 0, endSec: 3 },
            { startSec: 3.5, endSec: 9.5 },
          ],
        },
      },
    };
    const tl = buildV1ProtoTimeline(manifest, FPS);
    const shot = tl.shots[0]!;
    expect(shot.timingSource).toBe('audio');
    expect(shot.audio?.file).toBe('v1proto/S01.wav');
    // 前留白 0.8 + 旁白 9.5 + 後留白 0.8 = 11.1 秒 > 8 秒下限
    expect(shot.durationInFrames).toBe(Math.round(0.8 * FPS) + Math.ceil(9.5 * FPS) + Math.round(0.8 * FPS));
    expect(shot.lines[1]!.startFrame).toBe(Math.round(0.8 * FPS) + Math.round(3.5 * FPS));

    const stale = { ...manifest, shots: { S01: { ...manifest.shots.S01!, textHash: 'deadbeef' } } };
    expect(buildV1ProtoTimeline(stale, FPS).shots[0]!.timingSource).toBe('estimate');
  });
});

function tone(rate: number, sec: number, amp: number): PcmAudio {
  const n = Math.round(rate * sec);
  const s = new Int16Array(n);
  for (let i = 0; i < n; i++) s[i] = Math.round(Math.sin((i / rate) * 2 * Math.PI * 220) * amp);
  return { sampleRate: rate, channels: 1, samples: s };
}

describe('比較音檔', () => {
  it('重新取樣保持長度', () => {
    const a = tone(22050, 1.5, 8000);
    const r = resampleLinear(a, 24000);
    expect(r.sampleRate).toBe(24000);
    expect(durationSec(r)).toBeCloseTo(1.5, 2);
    expect(resampleLinear(a, 22050)).toBe(a);
  });
  it('峰值對齊', () => {
    expect(peakOf(normalizePeak(tone(24000, 0.2, 5000), 20000))).toBeGreaterThan(19900);
  });
  it('排成 A1 B1 A2 B2，句與句之間停比較久', () => {
    const pairs = [
      { a: tone(22050, 1, 8000), b: tone(24000, 1.2, 9000) },
      { a: tone(22050, 0.8, 8000), b: tone(24000, 0.9, 9000) },
    ];
    const { audio, segments } = buildComparison(pairs, 24000, 0.5, 1.5);
    expect(audio.sampleRate).toBe(24000);
    expect(segments.map((s) => s.kind)).toEqual(['a', 'b', 'a', 'b']);
    expect(segments[1]!.startSec - segments[0]!.endSec).toBeCloseTo(0.5, 2);
    expect(segments[2]!.startSec - segments[1]!.endSec).toBeCloseTo(1.5, 2);
  });
});
