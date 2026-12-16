/**
 * 觀眾的「關注車手」：存在這個瀏覽器的 localStorage，以活動 id 為鍵，不上傳伺服器。
 * 關注的車手在排名面板最上方另列一段，地圖光點一直顯示名字。
 */
export type FavoriteStore = Pick<Storage, 'getItem' | 'setItem'>;

const PREFIX = 'cgel.watch.favorites.';
export const favoritesKey = (eventId: string) => `${PREFIX}${eventId}`;

function defaultStore(): FavoriteStore | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

export function loadFavorites(eventId: string, store: FavoriteStore | null = defaultStore()): Set<string> {
  if (!store) return new Set();
  try {
    const raw = JSON.parse(store.getItem(favoritesKey(eventId)) ?? '[]') as unknown;
    return new Set(Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string') : []);
  } catch {
    return new Set();
  }
}

export function saveFavorites(eventId: string, ids: ReadonlySet<string>, store: FavoriteStore | null = defaultStore()): void {
  try {
    store?.setItem(favoritesKey(eventId), JSON.stringify([...ids]));
  } catch {
    /* 私密瀏覽或空間滿：只在這次頁面有效 */
  }
}

export function toggleFavorite(ids: ReadonlySet<string>, riderId: string): Set<string> {
  const next = new Set(ids);
  if (next.has(riderId)) next.delete(riderId);
  else next.add(riderId);
  return next;
}
