import path from 'node:path';
import type { DecisionContent, DecisionsClient } from '../../apps/server/src/ai/decisions.js';
import { prepareImageForApi, type PrepareImageDeps } from './image.js';
import {
  buildDecisionQuestionsMap,
  getPresetQuestions,
  isPresetName,
  type PresetName,
} from './presets.js';

export const PRIVACY_NOTICE = '圖片會送到 Google Gemini API，只用於測試截圖';
export const DEFAULT_THRESHOLD = 0.6;
export const DEFAULT_RESOLUTION = 'high' as const;

export type ImageResolution = 'low' | 'medium' | 'high' | 'ultra_high';

export interface ParsedQaArgs {
  inputs: string[];
  preset: PresetName;
  threshold: number;
  json: boolean;
  resolution: ImageResolution;
}

export interface QaQuestionResult {
  key: string;
  label: string;
  probability: number | null;
  confidence: number | null;
  flagged: boolean;
}

export interface QaShotResult {
  file: string;
  preset: PresetName;
  resized: boolean;
  passed: boolean;
  failedKeys: string[];
  results: QaQuestionResult[];
  error?: string;
}

export interface QaReport {
  preset: PresetName;
  threshold: number;
  resolution: ImageResolution;
  total: number;
  passedCount: number;
  failedCount: number;
  anyFailed: boolean;
  shots: QaShotResult[];
}

function isResolution(value: string): value is ImageResolution {
  return value === 'low' || value === 'medium' || value === 'high' || value === 'ultra_high';
}

export function parseQaArgs(argv: readonly string[]): ParsedQaArgs {
  const inputs: string[] = [];
  let preset: PresetName = 'generic';
  let threshold = DEFAULT_THRESHOLD;
  let json = false;
  let resolution: ImageResolution = DEFAULT_RESOLUTION;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === '--json') {
      json = true;
      continue;
    }
    if (arg === '--preset') {
      const next = argv[++i];
      if (!next || !isPresetName(next)) {
        throw new Error(`無效的 --preset：${next ?? '(缺少)'}（可用：generic、map3d、mobile）`);
      }
      preset = next;
      continue;
    }
    if (arg.startsWith('--preset=')) {
      const val = arg.slice('--preset='.length);
      if (!isPresetName(val)) {
        throw new Error(`無效的 --preset：${val}（可用：generic、map3d、mobile）`);
      }
      preset = val;
      continue;
    }
    if (arg === '--threshold') {
      const next = argv[++i];
      const num = Number(next);
      if (!next || !Number.isFinite(num) || num < 0 || num > 1) {
        throw new Error(`無效的 --threshold：${next ?? '(缺少)'}（必須介於 0 到 1）`);
      }
      threshold = num;
      continue;
    }
    if (arg.startsWith('--threshold=')) {
      const val = arg.slice('--threshold='.length);
      const num = Number(val);
      if (!val || !Number.isFinite(num) || num < 0 || num > 1) {
        throw new Error(`無效的 --threshold：${val}（必須介於 0 到 1）`);
      }
      threshold = num;
      continue;
    }
    if (arg === '--resolution') {
      const next = argv[++i];
      if (!next || !isResolution(next)) {
        throw new Error(`無效的 --resolution：${next ?? '(缺少)'}（可用：low、medium、high、ultra_high）`);
      }
      resolution = next;
      continue;
    }
    if (arg.startsWith('--')) {
      throw new Error(`未知選項：${arg}`);
    }
    inputs.push(arg);
  }

  if (inputs.length === 0) {
    throw new Error('請提供至少一個截圖檔案或資料夾路徑');
  }

  return { inputs, preset, threshold, json, resolution };
}

export async function evaluateSingleShot(opts: {
  filePath: string;
  preset: PresetName;
  threshold: number;
  resolution?: ImageResolution;
  decisions: DecisionsClient;
  maxLongEdge?: number;
  imageDeps?: PrepareImageDeps;
}): Promise<QaShotResult> {
  const resolution = opts.resolution ?? DEFAULT_RESOLUTION;
  const specs = getPresetQuestions(opts.preset);
  const questions = buildDecisionQuestionsMap(opts.preset);
  const prepared = await prepareImageForApi(opts.filePath, {
    maxLongEdge: opts.maxLongEdge,
    deps: opts.imageDeps,
  });

  const input: DecisionContent[] = [
    {
      type: 'image',
      data: prepared.base64,
      mime_type: prepared.mimeType,
      resolution,
    },
    {
      type: 'text',
      text: `這是 CycleEagleEye 單車約騎系統的 UI 測試截圖（檢查模式：${opts.preset}），請依各題標準判斷截圖中是否存在對應問題。`,
    },
  ];

  const response = await opts.decisions.evaluate({ input, questions });
  if (!response) {
    return {
      file: opts.filePath,
      preset: opts.preset,
      resized: prepared.resized,
      passed: false,
      failedKeys: [],
      results: specs.map((s) => ({
        key: s.key,
        label: s.label,
        probability: null,
        confidence: null,
        flagged: false,
      })),
      error: 'Gemini Decisions API 未回傳有效結果',
    };
  }

  const results: QaQuestionResult[] = [];
  const failedKeys: string[] = [];

  for (const spec of specs) {
    const ans = response.answers[spec.key];
    const prob = ans && ans.type === 'noul' && Number.isFinite(ans.noul)
      ? Math.max(0, Math.min(1, Math.round(ans.noul * 1000) / 1000))
      : null;
    const confidence = ans && Number.isFinite(ans.confidence)
      ? Math.max(0, Math.min(1, Math.round(ans.confidence * 1000) / 1000))
      : null;
    const flagged = prob !== null && prob >= opts.threshold;
    if (flagged) failedKeys.push(spec.key);
    results.push({
      key: spec.key,
      label: spec.label,
      probability: prob,
      confidence,
      flagged,
    });
  }

  return {
    file: opts.filePath,
    preset: opts.preset,
    resized: prepared.resized,
    passed: failedKeys.length === 0,
    failedKeys,
    results,
  };
}

export async function runScreenshotQa(opts: {
  files: readonly string[];
  preset: PresetName;
  threshold: number;
  resolution?: ImageResolution;
  delayMs?: number;
  retryOnErrorDelayMs?: number;
  decisions: DecisionsClient;
  maxLongEdge?: number;
  imageDeps?: PrepareImageDeps;
}): Promise<QaReport> {
  const resolution = opts.resolution ?? DEFAULT_RESOLUTION;
  const delayMs = opts.delayMs ?? 0;
  const retryOnErrorDelayMs = opts.retryOnErrorDelayMs ?? 0;
  const shots: QaShotResult[] = [];

  for (let idx = 0; idx < opts.files.length; idx++) {
    const filePath = opts.files[idx]!;
    if (idx > 0 && delayMs > 0) {
      await new Promise((r) => setTimeout(r, delayMs));
    }
    let shot = await evaluateSingleShot({
      filePath,
      preset: opts.preset,
      threshold: opts.threshold,
      resolution,
      decisions: opts.decisions,
      maxLongEdge: opts.maxLongEdge,
      imageDeps: opts.imageDeps,
    });
    if (shot.error && retryOnErrorDelayMs > 0) {
      await new Promise((r) => setTimeout(r, retryOnErrorDelayMs));
      shot = await evaluateSingleShot({
        filePath,
        preset: opts.preset,
        threshold: opts.threshold,
        resolution,
        decisions: opts.decisions,
        maxLongEdge: opts.maxLongEdge,
        imageDeps: opts.imageDeps,
      });
    }
    shots.push(shot);
  }

  const passedCount = shots.filter((s) => s.passed).length;
  const failedCount = shots.length - passedCount;

  return {
    preset: opts.preset,
    threshold: opts.threshold,
    resolution,
    total: shots.length,
    passedCount,
    failedCount,
    anyFailed: failedCount > 0,
    shots,
  };
}

export function formatQaTable(report: QaReport): string {
  const specs = getPresetQuestions(report.preset);
  const header = ['截圖', ...specs.map((s) => s.label), '結果'].join(' | ');
  const sep = ['---', ...specs.map(() => '---'), '---'].join('|');

  const rows = report.shots.map((shot) => {
    const name = path.basename(shot.file);
    if (shot.error) {
      return [name, ...specs.map(() => 'ERR'), `❌ ${shot.error}`].join(' | ');
    }
    const byKey = new Map(shot.results.map((r) => [r.key, r]));
    const cells = specs.map((spec) => {
      const r = byKey.get(spec.key);
      if (!r || r.probability === null) return 'N/A';
      const p = r.probability.toFixed(2);
      return r.flagged ? `${p} ❌` : p;
    });
    const status = shot.passed ? '✅ 通過' : '❌ 未通過';
    return [name, ...cells, status].join(' | ');
  });

  return [
    `截圖驗收結果（preset: ${report.preset}，門檻: ${report.threshold.toFixed(2)}，共 ${report.total} 張，通過 ${report.passedCount} / 失敗 ${report.failedCount}）`,
    '',
    header,
    sep,
    ...rows,
  ].join('\n');
}
