/**
 * 聊天室瀏覽器本機偏好：
 * - clientId：觀戰者匿名裝置識別碼（首次用 crypto.randomUUID() 產生）
 * - nickname：觀戰者自填暱稱
 * - danmakuEnabled：彈幕開關（預設開啟）
 */
import { CHAT_NICKNAME_MAX_CHARS } from '@cgel/shared';

export const CHAT_CLIENT_ID_KEY = 'cgel.chat.clientId';
export const CHAT_NICKNAME_KEY = 'cgel.chat.nickname';
export const CHAT_DANMAKU_KEY = 'cgel.chat.danmaku';

const CLIENT_ID_RE = /^[\w-]{8,64}$/;

type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;

function defaultStorage(): StorageLike | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}

function generateClientId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export function getOrCreateClientId(storage: StorageLike | null = defaultStorage()): string {
  try {
    const existing = storage?.getItem(CHAT_CLIENT_ID_KEY);
    if (existing && CLIENT_ID_RE.test(existing)) return existing;
  } catch {
    /* 忽略無痕或儲存限制 */
  }
  const created = generateClientId();
  try {
    storage?.setItem(CHAT_CLIENT_ID_KEY, created);
  } catch {
    /* 忽略無痕或儲存限制 */
  }
  return created;
}

export function loadChatNickname(storage: StorageLike | null = defaultStorage()): string {
  try {
    const raw = storage?.getItem(CHAT_NICKNAME_KEY) ?? '';
    return raw.trim().slice(0, CHAT_NICKNAME_MAX_CHARS);
  } catch {
    return '';
  }
}

export function saveChatNickname(nickname: string, storage: StorageLike | null = defaultStorage()): string {
  const clean = nickname.trim().slice(0, CHAT_NICKNAME_MAX_CHARS);
  try {
    storage?.setItem(CHAT_NICKNAME_KEY, clean);
  } catch {
    /* 忽略 */
  }
  return clean;
}

export function loadDanmakuEnabled(storage: StorageLike | null = defaultStorage()): boolean {
  try {
    const raw = storage?.getItem(CHAT_DANMAKU_KEY);
    if (raw === '0' || raw === 'false') return false;
    return true;
  } catch {
    return true;
  }
}

export function saveDanmakuEnabled(enabled: boolean, storage: StorageLike | null = defaultStorage()): void {
  try {
    storage?.setItem(CHAT_DANMAKU_KEY, enabled ? '1' : '0');
  } catch {
    /* 忽略 */
  }
}
