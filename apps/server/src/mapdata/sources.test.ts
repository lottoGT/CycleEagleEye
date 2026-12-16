import { describe, expect, it } from 'vitest';
import { freewayCamera, parseCctvXml, tdxCamera, thbCamera, type TdxCctvRow } from './cctvSources.js';
import { firstJpeg } from './cctv.js';
import { buildQuery, normalizeBrand, parseOverpass, placeName } from './overpass.js';
import { fixture, TINY_JPEG } from './testing.js';
import { parseCwaStations, parseOpenMeteo, pickHour } from './weather.js';

describe('Overpass 解析', () => {
  const places = parseOverpass(fixture('overpass.json'));
  const byId = new Map(places.map((p) => [p.id, p]));

  it('對應分類、品牌、名稱與營業時間，略過不是補給點與沒有座標的', () => {
    expect(places).toHaveLength(8);
    expect(byId.get('osm-n1001')).toMatchObject({ category: 'convenience', brand: '7-ELEVEN', name: '7-ELEVEN 埔里門市', note: '24 小時營業' });
    expect(byId.get('osm-n1002')).toMatchObject({ brand: '全家' });
    expect(byId.get('osm-n1003')).toMatchObject({ brand: '萊爾富' });
    expect(byId.get('osm-n1007')).toMatchObject({ brand: 'OK' });
    expect(byId.get('osm-w2001')).toMatchObject({ category: 'fuel', brand: '中油', lat: 23.97201, note: '營業時間 06:00-22:00' });
    expect(byId.get('osm-n1004')).toMatchObject({ category: 'toilet', name: '廁所', brand: null });
    expect(byId.get('osm-n1005')).toMatchObject({ category: 'water' });
    expect(byId.get('osm-n1006')).toMatchObject({ category: 'bike_shop' });
    expect(byId.has('osm-n1008')).toBe(false);
    expect(byId.has('osm-r3001')).toBe(false);
  });

  it('remark 是 runtime error 時視為失敗（不能快取成這裡沒有店）', () => {
    expect(() => parseOverpass('{"elements":[],"remark":"runtime error: Query timed out in \\"query\\" at line 1"}')).toThrow(/逾時/);
    expect(() => parseOverpass('<html>busy</html>')).toThrow();
  });

  it('品牌正規化只看同類別的品牌', () => {
    expect(normalizeBrand('convenience', { name: '統一超商 霧社門市' })).toBe('7-ELEVEN');
    expect(normalizeBrand('fuel', { brand: 'Formosa Petrochemical' })).toBe('台塑');
    expect(normalizeBrand('convenience', { brand: '某某商店' })).toBe('某某商店');
    expect(normalizeBrand('toilet', { name: '7-ELEVEN 廁所' })).toBeNull();
  });

  it('placeName 帶出分店名，超商缺「門市」「店」時補上，加油站不補', () => {
    expect(placeName('convenience', '7-ELEVEN', { brand: '7-Eleven', branch: '沙田' })).toBe('7-ELEVEN 沙田門市');
    expect(placeName('convenience', '7-ELEVEN', { 'branch:zh': '沙田門市', name: '7-ELEVEN' })).toBe('7-ELEVEN 沙田門市');
    expect(placeName('convenience', '全家', { branch: '埔里中山店' })).toBe('全家 埔里中山店');
    expect(placeName('convenience', '7-ELEVEN', { name: '7-ELEVEN 埔里門市' })).toBe('7-ELEVEN 埔里門市');
    expect(placeName('convenience', '萊爾富', { brand: 'Hi-Life', name: '萊爾富' })).toBe('萊爾富');
    expect(placeName('convenience', '7-ELEVEN', { brand: '7-Eleven', name: '7-Eleven' })).toBe('7-ELEVEN');
    expect(placeName('convenience', '全家', {})).toBe('全家');
    expect(placeName('toilet', null, {})).toBe('廁所');
    expect(placeName('fuel', '中油', { branch: '沙鹿站' })).toBe('中油 沙鹿站');
  });

  it('警察局與火車站；捷運站不算火車站', () => {
    const el = (id: number, tags: Record<string, string>) => ({ type: 'node', id, lat: 24, lon: 121, tags });
    const json = JSON.stringify({
      elements: [
        el(1, { amenity: 'police', name: '埔里分局' }),
        el(2, { railway: 'station', name: '集集' }),
        el(3, { railway: 'halt', name: '龍泉' }),
        el(4, { railway: 'station', station: 'subway', name: '台北車站' }),
      ],
    });
    const got = new Map(parseOverpass(json).map((p) => [p.id, p.category]));
    expect(got.get('osm-n1')).toBe('police');
    expect(got.get('osm-n2')).toBe('train_station');
    expect(got.get('osm-n3')).toBe('train_station');
    expect(got.has('osm-n4')).toBe(false);
  });

  it('查詢依格子合併，每格七種設施', () => {
    const q = buildQuery([
      { key: 'a', south: 24, west: 121, north: 24.05, east: 121.05 },
      { key: 'b', south: 24.05, west: 121, north: 24.1, east: 121.05 },
    ]);
    expect(q).toMatch(/^\[out:json\]\[timeout:60\];\(/);
    expect(q.match(/nwr\[/g)).toHaveLength(14);
    expect(q).toContain('(24.05,121,24.1,121.05)');
    expect(q).toContain('out center tags');
  });
});

describe('CCTV 清單解析', () => {
  it('公路局：優先用 /snapshot 單張圖，串流當備援；台14甲武嶺亭有攝影機', () => {
    const cams = parseCctvXml(fixture('thb-cctv.xml')).map(thbCamera);
    const wuling = cams.find((c) => c?.id === 'thb-cctv-26-014a-031-001')!;
    expect(wuling).toMatchObject({
      name: '合歡山武嶺亭',
      road: '台14甲線 31K+500',
      provider: 'thb',
      frame: { kind: 'jpeg', url: 'https://cctv-ss04.thb.gov.tw/T14A-31K+500/snapshot' },
      fallback: { kind: 'mjpeg', url: 'https://cctv-ss04.thb.gov.tw/T14A-31K+500' },
      stream: { url: 'https://cctv-ss04.thb.gov.tw/T14A-31K+500' },
    });
    expect(wuling.lat).toBeCloseTo(24.137219);
    // 名稱去掉（順樁）
    expect(cams.find((c) => c?.id === 'thb-cctv-26-014a-006-001')?.name).toBe('清境農場仁愛鄉-仁和路清境國小前100M');
    // 只有單張圖、沒有串流網址時，stream 省略
    const rows = parseCctvXml(fixture('thb-cctv.xml'));
    const snapshotOnly = thbCamera({ ...rows[4]!, streamUrl: '' });
    expect(snapshotOnly?.frame.kind).toBe('jpeg');
    expect(snapshotOnly?.stream).toBeUndefined();
  });

  it('公路局：不認得的主機或 http 網址不收', () => {
    const rows = parseCctvXml(fixture('thb-cctv.xml'));
    const bad = rows.find((r) => r.cctvId === 'CCTV-BAD-HOST')!;
    expect(thbCamera(bad)).toBeNull();
  });

  it('國道：串流網址換成同一台主機的單張 JPEG 路徑，重組網址', () => {
    const cams = parseCctvXml(fixture('freeway-cctv.xml')).map(freewayCamera);
    expect(cams[0]).toMatchObject({
      id: 'fwy-cctvn-10002',
      provider: 'freeway',
      frame: { kind: 'jpeg', url: 'https://cctvn.freeway.gov.tw/abs2mjpg/jpg?camera=10002' },
      stream: { url: 'https://cctvn.freeway.gov.tw/abs2mjpg/bmjpg?camera=10002' },
    });
    expect(cams[0]!.name).toContain('國道1號');
    expect(cams[1]!.frame.url).toMatch(/^https:\/\/cctvs\.freeway\.gov\.tw\/live-view\/jpg\/image\.cgi\?camera=/);
    expect(cams[1]!.stream?.url).toBe('https://cctvs.freeway.gov.tw/live-view/mjpg/video.cgi?camera=373');
    // 多餘的查詢參數不會帶進重組後的 stream 網址
    const extraParam = freewayCamera({
      ...parseCctvXml(fixture('freeway-cctv.xml'))[0]!,
      streamUrl: 'https://cctvn.freeway.gov.tw/abs2mjpg/bmjpg?camera=10002&evil=1',
    });
    expect(extraParam?.stream?.url).toBe('https://cctvn.freeway.gov.tw/abs2mjpg/bmjpg?camera=10002');
    const evil = { ...parseCctvXml(fixture('freeway-cctv.xml'))[0]!, streamUrl: 'https://cctvn.freeway.gov.tw/abs2mjpg/bmjpg?camera=../x' };
    expect(freewayCamera(evil)).toBeNull();
  });

  it('TDX：只收實測會回 MJPEG 的主機', () => {
    const rows = (JSON.parse(fixture('tdx-taitung.json')) as { CCTVs: TdxCctvRow[] }).CCTVs;
    const cams = rows.map((r) => tdxCamera('TaitungCounty', r));
    expect(cams[0]).toMatchObject({ provider: 'tdx', frame: { kind: 'mjpeg' }, stream: { url: cams[0]!.frame.url } });
    expect(cams[0]!.frame.url).toMatch(/^https:\/\/trafficvideo\.ttcpb\.gov\.tw\/[0-9a-f]{8}$/);
    expect(cams[2]).toBeNull();
    // 主機對，但縣市不對也不收
    expect(tdxCamera('ChanghuaCounty', rows[0]!)).toBeNull();
  });
});

describe('firstJpeg', () => {
  const enc = (s: string) => new TextEncoder().encode(s);
  const join = (...parts: Uint8Array[]) => {
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let o = 0;
    for (const p of parts) {
      out.set(p, o);
      o += p.length;
    }
    return out;
  };

  it('有 Content-Length 時照長度切', () => {
    const buf = join(enc(`--B\r\nContent-Type: image/jpeg\r\nContent-Length: ${TINY_JPEG.length}\r\n\r\n`), TINY_JPEG, enc('\r\n--B\r\n'));
    expect(firstJpeg(buf)).toEqual(TINY_JPEG);
  });

  it('還沒收完時回 null', () => {
    const buf = join(enc(`--B\r\nContent-Length: ${TINY_JPEG.length}\r\n\r\n`), TINY_JPEG.subarray(0, 6));
    expect(firstJpeg(buf)).toBeNull();
  });

  it('沒有長度時找 EOI', () => {
    const buf = join(enc('--B\r\n\r\n'), TINY_JPEG, enc('--B'), TINY_JPEG);
    expect(firstJpeg(buf)).toEqual(TINY_JPEG);
    expect(firstJpeg(enc('<html>'))).toBeNull();
  });
});

describe('Open-Meteo 解析', () => {
  it('多個位置是陣列', () => {
    const series = parseOpenMeteo(fixture('open-meteo.json'));
    expect(series).toHaveLength(2);
    expect(series[0]!.time).toHaveLength(6);
    expect(series[0]!.wind_speed_10m.every((v) => v === null || typeof v === 'number')).toBe(true);
  });

  it('錯誤回應帶出原因', () => {
    expect(() => parseOpenMeteo('{"error":true,"reason":"Latitude must be in range"}')).toThrow(/Latitude/);
  });

  it('pickHour 取最近的整點，超出範圍回 null', () => {
    const s = parseOpenMeteo(fixture('open-meteo.json'))[0]!;
    const t0 = s.time[0]! * 1000;
    expect(pickHour(s, t0 + 20 * 60_000)).toBe(0);
    expect(pickHour(s, t0 + 40 * 60_000)).toBe(1);
    expect(pickHour(s, t0 - 2 * 3600_000)).toBeNull();
    expect(pickHour(s, t0 + 10 * 3600_000)).toBeNull();
  });
});

describe('CWA 測站解析', () => {
  const stations = parseCwaStations(
    [fixture('cwa-O-A0001-001.json'), fixture('cwa-O-A0003-001.json')],
    fixture('cwa-O-A0002-001.json'),
  );
  const byName = (n: string) => stations.filter((s) => s.name === n);

  it('用 WGS84 座標，-99 視為缺值', () => {
    const dayuling = byName('大禹嶺')[0]!;
    expect(dayuling.tempC).toBeNull();
    expect(dayuling.windSpeedMps).toBeNull();
    const kunyang = byName('昆陽')[0]!;
    expect(kunyang.lat).toBeCloseTo(24.121322);
    expect(kunyang.windSpeedMps).toBeGreaterThan(0);
    expect(kunyang.windFromDeg).not.toBeNull();
  });

  it('同一站在自動站與局屬站都有時只留一筆，雨量站依站號補上過去 1 小時雨量', () => {
    const hehuan = byName('合歡山');
    expect(hehuan).toHaveLength(1);
    expect(hehuan[0]!.precip1hMm).not.toBeNull();
  });

  it('只有雨量的測站也列出，沒有風與氣溫', () => {
    const rainOnly = byName('九份二山')[0]!;
    expect(rainOnly.tempC).toBeNull();
    expect(rainOnly.precip1hMm).toBe(0);
  });
});
