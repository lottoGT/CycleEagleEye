import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SENTENCE_GAP_SEC, VOICE_PRESETS } from '../v31/narration.js';
import { scanV2SlotFiles, stageV2SlotsToPublicDir } from '../../../scripts/v2-slots-fs.js';
import { V2_BUILD_INFO } from './constants.js';
import { buildV2SentenceJobs, english, lengths, toV2SpokenText, V2_SHOTS } from './plan.js';
import { getV2SlotSpec, V2_SLOTS } from './slots.js';

describe('V2 tutorial plan & slot specs', () => {
  it('keeps twelve shots totaling 174s base length', () => {
    expect(V2_SHOTS).toHaveLength(12);
    expect(lengths.reduce((a, b) => a + b, 0)).toBe(174);
  });

  it('builds complete TTS sentence jobs matching every English cue', () => {
    const jobs = buildV2SentenceJobs();
    expect(jobs).toHaveLength(english.length);
    jobs.forEach((job, i) => {
      expect(job.cues).toHaveLength(english[i]!.length);
      expect(job.text.trim().length).toBeGreaterThan(0);
    });
  });

  it('keeps subtitle lines within 1920px safe zone width', () => {
    const estimateZhPx = (s: string) =>
      [...s].reduce((sum, ch) => sum + (/[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]/.test(ch) ? 76 : ch === ' ' ? 24 : 44), 0);
    const estimateEnPx = (s: string) =>
      [...s].reduce((sum, ch) => sum + (ch === ' ' ? 14 : 26), 0);

    const jobs = buildV2SentenceJobs();
    for (const job of jobs) {
      for (const cue of job.cues) {
        expect(estimateZhPx(cue.zh), `${cue.id} zh too wide: ${cue.zh}`).toBeLessThanOrEqual(1728);
      }
    }
    for (const row of english) {
      for (const line of row) {
        expect(estimateEnPx(line), `en too wide: ${line}`).toBeLessThanOrEqual(1728);
      }
    }
  });

  it('uses V4-V6 soft-reference natural voice without speedup or pitch shift', () => {
    const preset = VOICE_PRESETS['soft-ref-natural']!;
    expect(SENTENCE_GAP_SEC).toBe(0.42);
    expect(preset.speed).toBe(1);
    expect(preset.semitones).toBe(0);
    expect(preset.buildFilterChain().join(',')).not.toMatch(/atempo|asetrate/);
  });

  it('applies BreezyVoice pronunciation overrides without mutating displayed subtitles', () => {
    const spoken = toV2SpokenText('macOS 13、8 GB、16 GB、dmg、GitHub、README、AI、DIY、Tailscale、CycleEagleEye、V3');
    expect(spoken).toContain('麥克 O S 十三');
    expect(spoken).toContain('八 G-B');
    expect(spoken).toContain('十六 G-B');
    expect(spoken).toContain('D M G');
    expect(spoken).toContain('Git Hub');
    expect(spoken).toContain('Read me');
    expect(spoken).toContain('A I');
    expect(spoken).toContain('D-I-Y');
    expect(spoken).toContain('Tail scale');
    expect(spoken).toContain('Cycle Eagle Eye');
    expect(spoken).toContain('V 三');
    expect(spoken).not.toMatch(/[「」『』：；]/);
  });

  it('avoids volatile exact build sizes in narration text', () => {
    const allNarration = buildV2SentenceJobs()
      .map((j) => j.zh)
      .join('\n');
    expect(allNarration).not.toContain('291');
    expect(allNarration).not.toContain('852');
    expect(allNarration).not.toContain('68');
    expect(allNarration).not.toContain('六十八');
    expect(allNarration).not.toContain('0.1.0');
  });

  it('uses only example domains and no real private info in build constants', () => {
    expect(V2_BUILD_INFO.demoPublicUrl).toBe('https://demo-mac.example.ts.net');
    expect(V2_BUILD_INFO.demoHostLoginUrl).toBe('https://demo-mac.example.ts.net/host');
  });

  it('defines valid slot specs with bounded focus rects for S03 and S06', () => {
    expect(V2_SLOTS.map((s) => s.slotId)).toEqual([
      's03-github-releases',
      's06-first-run',
      's06-route-editor',
    ]);
    for (const slot of V2_SLOTS) {
      expect(getV2SlotSpec(slot.slotId)).toEqual(slot);
      expect(slot.width).toBeGreaterThan(0);
      expect(slot.height).toBeGreaterThan(0);
      expect(slot.focuses.length).toBeGreaterThan(0);
      for (const f of slot.focuses) {
        const [x, y, w, h] = f.rect;
        expect(x).toBeGreaterThanOrEqual(0);
        expect(y).toBeGreaterThanOrEqual(0);
        expect(x + w).toBeLessThanOrEqual(slot.width);
        expect(y + h).toBeLessThanOrEqual(slot.height);
        expect(f.fromCue).toBeLessThanOrEqual(f.toCue);
      }
    }
  });

  it('auto-detects slot image/video replacements without code changes (mp4 takes precedence over png)', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'v2-slots-test-'));
    try {
      const slotsDir = join(tmp, 'slots');
      const pubDir = join(tmp, 'public');
      writeFileSync(join(tmp, 'dummy'), 'ok');
      // empty/missing dir returns empty map
      expect(scanV2SlotFiles(slotsDir)).toEqual([]);

      const stagedEmpty = stageV2SlotsToPublicDir(pubDir, slotsDir);
      expect(stagedEmpty.slots).toEqual({});

      // create slotsDir and drop files
      mkdirSync(slotsDir, { recursive: true });
      writeFileSync(join(slotsDir, 's03-github-releases.png'), 'fake-png');
      writeFileSync(join(slotsDir, 's06-first-run.png'), 'fake-png');
      writeFileSync(join(slotsDir, 's06-first-run.mp4'), 'fake-mp4');

      const staged = stageV2SlotsToPublicDir(pubDir, slotsDir);
      expect(staged.slots['s03-github-releases']).toEqual({
        kind: 'image',
        file: 'slots/s03-github-releases.png',
      });
      expect(staged.slots['s06-first-run']).toEqual({
        kind: 'video',
        file: 'slots/s06-first-run.mp4',
      });
      expect(staged.slots['s06-route-editor']).toBeUndefined();
      expect(existsSync(join(pubDir, 'slots/s03-github-releases.png'))).toBe(true);
      expect(existsSync(join(pubDir, 'slots/s06-first-run.mp4'))).toBe(true);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
