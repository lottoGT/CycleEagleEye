import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseAreas, buildAreaQuery, buildRoadQuery, parseRoads } from '../roadLabels.js';
import { buildMapQuery } from '../../recap/map/service.js';
import { parseMapElements } from '../../recap/map/mapLayer.js';
import {
  buildCoastlineQuery,
  buildFarFeaturesQuery,
  buildNearFeaturesQuery,
  buildTunnelsQuery,
  parseFarFeatures,
  parseNearFeatures,
  parseTunnelWays,
} from '../../recap/scene/features.js';
import { buildQuery, parseOverpass } from '../overpass.js';
import { importLines, lineToFeature, OsmLocalQuery, OsmReader, OsmWriter, QlError } from './index.js';
import { corridorTiles } from '@cgel/shared';

const here = path.dirname(fileURLToPath(import.meta.url));
let tmp: string;
let local: OsmLocalQuery;

const chunk = [
  { lat: 24.0005, lng: 121.0 },
  { lat: 24.0005, lng: 121.0006 },
  { lat: 24.0005, lng: 121.001 },
];

async function build(dbPath: string, lines: string[]) {
  const w = new OsmWriter(dbPath);
  await importLines(lines, (f) => w.add(f));
  w.finish({ dataTimestamp: '2026-11-29T23:00:00Z', sourceFile: 'mini', sourceUrl: null, importedAt: null });
}

beforeAll(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'osm-local-'));
  const lines = fs.readFileSync(path.join(here, 'fixtures/mini.geojsonseq'), 'utf8').split('\n');
  await build(path.join(tmp, 'mini.sqlite'), lines);
  local = new OsmLocalQuery(new OsmReader(path.join(tmp, 'mini.sqlite')));
});
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe('匯入', () => {
  it('點、線、面、帶洞的 relation 與海岸線各存成正確的種類', () => {
    const f = (s: string) => lineToFeature(s)!;
    const rel = fs
      .readFileSync(path.join(here, 'fixtures/mini.geojsonseq'), 'utf8')
      .split('\n')
      .map((l) => lineToFeature(l))
      .filter(Boolean);
    const byId = new Map(rel.map((x) => [`${x!.kind}${x!.osmId}`, x!]));
    expect(byId.get('n22')!.tags.shop).toBe('convenience');
    expect(byId.get('w100')!.parts).toHaveLength(1); // 建物是 way 的面，一個外環
    expect(byId.get('w100')!.parts[0]!.role).toBe('outer');
    const r200 = byId.get('r200')!;
    expect(r200.parts.map((p) => p.role)).toEqual(['outer', 'inner']);
    expect(r200.tags.type).toBe('multipolygon'); // osmium 丟掉的 type 標籤要補回
    expect(byId.get('r300')!.tags.type).toBe('boundary');
    expect(byId.get('w108')!.parts[0]!.role).toBe('line');
    expect(f('')).toBeNull();
  });

  it('把不要的標籤丟掉、保留查詢會用的', () => {
    const f = lineToFeature(
      JSON.stringify({
        geometry: { type: 'Point', coordinates: [121, 24] },
        properties: { '@type': 'node', '@id': 1, shop: 'convenience', name: 'A', 'name:zh': '甲', 'name:fr': 'x', 'addr:street': 's', source: 'x' },
      }),
    )!;
    expect(Object.keys(f.tags).sort()).toEqual(['name', 'name:zh', 'shop']);
  });
});

describe('QL 子集', () => {
  it('看不懂的語法丟 QlError，不猜', () => {
    expect(() => local.query('[out:json];node(1);out;')).toThrow(QlError);
    expect(() => local.query('[out:json];way["highway"];out geom;')).toThrow(QlError); // 沒有範圍
    expect(() => local.query('[out:json];way["a"](1,2,3,4);>;out;')).toThrow(QlError);
  });
});

describe('與 Overpass 同形：地圖圖層（buildMapQuery → parseMapElements）', () => {
  const res = (q: string) => local.query(q);
  it('建物、帶洞的建物、道路、森林、地名標籤', () => {
    const r = res(buildMapQuery(chunk, 300));
    const parsed = parseMapElements(r.elements as never);
    // 建物 A（way 面）與建物 B（relation 外環；洞不影響建物外環）
    expect(parsed.buildings.map((b) => b.id).sort()).toEqual(['r200:0', 'w100:0']);
    expect(parsed.roads.some((x) => x.id.includes('103'))).toBe(true);
    // 森林（在 200 m 外？ 24.006 離路線 24.0005 約 610 m → 不該出現）
    expect(parsed.areas.find((a) => a.id.includes('109'))).toBeUndefined();
    // relation 的元素有 members、with geometry（與 Overpass out geom 相同的欄位）
    const rel = r.elements.find((e) => e.type === 'relation')!;
    expect(rel.members!.map((m) => m.role)).toEqual(['outer', 'inner']);
    expect(rel.members![0]!.geometry!.length).toBe(5);
  });

  it('around 半徑真的有作用（建物 A 離路線約 33 m、建物 B 約 55 m）', () => {
    const ids = (r: number) => res(buildMapQuery(chunk, r)).elements.filter((e) => e.tags?.building).map((e) => e.id);
    expect(ids(20)).toEqual([]);
    expect(ids(40)).toEqual([100]);
    expect(ids(60)).toEqual([100, 200]);
  });
});

describe('其他 Overpass 使用者', () => {
  it('隧道：highway + tunnel=yes 的 way，帶完整節點', () => {
    const tunnelChunk = [
      { lat: 24.003, lng: 121.0 },
      { lat: 24.003, lng: 121.001 },
    ];
    const ways = parseTunnelWays(local.query(buildTunnelsQuery(tunnelChunk, 120)).elements as never);
    expect(ways).toHaveLength(1);
    expect(ways[0]!.name).toBe('測試隧道');
    expect(ways[0]!.points).toHaveLength(2);
  });

  it('近景與遠景物件（out bb tags / out center tags）', () => {
    const near = parseNearFeatures(local.query(buildNearFeaturesQuery(chunk, 100)).elements as never);
    const byId = new Map(near.map((x) => [x.id, x]));
    expect(byId.get('n22')?.kind).toBe('convenience_store');
    expect(byId.get('n24')?.kind).toBe('traffic_signal');
    expect(byId.get('n25')?.kind).toBe('street_lamp');
    // n26 距離路線約 111 m，超過紅綠燈／路燈的 75 m 查詢半徑，不應出現在結果
    expect(byId.has('n26')).toBe(false);
    expect(byId.get('n27')?.kind).toBe('temple');
    expect(byId.get('n28')?.kind).toBe('church');
    expect(byId.get('n29')).toMatchObject({ kind: 'place_of_worship', name: null });
    const tiles = corridorTiles(chunk.map((p) => ({ lat: p.lat + 0.004, lng: p.lng + 0.003 })), 100, 0.05);
    const far = parseFarFeatures(local.query(buildFarFeaturesQuery(tiles)).elements as never);
    expect(far.map((x) => x.kind)).toContain('peak');
  });

  it('海岸線：out geom(bbox) 只回框內的點，其餘為 null', () => {
    const tiles = [{ key: 't', south: 24.0, north: 24.02, west: 120.99, east: 121.005 }];
    const r = local.query(buildCoastlineQuery(tiles as never));
    const way = r.elements.find((e) => e.id === 108)!;
    expect(way.geometry).toEqual([{ lat: 24.015, lon: 120.99 }, null]);
  });

  it('路名（buildRoadQuery → parseRoads）', () => {
    const tiles = [{ key: 't', south: 24.0, north: 24.01, west: 121.0, east: 121.0099 }];
    const roads = parseRoads(JSON.stringify(local.query(buildRoadQuery(tiles as never))));
    expect(roads.map((r) => r.name)).toContain('測試路');
    expect(roads.some((r) => r.ref === '縣101')).toBe(true);
    // 人行道沒有 name／ref、不在 HIGHWAYS 清單
    expect(roads.every((r) => r.highway !== 'footway')).toBe(true);
  });

  it('行政區 is_in：取最深的區與所屬縣市，區外的點為 null', () => {
    const pts = [
      { lat: 24.0005, lng: 121.0005 },
      { lat: 24.015, lng: 121.015 }, // 縣內、區外
      { lat: 30, lng: 130 },
    ];
    const hits = parseAreas(JSON.stringify(local.query(buildAreaQuery(pts))), pts.length);
    expect(hits[0]).toEqual({ name: '測試區', county: '測試縣' });
    expect(hits[1]).toBeNull(); // 只有縣，沒有鄉鎮市區
    expect(hits[2]).toBeNull();
  });

  it('補給點（parseOverpass）：超商與品牌', () => {
    const tiles = [{ key: 't', south: 24.0, north: 24.01, west: 121.0, east: 121.01 }];
    const places = parseOverpass(JSON.stringify(local.query(buildQuery(tiles as never))));
    const shop = places.find((p) => p.id === 'osm-n22')!;
    expect(shop.category).toBe('convenience');
    expect(shop.brand).toBe('7-ELEVEN');
    expect(shop.note).toBe('24 小時營業');
  });
});

describe('osmium 整合（有裝 osmium 才跑）', () => {
  const hasOsmium = spawnSync('osmium', ['--version']).status === 0;
  it.skipIf(!hasOsmium)('mini.osm 經 osmium export 匯入後，與已簽入的 geojsonseq 結果一致', async () => {
    const cfg = path.join(tmp, 'export.json');
    fs.writeFileSync(
      cfg,
      JSON.stringify({
        attributes: { type: true, id: true },
        linear_tags: ['highway', 'railway', 'waterway', 'man_made', 'barrier', 'natural=coastline'],
        area_tags: ['building', 'landuse', 'leisure', 'amenity', 'shop', 'aeroway', 'boundary', 'tourism', 'natural', 'waterway=riverbank', 'man_made'],
        exclude_tags: [],
      }),
    );
    const out = execFileSync('osmium', ['export', path.join(here, 'fixtures/mini.osm'), '-f', 'geojsonseq', '-c', cfg, '--geometry-types=point,linestring,polygon'], {
      encoding: 'utf8',
    });
    await build(path.join(tmp, 'fresh.sqlite'), out.split('\n'));
    const fresh = new OsmLocalQuery(new OsmReader(path.join(tmp, 'fresh.sqlite')));
    const q = buildMapQuery(chunk, 300);
    expect(fresh.query(q).elements).toEqual(local.query(q).elements);
  });
});

describe('OverpassService 切換', () => {
  it('有本機資料：fetchJson 與 placesAlong 都不連網，結果與直接查本機相同', async () => {
    const { OverpassService } = await import('../overpass.js');
    const { KvCache } = await import('../http.js');
    const { openDb } = await import('../../db.js');
    let fetched = 0;
    const svc = new OverpassService({
      cache: new KvCache(openDb(':memory:')),
      local,
      fetchImpl: async () => {
        fetched++;
        return new Response('{}');
      },
    });
    const q = buildTunnelsQuery(
      [
        { lat: 24.003, lng: 121.0 },
        { lat: 24.003, lng: 121.001 },
      ],
      120,
    );
    expect(await svc.fetchJson(q)).toEqual(JSON.parse(JSON.stringify(local.query(q))));
    const res = await svc.placesAlong([{ lat: 24.0003, lng: 121.0005 }, { lat: 24.0004, lng: 121.0006 }], 500);
    expect(res.places.some((p) => p.id === 'osm-n22')).toBe(true);
    expect(res.status.state).toBe('ok');
    expect(fetched).toBe(0);
    expect(svc.localQueries).toBeGreaterThan(1);
    expect(svc.sourceLabel).toContain('本機 OSM');
    expect(svc.sourceLabel).toContain('2026-11-29');
    // 補給點狀態標 osm-local，資料時間是快照日期（不是快取寫入時間）
    expect(res.status.source).toBe('osm-local');
    expect(res.status.fetchedAt).toBe(Date.parse('2026-11-29T23:00:00Z'));
    expect(svc.sourceId).toBe('osm-local');
  });

  it('沿線路名與行政區的 sources 也標 osm-local 與快照日期；沒有任何資料時 fetchedAt 為 null', async () => {
    const { OverpassService } = await import('../overpass.js');
    const { RoadLabelService } = await import('../roadLabels.js');
    const { KvCache } = await import('../http.js');
    const { openDb } = await import('../../db.js');
    const { withCumulativeDistance } = await import('@cgel/shared');
    const overpass = new OverpassService({ cache: new KvCache(openDb(':memory:')), local, fetchImpl: async () => new Response('{}') });
    const svc = new RoadLabelService({ overpass, cache: new KvCache(openDb(':memory:')), now: () => Date.UTC(2026, 11, 1) });
    const route = withCumulativeDistance([
      { lat: 24.0005, lng: 121.0 },
      { lat: 24.0005, lng: 121.001 },
    ]);
    const data = await svc.labels(route);
    expect(data.sources).toEqual([{ source: 'osm-local', state: 'ok', fetchedAt: Date.parse('2026-11-29T23:00:00Z'), error: null }]);
    expect(data.roads.some((r) => r.ref === '縣道101' || r.name === '測試路')).toBe(true);
    const roadsOnly = await svc.roadsOnly(route);
    expect(roadsOnly.areas).toEqual([]);
    expect(roadsOnly.sources[0]).toMatchObject({ source: 'osm-local', state: 'ok' });
    const areas = await svc.areasOnly(route);
    expect(areas.status).toMatchObject({ source: 'osm-local' });
    // 公用站模式維持 overpass 與各查詢實際取得的時間
    const pub = new OverpassService({ cache: new KvCache(openDb(':memory:')), fetchImpl: async () => new Response('{}') });
    expect(pub.sourceId).toBe('overpass');
    expect(pub.statusTime(12345)).toBe(12345);
    expect(pub.statusTime(null)).toBeNull();
    expect(overpass.statusTime(null)).toBeNull();
  });

  it('本機不支援的查詢明確失敗，不默默退回公用站', async () => {
    const { OverpassService } = await import('../overpass.js');
    const { KvCache } = await import('../http.js');
    const { openDb } = await import('../../db.js');
    const svc = new OverpassService({ cache: new KvCache(openDb(':memory:')), local, fetchImpl: async () => new Response('{}') });
    await expect(svc.fetchJson('[out:json];node(1);out;')).rejects.toThrow('本機 OSM 不支援');
  });

  it('公用站失敗原因分類：逾時、429、504、remark、連線失敗', async () => {
    const { classifyFailure } = await import('../overpass.js');
    const { UpstreamError } = await import('../http.js');
    expect(classifyFailure(new UpstreamError('Overpass 逾時'))).toBe('timeout');
    expect(classifyFailure(new UpstreamError('Overpass 回應錯誤（HTTP 429）', 429))).toBe('rate_limited');
    expect(classifyFailure(new UpstreamError('Overpass 回應錯誤（HTTP 504）', 504))).toBe('server_busy');
    expect(classifyFailure(new UpstreamError('Overpass 查詢逾時或滿載'))).toBe('remark');
    expect(classifyFailure(new UpstreamError('連不上 Overpass'))).toBe('network');
    expect(classifyFailure(new UpstreamError('Overpass 查詢超過時間預算'))).toBe('budget');
  });
});
