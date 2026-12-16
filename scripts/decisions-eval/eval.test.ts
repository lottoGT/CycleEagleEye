import { describe, expect, it } from 'vitest';
import { DecisionsClient } from '../../apps/server/src/ai/decisions.js';
import { formatEvalReport, loadEvalSamples, runDecisionsEval } from './eval.js';

describe('decisions-eval 評估樣本與準確度計算', () => {
  it('樣本數至少 30 筆且涵蓋所有 6 類必須情境', () => {
    const samples = loadEvalSamples();
    expect(samples.length).toBeGreaterThanOrEqual(30);
    const categories = new Set(samples.map((s) => s.category));
    expect(categories).toEqual(
      new Set([
        'misplaced',
        'duplicate',
        'affects_cycling',
        'unaffected_freeway',
        'irrelevant_news',
        'relevant_news',
      ]),
    );
  });

  it('可同時計算 AI 與現有規則判斷的準確率與 Brier 分數，且不送任何座標', async () => {
    const samples = loadEvalSamples();
    const sentInputs: string[] = [];
    const byId = new Map(samples.map((s) => [s.id, s]));

    const decisions = new DecisionsClient({
      apiKey: 'eval-test-key',
      fetchImpl: async (_url, init) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as { input: string };
        sentInputs.push(body.input);
        const parsed = JSON.parse(body.input) as { alert: { title: string } };
        const matched = samples.find((s) => s.alertDraft.title === parsed.alert.title);
        const labels = (matched ? byId.get(matched.id)?.labels : undefined) ?? {
          onRoute: false,
          affectsCycling: false,
          relevant: false,
        };
        return new Response(
          JSON.stringify({
            answers: {
              on_route: { type: 'noul', noul: labels.onRoute ? 0.9 : 0.1, confidence: 0.9 },
              affects_cycling: { type: 'noul', noul: labels.affectsCycling ? 0.9 : 0.1, confidence: 0.9 },
              ...(labels.relevant !== undefined
                ? { relevant: { type: 'noul', noul: labels.relevant ? 0.9 : 0.1, confidence: 0.9 } }
                : {}),
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      },
    });

    const report = await runDecisionsEval({ samples, decisions });
    expect(report.aiEnabled).toBe(true);
    expect(report.totalSamples).toBe(samples.length);
    expect(report.duplicateRawRows).toBeGreaterThan(report.duplicateRuleMatchedRows);
    expect(report.metrics).toHaveLength(3);
    for (const m of report.metrics) {
      expect(m.aiAccuracy).toBe(1);
      expect(m.aiBrier).toBeCloseTo(0.01, 5);
      expect(m.ruleAccuracy).toBeGreaterThanOrEqual(0);
      expect(m.ruleBrier).toBeGreaterThanOrEqual(0);
    }

    const text = formatEvalReport(report);
    expect(text).toContain('AI 準確率');
    expect(text).toContain('規則準確率');
    expect(text).toContain('AI Brier');
    expect(text).toContain('規則 Brier');

    for (const raw of sentInputs) {
      expect(raw).not.toContain('lat');
      expect(raw).not.toContain('lng');
    }
  });
});
