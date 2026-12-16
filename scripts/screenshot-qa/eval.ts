import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { DecisionsClient } from '../../apps/server/src/ai/decisions.js';
import type { PrepareImageDeps } from './image.js';
import { getPresetQuestions, type PresetName } from './presets.js';
import { DEFAULT_THRESHOLD, evaluateSingleShot, type ImageResolution } from './qa.js';
import { generateSyntheticFixtures, SYNTHETIC_FIXTURES } from './synthetic.js';

export type LabelSource = 'synthetic' | 'ssd' | 'attachments';

export interface ShotLabelEntry {
  id: string;
  source: LabelSource;
  path: string;
  preset: PresetName;
  labels: Record<string, boolean>;
  note: string;
}

export interface QuestionEvalMetric {
  key: string;
  label: string;
  count: number;
  positives: number;
  negatives: number;
  accuracy: number | null;
  brier: number | null;
  recommendedThreshold: number | null;
  recommendedAccuracy: number | null;
}

export interface SampleEvalMismatch {
  id: string;
  question: string;
  truth: boolean;
  probability: number;
  note: string;
}

export interface ShotEvalOutcome {
  id: string;
  source: LabelSource;
  preset: PresetName;
  truthAnyIssue: boolean;
  predAnyIssue: boolean;
  probabilities: Record<string, number | null>;
  error?: string;
}

export interface ShotEvalReport {
  totalInLabels: number;
  evaluatedSamples: number;
  skippedExternal: number;
  threshold: number;
  overallAccuracy: number | null;
  metrics: QuestionEvalMetric[];
  mismatches: SampleEvalMismatch[];
  outcomes: ShotEvalOutcome[];
}

const here = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_LABELS_PATH = path.join(here, 'fixtures', 'labels.json');

export function loadShotLabels(filePath = DEFAULT_LABELS_PATH): ShotLabelEntry[] {
  return JSON.parse(fs.readFileSync(filePath, 'utf8')) as ShotLabelEntry[];
}

export function resolveExternalShotPath(
  entry: ShotLabelEntry,
  env: Record<string, string | undefined> = process.env,
): string | null {
  if (entry.source === 'synthetic') return null;

  const dirEnv =
    entry.source === 'ssd'
      ? env.SCREENSHOT_QA_SSD_DIR?.trim()
      : env.SCREENSHOT_QA_ATTACHMENTS_DIR?.trim();

  if (dirEnv && fs.existsSync(dirEnv)) {
    const candidate = path.join(dirEnv, entry.path);
    if (fs.existsSync(candidate)) return candidate;
  }

  const fallbackRoot = env.SCREENSHOT_QA_ROOT?.trim();
  if (fallbackRoot && fs.existsSync(fallbackRoot)) {
    const candidate = path.join(fallbackRoot, entry.path);
    if (fs.existsSync(candidate)) return candidate;
  }

  return null;
}

export function recommendThreshold(
  pairs: readonly { truth: boolean; prob: number }[],
  fallbackThreshold = DEFAULT_THRESHOLD,
): { threshold: number; accuracy: number } {
  if (pairs.length === 0) return { threshold: fallbackThreshold, accuracy: 0 };

  const candidates: number[] = [];
  for (let t = 15; t <= 85; t += 5) {
    candidates.push(t / 100);
  }

  let bestThreshold = fallbackThreshold;
  let bestAcc = -1;
  let bestDistToDefault = Infinity;

  for (const t of candidates) {
    const correct = pairs.filter((p) => (p.prob >= t) === p.truth).length;
    const acc = correct / pairs.length;
    const dist = Math.abs(t - fallbackThreshold);
    if (acc > bestAcc || (acc === bestAcc && dist < bestDistToDefault)) {
      bestAcc = acc;
      bestThreshold = t;
      bestDistToDefault = dist;
    }
  }

  return { threshold: bestThreshold, accuracy: bestAcc };
}

export async function runShotsEval(opts: {
  entries?: readonly ShotLabelEntry[];
  decisions: DecisionsClient;
  threshold?: number;
  resolution?: ImageResolution;
  delayMs?: number;
  retryOnErrorDelayMs?: number;
  env?: Record<string, string | undefined>;
  generateSynthetic?: (outDir: string) => Promise<Map<string, string>>;
  imageDeps?: PrepareImageDeps;
}): Promise<ShotEvalReport> {
  const entries = opts.entries ?? loadShotLabels();
  const threshold = opts.threshold ?? DEFAULT_THRESHOLD;
  const resolution = opts.resolution ?? 'high';
  const delayMs = opts.delayMs ?? 0;
  const retryOnErrorDelayMs = opts.retryOnErrorDelayMs ?? 0;
  const env = opts.env ?? process.env;

  const syntheticEntries = entries.filter((e) => e.source === 'synthetic');
  const tmpDir =
    syntheticEntries.length > 0
      ? fs.mkdtempSync(path.join(os.tmpdir(), 'cgel-qa-eval-'))
      : null;

  try {
    let syntheticMap = new Map<string, string>();
    if (tmpDir) {
      if (opts.generateSynthetic) {
        syntheticMap = await opts.generateSynthetic(tmpDir);
      } else {
        const neededIds = new Set(syntheticEntries.map((e) => e.path));
        const specs = SYNTHETIC_FIXTURES.filter((s) => neededIds.has(s.id));
        syntheticMap = await generateSyntheticFixtures(tmpDir, specs);
      }
    }

    const resolvedSamples: Array<{ entry: ShotLabelEntry; filePath: string }> = [];
    let skippedExternal = 0;

    for (const entry of entries) {
      if (entry.source === 'synthetic') {
        const p = syntheticMap.get(entry.path);
        if (p && fs.existsSync(p)) {
          resolvedSamples.push({ entry, filePath: p });
        }
        continue;
      }
      const p = resolveExternalShotPath(entry, env);
      if (p) {
        resolvedSamples.push({ entry, filePath: p });
      } else {
        skippedExternal++;
      }
    }

    const labelByKey = new Map<string, string>();
    for (const preset of ['generic', 'map3d', 'mobile'] as const) {
      for (const spec of getPresetQuestions(preset)) {
        labelByKey.set(spec.key, spec.label);
      }
    }

    const pairsByQuestion = new Map<string, Array<{ truth: boolean; prob: number }>>();
    const mismatches: SampleEvalMismatch[] = [];
    const outcomes: ShotEvalOutcome[] = [];

    for (let idx = 0; idx < resolvedSamples.length; idx++) {
      const { entry, filePath } = resolvedSamples[idx]!;
      if (idx > 0 && delayMs > 0) {
        await new Promise((r) => setTimeout(r, delayMs));
      }
      let shot = await evaluateSingleShot({
        filePath,
        preset: entry.preset,
        threshold,
        resolution,
        decisions: opts.decisions,
        imageDeps: opts.imageDeps,
      });
      if (shot.error && retryOnErrorDelayMs > 0) {
        for (let attempt = 1; attempt <= 2 && shot.error; attempt++) {
          await new Promise((r) => setTimeout(r, retryOnErrorDelayMs * attempt));
          shot = await evaluateSingleShot({
            filePath,
            preset: entry.preset,
            threshold,
            resolution,
            decisions: opts.decisions,
            imageDeps: opts.imageDeps,
          });
        }
      }

      const probabilities: Record<string, number | null> = {};
      for (const r of shot.results) {
        probabilities[r.key] = r.probability;
        const truth = entry.labels[r.key];
        if (truth === undefined || r.probability === null) continue;
        let list = pairsByQuestion.get(r.key);
        if (!list) {
          list = [];
          pairsByQuestion.set(r.key, list);
        }
        list.push({ truth, prob: r.probability });
        if ((r.probability >= threshold) !== truth) {
          mismatches.push({
            id: entry.id,
            question: r.key,
            truth,
            probability: r.probability,
            note: entry.note,
          });
        }
      }

      const truthAnyIssue = Object.values(entry.labels).some(Boolean);
      outcomes.push({
        id: entry.id,
        source: entry.source,
        preset: entry.preset,
        truthAnyIssue,
        predAnyIssue: !shot.passed,
        probabilities,
        error: shot.error,
      });
    }

    const metrics: QuestionEvalMetric[] = [];
    for (const [key, label] of labelByKey.entries()) {
      const pairs = pairsByQuestion.get(key) ?? [];
      const positives = pairs.filter((p) => p.truth).length;
      const negatives = pairs.length - positives;
      if (pairs.length === 0) {
        metrics.push({
          key,
          label,
          count: 0,
          positives: 0,
          negatives: 0,
          accuracy: null,
          brier: null,
          recommendedThreshold: null,
          recommendedAccuracy: null,
        });
        continue;
      }

      const correct = pairs.filter((p) => (p.prob >= threshold) === p.truth).length;
      const brierSum = pairs.reduce((sum, p) => sum + (p.prob - (p.truth ? 1 : 0)) ** 2, 0);
      const rec = recommendThreshold(pairs, threshold);
      metrics.push({
        key,
        label,
        count: pairs.length,
        positives,
        negatives,
        accuracy: correct / pairs.length,
        brier: brierSum / pairs.length,
        recommendedThreshold: rec.threshold,
        recommendedAccuracy: rec.accuracy,
      });
    }

    const validOutcomes = outcomes.filter((o) => !o.error);
    const overallCorrect = validOutcomes.filter((o) => o.truthAnyIssue === o.predAnyIssue).length;

    return {
      totalInLabels: entries.length,
      evaluatedSamples: resolvedSamples.length,
      skippedExternal,
      threshold,
      overallAccuracy: validOutcomes.length > 0 ? overallCorrect / validOutcomes.length : null,
      metrics,
      mismatches,
      outcomes,
    };
  } finally {
    if (tmpDir) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }
}

export function formatShotEvalReport(report: ShotEvalReport): string {
  const pct = (v: number | null) => (v === null ? 'N/A' : `${(v * 100).toFixed(1)}%`);
  const num = (v: number | null, d = 4) => (v === null ? 'N/A' : v.toFixed(d));

  const lines: string[] = [
    `=== Gemini Decision 1 截圖驗收評估（實測 ${report.evaluatedSamples} / 清單 ${report.totalInLabels} 張，門檻 ${report.threshold.toFixed(2)}）===`,
    report.skippedExternal > 0
      ? `略過未掛載的外部截圖：${report.skippedExternal} 張（僅評測即時產生樣本）`
      : '已納入全部即時產生與外部校正樣本',
    `整張圖通過/失敗判定準確率：${pct(report.overallAccuracy)}`,
    '',
    '題目 | 樣本數 (正/反) | 準確率 | Brier 分數 | 建議門檻 | 建議門檻準確率',
    '---|---|---|---|---|---',
    ...report.metrics.map(
      (m) =>
        `${m.label} (${m.key}) | ${m.count} (${m.positives}/${m.negatives}) | ${pct(m.accuracy)} | ${num(m.brier, 4)} | ${num(m.recommendedThreshold, 2)} | ${pct(m.recommendedAccuracy)}`,
    ),
  ];

  if (report.mismatches.length > 0) {
    lines.push('', '--- 誤判明細 ---');
    for (const mm of report.mismatches) {
      lines.push(
        `- ${mm.id} [${mm.question}] truth=${mm.truth} prob=${mm.probability.toFixed(3)}（${mm.note}）`,
      );
    }
  }

  return lines.join('\n');
}
