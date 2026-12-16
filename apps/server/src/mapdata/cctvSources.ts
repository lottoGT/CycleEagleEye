/**
 * CCTV 來源的解析：高速公路局（國道）與公路局（省道）的公開 XML（免金鑰、每天更新一次），
 * 以及 TDX 的縣市 CCTV（需要金鑰）。
 *
 * XML 解析與「只接受已知主機、以攝影機編號重組網址」的作法搬自上游 gods-eye-view 的
 * server/providers/cctv/taiwan.js（MIT，見 LICENSE.gods-eye-view），改寫成 TypeScript 並配合本專案的型別。
 * 公路局的 XML 現在多了 VideoImageURL（…/snapshot，直接回 JPEG），優先用它。
 */
import type { CctvCamera } from '@cgel/shared';

/** server 內部的攝影機：比 CctvCamera 多了來源網址（不送到前端） */
export interface CameraSource {
  id: string;
  name: string;
  road: string | null;
  lat: number;
  lng: number;
  provider: CctvCamera['provider'];
  /** jpeg：直接回單張圖；mjpeg：串流，取第一張 */
  frame: { kind: 'jpeg' | 'mjpeg'; url: string };
  /** 單張圖失敗時的備援（公路局的 /snapshot 失敗時改抓串流） */
  fallback?: { kind: 'mjpeg'; url: string };
  /** 即時 MJPEG 串流來源網址（已驗證並重組）；來源不支援即時串流時省略 */
  stream?: { url: string };
}

export const FREEWAY_CCTV_URL = 'https://tisvcloud.freeway.gov.tw/history/motc20/CCTV.xml';
export const THB_CCTV_URL = 'https://cctv-maintain.thb.gov.tw/opendataCCTVs.xml';

const XML_ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

function decodeXml(text: string): string {
  return text
    .replace(/&(?:(amp|lt|gt|quot|apos)|#(\d{1,7})|#x([0-9a-fA-F]{1,6}));/g, (_m, name: string, dec: string, hex: string) => {
      if (name) return XML_ENTITIES[name]!;
      const code = parseInt(dec ?? hex, dec ? 10 : 16);
      return Number.isInteger(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    })
    .trim();
}

function tag(block: string, name: string): string {
  const m = new RegExp(`<${name}>([^<]*)</${name}>`).exec(block);
  return m ? decodeXml(m[1]!) : '';
}

export interface CctvXmlRow {
  cctvId: string;
  streamUrl: string;
  imageUrl: string;
  lat: number;
  lng: number;
  roadName: string;
  direction: string;
  mile: string;
  description: string;
  sectionStart: string;
  sectionEnd: string;
}

/** 交通部 MOTC 2.0 的 CCTVList XML → 平面的列 */
export function parseCctvXml(xml: string): CctvXmlRow[] {
  const rows: CctvXmlRow[] = [];
  const blockRe = /<CCTV>([\s\S]*?)<\/CCTV>/g;
  let m: RegExpExecArray | null;
  while ((m = blockRe.exec(xml)) !== null) {
    const b = m[1]!;
    rows.push({
      cctvId: tag(b, 'CCTVID'),
      streamUrl: tag(b, 'VideoStreamURL'),
      imageUrl: tag(b, 'VideoImageURL'),
      lat: Number(tag(b, 'PositionLat')),
      lng: Number(tag(b, 'PositionLon')),
      roadName: tag(b, 'RoadName'),
      direction: tag(b, 'RoadDirection'),
      mile: tag(b, 'LocationMile'),
      description: tag(b, 'SurveillanceDescription'),
      sectionStart: tag(b, 'Start'),
      sectionEnd: tag(b, 'End'),
    });
  }
  return rows;
}

/** 台灣本島加上沿海一點範圍 */
const inTaiwan = (lat: number, lng: number) =>
  Number.isFinite(lat) && Number.isFinite(lng) && lat >= 21.8 && lat <= 25.4 && lng >= 119.9 && lng <= 122.1;

const DIRECTION: Record<string, string> = { N: '北向', S: '南向', E: '東向', W: '西向' };

function safeUrl(raw: string): URL | null {
  try {
    const u = new URL(raw);
    if (u.protocol !== 'https:' || u.username || u.password || u.hash) return null;
    return u;
  } catch {
    return null;
  }
}

// ───────────────────────── 高速公路局 ─────────────────────────

/** 國道攝影機公布的是 MJPEG 串流；同一台主機在旁邊的路徑提供單張 JPEG */
const FREEWAY_STREAM_TO_FRAME = new Map<string, [string, string]>([
  ['cctvn.freeway.gov.tw', ['/abs2mjpg/bmjpg', '/abs2mjpg/jpg']],
  ['cctvn5.freeway.gov.tw', ['/abs2mjpg/bmjpg', '/abs2mjpg/jpg']],
  ['cctvc.freeway.gov.tw', ['/abs2mjpg/bmjpg', '/abs2mjpg/jpg']],
  ['cctvs.freeway.gov.tw', ['/live-view/mjpg/video.cgi', '/live-view/jpg/image.cgi']],
]);

export function freewayCamera(row: CctvXmlRow): CameraSource | null {
  if (!inTaiwan(row.lat, row.lng)) return null;
  const u = safeUrl(row.streamUrl);
  if (!u || u.port) return null;
  const paths = FREEWAY_STREAM_TO_FRAME.get(u.hostname);
  if (!paths || u.pathname !== paths[0]) return null;
  const camera = u.searchParams.get('camera') ?? '';
  if (!/^[A-Za-z0-9-]{1,40}$/.test(camera)) return null;
  const host = u.hostname.split('.')[0]!;
  const road = [row.roadName, row.mile].filter(Boolean).join(' ') || null;
  const section = [row.sectionStart, row.sectionEnd].filter(Boolean).join('－');
  const name = [row.roadName, DIRECTION[row.direction] ?? '', row.mile, section ? `（${section}）` : '']
    .filter(Boolean)
    .join(' ')
    .trim();
  return {
    // CCTVID 偶有重複，穩定的鍵是主機加攝影機編號
    id: `fwy-${host}-${camera.toLowerCase()}`,
    name: (name || row.cctvId || `國道攝影機 ${camera}`).slice(0, 120),
    road,
    lat: row.lat,
    lng: row.lng,
    provider: 'freeway',
    // 重組網址，來源表裡多餘的查詢參數影響不了請求
    frame: { kind: 'jpeg', url: `https://${u.hostname}${paths[1]}?camera=${camera}` },
    stream: { url: `https://${u.hostname}${paths[0]}?camera=${camera}` },
  };
}

// ───────────────────────── 公路局 ─────────────────────────

const THB_HOST = /^cctv-ss0[1-9]\.thb\.gov\.tw$/;
const THB_PATH = /^\/[A-Za-z0-9._+~-]{1,100}$/;

function thbStreamUrl(raw: string): string | null {
  const u = safeUrl(raw);
  if (!u || (u.port && u.port !== '443') || u.search || !THB_HOST.test(u.hostname)) return null;
  if (!THB_PATH.test(u.pathname) || u.pathname.includes('..')) return null;
  return `https://${u.hostname}${u.pathname}`;
}

function thbImageUrl(raw: string): string | null {
  const u = safeUrl(raw);
  if (!u || (u.port && u.port !== '443') || u.search || !THB_HOST.test(u.hostname)) return null;
  const m = /^(\/[A-Za-z0-9._+~-]{1,100})\/snapshot$/.exec(u.pathname);
  if (!m || m[1]!.includes('..')) return null;
  return `https://${u.hostname}${u.pathname}`;
}

/** 去掉「(順樁)」「(逆樁)」這類里程樁方向的註記，名稱比較短 */
const tidyDescription = (s: string) => s.replace(/[（(](?:順|逆)樁?[）)]|[（(](?:順|逆)[）)]/g, '').trim();

export function thbCamera(row: CctvXmlRow): CameraSource | null {
  if (!inTaiwan(row.lat, row.lng)) return null;
  if (!/^[A-Za-z0-9-]{1,80}$/.test(row.cctvId)) return null;
  const stream = thbStreamUrl(row.streamUrl);
  const image = thbImageUrl(row.imageUrl);
  if (!stream && !image) return null;
  const road = [row.roadName, row.mile].filter(Boolean).join(' ') || null;
  const desc = tidyDescription(row.description);
  return {
    id: `thb-${row.cctvId.toLowerCase()}`,
    name: (desc || road || row.cctvId).slice(0, 120),
    road,
    lat: row.lat,
    lng: row.lng,
    provider: 'thb',
    frame: image ? { kind: 'jpeg', url: image } : { kind: 'mjpeg', url: stream! },
    ...(image && stream ? { fallback: { kind: 'mjpeg' as const, url: stream } } : {}),
    ...(stream ? { stream: { url: stream } } : {}),
  };
}

// ───────────────────────── TDX 縣市 ─────────────────────────

/**
 * TDX 的縣市 CCTV 大多是網頁播放器（HTML）或 HLS，伺服器拿不到單張畫面，所以只收實測過
 * 會直接回 MJPEG 的主機（2026-11-16 實測）。拿不到畫面的攝影機不列，免得面板一直顯示失敗。
 */
const TDX_FRAME_HOSTS: { city: string; match: (u: URL) => boolean }[] = [
  // 台東縣：https://trafficvideo.ttcpb.gov.tw/<8 碼>，MJPEG
  { city: 'TaitungCounty', match: (u) => u.hostname === 'trafficvideo.ttcpb.gov.tw' && /^\/[0-9a-f]{8}$/.test(u.pathname) && !u.search },
  // 彰化縣：GetJPEGStream，MJPEG
  {
    city: 'ChanghuaCounty',
    match: (u) =>
      u.hostname === 'changhuatc.chtraffic.gov.tw' && /^\/cctv\/\d{1,2}\/Interface\/Cameras\/GetJPEGStream$/.test(u.pathname),
  },
];

/** 要向 TDX 查的縣市，以及大概的範圍（路線沒經過就不查） */
export const TDX_CITIES: { city: string; south: number; west: number; north: number; east: number }[] = [
  { city: 'TaitungCounty', south: 22.2, west: 120.7, north: 23.5, east: 121.6 },
  { city: 'ChanghuaCounty', south: 23.75, west: 120.2, north: 24.25, east: 120.75 },
];

export interface TdxCctvRow {
  CCTVID?: string;
  VideoStreamURL?: string;
  VideoImageURL?: string;
  PositionLat?: number;
  PositionLon?: number;
  RoadName?: string;
  SurveillanceDescription?: string;
}

export function tdxCamera(city: string, row: TdxCctvRow): CameraSource | null {
  const lat = Number(row.PositionLat);
  const lng = Number(row.PositionLon);
  if (!inTaiwan(lat, lng)) return null;
  const id = String(row.CCTVID ?? '');
  if (!/^[A-Za-z0-9-]{1,40}$/.test(id)) return null;
  const u = safeUrl(String(row.VideoStreamURL ?? '').replace(/&amp;/g, '&'));
  if (!u || u.port) return null;
  const host = TDX_FRAME_HOSTS.find((h) => h.city === city && h.match(u));
  if (!host) return null;
  const road = row.RoadName?.trim() || null;
  return {
    id: `tdx-${city.toLowerCase()}-${id.toLowerCase()}`,
    name: (row.SurveillanceDescription?.trim() || road || id).slice(0, 120),
    road,
    lat,
    lng,
    provider: 'tdx',
    frame: { kind: 'mjpeg', url: u.href },
    stream: { url: u.href },
  };
}

/** 攝影機 id 只允許這些字元（出現在網址路徑裡） */
export const CAMERA_ID_RE = /^(?:fwy|thb|tdx)-[a-z0-9-]{1,100}$/;
