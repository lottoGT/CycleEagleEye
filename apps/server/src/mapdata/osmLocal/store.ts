/**
 * 本機 OSM 資料庫（SQLite）：一個物件一列，標籤存 JSON，幾何存編碼過的 BLOB，
 * 另有 R*Tree 空間索引（外框）。檔案由 scripts/osm-setup.sh 建立在 data/osm/。
 */
import { DatabaseSync, type StatementSync } from 'node:sqlite';
import { boundsOf, decodeGeom, encodeGeom, type Bounds, type GeomPart } from './codec.js';

/** n = 點、w = way（線或單一面）、r = multipolygon／boundary relation（可含洞） */
export type FeatureKind = 'n' | 'w' | 'r';

export interface FeatureInput {
  kind: FeatureKind;
  osmId: number;
  tags: Record<string, string>;
  parts: GeomPart[];
}

export interface FeatureRow {
  id: number;
  kind: FeatureKind;
  osmId: number;
  /** JSON 字串；呼叫端先用字串比對快速略過，再解析 */
  tagsJson: string;
  geom: Uint8Array;
}

export const SCHEMA_VERSION = 1;

const SCHEMA = `
CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE feature (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL,
  osm_id INTEGER NOT NULL,
  tags TEXT NOT NULL,
  geom BLOB NOT NULL
);
CREATE VIRTUAL TABLE feature_idx USING rtree(id, min_lon, max_lon, min_lat, max_lat);
`;

export interface OsmMeta {
  schemaVersion: number;
  /** 來源 PBF 的資料時間（ISO，osmium fileinfo 的 timestamp.last；不明為 null） */
  dataTimestamp: string | null;
  sourceFile: string | null;
  sourceUrl: string | null;
  importedAt: string | null;
  counts: Record<string, number>;
}

/** 建立資料庫並寫入物件（匯入腳本用）。路徑已存在會先刪掉 */
export class OsmWriter {
  private readonly db: DatabaseSync;
  private readonly insFeature: StatementSync;
  private readonly insIdx: StatementSync;
  private count = 0;
  private readonly counts: Record<string, number> = { n: 0, w: 0, r: 0 };
  private open = false;

  constructor(path: string) {
    this.db = new DatabaseSync(path);
    this.db.exec('PRAGMA journal_mode = OFF; PRAGMA synchronous = OFF; PRAGMA page_size = 8192; PRAGMA temp_store = FILE;');
    this.db.exec(SCHEMA);
    this.insFeature = this.db.prepare('INSERT INTO feature (kind, osm_id, tags, geom) VALUES (?, ?, ?, ?)');
    this.insIdx = this.db.prepare('INSERT INTO feature_idx (id, min_lon, max_lon, min_lat, max_lat) VALUES (?, ?, ?, ?, ?)');
  }

  add(f: FeatureInput): boolean {
    const b = boundsOf(f.parts);
    if (!b) return false;
    if (!this.open) {
      this.db.exec('BEGIN');
      this.open = true;
    }
    const res = this.insFeature.run(f.kind, f.osmId, JSON.stringify(f.tags), encodeGeom(f.parts));
    this.insIdx.run(Number(res.lastInsertRowid), b.minLon, b.maxLon, b.minLat, b.maxLat);
    this.counts[f.kind]!++;
    if (++this.count % 100_000 === 0) {
      this.db.exec('COMMIT');
      this.open = false;
    }
    return true;
  }

  get total(): number {
    return this.count;
  }

  finish(meta: Omit<OsmMeta, 'schemaVersion' | 'counts'>): OsmMeta {
    if (this.open) this.db.exec('COMMIT');
    this.open = false;
    const full: OsmMeta = { ...meta, schemaVersion: SCHEMA_VERSION, counts: { ...this.counts } };
    const ins = this.db.prepare('INSERT INTO meta (key, value) VALUES (?, ?)');
    for (const [k, v] of Object.entries(full)) ins.run(k, JSON.stringify(v));
    this.db.close();
    return full;
  }
}

/** 唯讀查詢 */
export class OsmReader {
  private readonly db: DatabaseSync;
  private readonly boxStmt: StatementSync;
  readonly meta: OsmMeta;

  constructor(path: string) {
    this.db = new DatabaseSync(path, { readOnly: true });
    const rows = this.db.prepare('SELECT key, value FROM meta').all() as { key: string; value: string }[];
    const m: Record<string, unknown> = {};
    for (const r of rows) m[r.key] = JSON.parse(r.value);
    if (m.schemaVersion !== SCHEMA_VERSION) {
      this.db.close();
      throw new Error(`本機 OSM 資料庫版本不符（${String(m.schemaVersion)}，需要 ${SCHEMA_VERSION}），請重新執行 npm run osm:setup`);
    }
    this.meta = {
      schemaVersion: SCHEMA_VERSION,
      dataTimestamp: (m.dataTimestamp as string | null) ?? null,
      sourceFile: (m.sourceFile as string | null) ?? null,
      sourceUrl: (m.sourceUrl as string | null) ?? null,
      importedAt: (m.importedAt as string | null) ?? null,
      counts: (m.counts as Record<string, number>) ?? {},
    };
    this.boxStmt = this.db.prepare(
      `SELECT f.id AS id, f.kind AS kind, f.osm_id AS osmId, f.tags AS tagsJson, f.geom AS geom
         FROM feature_idx i JOIN feature f ON f.id = i.id
        WHERE i.min_lon <= ? AND i.max_lon >= ? AND i.min_lat <= ? AND i.max_lat >= ?`,
    );
  }

  /** 外框與這個範圍相交的物件（還沒篩標籤與精確距離） */
  inBox(b: Bounds): FeatureRow[] {
    return this.boxStmt.all(b.maxLon, b.minLon, b.maxLat, b.minLat) as unknown as FeatureRow[];
  }

  close(): void {
    this.db.close();
  }
}

export { decodeGeom };
