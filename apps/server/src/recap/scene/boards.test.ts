import { describe, expect, it } from 'vitest';
import type { RouteMarker, RoutePoint } from '@cgel/shared';
import type { EffortSample } from '../effort.js';
import {
  computeEnduranceBoard,
  computeMarkerBoards,
  computePowerBoards,
  enduranceMs,
  hasOnRouteKomMarker,
  smoothCentered,
  type BoardRider,
} from './boards.js';

const T0 = 1_800_000_000_000;
const mk = (watts: (sec: number) => number, secs: number, estimated = false): EffortSample[] =>
  Array.from({ length: secs }, (_, i) => ({
    t: T0 + i * 1000,
    powerW: watts(i),
    powerEstimated: estimated,
    speedKph: 25,
    routeDistM: i * 7,
    riddenM: i * 7,
    eleM: null,
  }));

describe('功率榜', () => {
  const riders: BoardRider[] = [
    { riderId: 'hi', shareMetrics: true, samples: mk(() => 300, 1300) },
    { riderId: 'est', shareMetrics: true, samples: mk(() => 250, 1300, true) },
    { riderId: 'secret', shareMetrics: false, samples: mk(() => 500, 1300) },
    { riderId: 'short', shareMetrics: true, samples: mk(() => 400, 100) },
  ];
  it('shareMetrics false 不列；估算標 estimated；不夠長的視窗不列；由高到低', () => {
    const boards = computePowerBoards(riders);
    expect(boards.map((b) => b.windowS)).toEqual([60, 300, 600, 1200]);
    const b60 = boards[0]!;
    expect(b60.entries.map((e) => e.riderId)).toEqual(['short', 'hi', 'est']);
    expect(b60.entries.find((e) => e.riderId === 'est')!.estimated).toBe(true);
    expect(b60.entries.find((e) => e.riderId === 'hi')!.estimated).toBe(false);
    for (const b of boards) expect(b.entries.some((e) => e.riderId === 'secret')).toBe(false);
    expect(boards[3]!.entries.map((e) => e.riderId)).toEqual(['hi', 'est']);
  });
  it('每榜最多 5 名', () => {
    const many = Array.from({ length: 9 }, (_, i): BoardRider => ({ riderId: `r${i}`, shareMetrics: true, samples: mk(() => 200 + i, 100) }));
    expect(computePowerBoards(many)[0]!.entries).toHaveLength(5);
  });
});

describe('功率榜「估」只看最佳視窗（T-29-11）', () => {
  // Karoo 功率計量測的車手，整場只有 2 秒是估算值（11/27 實測：1071 筆裡 2 筆）
  const mostlyMeter = (estimatedAt: number[]): EffortSample[] =>
    mk((s) => 300, 1300).map((x, i) => (estimatedAt.includes(i) ? { ...x, powerEstimated: true } : x));

  it('估算秒數不在最佳視窗內：不標估', () => {
    // 最佳視窗是 300 W 的那一段；100 W 的前 10 秒是估算值，不會被選為最佳視窗
    const samples: EffortSample[] = [
      ...mk(() => 100, 10, true),
      ...mk(() => 300, 1300).map((s) => ({ ...s, t: s.t + 10_000 })),
    ];
    const board = computePowerBoards([{ riderId: 'karoo', shareMetrics: true, samples }]);
    for (const b of board) expect(b.entries[0]!.estimated).toBe(false);
  });

  it('最佳視窗裡有估算秒數：標估', () => {
    const board = computePowerBoards([{ riderId: 'x', shareMetrics: true, samples: mostlyMeter(Array.from({ length: 65 }, (_, i) => i * 20)) }]);
    // 每 20 秒就有 1 秒估算值：每個 60 秒視窗都含估算值
    expect(board[0]!.entries[0]!.estimated).toBe(true);
  });

  it('兩個視窗平手時優先採用全是量測值的', () => {
    // 前後兩段同樣是 300 W，前一段含估算值、後一段全是量測值
    const samples: EffortSample[] = [
      ...mk(() => 300, 100).map((s, i) => (i === 5 ? { ...s, powerEstimated: true } : s)),
      ...mk(() => 100, 40),
      ...mk(() => 300, 100).map((s) => ({ ...s, t: s.t + 1000_000 })),
    ];
    const board = computePowerBoards([{ riderId: 'x', shareMetrics: true, samples }]);
    expect(board[0]!.entries[0]!.watts).toBe(300);
    expect(board[0]!.entries[0]!.estimated).toBe(false);
  });

  it('耐力榜也一樣：維持期間與 CP20 都沒用到估算值就不標', () => {
    const samples: EffortSample[] = [...mk(() => 100, 10, true), ...mk(() => 300, 1500).map((s) => ({ ...s, t: s.t + 10_000 }))];
    const board = computeEnduranceBoard([{ riderId: 'karoo', shareMetrics: true, samples }]);
    expect(board.entries[0]!.estimated).toBe(false);
  });
});

describe('耐力榜', () => {
  it('平滑後維持在 CP20 以上的最長連續時間；一秒掉下來不斷', () => {
    // 0–600 s 300 W、600–900 s 200 W（掉下來）、900–2000 s 300 W，其中 1400 秒有 1 秒掉到 100 W
    const samples = mk((s) => (s >= 600 && s < 900 ? 200 : s === 1400 ? 100 : 300), 2000);
    const ms = enduranceMs(samples)!;
    // 1 秒的掉落不會把 900 秒之後的連續段切成兩半（沒有平滑會是約 500 秒）
    expect(ms).toBeGreaterThanOrEqual(1050_000);
    expect(ms).toBeLessThanOrEqual(1110_000);
  });
  it('沒有 CP20 的人不列；shareMetrics false 不列；斷訊切段', () => {
    const riders: BoardRider[] = [
      { riderId: 'a', shareMetrics: true, samples: mk(() => 200, 1500) },
      { riderId: 'short', shareMetrics: true, samples: mk(() => 200, 600) },
      { riderId: 'p', shareMetrics: false, samples: mk(() => 200, 1500) },
    ];
    const board = computeEnduranceBoard(riders);
    expect(board.entries.map((e) => e.riderId)).toEqual(['a']);
    expect(board.entries[0]!.durationMs).toBe(1500_000);
    const gap = [...mk(() => 200, 800), ...mk(() => 200, 800).map((s) => ({ ...s, t: s.t + 2000_000 }))];
    expect(enduranceMs(gap)).toBeNull();
  });
  it('smoothCentered', () => {
    expect(smoothCentered([0, 0, 30, 0, 0], 2)[2]).toBeCloseTo(10);
  });
});

describe('登山王／衝刺站點榜 computeMarkerBoards', () => {
  const mLngAt24 = 111_320 * Math.cos((24 * Math.PI) / 180);
  // 往北 5 km，每 100 m 一點
  const routePts: RoutePoint[] = Array.from({ length: 51 }, (_, i) => ({
    lat: 24 + (i * 100) / 111_320,
    lng: 121,
    eleM: 50 + i * 4,
    distM: i * 100,
    gradePct: 4,
  }));

  it('依里程排序、忽略 >200m 離線站點、空白名稱自動編號、同取樣格到達內插、截斷後軌跡不列入', () => {
    const markers: RouteMarker[] = [
      // 放在 3000 m，名稱空白 → 依里程排序後是第 2 個 kom → 「登山王 2」
      { id: 'kom-2', kind: 'kom', name: '   ', lat: 24 + 3000 / 111_320, lng: 121 },
      // 放在 1500 m，離路線東側 180 m（<= 200 m，仍在路線上），車手在道路中心騎過仍應命中
      { id: 'sp-1', kind: 'sprint', name: '', lat: 24 + 1500 / 111_320, lng: 121 + 180 / mLngAt24 },
      // 放在 1000 m，自訂名稱
      { id: 'kom-1', kind: 'kom', name: '大坑 5 號步道口', lat: 24 + 1000 / 111_320, lng: 121 },
      // 離路線 240 m（> 200 m）→ 忽略不出榜
      { id: 'off-1', kind: 'kom', name: '偏離點', lat: 24 + 2000 / 111_320, lng: 121 + 240 / mLngAt24 },
    ];

    // 1000 m 站點的門檻是 950 m；fast 與 slow 都在 t = T0 + 5000 首次 >= 950 m，但 fast 前一點較近（945 vs 910）
    const tracks = [
      {
        riderId: 'slow',
        points: [
          { t: T0, lat: 24 + 910 / 111_320, lng: 121, distM: 910 },
          { t: T0 + 5000, lat: 24 + 960 / 111_320, lng: 121, distM: 960 },
          { t: T0 + 40_000, lat: 24 + 1510 / 111_320, lng: 121, distM: 1510 },
          { t: T0 + 120_000, lat: 24 + 3010 / 111_320, lng: 121, distM: 3010 },
        ],
      },
      {
        riderId: 'fast',
        points: [
          { t: T0, lat: 24 + 945 / 111_320, lng: 121, distM: 945 },
          { t: T0 + 5000, lat: 24 + 960 / 111_320, lng: 121, distM: 960 },
          { t: T0 + 35_000, lat: 24 + 1505 / 111_320, lng: 121, distM: 1505 },
          { t: T0 + 100_000, lat: 24 + 3005 / 111_320, lng: 121, distM: 3005 },
        ],
      },
      {
        // 截斷後只剩 800 m 前的軌跡：三個站點都不應列入
        riderId: 'cut-rider',
        points: [
          { t: T0, lat: 24 + 400 / 111_320, lng: 121, distM: 400 },
          { t: T0 + 5000, lat: 24 + 800 / 111_320, lng: 121, distM: 800 },
        ],
      },
    ];

    const boards = computeMarkerBoards(routePts, markers, tracks);
    expect(boards.map((b) => ({ id: b.markerId, kind: b.kind, name: b.name }))).toEqual([
      { id: 'kom-1', kind: 'kom', name: '大坑 5 號步道口' },
      { id: 'sp-1', kind: 'sprint', name: '衝刺 1' },
      { id: 'kom-2', kind: 'kom', name: '登山王 2' },
    ]);
    expect(hasOnRouteKomMarker(boards)).toBe(true);

    // 第 1 站：內插後 fast 比 slow 早到
    expect(boards[0]!.entries.map((e) => e.riderId)).toEqual(['fast', 'slow']);
    expect(boards[0]!.entries[0]!.reachedAt).toBeLessThan(boards[0]!.entries[1]!.reachedAt);
    // 180m 路旁衝刺站點仍能正確匹配道路上的車手
    expect(boards[1]!.entries.map((e) => e.riderId)).toEqual(['fast', 'slow']);
    expect(boards[2]!.entries.map((e) => e.riderId)).toEqual(['fast', 'slow']);
    for (const b of boards) {
      expect(b.entries.some((e) => e.riderId === 'cut-rider')).toBe(false);
    }
  });

  it('只有衝刺站點時 hasOnRouteKomMarker 為 false', () => {
    const boards = computeMarkerBoards(
      routePts,
      [{ id: 's1', kind: 'sprint', name: '衝刺終點', lat: 24 + 1000 / 111_320, lng: 121 }],
      [],
    );
    expect(boards).toHaveLength(1);
    expect(hasOnRouteKomMarker(boards)).toBe(false);
  });
});
