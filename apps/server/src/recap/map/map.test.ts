import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  API,
  RECAP_MAP_CORRIDOR_M,
  RECAP_MAP_DEFAULT_BUILDING_HEIGHT_M,
  RECAP_MAP_LABEL_CORRIDOR_M,
  RECAP_MAP_LEVEL_HEIGHT_M,
  RECAP_MAP_SCENIC_LABEL_CORRIDOR_M,
  RECAP_RENDER_TOKEN_PARAM,
  RecapMapLayer,
  recapMapBuildingCorridorM,
  recapMapGroundCorridorM,
  withCumulativeDistance,
  type RoutePoint,
} from '@cgel/shared';
import { staticRoutes } from '../../room/routeProvider.js';
import { eastboundRoute, hostWithEvent, joinRider, offset, setup } from '../../testing.js';
import {
  assembleOuterRings,
  classifyArea,
  classifyLabel,
  classifyRoad,
  clipPolylineToCorridor,
  inferBuildingHeight,
  parseMapElements,
  parseOsmLengthM,
  parseLabelElement,
  pointInRing,
  selectMapLabels,
  allocateLabelQuotas,
  selectMapLayer,
  simplifyLine,
  type LatLngTuple,
  type OverpassMapElement,
  type RawMapChunk,
  type RawMapLabelCandidate,
} from './mapLayer.js';
import { openDb } from '../../db.js';
import { KvCache } from '../../mapdata/http.js';
import { OverpassService } from '../../mapdata/overpass.js';
import { MapLayerService, OverpassMapFetcher, buildMapQuery, mapCorridorsFor, routeSignature, type MapOsmFetcher } from './service.js';

const tmp: string[] = [];
afterAll(() => tmp.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

/** 路線東邊 dx 公尺、北邊 dy 公尺的小方形（邊長 sideM）外環 */
function squareAt(dx: number, dy: number, sideM = 12): LatLngTuple[] {
  const corners = [offset(dx, dy), offset(dx + sideM, dy), offset(dx + sideM, dy + sideM), offset(dx, dy + sideM)];
  return corners.map((c) => [Math.round(c.lat * 1e6) / 1e6, Math.round(c.lng * 1e6) / 1e6]);
}
const geom = (ring: LatLngTuple[], close = true) => {
  const pts = close ? [...ring, ring[0]!] : ring;
  return pts.map(([lat, lon]) => ({ lat, lon }));
};

describe('建物高度推算', () => {
  it('有 height 標籤用標籤並標 tag；支援單位', () => {
    expect(inferBuildingHeight({ building: 'yes', height: '12' })).toEqual({ heightM: 12, heightSource: 'tag' });
    expect(inferBuildingHeight({ building: 'yes', height: '12.5 m' })).toEqual({ heightM: 12.5, heightSource: 'tag' });
    expect(inferBuildingHeight({ building: 'yes', height: '40ft' })).toEqual({ heightM: 12.2, heightSource: 'tag' });
    // height 優先於 levels
    expect(inferBuildingHeight({ building: 'yes', height: '30', 'building:levels': '3' }).heightSource).toBe('tag');
  });

  it('沒有 height 時用 building:levels 乘每層樓高並標 levels', () => {
    const r = inferBuildingHeight({ building: 'apartments', 'building:levels': '5' });
    expect(r.heightSource).toBe('levels');
    expect(r.heightM).toBeCloseTo(5 * RECAP_MAP_LEVEL_HEIGHT_M, 5);
    expect(inferBuildingHeight({ building: 'yes', 'building:levels': '3;4' }).heightM).toBeCloseTo(3 * RECAP_MAP_LEVEL_HEIGHT_M, 5);
  });

  it('都沒有或不合理的值：用預設高度並標 default，不假裝是真實高度', () => {
    const def = { heightM: RECAP_MAP_DEFAULT_BUILDING_HEIGHT_M, heightSource: 'default' };
    expect(inferBuildingHeight({ building: 'yes' })).toEqual(def);
    expect(inferBuildingHeight({ building: 'yes', height: 'tall' })).toEqual(def);
    expect(inferBuildingHeight({ building: 'yes', height: '0' })).toEqual(def);
    expect(inferBuildingHeight({ building: 'yes', height: '9999' })).toEqual(def);
    expect(inferBuildingHeight({ building: 'yes', 'building:levels': '0' })).toEqual(def);
    // 無效 height 但有 levels：退回 levels
    expect(inferBuildingHeight({ building: 'yes', height: 'x', 'building:levels': '2' }).heightSource).toBe('levels');
  });

  it('parseOsmLengthM', () => {
    expect(parseOsmLengthM('8')).toBe(8);
    expect(parseOsmLengthM(' 8.5m ')).toBe(8.5);
    expect(parseOsmLengthM('abc')).toBeNull();
    expect(parseOsmLengthM(undefined)).toBeNull();
  });
});

describe('標籤分類', () => {
  it('區域：水域優先於其他；forest/park/grass/farmland/residential/industrial', () => {
    expect(classifyArea({ natural: 'water', landuse: 'grass' })).toBe('water');
    expect(classifyArea({ waterway: 'riverbank' })).toBe('water');
    expect(classifyArea({ landuse: 'forest' })).toBe('forest');
    expect(classifyArea({ natural: 'wood' })).toBe('forest');
    expect(classifyArea({ leisure: 'park' })).toBe('park');
    expect(classifyArea({ landuse: 'meadow' })).toBe('grass');
    expect(classifyArea({ landuse: 'farmland' })).toBe('farmland');
    expect(classifyArea({ landuse: 'residential' })).toBe('residential');
    expect(classifyArea({ landuse: 'industrial' })).toBe('industrial');
    expect(classifyArea({ building: 'yes' })).toBeNull();
  });

  it('道路：連接道併入主類；隧道不畫；不認得的 highway 略過', () => {
    expect(classifyRoad({ highway: 'primary_link' })).toBe('primary');
    expect(classifyRoad({ highway: 'service' })).toBe('residential');
    expect(classifyRoad({ highway: 'footway' })).toBe('path');
    expect(classifyRoad({ highway: 'secondary', tunnel: 'yes' })).toBeNull();
    expect(classifyRoad({ highway: 'proposed' })).toBeNull();
    expect(classifyRoad({})).toBeNull();
  });
});

describe('Overpass 回應解析', () => {
  it('建物、區域、道路各自解析；沒有封閉的環與 node 略過；建物帶高度來源', () => {
    const sq = squareAt(100, 30);
    const elements: OverpassMapElement[] = [
      { type: 'way', id: 1, tags: { building: 'yes', height: '20' }, geometry: geom(sq) },
      { type: 'way', id: 2, tags: { building: 'house', 'building:levels': '2' }, geometry: geom(squareAt(200, 30)) },
      { type: 'way', id: 3, tags: { building: 'yes' }, geometry: geom(squareAt(300, 30)) },
      { type: 'way', id: 4, tags: { building: 'no' }, geometry: geom(squareAt(400, 30)) },
      { type: 'way', id: 5, tags: { building: 'yes' }, geometry: geom(squareAt(500, 30), false) },
      { type: 'way', id: 6, tags: { landuse: 'forest' }, geometry: geom(squareAt(100, 100, 200)) },
      { type: 'way', id: 7, tags: { highway: 'residential' }, geometry: [offset(0, 20), offset(500, 22)].map((p) => ({ lat: p.lat, lon: p.lng })) },
      { type: 'node', id: 8, tags: { building: 'yes' } },
    ];
    const chunk = parseMapElements(elements);
    expect(chunk.buildings.map((b) => [b.id, b.heightSource])).toEqual([
      ['w1:0', 'tag'],
      ['w2:0', 'levels'],
      ['w3:0', 'default'],
    ]);
    expect(chunk.buildings[0]!.ring).toHaveLength(4);
    expect(chunk.areas).toHaveLength(1);
    expect(chunk.areas[0]!.kind).toBe('forest');
    expect(chunk.roads).toEqual([expect.objectContaining({ kind: 'residential' })]);
  });

  it('multipolygon relation：outer way 接成封閉外環；接不起來的丟掉', () => {
    const ring = squareAt(100, 100, 100);
    const a = [...ring.slice(0, 3)];
    const b = [ring[2]!, ring[3]!, ring[0]!];
    const elements: OverpassMapElement[] = [
      {
        type: 'relation',
        id: 90,
        tags: { type: 'multipolygon', natural: 'water' },
        members: [
          { type: 'way', role: 'outer', geometry: geom(a, false) },
          { type: 'way', role: 'outer', geometry: geom(b, false) },
          { type: 'way', role: 'inner', geometry: geom(squareAt(120, 120, 10)) },
        ],
      },
    ];
    const chunk = parseMapElements(elements);
    expect(chunk.areas).toHaveLength(1);
    expect(chunk.areas[0]).toMatchObject({ id: 'r90:0', kind: 'water' });
    expect(chunk.areas[0]!.ring.length).toBeGreaterThanOrEqual(4);
    expect(chunk.areas[0]!.holes).toHaveLength(1);
    expect(assembleOuterRings([[[0, 0], [0, 1]], [[5, 5], [5, 6]]])).toEqual([]);
  });

  it('多段河道與河心島可由反向、亂序的 way 拼合，缺段不補直線', () => {
    function members(role: string, radius: number) {
      const ring: LatLngTuple[] = Array.from({ length: 24 }, (_, i) => {
        const a = i * Math.PI / 12;
        const p = offset(radius * Math.cos(a), radius * Math.sin(a));
        return [p.lat, p.lng];
      });
      return ring.map((_, i) => {
        const j = (i * 7) % ring.length;
        const line = [ring[j]!, ring[(j + 1) % ring.length]!];
        return { type: 'way' as const, role, geometry: geom(i % 2 ? line.reverse() : line, false) };
      });
    }
    const outer = members('outer', 300);
    const relation: OverpassMapElement = { type: 'relation', id: 92, tags: { natural: 'water', type: 'multipolygon' },
      members: [...outer, ...members('inner', 100)] };
    const { areas } = parseMapElements([relation]);
    expect(areas).toHaveLength(1);
    expect(areas[0]!.ring).toHaveLength(24);
    expect(areas[0]!.holes).toHaveLength(1);
    expect(parseMapElements([{ ...relation, members: outer.slice(1) }]).areas).toEqual([]);
  });

  it('inner 環不在任何 outer 內：不當成洞出現', () => {
    const elements: OverpassMapElement[] = [
      {
        type: 'relation',
        id: 91,
        tags: { type: 'multipolygon', natural: 'water' },
        members: [
          { type: 'way', role: 'outer', geometry: geom(squareAt(100, 100, 100)) },
          { type: 'way', role: 'inner', geometry: geom(squareAt(5000, 5000, 10)) },
        ],
      },
    ];
    const chunk = parseMapElements(elements);
    expect(chunk.areas).toHaveLength(1);
    expect(chunk.areas[0]!.holes).toBeUndefined();
  });

  it('一般 way（沒有洞）的區域沒有 holes 欄位', () => {
    const elements: OverpassMapElement[] = [
      { type: 'way', id: 92, tags: { natural: 'water' }, geometry: geom(squareAt(100, 100, 60)) },
    ];
    const chunk = parseMapElements(elements);
    expect(chunk.areas).toHaveLength(1);
    expect('holes' in chunk.areas[0]!).toBe(false);
  });

  it('simplifyLine 保留首尾並去掉共線點；pointInRing', () => {
    const line: LatLngTuple[] = [[25, 121], [25.00001, 121.0005], [25, 121.001]];
    expect(simplifyLine(line, 5)).toHaveLength(2);
    expect(simplifyLine(line, 0.1)).toHaveLength(3);
    const ring = squareAt(0, 0, 100);
    const c = offset(50, 50);
    expect(pointInRing(c.lat, c.lng, ring)).toBe(true);
    const far = offset(500, 500);
    expect(pointInRing(far.lat, far.lng, ring)).toBe(false);
  });

  it('查詢字串：包含建物、道路、土地利用與座標串', () => {
    const q = buildMapQuery([{ lat: 25.03, lng: 121.56 }, { lat: 25.031, lng: 121.561 }]);
    expect(q).toContain('["building"]');
    expect(q).toContain('["highway"~');
    expect(q).toContain('25.03000,121.56000,25.03100,121.56100');
    expect(q).toContain(`around:${RECAP_MAP_CORRIDOR_M + 60}`);
  });
});

describe('走廊依路線長度加寬（T-20261201-02）', () => {
  const chunk = [{ lat: 25.03, lng: 121.56 }, { lat: 25.031, lng: 121.561 }];
  const at = (distM: number) => [{ lat: 25, lng: 121, distM: 0 }, { lat: 25.1, lng: 121.1, distM }] as unknown as RoutePoint[];

  it('mapCorridorsFor：用 shared 的兩個函式，里程取最後一點', () => {
    expect(mapCorridorsFor(at(36_600))).toEqual({ ground: recapMapGroundCorridorM(36_600), buildings: recapMapBuildingCorridorM(36_600) });
    expect(mapCorridorsFor(at(36_600))).toEqual({ ground: 583, buildings: 473 });
    expect(mapCorridorsFor(at(589_000))).toEqual({ ground: 3000, buildings: 1200 });
    expect(mapCorridorsFor([])).toEqual({ ground: RECAP_MAP_CORRIDOR_M, buildings: RECAP_MAP_CORRIDOR_M });
  });

  it('查詢字串：地面與建物各用自己的半徑，標籤維持短途半徑', () => {
    const q = buildMapQuery(chunk, { ground: 3000, buildings: 1200 });
    expect(q).toMatch(/way\(around:1260,[^)]*\)\["building"\]/);
    expect(q).toMatch(/relation\(around:1260,[^)]*\)\["type"="multipolygon"\]\["building"\]/);
    expect(q).toMatch(/way\(around:3060,[^)]*\)\["highway"~/);
    expect(q).toMatch(/way\(around:3060,[^)]*\)\["landuse"~/);
    expect(q).toMatch(/way\(around:3060,[^)]*\)\["natural"~/);
    expect(q).toMatch(/relation\(around:3060,[^)]*\)\["type"="multipolygon"\]\["natural"~/);
    // 地名標籤不隨走廊加寬（候選多了也用不到），景點仍是 2 km 走廊
    expect(q).toContain(`node(around:${RECAP_MAP_CORRIDOR_M + 60},`);
    expect(q).toContain(`nwr(around:${RECAP_MAP_SCENIC_LABEL_CORRIDOR_M + 60},`);
    expect(q).not.toMatch(/node\(around:3060,/);
  });

  it('短途（走廊 583／473）的查詢半徑 = 走廊 + 60', () => {
    const q = buildMapQuery(chunk, mapCorridorsFor(at(36_600)));
    expect(q).toContain('around:643,');
    expect(q).toContain('around:533,');
  });

  it('selectMapLayer：地面與建物各用自己的走廊，輸出 corridorM', () => {
    const route = withCumulativeDistance([offset(0), offset(2000)]);
    const bld = { id: 'b', ring: squareAt(1000, 800), heightM: 9, heightSource: 'tag' as const };
    const area = { id: 'a', kind: 'park' as const, ring: squareAt(1000, 900, 60) };
    const road = { id: 'r', kind: 'secondary' as const, points: [offset(500, 900), offset(1500, 900)].map((p) => [p.lat, p.lng] as LatLngTuple) };
    const raw: RawMapChunk[] = [{ buildings: [bld], areas: [area], roads: [road] }];
    const narrow = selectMapLayer(raw, route);
    expect(narrow.buildings).toHaveLength(0);
    expect(narrow.areas).toHaveLength(0);
    expect(narrow.roads).toHaveLength(0);
    expect(narrow.corridorM).toEqual({ ground: RECAP_MAP_CORRIDOR_M, buildings: RECAP_MAP_CORRIDOR_M });
    // 地面走廊 1000 m、建物走廊 500 m：區域與道路收進來，建物（800 m）還是不收
    const mixed = selectMapLayer(raw, route, { groundCorridorM: 1000, buildingCorridorM: 500 });
    expect(mixed.buildings).toHaveLength(0);
    expect(mixed.areas).toHaveLength(1);
    expect(mixed.roads.length).toBeGreaterThan(0);
    expect(mixed.corridorM).toEqual({ ground: 1000, buildings: 500 });
    const wide = selectMapLayer(raw, route, { groundCorridorM: 1000, buildingCorridorM: 900 });
    expect(wide.buildings).toHaveLength(1);
    expect(RecapMapLayer.safeParse(wide).success).toBe(true);
  });

  it('外圈細節縮減：走廊 > 細節走廊時，外圈的小路與小區域丟掉，主要道路與大區域保留；走廊 ≤ 細節走廊時完全不縮減', () => {
    const route = withCumulativeDistance([offset(0), offset(2000)]);
    const line = (dy: number) => [offset(500, dy), offset(1500, dy)].map((p) => [p.lat, p.lng] as LatLngTuple);
    const raw: RawMapChunk[] = [
      {
        buildings: [],
        areas: [
          { id: 'big', kind: 'forest', ring: squareAt(1000, 1500, 400) },
          { id: 'pond', kind: 'water', ring: squareAt(1000, 1500, 40) },
          { id: 'nearpond', kind: 'water', ring: squareAt(1000, 300, 40) },
        ],
        roads: [
          { id: 'minor-far', kind: 'residential', points: line(1500) },
          { id: 'major-far', kind: 'secondary', points: line(1600) },
          { id: 'minor-near', kind: 'path', points: line(300) },
        ],
      },
    ];
    const thin = selectMapLayer(raw, route, { groundCorridorM: 2000, detailCorridorM: 1000 });
    expect(thin.areas).toHaveLength(2); // 大森林與近處的池塘；遠處的小池塘丟掉
    expect(thin.roads.map((r) => r.kind).sort()).toEqual(['path', 'secondary']);
    const full = selectMapLayer(raw, route, { groundCorridorM: 2000, detailCorridorM: 2000 });
    expect(full.areas).toHaveLength(3);
    expect(full.roads).toHaveLength(3);
    // 走廊 ≤ 細節走廊：與沒有細節走廊的行為相同
    const short = selectMapLayer(raw, route, { groundCorridorM: 1000 });
    expect(short).toEqual(selectMapLayer(raw, route, { groundCorridorM: 1000, detailCorridorM: 5000 }));
  });

  it('建物超過上限時，長走廊也是離路線近的優先', () => {
    const route = withCumulativeDistance([offset(0), offset(2000)]);
    const raw: RawMapChunk[] = [
      { buildings: [1100, 300, 700, 50, 900].map((dy, i) => ({ id: `b${i}`, ring: squareAt(1000, dy), heightM: 9, heightSource: 'tag' as const })), areas: [], roads: [] },
    ];
    const layer = selectMapLayer(raw, route, { buildingCorridorM: 1200, maxBuildings: 3 });
    expect(layer.truncated).toBe(true);
    const norths = layer.buildings.map((b) => b.ring[0]![0]).sort();
    expect(norths).toEqual([300, 700, 50].map((dy) => squareAt(1000, dy)[0]![0]).sort());
  });
});

describe('走廊裁切與建物上限', () => {
  const route = withCumulativeDistance([offset(0), offset(2000)]);

  const building = (id: string, dx: number, dy: number, h = 9): RawMapChunk['buildings'][number] => ({
    id,
    ring: squareAt(dx, dy),
    heightM: h,
    heightSource: 'tag',
  });

  it('只留走廊內的建物，且超出走廊的丟掉', () => {
    const layer = selectMapLayer(
      [{ buildings: [building('near', 500, 50), building('edge', 1000, RECAP_MAP_CORRIDOR_M - 30), building('far', 500, RECAP_MAP_CORRIDOR_M + 200)], areas: [], roads: [] }],
      route,
    );
    expect(layer.buildings).toHaveLength(2);
    expect(layer.truncated).toBe(false);
  });

  it('超過上限保留離路線近的，truncated 為 true；結果與輸入順序無關', () => {
    const chunk: RawMapChunk = {
      buildings: [building('a', 500, 300), building('b', 600, 40), building('c', 700, 120), building('d', 800, 10)],
      areas: [],
      roads: [],
    };
    const a = selectMapLayer([chunk], route, { maxBuildings: 2 });
    expect(a.truncated).toBe(true);
    expect(a.buildings).toHaveLength(2);
    // 最近的兩棟是 d（10 m）與 b（40 m）
    const norths = a.buildings.map((b) => b.ring[0]![0]);
    const expected = [squareAt(600, 40)[0]![0], squareAt(800, 10)[0]![0]];
    expect(norths.sort()).toEqual(expected.sort());
    const reversed = selectMapLayer([{ ...chunk, buildings: [...chunk.buildings].reverse() }], route, { maxBuildings: 2 });
    expect(reversed.buildings).toEqual(a.buildings);
    const exact = selectMapLayer([chunk], route, { maxBuildings: 4 });
    expect(exact.truncated).toBe(false);
  });

  it('相鄰區段重疊的同一物件只留一個', () => {
    const b = building('dup', 500, 40);
    const layer = selectMapLayer([{ buildings: [b], areas: [], roads: [] }, { buildings: [b], areas: [], roads: [] }], route);
    expect(layer.buildings).toHaveLength(1);
  });

  it('區域：有頂點在走廊內，或路線穿過區域內部才收；完全在外的丟掉', () => {
    const layer = selectMapLayer(
      [
        {
          buildings: [],
          areas: [
            { id: 'touch', kind: 'park', ring: squareAt(300, 200, 100) },
            // 巨大森林：頂點都在走廊外，但路線從裡面穿過
            { id: 'huge', kind: 'forest', ring: squareAt(-3000, -3000, 8000) },
            { id: 'out', kind: 'grass', ring: squareAt(300, 2000, 100) },
          ],
          roads: [],
        },
      ],
      route,
    );
    expect(layer.areas.map((a) => a.kind).sort()).toEqual(['forest', 'park']);
  });

  it('selectMapLayer 把 holes 帶到輸出；沒洞的區域沒有 holes 鍵', () => {
    const layer = selectMapLayer(
      [
        {
          buildings: [],
          areas: [
            { id: 'a-hole', kind: 'water', ring: squareAt(300, 200, 100), holes: [squareAt(320, 220, 40)] },
            { id: 'a-plain', kind: 'water', ring: squareAt(420, 240, 60) },
          ],
          roads: [],
        },
      ],
      route,
    );
    expect(layer.areas).toHaveLength(2);
    const hole = layer.areas.find((a) => 'holes' in a);
    expect(hole && 'holes' in hole ? hole.holes?.length : undefined).toBe(1);
    for (const a of layer.areas) if (a !== hole) expect('holes' in a).toBe(false);
  });

  it('道路只留走廊內的連續片段，兩端多留一點', () => {
    const inside = (lat: number, lng: number) => Math.abs(lng - 121.56) < 0.005;
    const pts: LatLngTuple[] = [[25, 121.5], [25, 121.559], [25, 121.56], [25, 121.561], [25, 121.7], [25, 121.9]];
    const runs = clipPolylineToCorridor(pts, inside);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toEqual([[25, 121.5], [25, 121.559], [25, 121.56], [25, 121.561], [25, 121.7]]);
    const layer = selectMapLayer(
      [{ buildings: [], areas: [], roads: [{ id: 'r', kind: 'primary', points: [offset(-5000), offset(500), offset(6000)].map((p) => [p.lat, p.lng] as LatLngTuple) }] }],
      route,
    );
    expect(layer.roads).toHaveLength(1);
    expect(layer.roads[0]!.kind).toBe('primary');
  });

  it('輸出通過契約，附版權', () => {
    const layer = selectMapLayer([{ buildings: [building('a', 500, 40)], areas: [], roads: [] }], route);
    expect(RecapMapLayer.safeParse(layer).success).toBe(true);
    expect(layer.attributions.join(' ')).toContain('OpenStreetMap');
  });
});

// ───────────────────────── 地名標籤 ─────────────────────────

describe('地名標籤分類', () => {
  it('各種類；沒有 name 不收；名字用原文（只去頭尾空白）', () => {
    expect(classifyLabel({ amenity: 'school', name: '嘉陽高中' })).toEqual({ name: '嘉陽高中', kind: 'school' });
    expect(classifyLabel({ amenity: 'university', name: '某大學' })?.kind).toBe('school');
    expect(classifyLabel({ amenity: 'townhall', name: '某區公所' })?.kind).toBe('government');
    expect(classifyLabel({ office: 'government', name: '某處' })?.kind).toBe('government');
    expect(classifyLabel({ amenity: 'police', name: '某派出所' })?.kind).toBe('government');
    expect(classifyLabel({ leisure: 'park', name: '某公園' })?.kind).toBe('park');
    expect(classifyLabel({ boundary: 'national_park', name: '某國家公園' })?.kind).toBe('park');
    expect(classifyLabel({ aeroway: 'aerodrome', name: '清泉崗機場' })?.kind).toBe('airport');
    expect(classifyLabel({ natural: 'peak', name: '鰲峰山' })?.kind).toBe('peak');
    expect(classifyLabel({ highway: 'cycleway', name: '潭雅神綠園道' })?.kind).toBe('greenway');
    expect(classifyLabel({ railway: 'station', name: '某車站' })?.kind).toBe('station');
    expect(classifyLabel({ amenity: 'hospital', name: '某醫院' })?.kind).toBe('hospital');
    expect(classifyLabel({ amenity: 'place_of_worship', name: '某宮' })?.kind).toBe('temple');
    expect(classifyLabel({ amenity: 'school', name: '  嘉陽高中 ' })?.name).toBe('嘉陽高中');
    // 沒有 name、空白 name、不關心的種類
    expect(classifyLabel({ amenity: 'school' })).toBeNull();
    expect(classifyLabel({ amenity: 'school', name: '   ' })).toBeNull();
    expect(classifyLabel({ amenity: 'cafe', name: '咖啡' })).toBeNull();
    // 只有 name:en、沒有 name：不收（不自己編）
    expect(classifyLabel({ amenity: 'school', 'name:en': 'Some School' })).toBeNull();
  });

  it('解析：點、外環、線、外框（大區域）；沒有 name 的略過；同一物件有幾何的優先於外框', () => {
    const elements: OverpassMapElement[] = [
      { type: 'node', id: 1, lat: 24.1, lon: 120.5, tags: { natural: 'peak', name: '鰲峰山' } },
      { type: 'node', id: 2, lat: 24.1, lon: 120.5, tags: { natural: 'peak' } },
      { type: 'way', id: 3, tags: { amenity: 'school', name: '嘉陽高中' }, geometry: geom(squareAt(100, 100, 60)) },
      { type: 'way', id: 4, tags: { highway: 'cycleway', name: '潭雅神綠園道' }, geometry: [offset(0, 30), offset(900, 32)].map((p) => ({ lat: p.lat, lon: p.lng })) },
      { type: 'relation', id: 5, tags: { aeroway: 'aerodrome', name: '清泉崗機場' }, bounds: { minlat: 24.2, minlon: 120.6, maxlat: 24.25, maxlon: 120.7 } },
      { type: 'way', id: 6, tags: { leisure: 'nature_reserve', name: '某保留區' }, bounds: { minlat: 24, minlon: 120, maxlat: 24.1, maxlon: 120.1 } },
      { type: 'way', id: 6, tags: { leisure: 'nature_reserve', name: '某保留區' }, geometry: geom(squareAt(400, 100, 80)) },
    ];
    const chunk = parseMapElements(elements);
    const byId = new Map((chunk.labels ?? []).map((l) => [l.id, l]));
    expect([...byId.keys()].sort()).toEqual(['n1', 'r5', 'w3', 'w4', 'w6']);
    expect(byId.get('n1')!.shape.type).toBe('point');
    expect(byId.get('w3')!.shape.type).toBe('ring');
    expect(byId.get('w4')!.shape.type).toBe('line');
    expect(byId.get('r5')!.shape.type).toBe('bbox');
    expect(byId.get('w6')!.shape.type).toBe('ring'); // 外框與幾何同時出現時，用幾何
    expect(parseLabelElement({ type: 'node', id: 9, lat: 1, lon: 1, tags: { natural: 'peak' } })).toBeNull();
  });
});

describe('景點三類（attraction、beach、bay）', () => {
  it('分類：tourism／natural／leisure；景點排在車站、醫院、寺廟之前；沒有 name 不收', () => {
    for (const t of ['attraction', 'viewpoint', 'museum', 'theme_park']) expect(classifyLabel({ tourism: t, name: '某景點' })?.kind).toBe('attraction');
    expect(classifyLabel({ tourism: 'hotel', name: '某旅館' })).toBeNull();
    expect(classifyLabel({ natural: 'beach', name: '白沙灣海灘' })).toEqual({ name: '白沙灣海灘', kind: 'beach' });
    expect(classifyLabel({ leisure: 'beach_resort', name: '某海水浴場' })?.kind).toBe('beach');
    expect(classifyLabel({ natural: 'bay', name: '南灣' })?.kind).toBe('bay');
    expect(classifyLabel({ natural: 'cape', name: '鵝鑾鼻' })?.kind).toBe('bay');
    // 同時是寺廟又是景點：當景點
    expect(classifyLabel({ amenity: 'place_of_worship', tourism: 'attraction', name: '某宮' })?.kind).toBe('attraction');
    expect(classifyLabel({ natural: 'beach', tourism: 'attraction', name: '某灘' })?.kind).toBe('beach');
    expect(classifyLabel({ natural: 'beach' })).toBeNull();
    expect(classifyLabel({ tourism: 'attraction', name: ' ' })).toBeNull();
  });

  it('查詢：景點走 2 km 走廊（around 2060）、只要中心點（out center），地名標籤的 500 m 查詢不變', () => {
    const q = buildMapQuery([{ lat: 22, lng: 120.8 }, { lat: 22.001, lng: 120.801 }]);
    expect(q).toContain('(around:460,22.00000,120.80000');
    expect(q).toContain('nwr(around:2060,22.00000,120.80000,22.00100,120.80100)["name"]["tourism"~"^(attraction|viewpoint|museum|theme_park)$"]');
    expect(q).toContain('["natural"~"^(beach|bay|cape)$"]');
    expect(q).toContain('["leisure"="beach_resort"]');
    expect(q.endsWith(');out center tags qt;')).toBe(true);
  });

  it('解析：out center 的景點（點、way、relation）都得到代表點；bay 用 node', () => {
    const c = offset(1000, 300);
    const els: OverpassMapElement[] = [
      { type: 'node', id: 1, lat: c.lat, lon: c.lng, tags: { natural: 'bay', name: '小灣' } },
      { type: 'way', id: 2, center: { lat: c.lat, lon: c.lng }, tags: { natural: 'beach', name: '白沙灣海灘', building: 'yes' } },
      { type: 'relation', id: 3, center: { lat: c.lat, lon: c.lng }, tags: { tourism: 'museum', name: '某博物館', type: 'multipolygon' } },
    ];
    const parsed = parseMapElements(els);
    expect(parsed.labels?.map((l) => [l.id, l.kind, l.shape.type])).toEqual([
      ['n1', 'bay', 'point'],
      ['w2', 'beach', 'point'],
      ['r3', 'attraction', 'point'],
    ]);
    // `out center` 沒有幾何：不會因為 building 標籤變出建物
    expect(parsed.buildings).toEqual([]);
  });

  it('走廊：景點 2 km 內收，超過不收；一般地名仍是 500 m', () => {
    const route2 = withCumulativeDistance([offset(0), offset(4000)]);
    const mk = (id: string, kind: RawMapLabelCandidate['kind'], dy: number): RawMapLabelCandidate => ({ id, name: id, kind, shape: { type: 'point', point: [offset(2000, dy).lat, offset(2000, dy).lng] } });
    const labels = selectMapLabels(
      [mk('beach1500', 'beach', 1500), mk('bay1900', 'bay', 1900), mk('attr2200', 'attraction', 2200), mk('school1500', 'school', 1500), mk('school400', 'school', 400)],
      route2,
    );
    expect(labels.map((l) => l.name).sort()).toEqual(['bay1900', 'beach1500', 'school400']);
  });

  it('超過上限：依種類配額（景點權重 2，其餘 1），學校不會被景點擠掉；種類內沿里程分散', () => {
    const route2 = withCumulativeDistance([offset(0), offset(30000)]);
    const at = (id: string, kind: RawMapLabelCandidate['kind'], dx: number): RawMapLabelCandidate => ({ id, name: id, kind, shape: { type: 'point', point: [offset(dx, 50).lat, offset(dx, 50).lng] } });
    // 前 3 km 有 30 個景點、其餘每 3 km 一個學校
    const dense = Array.from({ length: 30 }, (_, i) => at(`a${i}`, 'attraction', 100 + i * 90));
    const sparse = Array.from({ length: 9 }, (_, i) => at(`s${i}`, 'school', 3500 + i * 3000));
    const capped = selectMapLabels([...dense, ...sparse], route2, { maxLabels: 12 });
    expect(capped).toHaveLength(12);
    // 12 名額依權重 2:1 分給兩種：景點 8、學校 4
    expect(capped.filter((l) => l.kind === 'attraction')).toHaveLength(8);
    expect(capped.filter((l) => l.kind === 'school')).toHaveLength(4);
    // 學校在沿線分散（不是擠在一起）：第一個與最後一個差超過 15 km
    const schools = capped.filter((l) => l.kind === 'school').map((l) => l.distM);
    expect(Math.max(...schools) - Math.min(...schools)).toBeGreaterThan(15000);
    // 沒有超過上限時全收，優先序不影響
    const few = selectMapLabels([at('s', 'school', 1000), at('b', 'beach', 2000)], route2, { maxLabels: 2 });
    expect(few.map((l) => l.name).sort()).toEqual(['b', 's']);
    // 名額只有 1 時景點先於學校（權重相同比例下，名額餘數先給優先序前面的種類）
    const one = selectMapLabels([at('s', 'school', 1000), at('b', 'beach', 2000)], route2, { maxLabels: 1 });
    expect(one.map((l) => l.name)).toEqual(['b']);
  });

  it('長途 589 km 的分布（attraction 217、學校等各十幾個）：每個種類都留得下，總數不超過上限', () => {
    const route2 = withCumulativeDistance([offset(0), offset(580000)]);
    const at = (id: string, kind: RawMapLabelCandidate['kind'], dx: number): RawMapLabelCandidate => ({ id, name: id, kind, shape: { type: 'point', point: [offset(dx, 50).lat, offset(dx, 50).lng] } });
    const mk = (kind: RawMapLabelCandidate['kind'], n: number) => Array.from({ length: n }, (_, i) => at(`${kind}${i}`, kind, 500 + ((i + 0.5) / n) * 575000));
    const all = [
      ...mk('attraction', 217),
      ...mk('beach', 12),
      ...mk('bay', 8),
      ...mk('peak', 6),
      ...mk('school', 60),
      ...mk('park', 50),
      ...mk('station', 40),
      ...mk('government', 30),
      ...mk('hospital', 10),
      ...mk('temple', 20),
    ];
    const capped = selectMapLabels(all, route2, { maxLabels: 300 });
    expect(capped).toHaveLength(300);
    const byKind = new Map<string, number>();
    for (const l of capped) byKind.set(l.kind, (byKind.get(l.kind) ?? 0) + 1);
    // 改前 attraction 佔約 7 成；現在不超過一半，其他種類都至少留一部分
    expect(byKind.get('attraction')!).toBeLessThanOrEqual(150);
    for (const k of ['school', 'park', 'station', 'government', 'hospital', 'temple']) expect(byKind.get(k) ?? 0).toBeGreaterThanOrEqual(10);
    // 候選比名額少的種類全收
    expect(byKind.get('beach')).toBe(12);
    expect(byKind.get('bay')).toBe(8);
    expect(byKind.get('peak')).toBe(6);
    // 學校沿整條路線分散
    const schools = capped.filter((l) => l.kind === 'school').map((l) => l.distM);
    expect(Math.max(...schools) - Math.min(...schools)).toBeGreaterThan(500000);
  });
});

describe('allocateLabelQuotas', () => {
  it('依權重分配、不夠用的種類全收並把剩下的讓給其他種類，總和 = min(上限, 候選數)', () => {
    expect(allocateLabelQuotas({ attraction: 217, school: 60 }, 300)).toEqual({ attraction: 217, school: 60 });
    const q = allocateLabelQuotas({ attraction: 217, school: 100, park: 100 }, 300);
    expect(q.attraction! + q.school! + q.park!).toBe(300);
    expect(q.attraction!).toBeGreaterThan(q.school!);
    expect(q.school!).toBe(q.park!);
    expect(allocateLabelQuotas({ beach: 3, school: 50 }, 20)).toEqual({ beach: 3, school: 17 });
    expect(allocateLabelQuotas({}, 10)).toEqual({});
  });
});

describe('地名標籤選取', () => {
  const route = withCumulativeDistance([offset(0), offset(4000)]);
  const pt = (dx: number, dy: number): [number, number] => {
    const c = offset(dx, dy);
    return [Math.round(c.lat * 1e6) / 1e6, Math.round(c.lng * 1e6) / 1e6];
  };
  const point = (id: string, name: string, dx: number, dy: number, kind: RawMapLabelCandidate['kind'] = 'peak'): RawMapLabelCandidate => ({
    id,
    name,
    kind,
    shape: { type: 'point', point: pt(dx, dy) },
  });

  it('走廊內的收，走廊外的不收；帶路線里程與離路線距離', () => {
    const labels = selectMapLabels(
      [point('n1', '近的山', 1000, 200), point('n2', '邊界的山', 2000, RECAP_MAP_LABEL_CORRIDOR_M - 20), point('n3', '太遠的山', 1500, RECAP_MAP_LABEL_CORRIDOR_M + 150)],
      route,
    );
    expect(labels.map((l) => l.name)).toEqual(['近的山', '邊界的山']);
    expect(labels[0]!.distM).toBeGreaterThan(950);
    expect(labels[0]!.distM).toBeLessThan(1050);
    expect(labels[0]!.offRouteM).toBeGreaterThan(190);
    expect(labels[0]!.offRouteM).toBeLessThan(210);
    expect(labels[0]!.areaM2).toBeNull();
  });

  it('同名只留離路線最近的一個（不分種類）', () => {
    const labels = selectMapLabels([point('n1', '中正公園', 500, 300, 'park'), point('n2', '中正公園', 2500, 40, 'park'), point('n3', '中正公園', 3000, 400, 'temple')], route);
    expect(labels).toHaveLength(1);
    expect(labels[0]!.offRouteM).toBeLessThan(60);
  });

  it('區域：路線穿過區域時標在路線上（離路線 0）；沒穿過時取區域內離路線最近的點；面積用鞋帶公式', () => {
    const through: RawMapLabelCandidate = { id: 'w1', name: '穿過的校園', kind: 'school', shape: { type: 'ring', ring: squareAt(800, -100, 300) } };
    const beside: RawMapLabelCandidate = { id: 'w2', name: '旁邊的公園', kind: 'park', shape: { type: 'ring', ring: squareAt(2000, 150, 200) } };
    const labels = selectMapLabels([through, beside], route);
    const a = labels.find((l) => l.name === '穿過的校園')!;
    const b = labels.find((l) => l.name === '旁邊的公園')!;
    expect(a.offRouteM).toBe(0);
    expect(a.distM).toBeGreaterThan(800);
    expect(a.distM).toBeLessThan(1100);
    expect(a.areaM2).toBeGreaterThan(80_000);
    expect(a.areaM2).toBeLessThan(100_000);
    // 公園離路線最近的邊在北邊 150 m 處，不是中心（250 m）
    expect(b.offRouteM).toBeGreaterThan(140);
    expect(b.offRouteM).toBeLessThan(165);
  });

  it('機場這類大區域：只給外框，代表點用外框內離路線最近的點估算；整個外框離路線太遠就不收', () => {
    const box = (south: number, north: number, west: number, east: number) => {
      const sw = pt(west, south);
      const ne = pt(east, north);
      return { type: 'bbox' as const, south: sw[0], west: sw[1], north: ne[0], east: ne[1] };
    };
    const airport: RawMapLabelCandidate = { id: 'r1', name: '清泉崗機場', kind: 'airport', shape: box(300, 3000, 1000, 3000) };
    const farAirport: RawMapLabelCandidate = { id: 'r2', name: '遠方機場', kind: 'airport', shape: box(2000, 4000, 1000, 3000) };
    const labels = selectMapLabels([airport, farAirport], route);
    expect(labels.map((l) => l.name)).toEqual(['清泉崗機場']);
    const l = labels[0]!;
    expect(l.kind).toBe('airport');
    // 外框南緣在路線北邊 300 m：代表點在南緣上，離路線約 300 m，不是外框中心（約 1650 m）
    expect(l.offRouteM).toBeGreaterThan(285);
    expect(l.offRouteM).toBeLessThan(315);
    expect(l.distM).toBeGreaterThan(900);
    expect(l.areaM2).toBeGreaterThan(5_000_000);
  });

  it('綠園道（線）：取離路線最近的點；超過上限依種類與距離裁掉，輸出依里程排序', () => {
    const greenway: RawMapLabelCandidate = { id: 'w1', name: '潭雅神綠園道', kind: 'greenway', shape: { type: 'line', points: [pt(500, 900), pt(1500, 400), pt(2500, 90), pt(3500, 700)] } };
    const one = selectMapLabels([greenway], route);
    expect(one).toHaveLength(1);
    expect(one[0]!.offRouteM).toBeLessThan(100);
    expect(one[0]!.distM).toBeGreaterThan(2300);

    const many = [
      point('a', 'A', 3000, 100, 'temple'),
      point('b', 'B', 1000, 100, 'airport'),
      point('c', 'C', 2000, 100, 'peak'),
    ];
    const capped = selectMapLabels(many, route, { maxLabels: 2 });
    expect(capped.map((l) => l.name)).toEqual(['B', 'C']);
  });

  it('輸出通過契約；selectMapLayer 帶 labels，沒有候選時是空陣列', () => {
    const chunk: RawMapChunk = { buildings: [], areas: [], roads: [], labels: [point('n1', '鰲峰山', 1000, 100), { id: 'w9', name: '', kind: 'park', shape: { type: 'point', point: pt(1, 1) } }] };
    const layer = selectMapLayer([chunk], route);
    expect(RecapMapLayer.safeParse(layer).success).toBe(true);
    expect(layer.labels?.map((l) => l.name)).toEqual(['鰲峰山']);
    expect(selectMapLayer([{ buildings: [], areas: [], roads: [] }], route).labels).toEqual([]);
  });

  it('查詢字串：地名標籤的點與區域、綠園道，以及大區域只要外框的第二段輸出', () => {
    const q = buildMapQuery([{ lat: 25.03, lng: 121.56 }, { lat: 25.031, lng: 121.561 }]);
    expect(q).toContain('["natural"="peak"]');
    expect(q).toContain('["amenity"~"^(school|college|university|townhall|police|fire_station|courthouse|hospital|place_of_worship)$"]');
    expect(q).toContain('["highway"="cycleway"]');
    expect(q).toContain('["aeroway"="aerodrome"]');
    expect(q).toContain('["boundary"="national_park"]');
    expect(q).toContain('out tags bb qt;');
    // 機場不走 out geom：外框那一段的前面是第一段 out geom
    expect(q.indexOf('out geom qt;')).toBeLessThan(q.indexOf('["aeroway"="aerodrome"]'));
  });
});

// ───────────────────────── 服務與 HTTP ─────────────────────────

function fakeFetcher(over: Partial<{ failed: number; total: number }> = {}): MapOsmFetcher & { calls: number } {
  const f = {
    calls: 0,
    async chunks() {
      f.calls++;
      return {
        chunks: [
          {
            buildings: [{ id: 'w1:0', ring: squareAt(1200, 60), heightM: 15, heightSource: 'tag' as const }],
            areas: [{ id: 'w2:0', kind: 'water' as const, ring: squareAt(900, 100, 80) }],
            roads: [],
            labels: [{ id: 'n7', name: '鰲峰山', kind: 'peak' as const, shape: { type: 'point' as const, point: [Math.round(offset(1100, 120).lat * 1e6) / 1e6, Math.round(offset(1100, 120).lng * 1e6) / 1e6] as LatLngTuple } }],
          },
        ],
        total: over.total ?? 2,
        failed: over.failed ?? 0,
        error: over.failed ? 'Overpass 查詢超過時間預算' : null,
      };
    },
  };
  return f;
}

async function mapScenario(fetcher: MapOsmFetcher, opts: { noRoute?: boolean } = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cgel-map-'));
  tmp.push(dataDir);
  const ctx = setup({
    routes: staticRoutes([eastboundRoute()]),
    recap: { dataDir, mapFetcher: fetcher },
  });
  const host = await hostWithEvent(ctx, opts.noRoute ? { routeId: undefined } : {});
  const rider = (await joinRider(ctx.app, host.event.id, host.links.riderInviteToken, { name: 'A' })).data;
  ctx.clock.set(host.event.endsAt + 60_000);
  return { ctx, host, rider, dataDir };
}

describe('GET eventRecapMap', () => {
  it('權限同場景：未結束 409、沒憑證 401、車手與觀戰者 403、主辦人與 rt 200；內容通過契約', async () => {
    const { ctx, host, rider } = await mapScenario(fakeFetcher());
    const url = API.eventRecapMap(host.event.id);
    ctx.clock.set(host.event.endsAt - 1000);
    expect((await ctx.app.request(url, { headers: { cookie: host.cookie } })).status).toBe(409);
    ctx.clock.set(host.event.endsAt + 1000);
    expect((await ctx.app.request(url)).status).toBe(401);
    expect((await ctx.app.request(`${url}?t=${host.links.spectatorToken}`)).status).toBe(403);
    expect((await ctx.app.request(url, { headers: { authorization: `Bearer ${rider.riderToken}` } })).status).toBe(403);
    expect((await ctx.app.request(API.eventRecapMap('nope'), { headers: { cookie: host.cookie } })).status).toBe(404);

    const ok = await ctx.app.request(url, { headers: { cookie: host.cookie } });
    expect(ok.status).toBe(200);
    expect(ok.headers.get('x-recap-map-cache')).toBe('miss');
    const layer = RecapMapLayer.parse(await ok.json());
    expect(layer.buildings).toHaveLength(1);
    expect(layer.areas[0]!.kind).toBe('water');
    expect(layer.labels?.map((l) => l.name)).toEqual(['鰲峰山']);
    const rt = ctx.services.video.issueRenderToken({ eventId: host.event.id, riderId: null });
    expect((await ctx.app.request(`${url}?${RECAP_RENDER_TOKEN_PARAM}=${rt}`)).status).toBe(200);
  });

  it('完整的結果存檔，第二次直接命中、不再查 Overpass', async () => {
    const fetcher = fakeFetcher();
    const { ctx, host, dataDir } = await mapScenario(fetcher);
    const url = API.eventRecapMap(host.event.id);
    await ctx.app.request(url, { headers: { cookie: host.cookie } });
    expect(fs.existsSync(path.join(dataDir, 'recap', 'map', `${host.event.id}.json`))).toBe(true);
    const second = await ctx.app.request(url, { headers: { cookie: host.cookie } });
    expect(second.headers.get('x-recap-map-cache')).toBe('hit');
    expect(fetcher.calls).toBe(1);
  });

  it('有區段取不到：503 map_incomplete，不存檔、不回殘缺資料，下次重試', async () => {
    const fetcher = fakeFetcher({ failed: 1 });
    const { ctx, host, dataDir } = await mapScenario(fetcher);
    const url = API.eventRecapMap(host.event.id);
    const res = await ctx.app.request(url, { headers: { cookie: host.cookie } });
    expect(res.status).toBe(503);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('map_incomplete');
    expect(fs.existsSync(path.join(dataDir, 'recap', 'map', `${host.event.id}.json`))).toBe(false);
    await ctx.app.request(url, { headers: { cookie: host.cookie } });
    expect(fetcher.calls).toBe(2);
  });

  it('沒有路線的活動 404 route_not_found', async () => {
    const { ctx, host } = await mapScenario(fakeFetcher());
    const svc = new MapLayerService({ routes: staticRoutes([]), clock: ctx.clock.now, dataDir: os.tmpdir(), fetcher: fakeFetcher() });
    const event = ctx.services.events.get(host.event.id)!;
    expect(await svc.layer({ ...event, routeId: null })).toBeNull();
    expect(await svc.layer({ ...event, routeId: 'missing' })).toBeNull();
  });

  it('路線簽章：路線改變就不同', () => {
    const a = eastboundRoute().points;
    const b = a.map((p, i) => (i === 3 ? { ...p, lat: p.lat + 0.001 } : p));
    expect(routeSignature(a)).toBe(routeSignature(a));
    expect(routeSignature(a)).not.toBe(routeSignature(a.slice(0, -2)));
    expect(routeSignature(a)).toBeTypeOf('string');
    void b;
  });
});

describe('OverpassMapFetcher：整段查不到就對半切再查', () => {
  const route = Array.from({ length: 12 }, (_, i) => ({ lat: 24.155, lng: 120.55 + i * 0.001, eleM: 50, distM: i * 100, gradePct: 0 }));
  const wayFor = (id: number, lng: number) => ({
    type: 'way',
    id,
    tags: { building: 'yes' },
    geometry: [
      { lat: 24.1551, lon: lng },
      { lat: 24.1551, lon: lng + 0.0001 },
      { lat: 24.1552, lon: lng + 0.0001 },
      { lat: 24.1552, lon: lng },
      { lat: 24.1551, lon: lng },
    ],
  });

  it('大段逾時、小段成功：兩半合併成功並快取；兩半裡有一半取不到就整段算失敗', async () => {
    const run = async (failBelow: number) => {
      const cache = new KvCache(openDb(':memory:'));
      const sizes: number[] = [];
      const overpass = new OverpassService({
        cache,
        endpoints: ['https://ep1.test/api'],
        sleep: async () => undefined,
        fetchImpl: async (_url, init) => {
          const body = String((init as { body?: unknown })?.body ?? '');
          const coords = decodeURIComponent(body).match(/around:[0-9.]+,([0-9.,]+)\)/)?.[1]?.split(',').length ?? 0;
          const pts = coords / 2;
          sizes.push(pts);
          if (pts > failBelow) return new Response('timeout', { status: 504 });
          return new Response(JSON.stringify({ elements: [wayFor(1000 + sizes.length, 120.55)] }), { status: 200, headers: { 'content-type': 'application/json' } });
        },
      });
      const fetcher = new OverpassMapFetcher(overpass, cache);
      return { res: await fetcher.chunks(route), sizes };
    };
    const ok = await run(8);
    expect(ok.res.failed).toBe(0);
    expect(ok.res.chunks.length).toBe(1);
    expect(ok.res.chunks[0]!.buildings.length).toBeGreaterThanOrEqual(2);
    expect(Math.max(...ok.sizes)).toBeGreaterThan(8);
    // 再小的段都逾時：深度用完，整段失敗，不回缺一半的資料
    const bad = await run(1);
    expect(bad.res.failed).toBe(1);
    expect(bad.res.chunks).toEqual([]);
  });
});
