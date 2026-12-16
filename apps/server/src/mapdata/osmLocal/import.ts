/**
 * 把 `osmium export -f geojsonseq --attributes=type,id` 輸出的一行 GeoJSON 轉成資料庫列。
 *
 * - 點 → n；線 → w；way 組成的面 → w（單一外環）；multipolygon／boundary relation 組成的面 → r（外環＋內環）。
 * - osmium 會丟掉 relation 的 `type` 標籤，這裡補回（boundary 或 multipolygon），因為 Overpass 查詢常用 ["type"="multipolygon"]。
 * - 海岸線一律當線（封閉的小島海岸線 osmium 可能輸出成面）。
 * - 用不到的標籤（地址、來源、備註、其他語言名稱…）不存，資料庫小很多；查詢層讀的標籤都保留。
 */
import type { FeatureInput, FeatureKind } from './store.js';
import type { GeomPart, Pt } from './codec.js';

interface GeoJsonFeature {
  geometry?: { type?: string; coordinates?: unknown } | null;
  properties?: Record<string, unknown> | null;
}

const DROP_KEY = new RegExp(
  '^(' +
    [
      'addr:.*',
      'source(:.*)?',
      'note(:.*)?',
      'fixme(:.*)?',
      'check_date(:.*)?',
      'created_by',
      'survey(:.*)?',
      'description(:.*)?',
      'wikipedia(:.*)?',
      'wikidata',
      'wikimedia_commons',
      'contact:.*',
      'phone',
      'fax',
      'email',
      'website',
      'url',
      'image',
      'start_date',
      'end_date',
      'alt_name(:.*)?',
      'old_name(:.*)?',
      'int_name',
      'name:(?!zh$|zh-Hant$|zh-TW$|en$|ja$).*',
      'official_name:.*',
      'nat_name(:.*)?',
      'source_ref',
    ].join('|') +
    ')$',
);

/** 只留查詢層與解析函式會讀的標籤 */
export function pruneTags(props: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(props)) {
    if (k.startsWith('@')) continue;
    if (v === null || v === undefined) continue;
    if (DROP_KEY.test(k)) continue;
    out[k] = String(v);
  }
  return out;
}

const toPts = (ring: unknown): Pt[] => {
  if (!Array.isArray(ring)) return [];
  const pts: Pt[] = [];
  for (const c of ring) {
    if (Array.isArray(c) && typeof c[0] === 'number' && typeof c[1] === 'number') pts.push([c[1], c[0]]);
  }
  return pts;
};

/** 一行 geojsonseq（可能以 RS 字元 0x1e 開頭）→ 資料庫列；不要的回 null */
export function lineToFeature(line: string): FeatureInput | null {
  const text = line.replace(/^\x1e/, '').trim();
  if (!text) return null;
  let f: GeoJsonFeature;
  try {
    f = JSON.parse(text) as GeoJsonFeature;
  } catch {
    return null;
  }
  return featureToInput(f);
}

export function featureToInput(f: GeoJsonFeature): FeatureInput | null {
  const props = f.properties;
  const g = f.geometry;
  if (!props || !g || !g.type) return null;
  const osmType = props['@type'];
  const osmId = Number(props['@id']);
  if (!Number.isFinite(osmId)) return null;
  const tags = pruneTags(props);
  if (Object.keys(tags).length === 0) return null;

  if (g.type === 'Point') {
    const pts = toPts([g.coordinates]);
    if (pts.length !== 1) return null;
    return { kind: 'n', osmId, tags, parts: [{ role: 'line', pts }] };
  }
  if (g.type === 'LineString') {
    const pts = toPts(g.coordinates);
    if (pts.length < 2) return null;
    return { kind: 'w', osmId, tags, parts: [{ role: 'line', pts }] };
  }
  if (g.type === 'Polygon' || g.type === 'MultiPolygon') {
    const polygons = (g.type === 'Polygon' ? [g.coordinates] : g.coordinates) as unknown[];
    if (!Array.isArray(polygons)) return null;
    const rings = polygons.map((poly) => (Array.isArray(poly) ? poly.map(toPts) : []));
    const first = rings[0]?.[0];
    if (!first || first.length < 3) return null;
    if (tags.natural === 'coastline') {
      return { kind: 'w', osmId, tags, parts: [{ role: 'line', pts: first }] };
    }
    if (osmType === 'way') {
      return { kind: 'w', osmId, tags, parts: [{ role: 'outer', pts: first }] };
    }
    const parts: GeomPart[] = [];
    for (const poly of rings) {
      poly.forEach((ring, i) => {
        if (ring.length >= 3) parts.push({ role: i === 0 ? 'outer' : 'inner', pts: ring });
      });
    }
    if (parts.length === 0) return null;
    const kind: FeatureKind = 'r';
    return { kind, osmId, tags: { type: tags.boundary ? 'boundary' : 'multipolygon', ...tags }, parts };
  }
  return null;
}

/** 讀一個 geojsonseq 串流（逐行）寫進資料庫；回傳讀了幾行、寫了幾個物件 */
export async function importLines(
  lines: AsyncIterable<string> | Iterable<string>,
  add: (f: FeatureInput) => boolean,
  onProgress?: (read: number, written: number) => void,
): Promise<{ read: number; written: number }> {
  let read = 0;
  let written = 0;
  for await (const line of lines) {
    read++;
    const f = lineToFeature(line);
    if (f && add(f)) written++;
    if (onProgress && read % 500_000 === 0) onProgress(read, written);
  }
  return { read, written };
}
