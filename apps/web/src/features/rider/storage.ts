/**
 * 車手在這支手機上的身分，存在 localStorage，以 eventId 為鍵。
 * 同一支手機再開邀請連結時直接進騎乘頁，不重複加入。
 */
import type { RideEvent, Rider } from '@cgel/shared';

export interface StoredRider {
  version: 1;
  eventId: string;
  /** 加入時用的邀請 token；之後用來重新讀活動資訊（主辦人改時間時才會更新） */
  inviteToken: string;
  riderToken: string;
  pairingCode: string;
  rider: Rider;
  event: RideEvent;
  savedAt: number;
  /** 這位車手是否已設定取回密碼（舊版 localStorage 資料沒有此欄位，視為尚未設定） */
  hasRecoveryPassword?: boolean;
  /** 只記流程進度。舊版沒有這個欄位，不在本機保存隱私區內容。 */
  privacyStep?: 'pending' | 'done';
}

/** 只用到 getItem / setItem / removeItem，測試可以傳記憶體版本 */
export type KeyValueStore = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

const PREFIX = 'cgel.rider.';
export const storageKey = (eventId: string) => `${PREFIX}${eventId}`;

function defaultStore(): KeyValueStore | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    // Safari 私密瀏覽或停用儲存時，存取 localStorage 本身就會丟錯
    return null;
  }
}

function isStoredRider(v: unknown, eventId: string): v is StoredRider {
  if (!v || typeof v !== 'object') return false;
  const o = v as Partial<StoredRider>;
  return (
    o.version === 1 &&
    o.eventId === eventId &&
    typeof o.riderToken === 'string' &&
    typeof o.inviteToken === 'string' &&
    typeof o.pairingCode === 'string' &&
    typeof o.rider === 'object' &&
    o.rider?.eventId === eventId &&
    typeof o.event === 'object' &&
    o.event?.id === eventId
  );
}

export function loadJoinRider(eventId: string, store: KeyValueStore | null = defaultStore()): StoredRider | null {
  if (!store) return null;
  try {
    const raw = store.getItem(storageKey(eventId));
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    return isStoredRider(parsed, eventId) ? parsed : null;
  } catch {
    return null;
  }
}

/** 加入尚未完成時，不啟動騎乘、定位或配對教學。 */
export function loadRider(eventId: string, store: KeyValueStore | null = defaultStore()): StoredRider | null {
  const data = loadJoinRider(eventId, store);
  return data?.privacyStep === 'pending' ? null : data;
}

/** 回傳是否真的存進去（儲存空間不能用時為 false，呼叫端要提示車手不要關掉頁面） */
export function saveRider(data: StoredRider, store: KeyValueStore | null = defaultStore()): boolean {
  if (!store) return false;
  try {
    store.setItem(storageKey(data.eventId), JSON.stringify(data));
    return true;
  } catch {
    return false;
  }
}

export function updateRider(
  eventId: string,
  patch: Partial<Pick<StoredRider, 'rider' | 'event' | 'hasRecoveryPassword' | 'privacyStep'>>,
  store: KeyValueStore | null = defaultStore(),
): StoredRider | null {
  const current = loadRider(eventId, store);
  if (!current) return null;
  const next = { ...current, ...patch };
  saveRider(next, store);
  return next;
}

export function forgetRider(eventId: string, store: KeyValueStore | null = defaultStore()): void {
  try {
    store?.removeItem(storageKey(eventId));
  } catch {
    /* 忽略 */
  }
}

/** 測試與 SSR 用的記憶體版本 */
export function memoryStore(): KeyValueStore & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => void data.set(k, v),
    removeItem: (k) => void data.delete(k),
  };
}
