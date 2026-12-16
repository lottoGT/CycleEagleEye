import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { DecisionsClient } from '../../apps/server/src/ai/decisions.js';
import {
  formatShotEvalReport,
  loadShotLabels,
  recommendThreshold,
  resolveExternalShotPath,
  runShotsEval,
} from './eval.js';
import { SYNTHETIC_FIXTURES } from './synthetic.js';

describe('screenshot-qa 校正樣本與 eval:shots', () => {
  it('labels.json 至少有 24 張樣本，僅含相對路徑且不含個人本地絕對路徑', () => {
    const entries = loadShotLabels();
    expect(entries.length).toBeGreaterThanOrEqual(24);
    expect(entries.some((e) => e.source === 'synthetic')).toBe(true);
    expect(entries.some((e) => e.source === 'ssd')).toBe(true);
    expect(entries.some((e) => e.source === 'attachments')).toBe(true);

    const syntheticIds = new Set(SYNTHETIC_FIXTURES.map((s) => s.id));
    for (const e of entries) {
      expect(path.isAbsolute(e.path)).toBe(false);
      expect(e.path).not.toContain('/Us' + 'ers/');
      expect(e.path).not.toContain('/Vol' + 'umes/');
      if (e.source === 'synthetic') {
        expect(syntheticIds.has(e.path)).toBe(true);
      }
    }
  });

  it('圖片根目錄不存在時只跑即時產生的樣本並正確計算準確率、Brier 與建議門檻', async () => {
    const entries = loadShotLabels();
    const bySynthId = new Map(
      entries.filter((e) => e.source === 'synthetic').map((e) => [e.path, e]),
    );

    const decisions = new DecisionsClient({
      apiKey: 'fake-eval-key',
      fetchImpl: async (_url, init) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          input: Array<{ type: string; data?: string }>;
          questions: Record<string, unknown>;
        };
        const imgB64 = body.input.find((c) => c.type === 'image')?.data ?? '';
        const synthId = Buffer.from(imgB64, 'base64').toString('utf8');
        const entry = bySynthId.get(synthId);
        const answers: Record<string, unknown> = {};
        for (const k of Object.keys(body.questions)) {
          const truth = entry?.labels[k] ?? false;
          answers[k] = { type: 'noul', noul: truth ? 0.9 : 0.1, confidence: 0.9 };
        }
        return new Response(JSON.stringify({ answers }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      },
    });

    const report = await runShotsEval({
      entries,
      decisions,
      env: {},
      generateSynthetic: async (outDir) => {
        const map = new Map<string, string>();
        for (const spec of SYNTHETIC_FIXTURES) {
          const file = path.join(outDir, `${spec.id}.png`);
          fs.writeFileSync(file, Buffer.from(spec.id));
          map.set(spec.id, file);
        }
        return map;
      },
      imageDeps: { execSips: async () => '  pixelWidth: 800\n  pixelHeight: 600\n' },
    });

    expect(report.evaluatedSamples).toBe(SYNTHETIC_FIXTURES.length);
    expect(report.skippedExternal).toBe(entries.length - SYNTHETIC_FIXTURES.length);
    expect(report.overallAccuracy).toBe(1);
    expect(report.mismatches).toHaveLength(0);

    for (const m of report.metrics) {
      expect(m.count).toBeGreaterThan(0);
      expect(m.accuracy).toBe(1);
      expect(m.brier).toBeCloseTo(0.01, 5);
      expect(m.recommendedThreshold).not.toBeNull();
    }

    const text = formatShotEvalReport(report);
    expect(text).toContain('準確率');
    expect(text).toContain('Brier 分數');
    expect(text).toContain('建議門檻');
    expect(text).toContain('略過未掛載的外部截圖');
  });

  it('resolveExternalShotPath 在目錄不存在時回傳 null，recommendThreshold 能找最佳切點', () => {
    const entry = loadShotLabels().find((e) => e.source === 'ssd')!;
    expect(resolveExternalShotPath(entry, { SCREENSHOT_QA_SSD_DIR: '/nonexistent/path/xyz' })).toBeNull();

    const rec = recommendThreshold([
      { truth: false, prob: 0.1 },
      { truth: false, prob: 0.35 },
      { truth: true, prob: 0.45 },
      { truth: true, prob: 0.9 },
    ]);
    expect(rec.accuracy).toBe(1);
    expect(rec.threshold).toBe(0.45);
  });
});
