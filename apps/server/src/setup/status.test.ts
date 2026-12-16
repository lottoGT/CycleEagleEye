import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { SystemStatusResponse } from '@cgel/shared';
import { readPackageInfo, SystemStatusService, type ProbeFetch } from './status.js';
import type { CommandRunner } from './tailscale.js';

const offlineFetch: ProbeFetch = async () => {
  throw new Error('ECONNREFUSED');
};

describe('SystemStatusService', () => {
  it('reports server, brouter (missing/ok/down), osmLocal, and tailscale with 5s cache', async () => {
    let now = 1_000_000;
    let brouterExists = true;
    let brouterUp = true;
    let osmExists = true;
    let funnelOn = false;
    let tsCalls = 0;
    let fetchCalls = 0;

    const runner: CommandRunner = async (file, args) => {
      if (file === 'git') return { stdout: 'abc1234\n', stderr: '' };
      tsCalls++;
      if (args[0] === 'status') {
        return {
          stdout: JSON.stringify({
            BackendState: 'Running',
            Self: { DNSName: 'host.tail.ts.net.', Online: true },
          }),
          stderr: '',
        };
      }
      if (args[0] === 'funnel' && args[1] === 'status') {
        return {
          stdout: funnelOn
            ? JSON.stringify({
                Web: { 'host.tail.ts.net:443': { Handlers: { '/': { Proxy: 'http://127.0.0.1:3640' } } } },
                AllowFunnel: { 'host.tail.ts.net:443': true },
              })
            : '{}',
          stderr: '',
        };
      }
      if (args[0] === 'funnel' && args[1] === '--bg') {
        funnelOn = true;
        return { stdout: '', stderr: '' };
      }
      throw new Error(`unexpected ${file} ${args.join(' ')}`);
    };

    const svc = new SystemStatusService({
      brouterDir: '/fake/data/brouter',
      brouterUrl: 'http://127.0.0.1:17777',
      osmLocalDb: '/fake/data/osm/taiwan.sqlite',
      osmLocalEnabled: true,
      port: 3640,
      startedAt: 900_000,
      clock: () => now,
      existsSync: (p) => (p === '/fake/data/brouter' ? brouterExists : p === '/fake/data/osm/taiwan.sqlite' ? osmExists : false),
      fetchImpl: async () => {
        fetchCalls++;
        if (!brouterUp) throw new Error('ECONNREFUSED');
        return new Response('ok', { status: 200 });
      },
      runner,
      tailscale: { findCli: () => '/fake/tailscale', runner },
    });

    const first = SystemStatusResponse.parse(await svc.getStatus());
    expect(first).toMatchObject({
      server: { commit: 'abc1234', port: 3640, startedAt: 900_000 },
      brouter: 'ok',
      osmLocal: 'ok',
      tailscale: { state: 'ok', funnelOn: false, publicUrl: null, backendState: 'Running', funnelAllowed: null },
    });
    expect(tsCalls).toBe(2);
    expect(fetchCalls).toBe(1);

    // 5 秒內命中快取，不再呼叫外部指令與 fetch
    now += 4999;
    await svc.getStatus();
    expect(tsCalls).toBe(2);
    expect(fetchCalls).toBe(1);

    // 超過 5 秒後重新查詢：BRouter down、OSM missing
    now += 2;
    brouterUp = false;
    osmExists = false;
    const second = await svc.getStatus();
    expect(second.brouter).toBe('down');
    expect(second.osmLocal).toBe('missing');
    expect(tsCalls).toBe(4);
    expect(fetchCalls).toBe(2);

    // setFunnel 成功後會清快取並立即回傳最新狀態
    const toggled = await svc.setFunnel(true);
    expect(toggled.ok).toBe(true);
    if (toggled.ok) {
      expect(toggled.status.tailscale).toMatchObject({
        state: 'ok',
        funnelOn: true,
        publicUrl: 'https://host.tail.ts.net',
      });
    }

    // data/brouter 不存在且外部沒在聽 → missing；若有外部 BRouter 在聽 → ok（brouterExternal: true）
    now += 6000;
    brouterExists = false;
    brouterUp = false;
    const third = await svc.getStatus();
    expect(third.brouter).toBe('missing');
    expect(third.brouterExternal).toBe(false);

    now += 6000;
    brouterUp = true;
    const external = await svc.getStatus();
    expect(external.brouter).toBe('ok');
    expect(external.brouterExternal).toBe(true);
  });

  it('returns commit: null when git command fails', async () => {
    const runner: CommandRunner = async () => {
      throw new Error('git not found');
    };
    const svc = new SystemStatusService({
      brouterDir: '/nope',
      osmLocalDb: '/nope.sqlite',
      osmLocalEnabled: false,
      port: 3640,
      startedAt: 1000,
      existsSync: () => false,
      fetchImpl: offlineFetch,
      runner,
      tailscale: { findCli: () => null, runner },
    });
    const status = await svc.getStatus();
    expect(status.server.commit).toBeNull();
    expect(status.brouter).toBe('missing');
    expect(status.osmLocal).toBe('missing');
    expect(status.tailscale).toEqual({
      state: 'missing',
      funnelOn: false,
      publicUrl: null,
      backendState: null,
      funnelAllowed: null,
    });
  });

  it('路網下載中：brouter = downloading 並帶百分比，不去連 BRouter', async () => {
    let fetchCalls = 0;
    let brouterUp = false;
    let setup: { kind: 'downloading' | 'download_failed'; percent: number | null } | null = { kind: 'downloading', percent: 37 };
    const runner: CommandRunner = async () => ({ stdout: '', stderr: '' });
    const svc = new SystemStatusService({
      brouterDir: '/fake/data/brouter',
      osmLocalDb: '/nope.sqlite',
      port: 3640,
      startedAt: 1000,
      cacheTtlMs: 0,
      mode: 'packaged',
      existsSync: () => false,
      fetchImpl: async () => {
        fetchCalls++;
        if (!brouterUp) throw new Error('ECONNREFUSED');
        return new Response('ok');
      },
      readBrouterSetup: () => (setup ? { ...setup, message: null, pid: 1, updatedAt: 1 } : null),
      runner,
      tailscale: { findCli: () => null, runner },
    });
    const downloading = SystemStatusResponse.parse(await svc.getStatus());
    expect(downloading.brouter).toBe('downloading');
    expect(downloading.brouterDownloadPercent).toBe(37);
    expect(downloading.server.mode).toBe('packaged');
    expect(fetchCalls).toBe(0);

    // 下載失敗：路網還沒裝 → missing，帶入 brouterDownloadError
    setup = { kind: 'download_failed', percent: null };
    const failed = await svc.getStatus();
    expect(failed.brouter).toBe('missing');
    expect(failed.brouterDownloadPercent).toBeNull();
    expect(failed.brouterDownloadError).toBe('下載失敗');
  });

  it('5 秒快取內也能即時反映 brouter-setup.json 的下載進度變化', async () => {
    let setup: { kind: 'downloading' | 'download_failed'; percent: number | null; message: string | null } | null = null;
    const svc = new SystemStatusService({
      brouterDir: '/nope',
      osmLocalDb: '/nope.sqlite',
      port: 3640,
      startedAt: 1000,
      clock: () => 50_000,
      mode: 'packaged',
      existsSync: () => false,
      fetchImpl: offlineFetch,
      readBrouterSetup: () => (setup ? { ...setup, pid: 1, updatedAt: 1 } : null),
      runner: async () => ({ stdout: '', stderr: '' }),
      tailscale: { findCli: () => null },
    });
    expect((await svc.getStatus()).brouter).toBe('missing');

    setup = { kind: 'downloading', percent: 18, message: null };
    const dl1 = await svc.getStatus();
    expect(dl1.brouter).toBe('downloading');
    expect(dl1.brouterDownloadPercent).toBe(18);

    setup = { kind: 'downloading', percent: 65, message: null };
    const dl2 = await svc.getStatus();
    expect(dl2.brouter).toBe('downloading');
    expect(dl2.brouterDownloadPercent).toBe(65);
  });

  it('安裝包模式不執行 git，commit 從打包時寫入的 package.json 讀', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cgel-status-'));
    try {
      fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ version: '0.2.0', gitCommit: 'f00ba12' }));
      const commands: string[] = [];
      const runner: CommandRunner = async (file) => {
        commands.push(file);
        return { stdout: 'deadbee\n', stderr: '' };
      };
      const svc = new SystemStatusService({
        repoRoot: dir,
        brouterDir: '/nope',
        osmLocalDb: '/nope.sqlite',
        port: 3640,
        startedAt: 1000,
        mode: 'packaged',
        existsSync: () => false,
        fetchImpl: offlineFetch,
        readBrouterSetup: () => null,
        runner,
        tailscale: { findCli: () => null, runner },
      });
      const status = await svc.getStatus();
      expect(status.server).toMatchObject({ version: '0.2.0', commit: 'f00ba12', mode: 'packaged' });
      expect(commands).not.toContain('git');

      // 開發模式照舊跑 git
      const dev = new SystemStatusService({
        repoRoot: dir,
        brouterDir: '/nope',
        osmLocalDb: '/nope.sqlite',
        port: 3640,
        startedAt: 1000,
        mode: 'dev',
        existsSync: () => false,
        fetchImpl: offlineFetch,
        readBrouterSetup: () => null,
        runner,
        tailscale: { findCli: () => null, runner },
      });
      expect((await dev.getStatus()).server.commit).toBe('deadbee');
      expect(commands).toContain('git');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('readPackageInfo：沒有 package.json 或沒有 gitCommit', () => {
    expect(readPackageInfo('/definitely/not/here')).toEqual({ version: '0.0.0', gitCommit: null });
  });

  it('回報並即時更新 tdxQuota，即使在 5 秒快取內也不會拿到過期配額', async () => {
    let calls = 100;
    const svc = new SystemStatusService({
      brouterDir: '/nope',
      osmLocalDb: '/nope.sqlite',
      port: 3640,
      startedAt: 1000,
      clock: () => 10_000,
      existsSync: () => false,
      fetchImpl: offlineFetch,
      runner: async () => ({ stdout: '', stderr: '' }),
      tailscale: { findCli: () => null },
      getTdxQuota: () => ({
        enabled: true,
        month: '2026-12',
        calls,
        bytes: calls * 1024,
        callLimit: 4500,
        byteLimit: 450 * 1024 * 1024,
        callRatio: calls / 4500,
        byteRatio: (calls * 1024) / (450 * 1024 * 1024),
        warnRatio: 0.8,
        pauseRatio: 0.95,
        warning: false,
        paused: false,
        warningMessage: null,
      }),
    });
    expect((await svc.getStatus()).tdxQuota?.calls).toBe(100);
    calls = 3700;
    expect((await svc.getStatus()).tdxQuota?.calls).toBe(3700);
  });
});
