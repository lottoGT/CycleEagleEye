/**
 * 本機 OSM 資料：data/osm/taiwan.sqlite 存在就用本機查詢，取代公用 Overpass。
 * 資料庫由 `npm run osm:setup` 從 Geofabrik 的台灣 PBF 建立。
 */
import fs from 'node:fs';
import { OsmLocalQuery } from './query.js';
import { OsmReader, type OsmMeta } from './store.js';

export { OsmLocalQuery, QlError } from './query.js';
export type { LocalResponse, LocalElement } from './query.js';
export { OsmReader, OsmWriter, type OsmMeta, type FeatureInput } from './store.js';
export { featureToInput, importLines, lineToFeature, pruneTags } from './import.js';

/** 檔案存在且版本相符就開啟；不存在回 null；壞掉或版本不符丟錯（讓人看到要重建，而不是默默退回公用站） */
export function openOsmLocal(dbPath: string): OsmLocalQuery | null {
  if (!fs.existsSync(dbPath)) return null;
  return new OsmLocalQuery(new OsmReader(dbPath));
}

/**
 * 換到新檔案的資料庫並立刻生效（離線地圖資料包安裝後使用）。
 * 新檔案不存在或開不起來（損壞、版本不符）就回 false，保留原本的連線與資料。
 */
export function reloadOsmLocal(query: OsmLocalQuery, dbPath: string): boolean {
  if (!fs.existsSync(dbPath)) return false;
  let next: OsmReader;
  try {
    next = new OsmReader(dbPath);
  } catch {
    return false;
  }
  query.swapReader(next);
  return true;
}

/** 給日誌與狀態用的一行說明 */
export function describeOsmLocal(meta: OsmMeta): string {
  const day = meta.dataTimestamp ? meta.dataTimestamp.slice(0, 10) : '日期不明';
  return `本機 OSM（Geofabrik 台灣，資料日期 ${day}，© OpenStreetMap contributors, ODbL）`;
}
