import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import {
  ROUTE_MARKERS_MAX,
  type RouteMarker,
  type RoutePoint,
  type RouteRoadLabelsResponse,
} from '@cgel/shared';
import { ClimbDetectPanel } from './ClimbDetectPanel.js';
import {
  buildClimbCandidates,
  buildClimbMarkerInputs,
  snapPointToRoute,
} from './climbUi.js';
import { addMarkers, initHistory, moveMarker, projectMarkers, pushHistory, redo, undo } from './history.js';

function makeTwoClimbRoute(): RoutePoint[] {
  // 第一段爬升 0..1 km（較小），第二段下坡 1..2 km，第三段爬升 2..5 km（較大）
  const elevations = [
    100, 130, 160, 190, 220, 250, // 0..1000 m (+150 m)
    210, 170, 140, 120, 100, // 1200..2000 m
    140, 180, 220, 260, 300, 340, 380, 420, 460, 500, // 2200..4000 m (+400 m)
  ];
  return elevations.map((eleM, i) => ({
    lat: 24 + i * 0.002,
    lng: 121 + (i % 2 === 0 ? 0 : 0.0002),
    eleM,
    distM: i * 200,
    gradePct: 0,
  }));
}

describe('climbUi & drag snap', () => {
  it('sorts climbs by score, resolves road names from roadLabels, and unchecks climbs with nearby marker', () => {
    const points = makeTwoClimbRoute();
    const roadLabels: RouteRoadLabelsResponse = {
      roads: [
        { startDistM: 3800, endDistM: 4200, name: '新中橫公路', ref: '台21線', roadClass: 'provincial' },
      ],
      areas: [],
      sources: [],
    };
    // 在第一段（小坡，頂點 1000 m）附近 100 m 放一個已有登山王站點
    const existingMarkers: RouteMarker[] = [
      { id: 'mk-existing', kind: 'kom', name: '舊站點', lat: points[5]!.lat, lng: points[5]!.lng, distM: 950 },
    ];

    const summary = buildClimbCandidates(points, existingMarkers, roadLabels);
    expect(summary.candidates).toHaveLength(2);
    // 分級分數較高的第二段排在第一筆
    expect(summary.candidates[0]!.climb.summitKm).toBeCloseTo(4.0, 1);
    expect(summary.candidates[0]!.roadName).toBe('台21線 新中橫公路');
    expect(summary.candidates[0]!.alreadyMarked).toBe(false);

    expect(summary.candidates[1]!.climb.summitKm).toBeCloseTo(1.0, 1);
    expect(summary.candidates[1]!.roadName).toBe('');
    expect(summary.candidates[1]!.alreadyMarked).toBe(true);

    // 預設只勾選還沒設站點的大坡
    expect(summary.defaultSelectedKeys).toEqual([summary.candidates[0]!.key]);
  });

  it('batch inserts selected climb markers with road or fallback names and supports single-step undo/redo', () => {
    const points = makeTwoClimbRoute();
    const roadLabels: RouteRoadLabelsResponse = {
      roads: [
        { startDistM: 3800, endDistM: 4200, name: '中正路', ref: null, roadClass: 'local' },
      ],
      areas: [],
      sources: [],
    };
    const summary = buildClimbCandidates(points, [], roadLabels);
    let seq = 0;
    const inputs = buildClimbMarkerInputs([], summary.candidates, () => `mk-${++seq}`);
    expect(inputs.map((m) => m.name)).toEqual(['中正路', '爬坡 1']);

    let h = initHistory({ waypoints: [], profile: 'fastbike', plan: null, markers: [] });
    h = pushHistory(h, { ...h.present, markers: addMarkers(h.present.markers ?? [], inputs) });
    expect(h.present.markers).toHaveLength(2);

    h = undo(h);
    expect(h.present.markers).toHaveLength(0);

    h = redo(h);
    expect(h.present.markers).toHaveLength(2);
    expect(h.present.markers!.map((m) => m.name)).toEqual(['中正路', '爬坡 1']);
  });

  it('snaps dragged markers back onto the route even from >200 m away', () => {
    const points: RoutePoint[] = [
      { lat: 24.0, lng: 121.0, eleM: 100, distM: 0, gradePct: 0 },
      { lat: 24.01, lng: 121.0, eleM: 150, distM: 1113.2, gradePct: 4.5 },
    ];
    // 往東偏離約 500 公尺拖曳（超過 200 m 門檻）
    const snapped = snapPointToRoute(points, { lat: 24.005, lng: 121.005 });
    expect(snapped).not.toBeNull();
    expect(snapped!.lng).toBeCloseTo(121.0, 5);
    expect(snapped!.lat).toBeCloseTo(24.005, 5);

    const moved = projectMarkers(points, moveMarker([{ id: 'm1', kind: 'kom', name: '登1', lat: 24.0, lng: 121.0 }], 'm1', snapped!));
    expect(moved[0]!.distM).not.toBeNull();
    expect(moved[0]!.distM!).toBeGreaterThan(500);
  });

  it('renders ClimbDetectPanel with nearby marker tag, partial elevation warning, and limit lock at 10 markers', () => {
    const points = makeTwoClimbRoute();
    // 把中間某段設為缺海拔，測試部分無海拔警示
    const partialPoints = points.map((p, i) => (i === 7 ? { ...p, eleM: null } : p));
    const tenMarkers: RouteMarker[] = Array.from({ length: ROUTE_MARKERS_MAX }, (_, i) => ({
      id: `m-${i}`,
      kind: 'kom',
      name: `站 ${i + 1}`,
      lat: points[5]!.lat,
      lng: points[5]!.lng,
      distM: i === 0 ? 1000 : 100,
    }));

    const html = renderToStaticMarkup(
      <ClimbDetectPanel
        points={partialPoints}
        markers={tenMarkers}
        roadLabels={null}
        busy={false}
        onHoverClimb={vi.fn()}
        onAddSelected={vi.fn()}
        onManualPlace={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    expect(html).toContain('自動偵測爬坡');
    expect(html).toContain('部分路段無海拔資料');
    expect(html).toContain('已達每條路線最多 10 個站點上限');
    expect(html).toContain('已設站點');
    expect(html).toContain('在地圖上手動放置');
    expect(html).toContain('disabled=""');
  });
});
