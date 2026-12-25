import { describe, expect, it } from 'vitest';
import { createBlockerQuery } from './blockerQuery.js';

describe('createBlockerQuery', () => {
  it('收到同一個 id 的回覆才算數', async () => {
    const sent: { id: number }[] = [];
    const q = createBlockerQuery((m) => sent.push(m as { id: number }));
    const p = q.query();
    q.answer(999, null);
    q.answer(sent[0]!.id, 'live_event');
    await expect(p).resolves.toBe('live_event');
  });
  it('沒有回覆就丟錯', async () => {
    await expect(createBlockerQuery(() => {}, 20).query()).rejects.toThrow();
  });
});
