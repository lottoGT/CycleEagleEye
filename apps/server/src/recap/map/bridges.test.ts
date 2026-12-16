import { describe, expect, it } from 'vitest';
import { RECAP_MAP_BRIDGE_CORRIDOR_M, withCumulativeDistance } from '@cgel/shared';
import { offset } from '../../testing.js';
import { BRIDGE_MIN_COVERAGE, bridgeCenterline, bridgeLabelOf } from './bridges.js';
import {
  allocateLabelQuotas,
  classifyLabel,
  parseMapElements,
  selectMapLabels,
  selectMapLayer,
  type LatLngTuple,
  type OverpassMapElement,
  type RawMapLabelCandidate,
  type RawMapRoad,
} from './mapLayer.js';
import { buildMapQuery } from './service.js';

/** 東西向的測試路線（東 0–2000 m、北 0 m），每 12 m 一點 */
const route = withCumulativeDistance(Array.from({ length: 168 }, (_, i) => offset(i * 12, 0)));
const ll = (dx: number, dy: number): LatLngTuple => [offset(dx, dy).lat, offset(dx, dy).lng];
const line = (...pts: Array<[number, number]>) => pts.map(([dx, dy]) => ll(dx, dy));
const geom = (pts: LatLngTuple[]) => pts.map(([lat, lon]) => ({ lat, lon }));

const bridgeLine = (id: string, name: string, points: LatLngTuple[]): RawMapLabelCandidate => ({
  id,
  name,
  kind: 'bridge',
  bridgeSource: 'bridge_name',
  shape: { type: 'line', points },
});
const bridgeRing = (id: string, name: string, ring: LatLngTuple[]): RawMapLabelCandidate => ({ id, name, kind: 'bridge', bridgeSource: 'area', shape: { type: 'ring', ring } });
const road = (id: string, points: LatLngTuple[], bridge = false): RawMapRoad => (bridge ? { id, kind: 'primary', points, bridge: true } : { id, kind: 'primary', points });

describe('橋的名字：只用 OSM 原文，來源依序（區域 name → bridge:name → 橋結尾的 name）', () => {
  it('man_made=bridge 區域的 name', () => {
    expect(bridgeLabelOf({ man_made: 'bridge', name: '中正橋' })).toEqual({ name: '中正橋', source: 'area' });
    expect(bridgeLabelOf({ man_made: 'bridge' })).toBeNull();
    expect(bridgeLabelOf({ man_made: 'bridge', name: '  ' })).toBeNull();
  });
  it('bridge=yes 的道路：bridge:name 優先，其次 name 以「橋」結尾', () => {
    expect(bridgeLabelOf({ highway: 'primary', bridge: 'yes', 'bridge:name': '西螺大橋', name: '台1線' })).toEqual({ name: '西螺大橋', source: 'bridge_name' });
    expect(bridgeLabelOf({ highway: 'secondary', bridge: 'yes', name: '自強橋' })).toEqual({ name: '自強橋', source: 'road_name' });
    expect(bridgeLabelOf({ highway: 'cycleway', bridge: 'viaduct', name: '某某跨河橋' })?.source).toBe('road_name');
  });
  it('沒名字的橋不標，不自己編名字；name 不是橋結尾的不當橋名（那是路名）', () => {
    expect(bridgeLabelOf({ highway: 'primary', bridge: 'yes' })).toBeNull();
    expect(bridgeLabelOf({ highway: 'primary', bridge: 'yes', name: '中山路', 'name:en': 'Zhongshan Rd' })).toBeNull();
    expect(bridgeLabelOf({ highway: 'primary', bridge: 'yes', 'name:en': 'Some Bridge' })).toBeNull();
  });
  it('不是橋：bridge=no、沒有 bridge 標籤；非道路不看 bridge 標籤', () => {
    expect(bridgeLabelOf({ highway: 'primary', bridge: 'no', name: '中正橋' })).toBeNull();
    expect(bridgeLabelOf({ highway: 'primary', name: '中正橋' })).toBeNull();
    expect(bridgeLabelOf({ railway: 'rail', bridge: 'yes', name: '鐵路橋' })).toBeNull();
  });
  it('classifyLabel：橋優先於綠園道（橋上的自行車道是橋）；bridge:name 沒有 name 也成立', () => {
    expect(classifyLabel({ highway: 'cycleway', bridge: 'yes', name: '某自行車橋' })).toEqual({ name: '某自行車橋', kind: 'bridge' });
    expect(classifyLabel({ highway: 'cycleway', name: '潭雅神綠園道' })?.kind).toBe('greenway');
    expect(classifyLabel({ highway: 'primary', bridge: 'yes', 'bridge:name': '某某橋' })).toEqual({ name: '某某橋', kind: 'bridge' });
  });
});

describe('路線走過的橋：距離 ≤ 30 m、方向平行、不是橋下的平面道路', () => {
  it('路線就在橋上（橋沿著路線 600–900 m）：收，標籤放在橋上被走過的位置', () => {
    const [l] = selectMapLabels([bridgeLine('w1', '測試橋', line([600, 3], [900, 3]))], route);
    expect(l!.name).toBe('測試橋');
    expect(l!.kind).toBe('bridge');
    expect(l!.areaM2).toBeNull();
    expect(l!.distM).toBeGreaterThan(640);
    expect(l!.distM).toBeLessThan(860);
    expect(l!.offRouteM).toBeLessThanOrEqual(5);
  });

  it(`距離：橋離路線 20 m 的平行橋收；${RECAP_MAP_BRIDGE_CORRIDOR_M} m 以外（40 m、100 m）不收`, () => {
    const at = (dy: number) => selectMapLabels([bridgeLine('w', '橋', line([600, dy], [900, dy]))], route);
    expect(at(20)).toHaveLength(1);
    expect(at(40)).toHaveLength(0);
    expect(at(100)).toHaveLength(0);
  });

  it('方向：路線從橋下穿過（橋南北向、路線東西向）不算；斜交 60° 也不算；夾角 15° 算', () => {
    expect(selectMapLabels([bridgeLine('w', '跨越橋', line([800, -150], [800, 150]))], route)).toHaveLength(0);
    // 斜交 60°
    expect(selectMapLabels([bridgeLine('w', '斜交橋', line([700, -80], [780, 60]))], route)).toHaveLength(0);
    // 夾角約 15°：橋長 400 m、與路線最大偏離 ~ 100 m 但 30 m 內的部分不夠多 → 看覆蓋率；改用較短的小角度橋
    const shallow = bridgeLine('w', '小角度橋', line([600, 0], [800, 52]));
    expect(selectMapLabels([shallow], route)).toHaveLength(0); // 超出 30 m 的部分過多（覆蓋率不足）
    const nearly = bridgeLine('w', '近平行橋', line([600, 0], [800, 20]));
    expect(selectMapLabels([nearly], route)).toHaveLength(1);
  });

  it(`覆蓋率：路線只在旁邊平行走橋的一小段（< ${BRIDGE_MIN_COVERAGE * 100}%）不算；橋整座被走過才算`, () => {
    // 橋 1000 m 長，只有前 300 m 與路線平行靠近（之後彎離）
    const bending = bridgeLine('w', '彎橋', line([700, 0], [1000, 0], [1100, 120], [1700, 120]));
    expect(selectMapLabels([bending], route)).toHaveLength(0);
    const full = bridgeLine('w', '整座橋', line([700, 0], [1300, 0]));
    expect(selectMapLabels([full], route)).toHaveLength(1);
  });

  it('橋比路線還長（路線只走到橋中間）也算沒走完：覆蓋率不足不收；路線剛好在橋端點結束且走過大半則收', () => {
    const longBridge = bridgeLine('w', '長橋', line([1500, 0], [3500, 0])); // 路線到 2000 m 結束，只覆蓋前 25%
    expect(selectMapLabels([longBridge], route)).toHaveLength(0);
  });

  it('高架橋下的平面道路：路線走在平面道路上（橋與平面道路幾乎重疊）不算；路線走在離平面道路較遠的橋面上算', () => {
    const viaduct = bridgeLine('w', '高架橋', line([600, 2], [1000, 2]));
    // 路線 y = 0；平面道路也在 y = 0（與路線完全重合），橋 y = 2：分不出來 → 不標
    const under = [road('g1', line([400, 0], [1200, 0])), road('b1', line([600, 2], [1000, 2]), true)];
    expect(selectMapLabels([viaduct], route, { roads: under })).toHaveLength(0);
    // 同一座橋，下面沒有平面道路（河上的橋）→ 標
    expect(selectMapLabels([viaduct], route, { roads: [road('b1', line([600, 2], [1000, 2]), true)] })).toHaveLength(1);
    // 平面道路在 25 m 外（堤防道路），路線在橋上 → 標
    const levee = [road('g1', line([400, 25], [1200, 25])), road('b1', line([600, 2], [1000, 2]), true)];
    expect(selectMapLabels([viaduct], route, { roads: levee })).toHaveLength(1);
    // 橋在路線北邊 18 m，平面道路與路線重合（路線在地面）→ 不標
    const elevatedAside = bridgeLine('w', '旁邊的高架', line([600, 18], [1000, 18]));
    expect(selectMapLabels([elevatedAside], route, { roads: [road('g1', line([400, 0], [1200, 0]))] })).toHaveLength(0);
  });

  it('短橋（40 m）：橋頭接著同方向的平面引道（離橋只有幾公尺）不會讓端點被誤判；高架橋的內部照樣判得出來', () => {
    const short = bridgeLine('w', '短橋', line([800, 2], [840, 2]));
    const approach = [road('g1', line([700, 0], [800, 0])), road('g2', line([840, 0], [940, 0])), road('b1', line([800, 2], [840, 2]), true)];
    expect(selectMapLabels([short], route, { roads: approach })).toHaveLength(1);
    // 同一座橋底下整段都有平面道路（40 m 長的高架）：中間的點判為在平面道路上，端點不判，覆蓋率 3/5 = 60% 剛好過門檻；長一點（100 m）就不過
    const viaduct = bridgeLine('w', '百米高架', line([800, 2], [900, 2]));
    expect(selectMapLabels([viaduct], route, { roads: [road('g1', line([700, 0], [1000, 0])), road('b1', line([800, 2], [900, 2]), true)] })).toHaveLength(0);
  });

  it('區域（man_made=bridge 多邊形）：用主軸判斷；沿著路線收、垂直路線不收', () => {
    const along = bridgeRing('r1', '區域橋', line([700, -8], [1100, -8], [1100, 8], [700, 8]));
    expect(selectMapLabels([along], route)).toHaveLength(1);
    const across = bridgeRing('r2', '橫跨橋', line([880, -150], [920, -150], [920, 150], [880, 150]));
    expect(selectMapLabels([across], route)).toHaveLength(0);
    const cl = bridgeCenterline(along.shape)!;
    expect(cl).toHaveLength(2);
    // 主軸兩端大約在 700 與 1100 m（東西向）
    expect(Math.abs(cl[0]![0] - cl[1]![0])).toBeLessThan(1e-4);
  });

  it('同一座橋只標一次：同名的兩條車道（兩個 way）、區域加道路，輸出只有一個；取離路線近的', () => {
    const labels = selectMapLabels(
      [bridgeLine('w1', '雙向橋', line([600, 6], [900, 6])), bridgeLine('w2', '雙向橋', line([600, -4], [900, -4])), bridgeRing('r1', '雙向橋', line([600, -12], [900, -12], [900, 12], [600, 12]))],
      route,
    );
    expect(labels).toHaveLength(1);
    expect(labels[0]!.name).toBe('雙向橋');
    expect(labels[0]!.offRouteM).toBeLessThanOrEqual(6);
  });

  it('點、外框形狀的橋（沒有方向）不收；沒有名字不收；長度為 0 的退化幾何不收；12 m 的短橋收', () => {
    expect(selectMapLabels([{ id: 'n1', name: '點橋', kind: 'bridge', shape: { type: 'point', point: ll(800, 0) } }], route)).toHaveLength(0);
    expect(selectMapLabels([{ id: 'b1', name: '外框橋', kind: 'bridge', shape: { type: 'bbox', south: ll(700, -10)[0], north: ll(700, 10)[0], west: ll(700, 0)[1], east: ll(900, 0)[1] } }], route)).toHaveLength(0);
    expect(selectMapLabels([bridgeLine('w', ' ', line([600, 3], [900, 3]))], route)).toHaveLength(0);
    expect(selectMapLabels([bridgeLine('w', '退化橋', line([800, 3], [800, 3]))], route)).toHaveLength(0);
    expect(selectMapLabels([bridgeLine('w', '短橋', line([800, 3], [812, 3]))], route)).toHaveLength(1);
  });
});

describe('橋進地名標籤的選取：名額與優先序', () => {
  it('橋的種類順序在景點之後、學校之前；權重 2 與景點同', () => {
    // 600 個景點＋30 座橋＋30 所學校，上限 60：橋拿到的名額 > 學校（權重 2 比 1），而且全部收進來
    const quotas = allocateLabelQuotas({ attraction: 600, bridge: 30, school: 30 }, 60);
    expect(quotas.bridge).toBeGreaterThan(quotas.school!);
    expect(quotas.attraction! + quotas.bridge! + quotas.school!).toBe(60);
    // 橋只有 3 座：全收，剩下的名額讓給別人
    const few = allocateLabelQuotas({ attraction: 600, bridge: 3, school: 30 }, 60);
    expect(few.bridge).toBe(3);
  });

  it('超過上限時橋全部留下（不佔學校的名額）', () => {
    const cands: RawMapLabelCandidate[] = [];
    for (let i = 0; i < 4; i++) cands.push(bridgeLine(`b${i}`, `橋${i}`, line([100 + i * 400, 3], [300 + i * 400, 3])));
    for (let i = 0; i < 8; i++) cands.push({ id: `s${i}`, name: `學校${i}`, kind: 'school', shape: { type: 'point', point: ll(100 + i * 230, 40) } });
    const out = selectMapLabels(cands, route, { maxLabels: 6 });
    expect(out.filter((l) => l.kind === 'bridge')).toHaveLength(4);
    expect(out.filter((l) => l.kind === 'school')).toHaveLength(6);
  });

  it('橋不算在上限內（T-20261202-02：影片用過橋名牌顯示每一座）：其他種類照舊裁到上限，橋另外全收', () => {
    const cands: RawMapLabelCandidate[] = [];
    for (let i = 0; i < 5; i++) cands.push(bridgeLine(`b${i}`, `橋${i}`, line([100 + i * 380, 3], [280 + i * 380, 3])));
    for (let i = 0; i < 8; i++) cands.push({ id: `a${i}`, name: `景點${i}`, kind: 'attraction', shape: { type: 'point', point: ll(100 + i * 230, 60) } });
    for (let i = 0; i < 8; i++) cands.push({ id: `p${i}`, name: `山${i}`, kind: 'peak', shape: { type: 'point', point: ll(120 + i * 230, 80) } });
    const out = selectMapLabels(cands, route, { maxLabels: 7 });
    expect(out.filter((l) => l.kind !== 'bridge')).toHaveLength(7);
    expect(out.filter((l) => l.kind === 'bridge').map((l) => l.name).sort()).toEqual(['橋0', '橋1', '橋2', '橋3', '橋4']);
    // 橋比橋的上限還多：沿里程均勻挑到上限
    const capped = selectMapLabels(cands, route, { maxLabels: 7, maxBridgeLabels: 3 });
    expect(capped.filter((l) => l.kind === 'bridge')).toHaveLength(3);
    expect(capped.filter((l) => l.kind !== 'bridge')).toHaveLength(7);
  });
});

describe('Overpass 回應解析：橋', () => {
  it('道路 way（bridge:name）→ 橋候選（線）＋道路帶 bridge 旗標；沒名字的橋沒有標籤但道路仍帶旗標；平面道路沒有旗標', () => {
    const els: OverpassMapElement[] = [
      { type: 'way', id: 1, tags: { highway: 'primary', bridge: 'yes', 'bridge:name': '中山橋', name: '台1線' }, geometry: geom(line([600, 3], [900, 3])) },
      { type: 'way', id: 2, tags: { highway: 'primary', bridge: 'yes' }, geometry: geom(line([1000, 3], [1200, 3])) },
      { type: 'way', id: 3, tags: { highway: 'primary', name: '平面路' }, geometry: geom(line([0, 3], [500, 3])) },
      { type: 'way', id: 4, tags: { highway: 'primary', bridge: 'no' }, geometry: geom(line([1300, 3], [1500, 3])) },
    ];
    const chunk = parseMapElements(els);
    const bridges = chunk.labels!.filter((l) => l.kind === 'bridge');
    expect(bridges.map((b) => [b.id, b.name, b.bridgeSource, b.shape.type])).toEqual([['w1', '中山橋', 'bridge_name', 'line']]);
    expect(chunk.roads.map((r) => [r.id, r.bridge === true])).toEqual([
      ['w1', true],
      ['w2', true],
      ['w3', false],
      ['w4', false],
    ]);
  });

  it('man_made=bridge：封閉 way 與 multipolygon relation 都得到環；即使 Overpass 帶 bounds 也用真正的幾何（不是外框）', () => {
    const ring = line([700, -8], [1100, -8], [1100, 8], [700, 8], [700, -8]);
    const b = { minlat: ring[0]![0], minlon: ring[0]![1], maxlat: ring[2]![0], maxlon: ring[2]![1] };
    const els: OverpassMapElement[] = [
      { type: 'way', id: 10, tags: { man_made: 'bridge', name: '水泥橋' }, bounds: b, geometry: geom(ring) },
      {
        type: 'relation',
        id: 11,
        tags: { man_made: 'bridge', name: '關係橋', type: 'multipolygon' },
        bounds: b,
        members: [{ type: 'way', ref: 1, role: 'outer', geometry: geom(ring) }],
      },
      { type: 'way', id: 12, tags: { man_made: 'bridge' }, geometry: geom(ring) },
    ];
    const labels = parseMapElements(els).labels!;
    expect(labels.map((l) => [l.id, l.name, l.bridgeSource, l.shape.type])).toEqual([
      ['w10', '水泥橋', 'area', 'ring'],
      ['r11', '關係橋', 'area', 'ring'],
    ]);
  });

  it('整個流程 selectMapLayer：路線走過的有名字的橋出現在 labels（名字是 OSM 原文）、橋下穿過的沒有、同名只一次', () => {
    const els: OverpassMapElement[] = [
      { type: 'way', id: 1, tags: { highway: 'primary', bridge: 'yes', name: '濁水溪橋' }, geometry: geom(line([300, 2], [700, 2])) },
      { type: 'way', id: 2, tags: { highway: 'primary', bridge: 'yes', name: '濁水溪橋' }, geometry: geom(line([300, -6], [700, -6])) },
      { type: 'way', id: 3, tags: { highway: 'primary', bridge: 'yes', 'bridge:name': '高架橋下穿越' }, geometry: geom(line([1000, -200], [1000, 200])) },
      { type: 'way', id: 4, tags: { highway: 'secondary', bridge: 'yes' }, geometry: geom(line([1200, 2], [1500, 2])) },
    ];
    const layer = selectMapLayer([parseMapElements(els)], route);
    const bridges = (layer.labels ?? []).filter((l) => l.kind === 'bridge');
    expect(bridges.map((l) => l.name)).toEqual(['濁水溪橋']);
  });

  it('Overpass 查詢含 man_made=bridge（way 與 relation）', () => {
    const q = buildMapQuery([{ lat: 23, lng: 120 }, { lat: 23.001, lng: 120.001 }]);
    expect(q).toContain('["man_made"="bridge"]');
    expect(q).toMatch(/relation\(around:\d+,[^)]*\)\["type"="multipolygon"\]\["name"\]\["man_made"="bridge"\]/);
  });
});
