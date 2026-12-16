/**
 * 熱門補給點：主辦人自己在地圖上加的地點（例如車友間有名的愛玉、茶葉蛋攤）。
 * 全站共用、不綁路線；查路線補給點時自動帶出走廊內的。不預先寫入任何地點。
 */
import { randomBytes } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { FavoritePoi, FavoritePoiInput } from '@cgel/shared';
import { migrate } from '../db.js';

interface Row {
  id: string;
  name: string;
  lat: number;
  lng: number;
  note: string | null;
  created_at: number;
  updated_at: number;
}

const toFavorite = (r: Row): FavoritePoi => ({
  id: r.id,
  name: r.name,
  lat: r.lat,
  lng: r.lng,
  note: r.note,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

/** 空白的說明存成 null */
const cleanNote = (note: string | null | undefined) => (note && note.trim() ? note.trim() : null);

export class FavoriteStore {
  constructor(
    private readonly db: DatabaseSync,
    private readonly clock: () => number = Date.now,
  ) {
    migrate(
      db,
      'mapdata/002_favorites',
      `CREATE TABLE mapdata_favorites (
         id TEXT PRIMARY KEY,
         name TEXT NOT NULL,
         lat REAL NOT NULL,
         lng REAL NOT NULL,
         note TEXT,
         created_at INTEGER NOT NULL,
         updated_at INTEGER NOT NULL
       );`,
    );
  }

  list(): FavoritePoi[] {
    return (this.db.prepare('SELECT * FROM mapdata_favorites ORDER BY created_at').all() as unknown as Row[]).map(toFavorite);
  }

  get(id: string): FavoritePoi | null {
    const row = this.db.prepare('SELECT * FROM mapdata_favorites WHERE id = ?').get(id) as Row | undefined;
    return row ? toFavorite(row) : null;
  }

  create(input: FavoritePoiInput): FavoritePoi {
    const id = `fav_${randomBytes(9).toString('base64url')}`;
    const now = this.clock();
    this.db
      .prepare('INSERT INTO mapdata_favorites (id, name, lat, lng, note, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(id, input.name.trim(), input.lat, input.lng, cleanNote(input.note), now, now);
    return this.get(id)!;
  }

  update(id: string, patch: Partial<FavoritePoiInput>): FavoritePoi | null {
    const cur = this.get(id);
    if (!cur) return null;
    const next = {
      name: patch.name?.trim() ?? cur.name,
      lat: patch.lat ?? cur.lat,
      lng: patch.lng ?? cur.lng,
      note: patch.note === undefined ? cur.note : cleanNote(patch.note),
    };
    this.db
      .prepare('UPDATE mapdata_favorites SET name = ?, lat = ?, lng = ?, note = ?, updated_at = ? WHERE id = ?')
      .run(next.name, next.lat, next.lng, next.note, this.clock(), id);
    return this.get(id);
  }

  delete(id: string): boolean {
    return this.db.prepare('DELETE FROM mapdata_favorites WHERE id = ?').run(id).changes > 0;
  }
}
