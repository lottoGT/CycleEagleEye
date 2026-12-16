import { describe, expect, it } from 'vitest';
import { CHAT_RIDER_TYPING_MAX_SPEED_KMH } from '@cgel/shared';
import {
  buildCollapsedChatSummary,
  cancelMechanicalCountdown,
  canRiderTypeAtSpeed,
  computeChatListMinHeightPx,
  isMechanicalDue,
  MECHANICAL_SEND_DELAY_MS,
  mechanicalRemainingMs,
  mechanicalRemainingSeconds,
  pruneCollapsedUnreadOnDelete,
  recordCollapsedUnread,
  resolveRiderTypingState,
  RIDER_CHAT_MIN_VISIBLE_LINES,
  RIDER_TYPING_LOCKED_HINT,
  shouldAlertRiderMechanical,
  startMechanicalCountdown,
  toggleRiderChatCollapsed,
} from './riderChatLogic.js';

describe('canRiderTypeAtSpeed & resolveRiderTypingState', () => {
  it('allows typing only when speed is known and strictly below CHAT_RIDER_TYPING_MAX_SPEED_KMH', () => {
    expect(canRiderTypeAtSpeed(0)).toBe(true);
    expect(canRiderTypeAtSpeed(2.99)).toBe(true);
    expect(canRiderTypeAtSpeed(CHAT_RIDER_TYPING_MAX_SPEED_KMH)).toBe(false);
    expect(canRiderTypeAtSpeed(18.5)).toBe(false);
    expect(canRiderTypeAtSpeed(null)).toBe(false);
    expect(canRiderTypeAtSpeed(Number.NaN)).toBe(false);
    expect(canRiderTypeAtSpeed(-0.5)).toBe(false);
  });

  it('resolves Karoo and Traccar speed from online server snapshot only', () => {
    expect(
      resolveRiderTypingState({
        phase: 'open',
        selfState: { speedKph: 1.2, online: true },
      }),
    ).toEqual({ canType: true, speedKph: 1.2, lockedReason: null });

    expect(
      resolveRiderTypingState({
        phase: 'open',
        selfState: { speedKph: 22.4, online: true },
      }),
    ).toEqual({ canType: false, speedKph: 22.4, lockedReason: RIDER_TYPING_LOCKED_HINT });

    // 裝置離線時不可信任舊的靜止速度，必須當作騎乘中
    expect(
      resolveRiderTypingState({
        phase: 'open',
        selfState: { speedKph: 0, online: false },
      }),
    ).toEqual({ canType: false, speedKph: null, lockedReason: RIDER_TYPING_LOCKED_HINT });
  });

  it('unlocks speed gate once ride phase has ended', () => {
    expect(
      resolveRiderTypingState({
        phase: 'ended',
        selfState: null,
      }),
    ).toEqual({ canType: true, speedKph: null, lockedReason: null });
  });
});

describe('3-second cancelable mechanical countdown', () => {
  it('tracks remaining ms/seconds, cancels cleanly before 3s, and marks due at 3s', () => {
    const t0 = 10_000;
    const pending = startMechanicalCountdown(t0);
    expect(pending).toEqual({ startedAt: t0, expiresAt: t0 + MECHANICAL_SEND_DELAY_MS });

    expect(isMechanicalDue(pending, t0)).toBe(false);
    expect(mechanicalRemainingMs(pending, t0)).toBe(3000);
    expect(mechanicalRemainingSeconds(pending, t0)).toBe(3);

    expect(mechanicalRemainingSeconds(pending, t0 + 999)).toBe(3);
    expect(mechanicalRemainingSeconds(pending, t0 + 1000)).toBe(2);
    expect(mechanicalRemainingSeconds(pending, t0 + 2100)).toBe(1);
    expect(isMechanicalDue(pending, t0 + 2999)).toBe(false);

    // 3 秒內按下取消
    const cancelled = cancelMechanicalCountdown();
    expect(cancelled).toBeNull();
    expect(isMechanicalDue(cancelled, t0 + 5000)).toBe(false);
    expect(mechanicalRemainingMs(cancelled, t0 + 1000)).toBe(0);
    expect(mechanicalRemainingSeconds(cancelled, t0 + 1000)).toBe(0);

    // 未取消且滿 3 秒 → 到期可送出
    expect(isMechanicalDue(pending, t0 + 3000)).toBe(true);
    expect(mechanicalRemainingMs(pending, t0 + 3000)).toBe(0);
    expect(mechanicalRemainingSeconds(pending, t0 + 3000)).toBe(0);
  });
});

describe('collapsed unread and incoming mechanical alert rules', () => {
  it('counts incoming messages from others while collapsed and removes deleted ids', () => {
    let unread: ReadonlySet<string> = new Set();
    // 展開狀態不計入收合未讀
    unread = recordCollapsedUnread(unread, { id: 'm1', riderId: 'r-other' }, 'r-self', false);
    expect(unread.size).toBe(0);

    // 收合狀態：別人的訊息與觀戰／主辦訊息計入，自己的不計入，重複 id 不重複計
    unread = recordCollapsedUnread(unread, { id: 'm2', riderId: 'r-other' }, 'r-self', true);
    unread = recordCollapsedUnread(unread, { id: 'm2', riderId: 'r-other' }, 'r-self', true);
    unread = recordCollapsedUnread(unread, { id: 'm3', riderId: null }, 'r-self', true);
    unread = recordCollapsedUnread(unread, { id: 'm4', riderId: 'r-self' }, 'r-self', true);
    expect([...unread]).toEqual(['m2', 'm3']);

    unread = pruneCollapsedUnreadOnDelete(unread, 'm2');
    expect([...unread]).toEqual(['m3']);
  });

  it('alerts only on another rider mechanical message', () => {
    expect(shouldAlertRiderMechanical({ quickId: 'mechanical', riderId: 'r-2' }, 'r-1')).toBe(true);
    expect(shouldAlertRiderMechanical({ quickId: 'mechanical', riderId: 'r-1' }, 'r-1')).toBe(false);
    expect(shouldAlertRiderMechanical({ quickId: 'ok', riderId: 'r-2' }, 'r-1')).toBe(false);
    expect(shouldAlertRiderMechanical({ quickId: 'mechanical', riderId: null }, 'r-1')).toBe(false);
  });
});

describe('chat list 4-line minimum height and collapsed summary state', () => {
  it('computes minimum height guaranteeing at least 4 visible lines of chat', () => {
    expect(RIDER_CHAT_MIN_VISIBLE_LINES).toBe(4);
    const defaultMin = computeChatListMinHeightPx();
    // 4 行 * (ceil(12.5 * 1.42) + 5) + 3 * 4 + 10 + 2 = 4 * 23 + 12 + 12 = 116
    expect(defaultMin).toBe(116);
    expect(defaultMin).toBeGreaterThanOrEqual(4 * Math.ceil(12.5 * 1.42) + 3 * 4 + 10);

    const sixLines = computeChatListMinHeightPx({ lines: 6 });
    expect(sixLines).toBeGreaterThan(defaultMin);
    expect(computeChatListMinHeightPx({ lines: 0 })).toBe(computeChatListMinHeightPx({ lines: 1 }));
  });

  it('builds single-line collapsed summary with latest message and unread count', () => {
    expect(buildCollapsedChatSummary([], new Set())).toEqual({
      hasLatest: false,
      senderName: null,
      previewText: '暫無訊息',
      isMechanical: false,
      unreadCount: 0,
    });

    const summary = buildCollapsedChatSummary(
      [
        { nickname: '阿哲', text: '收到', quickId: 'ok' },
        { nickname: '小傑', text: '機械故障了', quickId: 'mechanical' },
      ],
      new Set(['m1', 'm2']),
    );
    expect(summary).toEqual({
      hasLatest: true,
      senderName: '小傑',
      previewText: '機械故障了',
      isMechanical: true,
      unreadCount: 2,
    });
  });

  it('preserves unread set when collapsing and clears unread set when expanding', () => {
    const unread = new Set(['m1', 'm2']);
    const afterCollapse = toggleRiderChatCollapsed(false, unread);
    expect(afterCollapse.collapsed).toBe(true);
    expect([...afterCollapse.unreadIds]).toEqual(['m1', 'm2']);

    const afterExpand = toggleRiderChatCollapsed(true, afterCollapse.unreadIds);
    expect(afterExpand.collapsed).toBe(false);
    expect(afterExpand.unreadIds.size).toBe(0);
  });
});
