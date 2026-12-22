import { parseArgs } from 'node:util';
import { parseInvite } from './client.js';

export const help = `npm run fake:rider -- --invite <車手邀請連結> [選項]
  --name <暱稱>  --count <人數>  --share-metrics [true|false]
  --device web|karoo|traccar  --gpx <軌跡檔>  --speed-kmh <平路時速，預設 28>
  --speed-spread <速度差比例，預設 0.1 即 ±10%>  --regroup-km <最小>-<最大>
  --leader-name <第 1 位領騎暱稱>  --set-leader  --host-cookie <cookie 檔>
  --time-scale <騎乘時間倍率>  --seed <整數>  --no-drift  --no-stops
  --signals-from-osm <本機 sqlite>  --dropout 1.5km@12.0 （可重複）  --random-dropouts
  --hr  --power  --leave-on-exit  --after-end-probe
定位時間戳與活動截止時間均使用真實時鐘。Ctrl-C 保留車手與軌跡。
--set-leader 可用 --host-cookie 或環境變數 HOST_COOKIE_FILE / HOST_COOKIE / ADMIN_PASSCODE 傳入憑證。`;

function numberValue(value: string, name: string, min: number, max: number, integer = false) {
  const n = Number(value);
  if (!value.trim() || !Number.isFinite(n) || n < min || n > max || integer && !Number.isInteger(n)) {
    throw new Error(`請檢查 --${name}（${min}–${max}）`);
  }
  return n;
}

export function riderName(opts: Pick<Options, 'name' | 'count' | 'leaderName' | 'setLeader'>, index: number): string {
  if (index === 0) {
    if (opts.leaderName !== undefined) return opts.leaderName;
    if (opts.setLeader) return opts.count > 1 ? `${opts.name} 1（領騎）` : `${opts.name}（領騎）`;
    return opts.count > 1 ? `${opts.name} 1` : opts.name;
  }
  return `${opts.name} ${index + 1}`;
}

export function options(args: string[]) {
  const normalized = args.map((arg, i) => arg === '--share-metrics' && !['true','false'].includes(args[i + 1] ?? '') ? '--share-metrics=true' : arg);
  let values;
  try {
    ({ values } = parseArgs({ args: normalized, options: {
      invite: { type: 'string' }, name: { type: 'string', default: '測試車手' }, count: { type: 'string', default: '1' },
      device: { type: 'string', default: 'web' }, 'share-metrics': { type: 'string', default: 'true' },
      gpx: { type: 'string' }, 'speed-kmh': { type: 'string', default: '28' },
      'speed-spread': { type: 'string', default: '0.1' }, 'regroup-km': { type: 'string' },
      'leader-name': { type: 'string' }, 'set-leader': { type: 'boolean' }, 'host-cookie': { type: 'string' },
      'time-scale': { type: 'string', default: '1' },
      seed: { type: 'string' }, 'signals-from-osm': { type: 'string' }, 'no-drift': { type: 'boolean' },
      'no-stops': { type: 'boolean' }, dropout: { type: 'string', multiple: true }, 'random-dropouts': { type: 'boolean' },
      hr: { type: 'boolean' }, power: { type: 'boolean' }, 'leave-on-exit': { type: 'boolean' },
      'after-end-probe': { type: 'boolean' },
    } }));
  } catch { throw new Error('參數格式錯誤，請查看 --help'); }
  const device = values.device;
  if (device !== 'web' && device !== 'karoo' && device !== 'traccar') throw new Error('請檢查 --device');
  const count = numberValue(values.count, 'count', 1, 100, true);
  const name = values.name.trim();
  if (!name) throw new Error('暱稱含編號須為 1–24 字元');
  const leaderName = values['leader-name'] !== undefined ? values['leader-name'].trim() : undefined;
  if (leaderName !== undefined && (!leaderName || leaderName.length > 24)) {
    throw new Error('領騎暱稱須為 1–24 字元');
  }
  const setLeader = !!values['set-leader'];
  const firstRiderName = riderName({ name, count, leaderName, setLeader }, 0);
  if (firstRiderName.length > 24 || (count > 1 && `${name} ${count}`.length > 24)) {
    throw new Error('暱稱含編號或領騎標記須為 1–24 字元');
  }
  if (count > 1 && leaderName !== undefined) {
    const lower = leaderName.toLowerCase();
    for (let i = 1; i < count; i++) {
      if (`${name} ${i + 1}`.toLowerCase() === lower) {
        throw new Error('--leader-name 不可與其他車手編號暱稱重複');
      }
    }
  }
  if (!['true','false'].includes(values['share-metrics'])) throw new Error('--share-metrics 接受 true 或 false');
  let regroupKm: { min: number; max: number } | undefined;
  if (values['regroup-km'] !== undefined) {
    const match = /^(\d+(?:\.\d+)?)-(\d+(?:\.\d+)?)$/.exec(values['regroup-km'].trim());
    if (!match) throw new Error('--regroup-km 格式為 20-30');
    const min = numberValue(match[1]!, 'regroup-km', 0.01, 40000);
    const max = numberValue(match[2]!, 'regroup-km', 0.01, 40000);
    if (min > max) throw new Error('--regroup-km 最小值不可大於最大值');
    regroupKm = { min, max };
  }
  const dropouts = (values.dropout ?? []).map(raw => {
    const match = /^(\d+(?:\.\d+)?)km@(\d+(?:\.\d+)?)$/.exec(raw);
    if (!match) throw new Error('--dropout 格式為 1.5km@12.0');
    const length = numberValue(match[1]!, 'dropout', 0.000001, 40000) * 1000;
    const start = numberValue(match[2]!, 'dropout', 0, 40000) * 1000;
    return { start, end: start + length };
  });
  return {
    invite: parseInvite(values.invite ?? ''), name, count, device: device as 'web' | 'karoo' | 'traccar',
    shareMetrics: values['share-metrics'] === 'true', gpx: values.gpx, osm: values['signals-from-osm'],
    flatKmh: numberValue(values['speed-kmh'], 'speed-kmh', 0.1, 75),
    speedSpread: numberValue(values['speed-spread'], 'speed-spread', 0, 0.9),
    regroupKm, leaderName, setLeader, hostCookieFile: values['host-cookie'],
    scale: numberValue(values['time-scale'], 'time-scale', 0.01, 1000),
    seed: values.seed === undefined ? Date.now() >>> 0 : numberValue(values.seed, 'seed', 0, 0xffffffff, true),
    drift: !values['no-drift'], stops: !values['no-stops'], dropouts, randomDropouts: !!values['random-dropouts'],
    hr: !!values.hr, power: !!values.power, leave: !!values['leave-on-exit'],
    afterEndProbe: !!values['after-end-probe'],
  };
}
export type Options = ReturnType<typeof options>;
