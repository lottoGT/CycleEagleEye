import { describe, expect, it } from 'vitest';
import { help, options, riderName } from './options.js';

const INVITE = 'http://127.0.0.1:3900/join/test-token';

describe('options', () => {
  it('支援 --regroup-km、--speed-spread、--leader-name、--set-leader、--host-cookie', () => {
    const opts = options([
      '--invite', INVITE,
      '--count', '3',
      '--name', '車友',
      '--regroup-km', '20-30',
      '--speed-spread', '0.2',
      '--leader-name', '大隊長',
      '--set-leader',
      '--host-cookie', '/tmp/cookie.txt',
    ]);
    expect(opts.regroupKm).toEqual({ min: 20, max: 30 });
    expect(opts.speedSpread).toBe(0.2);
    expect(opts.leaderName).toBe('大隊長');
    expect(opts.setLeader).toBe(true);
    expect(opts.hostCookieFile).toBe('/tmp/cookie.txt');
    expect(riderName(opts, 0)).toBe('大隊長');
    expect(riderName(opts, 1)).toBe('車友 2');
    expect(riderName(opts, 2)).toBe('車友 3');
  });

  it('沒有 --set-leader 或 --leader-name 時不加「（領騎）」，有 --set-leader 才加', () => {
    const multi = options(['--invite', INVITE, '--count', '3', '--name', '測試車手']);
    expect(multi.speedSpread).toBe(0.1);
    expect(multi.afterEndProbe).toBe(false);
    expect(riderName(multi, 0)).toBe('測試車手 1');
    expect(riderName(multi, 1)).toBe('測試車手 2');

    const single = options(['--invite', INVITE, '--count', '1', '--name', '測試車手']);
    expect(riderName(single, 0)).toBe('測試車手');

    const multiLeader = options(['--invite', INVITE, '--count', '3', '--name', '測試車手', '--set-leader']);
    expect(riderName(multiLeader, 0)).toBe('測試車手 1（領騎）');
    expect(riderName(multiLeader, 1)).toBe('測試車手 2');

    const singleLeader = options(['--invite', INVITE, '--count', '1', '--name', '測試車手', '--set-leader']);
    expect(riderName(singleLeader, 0)).toBe('測試車手（領騎）');

    const namedLeader = options(['--invite', INVITE, '--count', '3', '--name', '測試車手', '--leader-name', '開路先鋒']);
    expect(riderName(namedLeader, 0)).toBe('開路先鋒');
  });

  it('支援 --after-end-probe', () => {
    const opts = options(['--invite', INVITE, '--after-end-probe']);
    expect(opts.afterEndProbe).toBe(true);
  });

  it('驗證無效 --regroup-km 與 --speed-spread', () => {
    expect(() => options(['--invite', INVITE, '--regroup-km', '30-20'])).toThrow();
    expect(() => options(['--invite', INVITE, '--regroup-km', 'abc'])).toThrow();
    expect(() => options(['--invite', INVITE, '--speed-spread', '0.95'])).toThrow();
    expect(() => options(['--invite', INVITE, '--speed-spread', '-0.1'])).toThrow();
  });

  it('help 包含所有新選項說明', () => {
    for (const flag of ['--regroup-km', '--speed-spread', '--leader-name', '--set-leader', '--host-cookie', '--after-end-probe']) {
      expect(help).toContain(flag);
    }
  });
});
