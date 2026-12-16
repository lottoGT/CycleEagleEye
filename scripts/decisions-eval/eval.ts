/**
 * Gemini Decision 1 道路管制判讀準確度評估工具：
 * - 讀取人工標註樣本（至少 30 筆）
 * - 與現有規則判斷（tdxLive.ts）並列比較每題準確率與 Brier 分數
 * - 只送公開文字與 routeRoads，不送任何座標
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { RouteCorridor, withCumulativeDistance, type LatLng, type RoadAlert } from '@cgel/shared';
import { DecisionsClient } from '../../apps/server/src/ai/decisions.js';
import { assessSingleAlert } from '../../apps/server/src/mapdata/roadAlerts/assess.js';
import {
  matchLiveEventsToRoute,
  matchNewsToRoute,
  type TdxLiveEventRow,
  type TdxNewsRow,
} from '../../apps/server/src/mapdata/roadAlerts/tdxLive.js';

export type SampleCategory =
  | 'misplaced'
  | 'duplicate'
  | 'affects_cycling'
  | 'unaffected_freeway'
  | 'irrelevant_news'
  | 'relevant_news';

export interface EvalSample {
  id: string;
  category: SampleCategory;
  routeName: string;
  routeRoads: string[];
  routePoints: LatLng[];
  tdxKind: 'live_event' | 'news';
  tdxRows: Array<TdxLiveEventRow | TdxNewsRow>;
  alertDraft: {
    road: string;
    mileageRange: string | null;
    eventCategory: string | null;
    title: string;
    description: string;
    scheduleSummary: string;
  };
  labels: {
    onRoute: boolean;
    affectsCycling: boolean;
    relevant?: boolean;
  };
  note: string;
}

export type QuestionKey = 'on_route' | 'affects_cycling' | 'relevant';

export interface QuestionMetric {
  question: QuestionKey;
  label: string;
  count: number;
  aiAccuracy: number | null;
  ruleAccuracy: number;
  aiBrier: number | null;
  ruleBrier: number;
}

export interface SampleOutcome {
  id: string;
  category: SampleCategory;
  ruleOnRoute: boolean;
  ruleAffectsCycling: boolean;
  ruleRelevant: boolean | null;
  ruleMatchedCount: number;
  aiOnRouteProb: number | null;
  aiAffectsCyclingProb: number | null;
  aiRelevantProb: number | null;
}

export interface EvalReport {
  totalSamples: number;
  aiEnabled: boolean;
  duplicateRawRows: number;
  duplicateRuleMatchedRows: number;
  metrics: QuestionMetric[];
  outcomes: SampleOutcome[];
}

const here = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_SAMPLES_PATH = path.join(here, 'fixtures', 'samples.json');

export function loadEvalSamples(filePath = DEFAULT_SAMPLES_PATH): EvalSample[] {
  return JSON.parse(fs.readFileSync(filePath, 'utf8')) as EvalSample[];
}

function toAlertForAi(sample: EvalSample): RoadAlert {
  const isNews = sample.tdxKind === 'news';
  return {
    id: `${isNews ? 'tdx-news-' : 'tdx-event-'}${sample.id}`,
    kind: 'live',
    road: sample.alertDraft.road,
    mileageRange: sample.alertDraft.mileageRange,
    title: sample.alertDraft.title,
    description: sample.alertDraft.description,
    schedule: { kind: 'date_range', summary: sample.alertDraft.scheduleSummary },
    affectsBicycle: true,
    bicycleImpact: 'caution',
    bicycleNote: null,
    officialUrl: null,
    source: 'tdx',
    lastVerified: null,
    routeKm: null,
    routeEndKm: null,
    matchConfidence: isNews ? 'possible' : 'exact',
    matchNote: null,
    eventCategory: sample.alertDraft.eventCategory,
  };
}

export function runRuleBaseline(sample: EvalSample, nowMs = Date.parse('2026-12-07T10:00:00+08:00')): {
  onRoute: boolean;
  affectsCycling: boolean;
  relevant: boolean | null;
  matchedCount: number;
} {
  if (sample.tdxKind === 'news') {
    const matched = matchNewsToRoute({
      news: sample.tdxRows as TdxNewsRow[],
      routeRoads: sample.routeRoads,
      now: nowMs,
    });
    const hit = matched.length > 0;
    return {
      onRoute: hit,
      affectsCycling: matched.some((m) => m.affectsBicycle),
      relevant: hit,
      matchedCount: matched.length,
    };
  }

  const pts = withCumulativeDistance(sample.routePoints).map((p) => ({ ...p, eleM: 0, gradePct: 0 }));
  const corridor = new RouteCorridor(pts);
  const matched = matchLiveEventsToRoute({
    events: sample.tdxRows as TdxLiveEventRow[],
    corridor,
    routeRoads: sample.routeRoads,
    now: nowMs,
  });
  return {
    onRoute: matched.length > 0,
    affectsCycling: matched.some((m) => m.affectsBicycle),
    relevant: null,
    matchedCount: matched.length,
  };
}

function computeMetric(
  question: QuestionKey,
  label: string,
  pairs: Array<{ truth: boolean; rulePred: boolean; aiProb: number | null }>,
  aiEnabled: boolean,
): QuestionMetric {
  const count = pairs.length;
  const ruleCorrect = pairs.filter((p) => p.rulePred === p.truth).length;
  const ruleBrierSum = pairs.reduce((s, p) => s + ((p.rulePred ? 1 : 0) - (p.truth ? 1 : 0)) ** 2, 0);

  if (!aiEnabled) {
    return {
      question,
      label,
      count,
      aiAccuracy: null,
      ruleAccuracy: count > 0 ? ruleCorrect / count : 0,
      aiBrier: null,
      ruleBrier: count > 0 ? ruleBrierSum / count : 0,
    };
  }

  const validAi = pairs.filter((p) => p.aiProb !== null);
  const aiCorrect = validAi.filter((p) => (p.aiProb! >= 0.5) === p.truth).length;
  const aiBrierSum = validAi.reduce((s, p) => s + (p.aiProb! - (p.truth ? 1 : 0)) ** 2, 0);

  return {
    question,
    label,
    count,
    aiAccuracy: validAi.length > 0 ? aiCorrect / validAi.length : null,
    ruleAccuracy: count > 0 ? ruleCorrect / count : 0,
    aiBrier: validAi.length > 0 ? aiBrierSum / validAi.length : null,
    ruleBrier: count > 0 ? ruleBrierSum / count : 0,
  };
}

export async function runDecisionsEval(opts: {
  samples?: readonly EvalSample[];
  decisions?: DecisionsClient | null;
  nowMs?: number;
}): Promise<EvalReport> {
  const samples = opts.samples ?? loadEvalSamples();
  const decisions = opts.decisions ?? null;
  const aiEnabled = Boolean(decisions?.enabled);
  const nowMs = opts.nowMs ?? Date.parse('2026-12-07T10:00:00+08:00');

  let duplicateRawRows = 0;
  let duplicateRuleMatchedRows = 0;
  const outcomes: SampleOutcome[] = [];

  for (const sample of samples) {
    const rule = runRuleBaseline(sample, nowMs);
    if (sample.category === 'duplicate') {
      duplicateRawRows += sample.tdxRows.length;
      duplicateRuleMatchedRows += rule.matchedCount;
    }

    let aiOnRouteProb: number | null = null;
    let aiAffectsCyclingProb: number | null = null;
    let aiRelevantProb: number | null = null;

    if (decisions?.enabled) {
      const assessed = await assessSingleAlert(decisions, toAlertForAi(sample), sample.routeRoads);
      if (assessed) {
        aiOnRouteProb = assessed.onRouteProb;
        aiAffectsCyclingProb = assessed.affectsCyclingProb;
        aiRelevantProb = assessed.relevantProb ?? null;
      }
    }

    outcomes.push({
      id: sample.id,
      category: sample.category,
      ruleOnRoute: rule.onRoute,
      ruleAffectsCycling: rule.affectsCycling,
      ruleRelevant: rule.relevant,
      ruleMatchedCount: rule.matchedCount,
      aiOnRouteProb,
      aiAffectsCyclingProb,
      aiRelevantProb,
    });
  }

  const byId = new Map(outcomes.map((o) => [o.id, o]));
  const onRoutePairs = samples.map((s) => {
    const o = byId.get(s.id)!;
    return { truth: s.labels.onRoute, rulePred: o.ruleOnRoute, aiProb: o.aiOnRouteProb };
  });
  const affectsPairs = samples.map((s) => {
    const o = byId.get(s.id)!;
    return { truth: s.labels.affectsCycling, rulePred: o.ruleAffectsCycling, aiProb: o.aiAffectsCyclingProb };
  });
  const newsSamples = samples.filter((s) => s.tdxKind === 'news' && s.labels.relevant !== undefined);
  const relevantPairs = newsSamples.map((s) => {
    const o = byId.get(s.id)!;
    return { truth: Boolean(s.labels.relevant), rulePred: Boolean(o.ruleRelevant), aiProb: o.aiRelevantProb };
  });

  const metrics: QuestionMetric[] = [
    computeMetric('on_route', '是否在路線上 (onRoute)', onRoutePairs, aiEnabled),
    computeMetric('affects_cycling', '是否影響單車 (affectsCycling)', affectsPairs, aiEnabled),
    computeMetric('relevant', '新聞是否與路線相關 (relevant)', relevantPairs, aiEnabled),
  ];

  return {
    totalSamples: samples.length,
    aiEnabled,
    duplicateRawRows,
    duplicateRuleMatchedRows,
    metrics,
    outcomes,
  };
}

export function formatEvalReport(report: EvalReport): string {
  const pct = (v: number | null) => (v === null ? 'N/A' : `${(v * 100).toFixed(1)}%`);
  const num = (v: number | null) => (v === null ? 'N/A' : v.toFixed(4));

  const lines: string[] = [
    `=== Gemini Decision 1 道路管制判讀評估（樣本數：${report.totalSamples} 筆）===`,
    `模式：${report.aiEnabled ? 'Gemini Decision 1 實測 vs. 現有規則判斷' : '僅現有規則判斷（未設定 GEMINI_API_KEY）'}`,
    `重複事件去重：原始 ${report.duplicateRawRows} 筆 -> 規則去重後 ${report.duplicateRuleMatchedRows} 筆`,
    '',
    '題目 | 樣本數 | AI 準確率 | 規則準確率 | AI Brier | 規則 Brier',
    '---|---|---|---|---|---',
    ...report.metrics.map(
      (m) =>
        `${m.label} | ${m.count} | ${pct(m.aiAccuracy)} | ${pct(m.ruleAccuracy)} | ${num(m.aiBrier)} | ${num(m.ruleBrier)}`,
    ),
  ];

  return lines.join('\n');
}
