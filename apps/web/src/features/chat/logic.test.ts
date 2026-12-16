import { describe, expect, it } from 'vitest';
import type { ChatMessage } from '@cgel/shared';
import { ApiRequestError } from '../route-planner/api.js';
import {
  allocateDanmakuLane,
  appendChatMessage,
  CHAT_BG_DIM_DELAY_MS,
  classifyChatSendError,
  collectReplayDanmaku,
  countUnreadIncoming,
  DANMAKU_DURATION_MS,
  DANMAKU_MIN_HEADWAY_MS,
  filterMessagesAtTime,
  initialChatBgState,
  initialDanmakuState,
  isChatWindowOpen,
  isNearBottom,
  mergeChatMessages,
  nextChatBgDimDelay,
  nextDanmakuWakeMs,
  onChatPointerEnter,
  onChatPointerLeave,
  onChatTouchOrScroll,
  pushDanmakuMessage,
  reconcileChatHistory,
  removeChatMessage,
  resolveChatBgTone,
  tickDanmaku,
} from './logic.js';

function msg(overrides: Partial<ChatMessage> & { id: string; sentAt: number }): ChatMessage {
  return {
    eventId: 'e1',
    kind: 'spectator',
    riderId: null,
    clientId: 'client-12345678',
    nickname: '小美',
    text: '加油！',
    quickId: null,
    ...overrides,
  };
}

describe('chat message merge, dedupe & delete', () => {
  it('merges, deduplicates by id, and sorts by sentAt ascending', () => {
    const a = msg({ id: 'm2', sentAt: 2000, text: '第二則' });
    const b = msg({ id: 'm1', sentAt: 1000, text: '第一則' });
    const dup = msg({ id: 'm2', sentAt: 2000, text: '第二則' });
    const c = msg({ id: 'm3', sentAt: 3000, text: '第三則' });

    const merged = mergeChatMessages([a, b], [dup, c]);
    expect(merged.map((m) => m.id)).toEqual(['m1', 'm2', 'm3']);
  });

  it('appends with dedupe and trims oldest beyond maxMessages', () => {
    let list = [msg({ id: 'm1', sentAt: 100 }), msg({ id: 'm2', sentAt: 200 })];
    list = appendChatMessage(list, msg({ id: 'm2', sentAt: 200 }), 3);
    expect(list).toHaveLength(2);
    list = appendChatMessage(list, msg({ id: 'm3', sentAt: 300 }), 2);
    expect(list.map((m) => m.id)).toEqual(['m2', 'm3']);
  });

  it('removes deleted messages by id', () => {
    const list = [msg({ id: 'm1', sentAt: 100 }), msg({ id: 'm2', sentAt: 200 })];
    expect(removeChatMessage(list, 'm1').map((m) => m.id)).toEqual(['m2']);
    expect(removeChatMessage(list, 'missing')).toBe(list);
  });

  it('reconciles server history with buffered WS additions and deletions', () => {
    const server = [msg({ id: 'm1', sentAt: 100 }), msg({ id: 'm2', sentAt: 200 })];
    const buffered = [msg({ id: 'm3', sentAt: 300 }), msg({ id: 'm2', sentAt: 200 })];
    const deleted = new Set(['m1']);
    const result = reconcileChatHistory(server, buffered, deleted);
    expect(result.map((m) => m.id)).toEqual(['m2', 'm3']);
  });
});

describe('replay timeline filter & danmaku triggers', () => {
  const timeline = [
    msg({ id: 'r1', sentAt: 1000, kind: 'rider', riderId: 'rider-1', nickname: '阿明', text: '開爬！' }),
    msg({ id: 's1', sentAt: 1500, kind: 'spectator', nickname: '小美', text: '衝啊' }),
    msg({ id: 'r2', sentAt: 2000, kind: 'rider', riderId: 'rider-2', nickname: '大雄', text: '等我一下', quickId: 'wait' }),
    msg({ id: 'h1', sentAt: 3000, kind: 'host', nickname: '主辦人', text: '補給在前面' }),
  ];

  it('filters messages with sentAt <= replayTime and handles rewind', () => {
    expect(filterMessagesAtTime(timeline, 999)).toEqual([]);
    expect(filterMessagesAtTime(timeline, 2000).map((m) => m.id)).toEqual(['r1', 's1', 'r2']);
    // 倒退回 1200ms
    expect(filterMessagesAtTime(timeline, 1200).map((m) => m.id)).toEqual(['r1']);
  });

  it('triggers danmaku only for rider messages when playing forward at <= 4x and not jumped', () => {
    expect(
      collectReplayDanmaku(timeline, 500, 2500, { playing: true, rate: 1, jumped: false }).map((m) => m.id),
    ).toEqual(['r1', 'r2']);

    expect(
      collectReplayDanmaku(timeline, 500, 2500, { playing: true, rate: 4, jumped: false }).map((m) => m.id),
    ).toEqual(['r1', 'r2']);

    // 超過 4 倍快轉不觸發
    expect(collectReplayDanmaku(timeline, 500, 2500, { playing: true, rate: 10, jumped: false })).toEqual([]);
    // 暫停、跳轉、倒退皆不觸發
    expect(collectReplayDanmaku(timeline, 500, 2500, { playing: false, rate: 1, jumped: false })).toEqual([]);
    expect(collectReplayDanmaku(timeline, 500, 2500, { playing: true, rate: 1, jumped: true })).toEqual([]);
    expect(collectReplayDanmaku(timeline, 2500, 500, { playing: true, rate: 1, jumped: false })).toEqual([]);
  });
});

describe('danmaku 3-lane allocation & queue', () => {
  const riderMsg = (id: string, sentAt = 1000) =>
    msg({ id, sentAt, kind: 'rider', riderId: 'rider-1', nickname: '阿明', text: `訊息 ${id}` });

  it('allocates up to 3 lanes simultaneously and queues the 4th until headway passes', () => {
    let st = initialDanmakuState();
    st = pushDanmakuMessage(st, riderMsg('m1'), 1000);
    st = pushDanmakuMessage(st, riderMsg('m2'), 1100);
    st = pushDanmakuMessage(st, riderMsg('m3'), 1200);
    expect(st.active.map((i) => i.lane)).toEqual([0, 1, 2]);
    expect(st.pending).toHaveLength(0);

    // 第 4 則在 headway 內進來：先排進 pending
    st = pushDanmakuMessage(st, riderMsg('m4'), 1300);
    expect(st.active).toHaveLength(3);
    expect(st.pending.map((m) => m.id)).toEqual(['m4']);

    // 距離 lane 0 的 createdAt (1000) 滿 headway 後，tick 補上 lane 0
    const wake = nextDanmakuWakeMs(st, 1300);
    expect(wake).toBe(1000 + DANMAKU_MIN_HEADWAY_MS - 1300);

    st = tickDanmaku(st, 1000 + DANMAKU_MIN_HEADWAY_MS);
    expect(st.pending).toHaveLength(0);
    expect(st.active.at(-1)?.lane).toBe(0);
    expect(st.active.at(-1)?.message.id).toBe('m4');
  });

  it('ignores non-rider messages and prunes expired items after 7 seconds', () => {
    let st = initialDanmakuState();
    st = pushDanmakuMessage(st, msg({ id: 's1', sentAt: 1000, kind: 'spectator' }), 1000);
    expect(st.active).toHaveLength(0);

    st = pushDanmakuMessage(st, riderMsg('r1'), 1000);
    expect(allocateDanmakuLane(st.active, 1500)).toBe(1);
    st = tickDanmaku(st, 1000 + DANMAKU_DURATION_MS);
    expect(st.active).toHaveLength(0);
    expect(nextDanmakuWakeMs(st, 1000 + DANMAKU_DURATION_MS)).toBeNull();
  });
});

describe('chat background active/dim state machine', () => {
  it('starts dim, turns active on touch/scroll, and returns to dim after 3s', () => {
    let st = initialChatBgState();
    expect(resolveChatBgTone(st, 1000)).toBe('dim');
    expect(nextChatBgDimDelay(st, 1000)).toBeNull();

    st = onChatTouchOrScroll(st, 1000);
    expect(resolveChatBgTone(st, 1000)).toBe('active');
    expect(resolveChatBgTone(st, 3999)).toBe('active');
    expect(nextChatBgDimDelay(st, 2500)).toBe(CHAT_BG_DIM_DELAY_MS - 1500);
    expect(resolveChatBgTone(st, 4000)).toBe('dim');
    expect(nextChatBgDimDelay(st, 4000)).toBeNull();
  });

  it('stays active while hovered and fades 3s after pointer leaves', () => {
    let st = initialChatBgState();
    st = onChatPointerEnter(st, 1000);
    expect(resolveChatBgTone(st, 99_000)).toBe('active');
    expect(nextChatBgDimDelay(st, 99_000)).toBeNull();

    st = onChatPointerLeave(st, 100_000);
    expect(resolveChatBgTone(st, 102_999)).toBe('active');
    expect(nextChatBgDimDelay(st, 101_000)).toBe(2000);
    expect(resolveChatBgTone(st, 103_000)).toBe('dim');
  });
});

describe('unread counter, error classification & chat window', () => {
  it('counts unread incoming messages only when scrolled away from bottom', () => {
    expect(isNearBottom(180, 200, 400)).toBe(true);
    expect(isNearBottom(100, 200, 400)).toBe(false);

    const prevIds = new Set(['m1']);
    const next = [msg({ id: 'm1', sentAt: 1 }), msg({ id: 'm2', sentAt: 2 }), msg({ id: 'm3', sentAt: 3 })];
    expect(countUnreadIncoming(prevIds, next, true, 5)).toBe(0);
    expect(countUnreadIncoming(prevIds, next, false, 1)).toBe(3);
  });

  it('classifies 429, 403, 409, and network errors per spec', () => {
    expect(classifyChatSendError(new ApiRequestError(429, 'chat_too_fast', 'too fast'))).toEqual({
      message: '太快了，等一下再送',
      disableReason: null,
      keepDraft: true,
    });
    expect(classifyChatSendError(new ApiRequestError(403, 'chat_muted', 'muted'))).toEqual({
      message: '你已被主辦人禁言',
      disableReason: 'muted',
      keepDraft: false,
    });
    expect(classifyChatSendError(new ApiRequestError(409, 'chat_closed', 'closed'))).toEqual({
      message: '聊天室已關閉',
      disableReason: 'closed',
      keepDraft: false,
    });
    expect(classifyChatSendError(new ApiRequestError(0, 'network', 'offline'))).toMatchObject({
      disableReason: null,
      keepDraft: true,
    });
  });

  it('checks open window from 30m before start to 2h after end', () => {
    const start = 10_000_000;
    const end = 20_000_000;
    expect(isChatWindowOpen(start, end, start - 31 * 60_000)).toBe(false);
    expect(isChatWindowOpen(start, end, start - 30 * 60_000)).toBe(true);
    expect(isChatWindowOpen(start, end, end + 2 * 60 * 60_000)).toBe(true);
    expect(isChatWindowOpen(start, end, end + 2 * 60 * 60_000 + 1)).toBe(false);
  });
});
