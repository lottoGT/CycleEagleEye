import { SETUP_RESTART_EXIT_CODE } from '@cgel/shared';

export const DEFAULT_MAX_RETRIES = 3;
export const DEFAULT_RETRY_WINDOW_MS = 60_000;

export interface ExitDecisionInput {
  code: number | null;
  signal: NodeJS.Signals | null;
  intentionalStop: boolean;
  now: number;
  recentFailures: readonly number[];
  maxRetries?: number;
  windowMs?: number;
}

export type ServerExitAction =
  | { type: 'ignore'; nextFailures: number[] }
  | { type: 'restart-immediate'; nextFailures: number[] }
  | { type: 'stopped'; nextFailures: number[] }
  | { type: 'auto-retry'; attempt: number; maxRetries: number; nextFailures: number[] }
  | { type: 'show-error'; nextFailures: number[]; reason: string };

/**
 * 裁剪滑動時間窗內的失敗時間戳。
 */
export function pruneFailureTimestamps(
  timestamps: readonly number[],
  now: number,
  windowMs: number = DEFAULT_RETRY_WINDOW_MS,
): number[] {
  return timestamps.filter((ts) => now - ts < windowMs && ts <= now);
}

/**
 * 決定 server 子行程結束後的處置：
 * - intentionalStop：主動關閉或重啟中，忽略。
 * - exit code === SETUP_RESTART_EXIT_CODE (75)：設定儲存後請求重啟 → 立刻重啟並清零失敗紀錄。
 * - exit code === 0 且無 signal：正常結束。
 * - 其他非 0 結束或被 signal 終止：在 1 分鐘滑動時間窗內最多自動重試 3 次，超過就停止重試並顯示錯誤頁。
 */
export function decideServerExitAction(input: ExitDecisionInput): ServerExitAction {
  const maxRetries = input.maxRetries ?? DEFAULT_MAX_RETRIES;
  const windowMs = input.windowMs ?? DEFAULT_RETRY_WINDOW_MS;

  if (input.intentionalStop) {
    return { type: 'ignore', nextFailures: [...input.recentFailures] };
  }

  if (input.code === SETUP_RESTART_EXIT_CODE) {
    return { type: 'restart-immediate', nextFailures: [] };
  }

  if (input.code === 0 && input.signal === null) {
    return { type: 'stopped', nextFailures: pruneFailureTimestamps(input.recentFailures, input.now, windowMs) };
  }

  const pruned = pruneFailureTimestamps(input.recentFailures, input.now, windowMs);
  const nextFailures = [...pruned, input.now];
  const reason =
    input.signal !== null
      ? `伺服器被訊號 ${input.signal} 中止`
      : `伺服器異常結束（結束碼 ${input.code ?? '未知'}）`;

  if (nextFailures.length <= maxRetries) {
    return {
      type: 'auto-retry',
      attempt: nextFailures.length,
      maxRetries,
      nextFailures,
    };
  }

  return {
    type: 'show-error',
    nextFailures,
    reason,
  };
}

/**
 * 從文字內容擷取最後 maxLines 行（預設 50 行）。
 */
export function extractTailLines(text: string, maxLines: number = 50): string {
  if (!text) return '';
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  // 若最後一個字元是換行，去掉尾巴的空字串避免少算一行
  if (lines.length > 0 && lines[lines.length - 1] === '') {
    lines.pop();
  }
  return lines.slice(-maxLines).join('\n');
}
