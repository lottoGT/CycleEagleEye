import { describe, expect, it } from 'vitest';
import {
  SENTENCE_GAP_SEC,
  VOICE_PRESETS,
  alignSentenceCues,
  alignShotCues,
  assertNoSpeedup,
  buildWarmFilterChain,
  detectPauseValleys,
  estimateSpokenWeight,
  groupCuesIntoSentences,
  recommendShotSeconds,
  toV31SpokenText,
} from './narration.js';

function makeSpeechWithPauses(
  sampleRate: number,
  segments: { kind: 'speech' | 'pause'; sec: number }[],
): Int16Array {
  const total = segments.reduce((n, s) => n + Math.round(s.sec * sampleRate), 0);
  const out = new Int16Array(total);
  let pos = 0;
  for (const seg of segments) {
    const len = Math.round(seg.sec * sampleRate);
    if (seg.kind === 'speech') {
      for (let i = 0; i < len; i++) {
        out[pos + i] = Math.round(9000 * Math.sin((2 * Math.PI * 260 * i) / sampleRate));
      }
    }
    pos += len;
  }
  return out;
}

describe('narration v2 sentence grouping', () => {
  it('merges comma-separated phrases into complete sentences without mid-sentence breaks', () => {
    const jobs = groupCuesIntoSentences('S05', [
      '想看清楚一點，',
      '兩根手指放大或按右下角加號把鏡頭拉近！',
      '光點拉開以後，',
      '每個人頭上直接看得到現在的時速和踩踏功率！',
    ]);
    expect(jobs).toHaveLength(2);
    expect(jobs[0]!.id).toBe('S05-s0');
    expect(jobs[0]!.zh).toBe('想看清楚一點，兩根手指放大或按右下角加號把鏡頭拉近！');
    expect(jobs[0]!.cues.map((c) => c.id)).toEqual(['S05-0', 'S05-1']);
    expect(jobs[0]!.cues.map((c) => c.zh)).toEqual([
      '想看清楚一點',
      '兩根手指放大或按右下角加號把鏡頭拉近！',
    ]);
    expect(jobs[1]!.id).toBe('S05-s1');
    expect(jobs[1]!.cues.map((c) => c.id)).toEqual(['S05-2', 'S05-3']);
  });

  it('keeps S03 mid-sentence comma intact when applying bopomofo overrides', () => {
    const spoken = toV31SpokenText('可以用自家地址設一個隱藏圓圈，起點和終點附近三百公尺也會自動藏起來，不怕住家曝光！');
    expect(spoken).toContain('圓[:ㄩㄢ2]圈[:ㄑㄩㄢ1]，起點');
    expect(spoken).not.toContain('圈[:ㄑㄩㄢ1]。起點');
  });

  it('keeps single-sentence shots like S06 as one unbroken synthesis job', () => {
    const jobs = groupCuesIntoSentences('S06', [
      '看地圖最下面的坡度圖，點右邊的放大按鈕，',
      '就能從全程切到十公里區間，',
      '把前面正在爬的山坡放大看得一清二楚！',
    ]);
    expect(jobs).toHaveLength(1);
    expect(jobs[0]!.cues).toHaveLength(3);
  });
});

describe('narration v2 warm voice presets', () => {
  it('never uses atempo > 1.0 and removes harsh high-frequency boosts', () => {
    for (const preset of Object.values(VOICE_PRESETS)) {
      expect(preset.speed).toBeLessThanOrEqual(1.0);
      const chain = preset.buildFilterChain(22050);
      expect(() => assertNoSpeedup(chain)).not.toThrow();
      expect(chain.some((f) => f.includes('ratio=2:'))).toBe(true);
      expect(chain.some((f) => f.includes('f=3500') && f.includes('g=-'))).toBe(true);
      expect(chain.some((f) => f.includes('f=7500') && f.includes('g=-'))).toBe(true);
      expect(chain.some((f) => f.includes('f=8000') && f.includes('g=2'))).toBe(false);
    }
  });

  it('rejects speedup attempts in buildWarmFilterChain and assertNoSpeedup', () => {
    expect(() => buildWarmFilterChain({ semitones: 0, speed: 1.06 })).toThrow();
    expect(() => assertNoSpeedup(['atempo=1.05'])).toThrow();
  });
});

describe('narration v2 subtitle alignment', () => {
  it('strips bopomofo tags and weights spoken syllables realistically', () => {
    const plain = estimateSpokenWeight('變成彈幕飛過去！', true);
    const tagged = estimateSpokenWeight('變成彈[:ㄉㄢ4]幕飛過去！', true);
    expect(tagged).toBeCloseTo(plain, 5);
    expect(estimateSpokenWeight('想看清楚一點，', false)).toBeGreaterThan(
      estimateSpokenWeight('想看清楚一點', true),
    );
  });

  it('detects internal pause valleys and snaps cue boundaries within 50 ms', () => {
    const sr = 22050;
    // Clause 1 actually takes 2.2s (spoken slightly slower), pause 0.22s, Clause 2 takes 3.0s.
    const pcm = makeSpeechWithPauses(sr, [
      { kind: 'speech', sec: 2.2 },
      { kind: 'pause', sec: 0.22 },
      { kind: 'speech', sec: 3.0 },
    ]);
    const valleys = detectPauseValleys(pcm, sr);
    expect(valleys).toHaveLength(1);
    expect(valleys[0]!.midSec).toBeCloseTo(2.31, 1);

    // Pure character ratio would predict ~2.0s (0.31s off); acoustic snapping lands at ~2.31s!
    const cues = alignSentenceCues({
      cues: ['想看清楚一點', '兩根手指放大或按右下角加號把鏡頭拉近！'],
      weights: [8, 14],
      startSec: 0.35,
      durationSec: 5.42,
      valleys,
    });
    expect(cues).toHaveLength(2);
    expect(cues[0]!.startMs).toBe(350);
    expect(Math.abs(cues[0]!.endMs - (350 + 2310))).toBeLessThan(40);
    expect(cues[1]!.startMs).toBe(cues[0]!.endMs);
    expect(cues[1]!.endMs).toBe(Math.round((0.35 + 5.42) * 1000));
  });

  it('aligns multi-sentence shots continuously and splits sentence gaps at midpoint', () => {
    const cues = alignShotCues(
      [
        {
          cues: ['想看清楚一點', '兩根手指放大！'],
          weights: [6, 8],
          startSec: 0.35,
          durationSec: 4.5,
        },
        {
          cues: ['光點拉開以後', '看得到時速和功率！'],
          weights: [6, 9],
          startSec: 0.35 + 4.5 + SENTENCE_GAP_SEC,
          durationSec: 5.0,
        },
      ],
      11,
    );
    expect(cues).toHaveLength(4);
    expect(cues[0]!.startMs).toBe(0);
    expect(cues[3]!.endMs).toBe(11000);
    for (let i = 1; i < cues.length; i++) {
      expect(cues[i]!.startMs).toBe(cues[i - 1]!.endMs);
      expect(cues[i]!.endMs).toBeGreaterThan(cues[i]!.startMs);
    }
    // Midpoint of the 0.42s gap between 4.85s and 5.27s is 5.06s (5060ms)
    expect(cues[1]!.endMs).toBe(5060);
    expect(cues[2]!.startMs).toBe(5060);
  });

  it('lengthens shots to fit natural narration without compressing voice', () => {
    expect(recommendShotSeconds(11.1, 10)).toBe(12);
    expect(recommendShotSeconds(8.2, 10)).toBe(10);
    expect(recommendShotSeconds(10.5, 9)).toBe(11.5);
  });
});
