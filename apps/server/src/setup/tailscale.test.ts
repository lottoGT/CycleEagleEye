import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  execFileRunner,
  extractApproveUrl,
  FALLBACK_CLI_PATHS,
  parseFunnelStatusJson,
  parseTailscaleStatusJson,
  TailscaleClient,
  type CommandOptions,
  type CommandRunner,
} from './tailscale.js';

describe('tailscale JSON parsers', () => {
  it('parses Running status and strips trailing dot from Self.DNSName', () => {
    const parsed = parseTailscaleStatusJson(
      JSON.stringify({
        BackendState: 'Running',
        Self: { DNSName: 'demo-mac.tail1234.ts.net.', Online: true },
      }),
    );
    expect(parsed).toEqual({
      parsed: true,
      connected: true,
      backendState: 'Running',
      dnsName: 'demo-mac.tail1234.ts.net',
      funnelAllowed: null,
    });
  });

  it('treats NeedsLogin, Stopped, or offline Self as disconnected', () => {
    expect(parseTailscaleStatusJson(JSON.stringify({ BackendState: 'NeedsLogin' })).connected).toBe(false);
    expect(parseTailscaleStatusJson(JSON.stringify({ BackendState: 'Stopped' })).connected).toBe(false);
    expect(
      parseTailscaleStatusJson(
        JSON.stringify({ BackendState: 'Running', Self: { DNSName: 'a.ts.net.', Online: false } }),
      ).connected,
    ).toBe(false);
    expect(parseTailscaleStatusJson('not json').connected).toBe(false);
  });

  it('matches Funnel proxy target port accurately and ignores serve-only or other ports', () => {
    const funnelOn3300 = JSON.stringify({
      TCP: { '443': { HTTPS: true } },
      Web: {
        'demo-mac.tail1234.ts.net:443': {
          Handlers: { '/': { Proxy: 'http://127.0.0.1:3300' } },
        },
      },
      AllowFunnel: { 'demo-mac.tail1234.ts.net:443': true },
    });

    expect(parseFunnelStatusJson(funnelOn3300, 3300, 'demo-mac.tail1234.ts.net')).toEqual({
      funnelOn: true,
      publicUrl: 'https://demo-mac.tail1234.ts.net',
    });
    // 別的埠號不算開啟
    expect(parseFunnelStatusJson(funnelOn3300, 3640, 'demo-mac.tail1234.ts.net')).toEqual({
      funnelOn: false,
      publicUrl: null,
    });

    // 只有 Serve（AllowFunnel 為 false 或未設定）不算 Funnel
    const serveOnly = JSON.stringify({
      Web: {
        'demo-mac.tail1234.ts.net:443': {
          Handlers: { '/': { Proxy: 'http://127.0.0.1:3300' } },
        },
      },
      AllowFunnel: { 'demo-mac.tail1234.ts.net:443': false },
    });
    expect(parseFunnelStatusJson(serveOnly, 3300, 'demo-mac.tail1234.ts.net')).toEqual({
      funnelOn: false,
      publicUrl: null,
    });

    // 非 443 埠（例如 8443）應保留埠號
    const port8443 = JSON.stringify({
      Web: {
        'demo-mac.tail1234.ts.net:8443': {
          Handlers: { '/': { Proxy: 'http://localhost:3640' } },
        },
      },
      AllowFunnel: { 'demo-mac.tail1234.ts.net:8443': true },
    });
    expect(parseFunnelStatusJson(port8443, 3640, 'demo-mac.tail1234.ts.net')).toEqual({
      funnelOn: true,
      publicUrl: 'https://demo-mac.tail1234.ts.net:8443',
    });

    // 空 JSON
    expect(parseFunnelStatusJson('{}', 3300, 'demo-mac.tail1234.ts.net')).toEqual({
      funnelOn: false,
      publicUrl: null,
    });
  });
});

describe('TailscaleClient with fake runner', () => {
  it('returns missing when CLI is not installed', async () => {
    const calls: string[][] = [];
    const client = new TailscaleClient({
      findCli: () => null,
      runner: async (_file, args) => {
        calls.push([...args]);
        return { stdout: '{}', stderr: '' };
      },
    });

    expect(await client.getStatus(3300)).toEqual({
      state: 'missing',
      funnelOn: false,
      publicUrl: null,
      backendState: null,
      funnelAllowed: null,
    });
    expect(await client.setFunnel(3300, true)).toMatchObject({ ok: false });
    expect(calls).toEqual([]);
  });

  it('calls exact official CLI arguments for status, funnel on, and funnel off', async () => {
    const calls: Array<{ file: string; args: readonly string[] }> = [];
    let funnelActive = false;

    const runner: CommandRunner = async (file, args) => {
      calls.push({ file, args });
      if (args[0] === 'status') {
        return {
          stdout: JSON.stringify({
            BackendState: 'Running',
            Self: { DNSName: 'rider-mac.tail42.ts.net.', Online: true },
          }),
          stderr: '',
        };
      }
      if (args[0] === 'funnel' && args[1] === 'status') {
        return {
          stdout: funnelActive
            ? JSON.stringify({
                Web: { 'rider-mac.tail42.ts.net:443': { Handlers: { '/': { Proxy: 'http://127.0.0.1:3640' } } } },
                AllowFunnel: { 'rider-mac.tail42.ts.net:443': true },
              })
            : '{}',
          stderr: '',
        };
      }
      if (args[0] === 'funnel' && args[1] === '--bg' && args[2] === '3640') {
        funnelActive = true;
        return { stdout: '', stderr: '' };
      }
      if (args[0] === 'funnel' && args[1] === '--https=443' && args[2] === 'off') {
        funnelActive = false;
        return { stdout: '', stderr: '' };
      }
      throw new Error(`unexpected args: ${args.join(' ')}`);
    };

    const client = new TailscaleClient({ findCli: () => '/usr/local/bin/tailscale', runner });

    expect(await client.getStatus(3640)).toMatchObject({ state: 'ok', funnelOn: false, publicUrl: null });
    expect(await client.setFunnel(3640, true)).toEqual({ ok: true });
    expect(await client.getStatus(3640)).toMatchObject({
      state: 'ok',
      funnelOn: true,
      publicUrl: 'https://rider-mac.tail42.ts.net',
    });
    expect(await client.setFunnel(3640, false)).toEqual({ ok: true });
    expect(await client.getStatus(3640)).toMatchObject({ state: 'ok', funnelOn: false, publicUrl: null });

    expect(calls.some((c) => c.args.join(' ') === 'funnel --bg 3640')).toBe(true);
    expect(calls.some((c) => c.args.join(' ') === 'funnel --https=443 off')).toBe(true);
  });

  it('returns plain-language reason when Tailscale needs login or funnel command fails', async () => {
    const needsLoginClient = new TailscaleClient({
      findCli: () => '/opt/homebrew/bin/tailscale',
      runner: async () => ({ stdout: JSON.stringify({ BackendState: 'NeedsLogin' }), stderr: '' }),
    });
    const r1 = await needsLoginClient.setFunnel(3640, true);
    expect(r1.ok).toBe(false);
    if (!r1.ok) expect(r1.reason).toContain('登入');

    const failFunnelClient = new TailscaleClient({
      findCli: () => '/opt/homebrew/bin/tailscale',
      runner: async (_file, args) => {
        if (args[0] === 'status') {
          return { stdout: JSON.stringify({ BackendState: 'Running', Self: { DNSName: 'a.ts.net.' } }), stderr: '' };
        }
        const err = Object.assign(new Error('exit 1'), { stderr: 'Funnel is not enabled on your tailnet' });
        throw err;
      },
    });
    const r2 = await failFunnelClient.setFunnel(3640, true);
    expect(r2.ok).toBe(false);
    if (!r2.ok) expect(r2.reason).toContain('Funnel');
  });
});


// ───────────────────────── Funnel 引導：假 runner 模擬各種狀態 ─────────────────────────

const APPROVE_URL = 'https://login.tailscale.com/f/funnel?node=nDemo123CNTRL';
const APPROVE_TEXT = `\nFunnel is not enabled on your tailnet.\nTo enable, visit:\n\n         ${APPROVE_URL}\n\n`;

function runningStatus(capMap?: Record<string, unknown>) {
  return JSON.stringify({
    BackendState: 'Running',
    Self: { DNSName: 'demo-mac.example.ts.net.', Online: true, ...(capMap ? { CapMap: capMap } : {}) },
  });
}

/** 假的 tailscale：status 回指定的 JSON，`funnel --bg` 交給 onFunnel */
function fakeTailscale(
  statusStdout: string | Error,
  onFunnel: (opts: CommandOptions) => Promise<{ stdout: string; stderr: string; stoppedEarly?: boolean }>,
) {
  const calls: Array<{ args: string; opts: CommandOptions }> = [];
  const runner: CommandRunner = async (_file, args, opts) => {
    calls.push({ args: args.join(' '), opts });
    if (args[0] === 'status') {
      if (statusStdout instanceof Error) throw statusStdout;
      return { stdout: statusStdout, stderr: '' };
    }
    if (args[0] === 'funnel' && args[1] === '--bg') return onFunnel(opts);
    if (args[0] === 'funnel' && args[1] === '--https=443') return { stdout: '', stderr: '' };
    return { stdout: '{}', stderr: '' };
  };
  return { client: new TailscaleClient({ findCli: () => '/fake/tailscale', runner }), calls };
}

describe('Funnel 引導：setFunnel 錯誤分類與下一步', () => {
  const never = async () => {
    throw new Error('funnel should not run');
  };

  it('沒安裝：tailscale_missing，一個指令都不執行', async () => {
    const calls: string[] = [];
    const client = new TailscaleClient({
      findCli: () => null,
      runner: async (_f, args) => {
        calls.push(args.join(' '));
        return { stdout: '', stderr: '' };
      },
    });
    const r = await client.setFunnel(3740, true);
    expect(r).toMatchObject({ ok: false, code: 'tailscale_missing', approveUrl: null });
    if (!r.ok) expect(r.reason).toContain('下一步');
    expect(calls).toEqual([]);
  });

  it('沒登入／沒核准／已停止／其他：依 BackendState 分類，且不執行 funnel', async () => {
    const cases: Array<[string, string]> = [
      ['NeedsLogin', 'tailscale_needs_login'],
      ['NeedsMachineAuth', 'tailscale_needs_machine_auth'],
      ['Stopped', 'tailscale_stopped'],
      ['Starting', 'tailscale_offline'],
    ];
    for (const [state, code] of cases) {
      const { client, calls } = fakeTailscale(JSON.stringify({ BackendState: state }), never);
      const r = await client.setFunnel(3740, true);
      expect(r, state).toMatchObject({ ok: false, code, approveUrl: null });
      if (!r.ok) expect(r.reason, state).toContain('下一步');
      expect(calls.some((c) => c.args.startsWith('funnel')), state).toBe(false);
    }
  });

  it('連不上背景服務（status 沒有 JSON）：tailscale_not_running；NeedsLogin 以非 0 結束但有 JSON 仍判成沒登入', async () => {
    const down = fakeTailscale(
      Object.assign(new Error('exit 1'), { stdout: '', stderr: 'failed to connect to local Tailscale service' }),
      never,
    );
    expect(await down.client.setFunnel(3740, true)).toMatchObject({ ok: false, code: 'tailscale_not_running' });
    expect(await down.client.getStatus(3740)).toMatchObject({ state: 'down', backendState: null });

    const loggedOut = fakeTailscale(
      Object.assign(new Error('exit 1'), { stdout: JSON.stringify({ BackendState: 'NeedsLogin' }), stderr: '' }),
      never,
    );
    expect(await loggedOut.client.setFunnel(3740, true)).toMatchObject({ ok: false, code: 'tailscale_needs_login' });
    expect(await loggedOut.client.getStatus(3740)).toMatchObject({ state: 'down', backendState: 'NeedsLogin' });
  });

  it('需要核准（CLI 印出網址後等待、被我們結束）：funnel_needs_approval ＋ approveUrl', async () => {
    const { client, calls } = fakeTailscale(runningStatus(), async (opts) => {
      // 模擬 runner 的串流行為：收到輸出就問 onOutput，回 true 就提早結束
      expect(opts.onOutput?.(APPROVE_TEXT)).toBe(true);
      return { stdout: APPROVE_TEXT, stderr: '', stoppedEarly: true };
    });
    const r = await client.setFunnel(3740, true);
    expect(r).toMatchObject({ ok: false, code: 'funnel_needs_approval', approveUrl: APPROVE_URL });
    if (!r.ok) expect(r.reason).toContain('啟用');
    expect(calls.find((c) => c.args === 'funnel --bg 3740')).toBeTruthy();
  });

  it('需要核准（CLI 印出網址就以 0 結束，ShouldWait=false）也不能算成功', async () => {
    const { client } = fakeTailscale(runningStatus(), async () => ({ stdout: APPROVE_TEXT, stderr: '' }));
    expect(await client.setFunnel(3740, true)).toMatchObject({
      ok: false,
      code: 'funnel_needs_approval',
      approveUrl: APPROVE_URL,
    });
  });

  it('需要核准（輸出在 stderr，或指令逾時被結束後才拿到輸出）也要抓到網址', async () => {
    const onStderr = fakeTailscale(runningStatus(), async () => ({ stdout: '', stderr: APPROVE_TEXT }));
    expect(await onStderr.client.setFunnel(3740, true)).toMatchObject({ code: 'funnel_needs_approval' });

    const killed = fakeTailscale(runningStatus(), async () => {
      throw Object.assign(new Error('timed out'), { killed: true, stdout: APPROVE_TEXT, stderr: '' });
    });
    expect(await killed.client.setFunnel(3740, true)).toMatchObject({
      code: 'funnel_needs_approval',
      approveUrl: APPROVE_URL,
    });
  });

  it('啟用網址白名單：不是 https://login.tailscale.com/ 開頭的網址一律不採用', async () => {
    expect(extractApproveUrl(APPROVE_TEXT)).toBe(APPROVE_URL);
    expect(extractApproveUrl(`see (${APPROVE_URL}).`)).toBe(APPROVE_URL);
    expect(extractApproveUrl('visit https://evil.example/f/funnel?node=1')).toBeNull();
    expect(extractApproveUrl('visit https://login.tailscale.com.evil.example/f/funnel')).toBeNull();
    expect(extractApproveUrl('visit http://login.tailscale.com/f/funnel')).toBeNull();
    expect(extractApproveUrl('visit https://login.tailscale.com@evil.example/f')).toBeNull();
    // 前面有壞網址、後面有真的：只取通過白名單的
    expect(extractApproveUrl(`https://evil.example/x ${APPROVE_URL}`)).toBe(APPROVE_URL);

    const evil = fakeTailscale(runningStatus(), async (opts) => {
      expect(opts.onOutput?.('To enable, visit: https://evil.example/f/funnel')).toBe(false);
      throw Object.assign(new Error('timed out'), { killed: true, stdout: 'visit https://evil.example/f/funnel', stderr: '' });
    });
    const r = await evil.client.setFunnel(3740, true);
    expect(r).toMatchObject({ ok: false, code: 'funnel_timeout', approveUrl: null });
  });

  it('逾時（沒有網址）：funnel_timeout；其他失敗：funnel_failed 並附 Tailscale 的第一行錯誤', async () => {
    const timeout = fakeTailscale(runningStatus(), async () => {
      throw Object.assign(new Error('timed out'), { killed: true, stdout: '', stderr: '' });
    });
    const t = await timeout.client.setFunnel(3740, true);
    expect(t).toMatchObject({ ok: false, code: 'funnel_timeout', approveUrl: null });
    if (!t.ok) expect(t.reason).toContain('下一步');

    const failed = fakeTailscale(runningStatus(), async () => {
      throw Object.assign(new Error('exit 1'), { stdout: '', stderr: 'listener already exists for port 443\nsecond line' });
    });
    const f = await failed.client.setFunnel(3740, true);
    expect(f).toMatchObject({ ok: false, code: 'funnel_failed', approveUrl: null });
    if (!f.ok) {
      expect(f.reason).toContain('listener already exists for port 443');
      expect(f.reason).not.toContain('second line');
      expect(f.reason).toContain('下一步');
    }
  });

  it('成功：回 ok，且開 Funnel 用比較長的逾時；關閉照舊', async () => {
    const { client, calls } = fakeTailscale(runningStatus(), async () => ({
      stdout: 'Available on the internet:\n\nhttps://demo-mac.example.ts.net/\n|-- / proxy http://127.0.0.1:3740\n',
      stderr: '',
    }));
    expect(await client.setFunnel(3740, true)).toEqual({ ok: true });
    expect(await client.setFunnel(3740, false)).toEqual({ ok: true });
    const on = calls.find((c) => c.args === 'funnel --bg 3740');
    expect(on?.opts.timeoutMs).toBeGreaterThan(3000);
    expect(on?.opts.onOutput).toBeTypeOf('function');
    expect(calls.find((c) => c.args === 'funnel --https=443 off')?.opts.timeoutMs).toBe(3000);
  });

  it('每個 tailscale 指令都帶 TAILSCALE_BE_CLI=1（App 內建 CLI 需要）', async () => {
    const { client, calls } = fakeTailscale(runningStatus(), async () => ({ stdout: '', stderr: '' }));
    await client.getStatus(3740);
    await client.setFunnel(3740, true);
    expect(calls.length).toBeGreaterThan(2);
    for (const c of calls) expect(c.opts.env).toMatchObject({ TAILSCALE_BE_CLI: '1' });
  });
});

describe('getStatus：backendState 與 funnelAllowed', () => {
  it('Self.CapMap 同時有 funnel 與 https → funnelAllowed 為 true；缺任一個為 false；沒有 CapMap 為 null', async () => {
    const both = fakeTailscale(runningStatus({ funnel: [], https: [], ssh: [] }), never2);
    expect(await both.client.getStatus(3740)).toMatchObject({ state: 'ok', backendState: 'Running', funnelAllowed: true });

    const onlyHttps = fakeTailscale(runningStatus({ https: [] }), never2);
    expect(await onlyHttps.client.getStatus(3740)).toMatchObject({ funnelAllowed: false });

    const none = fakeTailscale(runningStatus(), never2);
    expect(await none.client.getStatus(3740)).toMatchObject({ funnelAllowed: null });
  });

  it('沒連線時 funnelAllowed 一律 null、backendState 保留原值', async () => {
    const { client } = fakeTailscale(JSON.stringify({ BackendState: 'NeedsLogin' }), never2);
    expect(await client.getStatus(3740)).toEqual({
      state: 'down',
      funnelOn: false,
      publicUrl: null,
      backendState: 'NeedsLogin',
      funnelAllowed: null,
    });
  });
});

async function never2() {
  return { stdout: '{}', stderr: '' };
}

describe('CLI 候選路徑', () => {
  it('包含 Standalone 版 CLI integration 的 /usr/local/bin/tailscale 與 App 內建 CLI', () => {
    expect(FALLBACK_CLI_PATHS).toContain('/usr/local/bin/tailscale');
    expect(FALLBACK_CLI_PATHS).toContain('/Applications/Tailscale.app/Contents/MacOS/Tailscale');
    expect(FALLBACK_CLI_PATHS).toContain('/opt/homebrew/bin/tailscale');
  });
});

describe('execFileRunner 串流：讀到網址就結束子程序（用 stub 腳本，不碰真的 tailscale）', () => {
  it('stub 印出啟用網址後 sleep 30 秒；onOutput 回 true 時立刻結束並回 stoppedEarly', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cgel-ts-stub-'));
    const pidFile = path.join(dir, 'pid');
    const stub = path.join(dir, 'tailscale-stub');
    fs.writeFileSync(
      stub,
      `#!/bin/sh\necho $$ > "${pidFile}"\necho "TAILSCALE_BE_CLI=$TAILSCALE_BE_CLI"\necho "To enable, visit:"\necho "  ${APPROVE_URL}"\nexec sleep 30\n`,
      { mode: 0o755 },
    );
    try {
      const started = Date.now();
      const res = await execFileRunner(stub, ['funnel', '--bg', '3740'], {
        timeoutMs: 20_000,
        env: { TAILSCALE_BE_CLI: '1' },
        onOutput: (text) => extractApproveUrl(text) !== null,
      });
      expect(Date.now() - started).toBeLessThan(10_000);
      expect(res.stoppedEarly).toBe(true);
      expect(extractApproveUrl(res.stdout)).toBe(APPROVE_URL);
      expect(res.stdout).toContain('TAILSCALE_BE_CLI=1');

      const pid = Number(fs.readFileSync(pidFile, 'utf8').trim());
      expect(pid).toBeGreaterThan(1);
      // 子程序已被結束（給作業系統一點時間回收）
      let alive = true;
      for (let i = 0; i < 20 && alive; i++) {
        try {
          process.kill(pid, 0);
          await new Promise((r) => setTimeout(r, 50));
        } catch {
          alive = false;
        }
      }
      expect(alive).toBe(false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('沒有 onOutput 命中時照舊：非 0 結束會 reject 並帶 stdout／stderr', async () => {
    await expect(execFileRunner('/bin/sh', ['-c', 'echo out; echo err >&2; exit 3'], { timeoutMs: 5000 })).rejects.toMatchObject({
      stdout: 'out\n',
      stderr: 'err\n',
    });
  });
});
