import { SETUP_RESTART_EXIT_CODE } from '@cgel/shared';
import { describe, expect, it } from 'vitest';
import {
  decideServerExitAction,
  extractTailLines,
  pruneFailureTimestamps,
} from './supervisorLogic.js';

describe('decideServerExitAction', () => {
  it('主動關閉時回傳 ignore', () => {
    const res = decideServerExitAction({
      code: 1,
      signal: 'SIGTERM',
      intentionalStop: true,
      now: 1000,
      recentFailures: [500],
    });
    expect(res.type).toBe('ignore');
  });

  it('結束碼為 SETUP_RESTART_EXIT_CODE (75) 時立刻重啟並清零重試計數', () => {
    const res = decideServerExitAction({
      code: SETUP_RESTART_EXIT_CODE,
      signal: null,
      intentionalStop: false,
      now: 5000,
      recentFailures: [1000, 2000, 3000],
    });
    expect(res).toEqual({ type: 'restart-immediate', nextFailures: [] });
  });

  it('正常結束（code 0）回傳 stopped', () => {
    const res = decideServerExitAction({
      code: 0,
      signal: null,
      intentionalStop: false,
      now: 5000,
      recentFailures: [],
    });
    expect(res.type).toBe('stopped');
  });

  it('1 分鐘內非 0 結束最多自動重試 3 次，第 4 次改為 show-error', () => {
    let failures: number[] = [];
    for (let i = 1; i <= 3; i++) {
      const res = decideServerExitAction({
        code: 1,
        signal: null,
        intentionalStop: false,
        now: 10_000 + i * 5_000,
        recentFailures: failures,
      });
      expect(res.type).toBe('auto-retry');
      if (res.type === 'auto-retry') {
        expect(res.attempt).toBe(i);
        expect(res.maxRetries).toBe(3);
      }
      failures = res.nextFailures;
    }

    const fourth = decideServerExitAction({
      code: 1,
      signal: null,
      intentionalStop: false,
      now: 30_000,
      recentFailures: failures,
    });
    expect(fourth.type).toBe('show-error');
    if (fourth.type === 'show-error') {
      expect(fourth.reason).toContain('1');
    }
  });

  it('超過 1 分鐘滑動視窗後舊失敗紀錄過期，可重新自動重試', () => {
    const oldFailures = [1_000, 2_000, 3_000];
    const res = decideServerExitAction({
      code: 2,
      signal: null,
      intentionalStop: false,
      now: 70_000,
      recentFailures: oldFailures,
    });
    expect(res.type).toBe('auto-retry');
    if (res.type === 'auto-retry') {
      expect(res.attempt).toBe(1);
      expect(res.nextFailures).toEqual([70_000]);
    }
  });

  it('被非預期 signal 中止時也計入失敗並在原因標示 signal', () => {
    const res = decideServerExitAction({
      code: null,
      signal: 'SIGKILL',
      intentionalStop: false,
      now: 10_000,
      recentFailures: [1_000, 2_000, 3_000],
    });
    expect(res.type).toBe('show-error');
    if (res.type === 'show-error') {
      expect(res.reason).toContain('SIGKILL');
    }
  });
});

describe('pruneFailureTimestamps', () => {
  it('只保留 windowMs 內的紀錄', () => {
    expect(pruneFailureTimestamps([1_000, 30_000, 59_000], 61_000, 60_000)).toEqual([30_000, 59_000]);
  });
});

describe('extractTailLines', () => {
  it('擷取最後 N 行並忽略尾端空行', () => {
    const content = Array.from({ length: 80 }, (_, i) => `line ${i + 1}`).join('\n') + '\n';
    const tail = extractTailLines(content, 50);
    const lines = tail.split('\n');
    expect(lines).toHaveLength(50);
    expect(lines[0]).toBe('line 31');
    expect(lines[49]).toBe('line 80');
  });

  it('空字串回傳空字串', () => {
    expect(extractTailLines('', 50)).toBe('');
  });
});
