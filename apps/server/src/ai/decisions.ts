/**
 * 共用 Gemini Decisions API 客戶端（gemini-decision-1）。
 * - 端點：POST https://generativelanguage.googleapis.com/v1beta/decisions
 * - 支援三種題型：noul（是非題）、choice（單選題）、score（評分題），單次請求可帶多題
 * - 逾時 10 秒，失敗或超限回 null，不拋出例外影響主流程
 * - 以 KvCache 快取「輸入＋題目」雜湊 24 小時；SQLite 記錄每日呼叫上限（預設 1,000 次）
 * - 金鑰絕不寫進 log 或錯誤訊息
 */
import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { migrate } from '../db.js';
import { InFlight, KvCache, type FetchLike } from '../mapdata/http.js';

export const DECISIONS_API_URL = 'https://generativelanguage.googleapis.com/v1beta/decisions';
export const DECISIONS_MODEL = 'gemini-decision-1';
export const DECISIONS_TIMEOUT_MS = 10_000;
export const DECISIONS_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
export const DEFAULT_DECISIONS_DAILY_LIMIT = 1000;

export interface DecisionTextContent {
  type: 'text';
  text: string;
}

export interface DecisionMediaContent {
  type: 'image' | 'audio' | 'video' | 'document';
  data?: string;
  uri?: string;
  mime_type: string;
  resolution?: 'low' | 'medium' | 'high' | 'ultra_high';
  processing?: unknown;
}

export type DecisionContent = DecisionTextContent | DecisionMediaContent;
export type DecisionInput = string | DecisionContent | DecisionContent[];

export interface DecisionNoulQuestion {
  type: 'noul';
  instructions: string;
  criteria?: {
    true_description?: string;
    false_description?: string;
  };
}

export interface DecisionChoiceQuestion {
  type: 'choice';
  instructions: string;
  criteria: Record<string, string>;
}

export interface DecisionScoreQuestion {
  type: 'score';
  instructions: string;
  criteria: string[];
}

export type DecisionQuestion = DecisionNoulQuestion | DecisionChoiceQuestion | DecisionScoreQuestion;

export interface DecisionNoulAnswer {
  type: 'noul';
  noul: number;
  confidence: number;
}

export interface DecisionChoiceAnswer {
  type: 'choice';
  choice: string;
  probabilities: Record<string, number>;
  confidence: number;
}

export interface DecisionScoreAnswer {
  type: 'score';
  score: number;
  legend: Record<string, string>;
  probabilities: Record<string, number>;
  confidence: number;
}

export type DecisionAnswer = DecisionNoulAnswer | DecisionChoiceAnswer | DecisionScoreAnswer;

export interface DecisionUsage {
  total_input_tokens?: number;
  total_output_tokens?: number;
  total_tokens?: number;
  input_tokens_by_modality?: Array<{ modality: string; tokens: number }>;
}

export interface DecisionsResponse<K extends string = string> {
  answers: Partial<Record<K, DecisionAnswer>>;
  usage?: DecisionUsage;
  cached: boolean;
}

export interface DecisionsClientOptions {
  apiKey?: string | null;
  dailyLimit?: number;
  db?: DatabaseSync;
  cache?: KvCache;
  fetchImpl?: FetchLike;
  now?: () => number;
  endpoint?: string;
  model?: string;
  timeoutMs?: number;
  cacheTtlMs?: number;
  onLog?: (message: string) => void;
}

export interface DecisionsRequestOptions<T extends Record<string, DecisionQuestion>> {
  input: DecisionInput;
  questions: T;
  model?: string;
}

/** 依 UTC+8（台灣時間）計算日期鍵 YYYY-MM-DD */
export function taiwanDayKey(nowMs: number): string {
  return new Date(nowMs + 8 * 3600_000).toISOString().slice(0, 10);
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(',')}}`;
}

export function buildDecisionsCacheKey(model: string, input: DecisionInput, questions: Record<string, DecisionQuestion>): string {
  const digest = createHash('sha256').update(canonicalJson({ model, input, questions })).digest('hex');
  return `ai:decisions:v1:${digest}`;
}

function isValidAnswer(val: unknown): val is DecisionAnswer {
  if (!val || typeof val !== 'object') return false;
  const a = val as Record<string, unknown>;
  if (typeof a.confidence !== 'number' || !Number.isFinite(a.confidence)) return false;
  if (a.type === 'noul') return typeof a.noul === 'number' && Number.isFinite(a.noul);
  if (a.type === 'choice') {
    return typeof a.choice === 'string' && Boolean(a.probabilities && typeof a.probabilities === 'object');
  }
  if (a.type === 'score') {
    return (
      typeof a.score === 'number' &&
      Number.isFinite(a.score) &&
      Boolean(a.probabilities && typeof a.probabilities === 'object') &&
      Boolean(a.legend && typeof a.legend === 'object')
    );
  }
  return false;
}

export class DecisionsClient {
  private readonly apiKey: string;
  private readonly dailyLimit: number;
  private readonly db: DatabaseSync | null;
  private readonly cache: KvCache | null;
  private readonly fetchImpl: FetchLike;
  private readonly now: () => number;
  private readonly endpoint: string;
  private readonly model: string;
  private readonly timeoutMs: number;
  private readonly cacheTtlMs: number;
  private readonly onLog: (message: string) => void;
  private readonly memoryDailyCalls = new Map<string, number>();
  private readonly flight = new InFlight<DecisionsResponse | null>();

  constructor(opts: DecisionsClientOptions = {}) {
    this.apiKey = opts.apiKey?.trim() ?? '';
    this.dailyLimit =
      opts.dailyLimit !== undefined && Number.isFinite(opts.dailyLimit) && opts.dailyLimit >= 0
        ? Math.floor(opts.dailyLimit)
        : DEFAULT_DECISIONS_DAILY_LIMIT;
    this.db = opts.db ?? null;
    this.cache = opts.cache ?? (this.db ? new KvCache(this.db) : null);
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.now = opts.now ?? Date.now;
    this.endpoint = opts.endpoint ?? DECISIONS_API_URL;
    this.model = opts.model ?? DECISIONS_MODEL;
    this.timeoutMs = opts.timeoutMs ?? DECISIONS_TIMEOUT_MS;
    this.cacheTtlMs = opts.cacheTtlMs ?? DECISIONS_CACHE_TTL_MS;
    this.onLog = opts.onLog ?? ((msg) => console.warn(msg));

    if (this.db) {
      migrate(
        this.db,
        'ai/001_decisions_daily_usage',
        `CREATE TABLE ai_decisions_daily_usage (
           day TEXT PRIMARY KEY,
           calls INTEGER NOT NULL DEFAULT 0,
           updated_at INTEGER NOT NULL
         );`,
      );
    }
  }

  get enabled(): boolean {
    return this.apiKey.length > 0;
  }

  dailyUsage(): { day: string; calls: number; limit: number } {
    const day = taiwanDayKey(this.now());
    return { day, calls: this.readDailyCalls(day), limit: this.dailyLimit };
  }

  async evaluate<T extends Record<string, DecisionQuestion>>(
    opts: DecisionsRequestOptions<T>,
  ): Promise<DecisionsResponse<Extract<keyof T, string>> | null> {
    if (!this.enabled) return null;
    const questionKeys = Object.keys(opts.questions);
    if (questionKeys.length === 0) return null;

    const model = opts.model ?? this.model;
    const cacheKey = buildDecisionsCacheKey(model, opts.input, opts.questions);
    const cached = this.readCached<Extract<keyof T, string>>(cacheKey);
    if (cached) return cached;

    return this.flight.run(cacheKey, async () => {
      const latestCached = this.readCached<Extract<keyof T, string>>(cacheKey);
      if (latestCached) return latestCached;

      const nowMs = this.now();
      const day = taiwanDayKey(nowMs);
      const used = this.readDailyCalls(day);
      if (used >= this.dailyLimit) {
        this.onLog(`[ai/decisions] 已達每日呼叫上限（${used}/${this.dailyLimit}），略過 AI 判讀`);
        return null;
      }

      this.recordDailyCall(day, nowMs);

      try {
        const res = await this.fetchImpl(this.endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': this.apiKey,
          },
          body: JSON.stringify({
            model,
            input: opts.input,
            questions: opts.questions,
          }),
          signal: AbortSignal.timeout(this.timeoutMs),
        });

        if (!res.ok) {
          await res.body?.cancel().catch(() => undefined);
          this.onLog(`[ai/decisions] API 回應錯誤（HTTP ${res.status}）`);
          return null;
        }

        const raw = (await res.json()) as { answers?: Record<string, unknown>; usage?: DecisionUsage } | null;
        if (!raw || typeof raw !== 'object' || !raw.answers || typeof raw.answers !== 'object') {
          this.onLog('[ai/decisions] 回應格式不正確，缺少 answers');
          return null;
        }

        const answers: Partial<Record<Extract<keyof T, string>, DecisionAnswer>> = {};
        for (const k of questionKeys as Extract<keyof T, string>[]) {
          const item = raw.answers[k];
          if (isValidAnswer(item)) answers[k] = item;
        }
        if (Object.keys(answers).length === 0) {
          this.onLog('[ai/decisions] 回應沒有任何有效答案');
          return null;
        }

        const payload = { answers, usage: raw.usage };
        this.cache?.set(cacheKey, payload, this.now());
        return { ...payload, cached: false };
      } catch (err) {
        const isTimeout = err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
        this.onLog(isTimeout ? '[ai/decisions] 請求逾時' : '[ai/decisions] 請求失敗');
        return null;
      }
    }) as Promise<DecisionsResponse<Extract<keyof T, string>> | null>;
  }

  private readCached<K extends string>(cacheKey: string): DecisionsResponse<K> | null {
    if (!this.cache) return null;
    const hit = this.cache.get<{ answers: Partial<Record<K, DecisionAnswer>>; usage?: DecisionUsage }>(cacheKey);
    if (!hit) return null;
    if (this.now() - hit.fetchedAt >= this.cacheTtlMs) return null;
    return { answers: hit.value.answers, usage: hit.value.usage, cached: true };
  }

  private readDailyCalls(day: string): number {
    if (this.db) {
      const row = this.db
        .prepare('SELECT calls FROM ai_decisions_daily_usage WHERE day = ?')
        .get(day) as { calls: number } | undefined;
      return row ? row.calls : 0;
    }
    return this.memoryDailyCalls.get(day) ?? 0;
  }

  private recordDailyCall(day: string, nowMs: number): void {
    if (this.db) {
      this.db
        .prepare(
          `INSERT INTO ai_decisions_daily_usage (day, calls, updated_at)
           VALUES (?, 1, ?)
           ON CONFLICT(day) DO UPDATE SET
             calls = calls + 1,
             updated_at = excluded.updated_at`,
        )
        .run(day, nowMs);
      return;
    }
    this.memoryDailyCalls.set(day, (this.memoryDailyCalls.get(day) ?? 0) + 1);
  }
}
