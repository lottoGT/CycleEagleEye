import { parseArgs } from 'node:util';

export type SupportRole = 'front' | 'sweep';

export interface OfflineWindow {
  raw: string;
  startMin: number;
  endMin: number;
}

export const help = `npx tsx scripts/fake-support/index.ts --role front|sweep (--invite <補給車邀請連結> | --server <網址> --event <活動ID>) [選項]
  --role front|sweep         必填。front=前方補給（領先+5~15km、停10~20分）；sweep=隊尾收容（隊尾-0.5~2km、不超車）
  --invite <補給車邀請連結>   使用既有補給車邀請連結（.../support#<token>）
  --server <網址>            未給 --invite 時必填，搭配 --event 以主辦人身分建立或沿用補給車
  --event <活動ID>           未給 --invite 時必填
  --name <名稱>              --event 模式下的補給車名稱（預設依角色為「前方補給車」或「隊尾收容車」）
  --host-cookie <cookie 檔>  主辦人憑證檔（也可用環境變數 HOST_COOKIE_FILE / HOST_COOKIE / ADMIN_PASSCODE）
  --speed-kmh <時速>         最高行駛時速，預設 45（1–120）
  --poll-sec <秒數>          輪詢活動快照間隔，預設 30（1–300）
  --report-sec <秒數>        Traccar 回報間隔，預設 5（1–60）
  --seed <整數>              亂數種子
  --offline-test HH:MM-HH:MM 模擬下線再上線時段（本機時間，支援跨午夜）
  --after-end-probe          活動結束後補送 1 筆 Traccar 定位，驗證回傳 ride_ended，未拒收則以非 0 結束`;

function numberValue(value: string, name: string, min: number, max: number, integer = false): number {
  const n = Number(value);
  if (!value.trim() || !Number.isFinite(n) || n < min || n > max || (integer && !Number.isInteger(n))) {
    throw new Error(`請檢查 --${name}（${min}–${max}）`);
  }
  return n;
}

export function parseSupportInvite(raw: string): { origin: string; inviteToken: string } {
  const url = URL.parse(raw);
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('請提供完整的補給車邀請連結（/support#…）');
  }
  let token = '';
  if (/^\/support\/?$/.test(url.pathname) && url.hash.length > 1) {
    token = url.hash.slice(1);
  } else {
    const match = url.pathname.match(/^\/support\/([\w-]+)\/?$/);
    if (match?.[1]) token = match[1];
  }
  if (!/^[\w-]+$/.test(token)) {
    throw new Error('請提供完整的補給車邀請連結（/support#…）');
  }
  return { origin: url.origin, inviteToken: token };
}

export function parseServerOrigin(raw: string): string {
  const url = URL.parse(raw);
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('請檢查 --server（須為 http:// 或 https:// 網址）');
  }
  return url.origin;
}

export function parseOfflineWindow(raw: string): OfflineWindow {
  const trimmed = raw.trim();
  const match = /^(\d{1,2}):(\d{2})-(\d{1,2}):(\d{2})$/.exec(trimmed);
  if (!match) throw new Error('--offline-test 格式為 HH:MM-HH:MM');
  const h1 = Number(match[1]);
  const m1 = Number(match[2]);
  const h2 = Number(match[3]);
  const m2 = Number(match[4]);
  if (h1 > 23 || m1 > 59 || h2 > 23 || m2 > 59) {
    throw new Error('--offline-test 時間須在 00:00–23:59 之間');
  }
  const startMin = h1 * 60 + m1;
  const endMin = h2 * 60 + m2;
  if (startMin === endMin) {
    throw new Error('--offline-test 開始與結束時間不可相同');
  }
  return { raw: trimmed, startMin, endMin };
}

export function isInOfflineWindow(window: OfflineWindow, nowMs: number): boolean {
  const d = new Date(nowMs);
  const curMin = d.getHours() * 60 + d.getMinutes() + d.getSeconds() / 60;
  if (window.startMin < window.endMin) {
    return curMin >= window.startMin && curMin < window.endMin;
  }
  return curMin >= window.startMin || curMin < window.endMin;
}

export function options(args: string[]) {
  let values;
  try {
    ({ values } = parseArgs({
      args,
      options: {
        role: { type: 'string' },
        invite: { type: 'string' },
        server: { type: 'string' },
        event: { type: 'string' },
        name: { type: 'string' },
        'host-cookie': { type: 'string' },
        'speed-kmh': { type: 'string', default: '45' },
        'poll-sec': { type: 'string', default: '30' },
        'report-sec': { type: 'string', default: '5' },
        seed: { type: 'string' },
        'offline-test': { type: 'string' },
        'after-end-probe': { type: 'boolean' },
      },
    }));
  } catch {
    throw new Error('參數格式錯誤，請查看 --help');
  }

  const role = values.role;
  if (role !== 'front' && role !== 'sweep') {
    throw new Error('請指定 --role front 或 --role sweep');
  }

  let origin: string;
  let inviteToken: string | undefined;
  let eventId: string | undefined;
  if (values.invite !== undefined) {
    const parsed = parseSupportInvite(values.invite);
    origin = parsed.origin;
    inviteToken = parsed.inviteToken;
  } else {
    if (!values.server || !values.event?.trim()) {
      throw new Error('請提供 --invite，或同時提供 --server 與 --event');
    }
    origin = parseServerOrigin(values.server);
    eventId = values.event.trim();
  }

  const defaultName = role === 'front' ? '前方補給車' : '隊尾收容車';
  const name = (values.name ?? defaultName).trim();
  if (!name || name.length > 32) {
    throw new Error('補給車名稱須為 1–32 字元');
  }

  const offlineTest = values['offline-test'] !== undefined ? parseOfflineWindow(values['offline-test']) : undefined;

  return {
    role: role as SupportRole,
    origin,
    inviteToken,
    eventId,
    name,
    hostCookieFile: values['host-cookie'],
    maxSpeedKmh: numberValue(values['speed-kmh'], 'speed-kmh', 1, 120),
    pollMs: numberValue(values['poll-sec'], 'poll-sec', 1, 300) * 1000,
    reportMs: numberValue(values['report-sec'], 'report-sec', 1, 60) * 1000,
    seed: values.seed === undefined ? Date.now() >>> 0 : numberValue(values.seed, 'seed', 0, 0xffffffff, true),
    offlineTest,
    afterEndProbe: !!values['after-end-probe'],
  };
}

export type SupportOptions = ReturnType<typeof options>;
