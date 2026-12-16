import { describe, expect, it } from 'vitest';
import {
  decodeFit,
  encodeFitCourse,
  FIT_COURSE_POINT_NAME_MAX_BYTES,
  FIT_COURSE_POINT_TYPE,
  fitCrc,
} from './fit.js';
import {
  detectRouteFormat,
  parseGpx,
  parseGpxWaypoints,
  parseRouteFile,
  parseTcx,
  POI_CATEGORY_COURSE_POINT_TYPE,
  routeToFit,
  routeToGpx,
  routeToTcx,
  type ExportableRoute,
  type RouteCoursePoint,
  type RouteFileFormat,
} from './routeFiles.js';
import { buildRoutePoints, ELEVATION_HYSTERESIS_M, routeStats } from './routeStats.js';
import { utf8Encode } from './text.js';

function sampleRoute(withEle = true): ExportableRoute {
  const raw = Array.from({ length: 120 }, (_, i) => ({
    lat: 23.966 + i * 0.0009,
    lng: 120.968 + Math.sin(i / 10) * 0.002,
    eleM: withEle ? (i === 60 ? null : 450 + i * 3.3) : null,
  }));
  const points = buildRoutePoints(raw);
  const stats = routeStats(points);
  return {
    name: '埔里 <武嶺> & 測試',
    points,
    waypoints: [
      { lat: raw[0]!.lat, lng: raw[0]!.lng, name: '埔里' },
      { lat: raw[50]!.lat + 0.0001, lng: raw[50]!.lng },
      { lat: raw[119]!.lat, lng: raw[119]!.lng, name: '武嶺' },
    ],
    distanceM: stats.distanceM,
    ascentM: stats.ascentM,
    descentM: stats.descentM,
    createdAt: Date.UTC(2026, 10, 15, 0, 0, 0),
  };
}

const encoders: Record<RouteFileFormat, (r: ExportableRoute) => Uint8Array> = {
  gpx: (r) => utf8Encode(routeToGpx(r)),
  tcx: (r) => utf8Encode(routeToTcx(r)),
  fit: (r) => routeToFit(r),
};

describe('route file round trip', () => {
  for (const format of ['gpx', 'tcx', 'fit'] as const) {
    it(`${format}: export then import keeps coordinates, elevation and distance`, () => {
      const route = sampleRoute();
      const bytes = encoders[format](route);
      expect(detectRouteFormat('x', bytes)).toBe(format);
      const parsed = parseRouteFile(format, bytes);
      expect(parsed.points).toHaveLength(route.points.length);
      parsed.points.forEach((p, i) => {
        const o = route.points[i]!;
        expect(p.lat).toBeCloseTo(o.lat, 5);
        expect(p.lng).toBeCloseTo(o.lng, 5);
        if (o.eleM == null) expect(p.eleM).toBeNull();
        else expect(p.eleM).toBeCloseTo(o.eleM, 0);
      });
      const rebuilt = buildRoutePoints(parsed.points);
      expect(Math.abs(rebuilt.at(-1)!.distM - route.distanceM)).toBeLessThan(2);
      const stats = routeStats(rebuilt);
      // FIT 的海拔解析度是 0.2 m，可能讓遲滯門檻在相鄰的點才觸發，爬升差距最多一個門檻
      expect(Math.abs(stats.ascentM - route.ascentM)).toBeLessThanOrEqual(ELEVATION_HYSTERESIS_M);
      if (format === 'tcx') expect(parsed.name).toBe('埔里 <武嶺> & 測試'.slice(0, 15));
      else expect(parsed.name).toBe('埔里 <武嶺> & 測試');
    });

    it(`${format}: a route without elevation stays without elevation`, () => {
      const bytes = encoders[format](sampleRoute(false));
      const parsed = parseRouteFile(format, bytes);
      expect(parsed.points.every((p) => p.eleM === null)).toBe(true);
    });
  }

  it('gpx writes start, via and end waypoints', () => {
    const gpx = routeToGpx(sampleRoute());
    const wpts = gpx.match(/<wpt /g) ?? [];
    expect(wpts).toHaveLength(3);
    expect(gpx).toContain('<name>埔里</name>');
    expect(gpx).toContain('<name>途經點 1</name>');
    expect(gpx).toContain('<name>武嶺</name>');
    expect(gpx).not.toMatch(/<ele>(NaN|null|undefined)/);
  });
});

describe('parsers', () => {
  it('reads GPX with namespaces, single quotes, rtept fallback and entities', () => {
    const xml = `<?xml version="1.0"?><gpx:gpx xmlns:gpx="http://www.topografix.com/GPX/1/1">
      <gpx:rte><gpx:name>A &amp; B</gpx:name>
      <gpx:rtept lon='121.1' lat='24.1'><gpx:ele>12.5</gpx:ele></gpx:rtept>
      <gpx:rtept lat="24.2" lon="121.2"/></gpx:rte></gpx:gpx>`;
    const r = parseGpx(xml);
    expect(r.name).toBe('A & B');
    expect(r.points).toEqual([
      { lat: 24.1, lng: 121.1, eleM: 12.5 },
      { lat: 24.2, lng: 121.2, eleM: null },
    ]);
  });

  it('reads TCX activities and skips trackpoints without position', () => {
    const xml = `<TrainingCenterDatabase><Activities><Activity><Lap><Track>
      <Trackpoint><Time>t</Time><HeartRateBpm><Value>120</Value></HeartRateBpm></Trackpoint>
      <Trackpoint><Position><LatitudeDegrees>24</LatitudeDegrees><LongitudeDegrees>121</LongitudeDegrees></Position><AltitudeMeters>5</AltitudeMeters></Trackpoint>
      <Trackpoint><Position><LatitudeDegrees>24.1</LatitudeDegrees><LongitudeDegrees>121</LongitudeDegrees></Position></Trackpoint>
      </Track></Lap></Activity></Activities></TrainingCenterDatabase>`;
    const r = parseTcx(xml);
    expect(r.name).toBeNull();
    expect(r.points).toEqual([
      { lat: 24, lng: 121, eleM: 5 },
      { lat: 24.1, lng: 121, eleM: null },
    ]);
  });

  it('rejects files without enough points', () => {
    expect(() => parseRouteFile('gpx', utf8Encode('<gpx></gpx>'))).toThrow(/軌跡點/);
    expect(() => parseRouteFile('tcx', utf8Encode('<html/>'))).toThrow(/TCX/);
  });
});

describe('fit codec', () => {
  it('writes a valid header and file CRC', () => {
    const bytes = routeToFit(sampleRoute());
    expect(bytes[0]).toBe(14);
    expect(String.fromCharCode(...bytes.subarray(8, 12))).toBe('.FIT');
    const dv = new DataView(bytes.buffer, bytes.byteOffset);
    expect(dv.getUint16(12, true)).toBe(fitCrc(bytes, 0, 12));
    expect(fitCrc(bytes)).toBe(0); // 含結尾 CRC 的整檔 CRC 為 0
    expect(dv.getUint32(4, true)).toBe(bytes.length - 16);
  });

  it('rejects a corrupted file', () => {
    const bytes = routeToFit(sampleRoute());
    bytes[100] = bytes[100]! ^ 0xff;
    expect(() => decodeFit(bytes)).toThrow(/CRC/);
  });

  it('truncates long names on a UTF-8 boundary', () => {
    const bytes = encodeFitCourse({
      name: '很'.repeat(40),
      points: [
        { lat: 24, lng: 121, eleM: 1, distM: 0 },
        { lat: 24.001, lng: 121, eleM: 2, distM: 111 },
      ],
      marks: [],
      ascentM: 1,
      descentM: 0,
      startTime: Date.UTC(2026, 0, 1),
      paceMps: 5,
    });
    expect(decodeFit(bytes).name).toBe('很'.repeat(21));
  });
});

describe('coursePoints export (GPX & FIT)', () => {
  const sampleCoursePoints = (route: ExportableRoute): RouteCoursePoint[] => [
    // 刻意不依里程排序，驗證匯出會依里程排序
    {
      lat: route.points[90]!.lat,
      lng: route.points[90]!.lng,
      distM: route.points[90]!.distM,
      name: '廁所',
      type: POI_CATEGORY_COURSE_POINT_TYPE.toilet,
    },
    {
      lat: route.points[20]!.lat,
      lng: route.points[20]!.lng,
      distM: route.points[20]!.distM,
      name: '7-11 風櫃嘴門市',
      type: POI_CATEGORY_COURSE_POINT_TYPE.convenience,
      note: '24 小時營業',
    },
    {
      lat: route.points[40]!.lat,
      lng: route.points[40]!.lng,
      distM: route.points[40]!.distM,
      name: '中油 & 補給 <站>',
      type: POI_CATEGORY_COURSE_POINT_TYPE.fuel,
    },
    {
      lat: route.points[70]!.lat,
      lng: route.points[70]!.lng,
      distM: route.points[70]!.distM,
      name: '超長名稱'.repeat(6),
      type: POI_CATEGORY_COURSE_POINT_TYPE.favorite,
      note: '人氣豆花',
    },
  ];

  it('maps all PoiCategory values to official FIT SDK course_point types', () => {
    expect(FIT_COURSE_POINT_TYPE[POI_CATEGORY_COURSE_POINT_TYPE.convenience]).toBe(48); // store
    expect(FIT_COURSE_POINT_TYPE[POI_CATEGORY_COURSE_POINT_TYPE.fuel]).toBe(0); // generic
    expect(FIT_COURSE_POINT_TYPE[POI_CATEGORY_COURSE_POINT_TYPE.water]).toBe(3); // water
    expect(FIT_COURSE_POINT_TYPE[POI_CATEGORY_COURSE_POINT_TYPE.toilet]).toBe(39); // toilet
    expect(FIT_COURSE_POINT_TYPE[POI_CATEGORY_COURSE_POINT_TYPE.bike_shop]).toBe(31); // service
    expect(FIT_COURSE_POINT_TYPE[POI_CATEGORY_COURSE_POINT_TYPE.police]).toBe(0); // generic
    expect(FIT_COURSE_POINT_TYPE[POI_CATEGORY_COURSE_POINT_TYPE.train_station]).toBe(51); // transport
    expect(FIT_COURSE_POINT_TYPE[POI_CATEGORY_COURSE_POINT_TYPE.favorite]).toBe(4); // food
  });

  it('gpx appends coursePoints as <wpt> sorted by distM with escaped text', () => {
    const base = sampleRoute();
    const gpx = routeToGpx({ ...base, coursePoints: sampleCoursePoints(base) });
    const wpts = parseGpxWaypoints(gpx);
    // 3 routeMarks (start, via, end) + 4 coursePoints
    expect(wpts).toHaveLength(7);

    const poiWpts = wpts.slice(3);
    expect(poiWpts[0]).toMatchObject({
      name: '7-11 風櫃嘴門市',
      desc: '24 小時營業',
      sym: 'Convenience Store',
      type: 'store',
    });
    expect(poiWpts[0]!.lat).toBeCloseTo(base.points[20]!.lat, 5);
    expect(poiWpts[0]!.lng).toBeCloseTo(base.points[20]!.lng, 5);
    expect(poiWpts[1]).toMatchObject({
      name: '中油 & 補給 <站>',
      desc: null,
      type: 'generic',
    });
    expect(poiWpts[2]).toMatchObject({
      desc: '人氣豆花',
      type: 'food',
    });
    expect(poiWpts[3]).toMatchObject({
      name: '廁所',
      sym: 'Restroom',
      type: 'toilet',
    });
  });

  it('fit writes coursePoints sorted by distance with official types and UTF-8 truncated names', () => {
    const base = sampleRoute();
    const cps = sampleCoursePoints(base);
    const bytes = routeToFit({ ...base, coursePoints: cps });
    expect(fitCrc(bytes)).toBe(0);

    const decoded = decodeFit(bytes);
    // 3 routeMarks (start, via, end) + 4 coursePoints
    expect(decoded.coursePoints).toHaveLength(7);

    // 所有 course_point 依 distance 由小到大排列
    for (let i = 1; i < decoded.coursePoints.length; i++) {
      expect(decoded.coursePoints[i]!.distM!).toBeGreaterThanOrEqual(decoded.coursePoints[i - 1]!.distM!);
    }

    const seven = decoded.coursePoints.find((p) => p.name === '7-11 風櫃嘴門市');
    expect(seven).toBeDefined();
    expect(seven!.type).toBe(FIT_COURSE_POINT_TYPE.store);
    expect(seven!.distM!).toBeCloseTo(base.points[20]!.distM, 1);
    expect(seven!.lat).toBeCloseTo(base.points[20]!.lat, 5);
    expect(seven!.lng).toBeCloseTo(base.points[20]!.lng, 5);

    const toilet = decoded.coursePoints.find((p) => p.name === '廁所');
    expect(toilet).toBeDefined();
    expect(toilet!.type).toBe(FIT_COURSE_POINT_TYPE.toilet);
    expect(toilet!.distM!).toBeCloseTo(base.points[90]!.distM, 1);

    const fav = decoded.coursePoints.find((p) => p.type === FIT_COURSE_POINT_TYPE.food);
    expect(fav).toBeDefined();
    expect(utf8Encode(fav!.name).length + 1).toBeLessThanOrEqual(FIT_COURSE_POINT_NAME_MAX_BYTES);
    expect(fav!.name).not.toContain('\uFFFD');
    expect(fav!.name).toBe('超長名稱超長名稱超長');
  });
});
