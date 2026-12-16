import { describe, expect, it } from 'vitest';
import { favoritesKey, loadFavorites, saveFavorites, toggleFavorite } from './favorites.js';

function memStore() {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), m };
}

describe('favorites', () => {
  it('round-trips per event', () => {
    const store = memStore();
    saveFavorites('e1', new Set(['a', 'b']), store);
    expect([...loadFavorites('e1', store)]).toEqual(['a', 'b']);
    expect(loadFavorites('e2', store).size).toBe(0);
  });

  it('survives garbage and missing storage', () => {
    const store = memStore();
    store.m.set(favoritesKey('e1'), '{oops');
    expect(loadFavorites('e1', store).size).toBe(0);
    store.m.set(favoritesKey('e1'), JSON.stringify(['a', 3, null]));
    expect([...loadFavorites('e1', store)]).toEqual(['a']);
    expect(loadFavorites('e1', null).size).toBe(0);
    expect(() => saveFavorites('e1', new Set(['a']), { getItem: () => null, setItem: () => { throw new Error('full'); } })).not.toThrow();
  });

  it('toggles without mutating', () => {
    const a = new Set(['x']);
    expect([...toggleFavorite(a, 'y')]).toEqual(['x', 'y']);
    expect([...toggleFavorite(a, 'x')]).toEqual([]);
    expect([...a]).toEqual(['x']);
  });
});
