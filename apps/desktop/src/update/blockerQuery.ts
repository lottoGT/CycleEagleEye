/** 透過 IPC 問 server 能不能安裝；逾時或沒有回應一律丟錯（＝不安裝） */
import type { UpdateBlocker } from '@cgel/shared';

export function createBlockerQuery(send: (message: object) => void, timeoutMs = 5000) {
  let nextId = 0;
  const waiting = new Map<number, (blocker: UpdateBlocker | null) => void>();
  return {
    query(): Promise<UpdateBlocker | null> {
      const id = ++nextId;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          waiting.delete(id);
          reject(new Error('server 沒有回應'));
        }, timeoutMs);
        waiting.set(id, (blocker) => {
          clearTimeout(timer);
          resolve(blocker);
        });
        send({ type: 'cgel-update:blockers-query', id });
      });
    },
    answer(id: number, blocker: UpdateBlocker | null): void {
      waiting.get(id)?.(blocker);
      waiting.delete(id);
    },
  };
}
