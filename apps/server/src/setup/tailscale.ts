import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {
  safeTailscaleApproveUrl,
  type FunnelErrorCode,
  type ServiceState,
} from '@cgel/shared';

export interface CommandResult {
  stdout: string;
  stderr: string;
  /** onOutput 回 true 後提早結束子程序 */
  stoppedEarly?: boolean;
}

export interface CommandOptions {
  timeoutMs: number;
  cwd?: string;
  /** 額外的環境變數（加在 process.env 上） */
  env?: Record<string, string>;
  /**
   * 每收到一段輸出就呼叫一次，參數是到目前為止的 stdout＋stderr。回 true＝已經拿到要的東西：
   * runner 結束子程序並以 stoppedEarly: true 回傳（不當作失敗）。
   */
  onOutput?: (output: string) => boolean;
}

export type CommandRunner = (file: string, args: readonly string[], opts: CommandOptions) => Promise<CommandResult>;

export const TAILSCALE_TIMEOUT_MS = 3000;
/**
 * 開 Funnel 的逾時。第一次開要向 Let's Encrypt 申請憑證，可能要十幾秒；
 * 需要到網站啟用時 CLI 會一直等，但我們讀到啟用網址就提早結束，不會等到逾時。
 */
export const FUNNEL_ON_TIMEOUT_MS = 20_000;

/**
 * 找不到 PATH 上的 tailscale 時依序試的路徑。桌面程式從 Finder 打開時 PATH 只有 /usr/bin:/bin:/usr/sbin:/sbin，
 * 所以常見位置都要列：
 * - App Store 版與 Standalone 版的 App 都內建 CLI：/Applications/Tailscale.app/Contents/MacOS/Tailscale（kb/1080）
 * - Standalone 版在設定「CLI integration → Install Now」後裝到 /usr/local/bin/tailscale（kb/1080）
 * - Homebrew 的開源版：/opt/homebrew/bin（Apple 晶片）、/usr/local/bin（Intel）
 */
export const FALLBACK_CLI_PATHS = [
  '/usr/local/bin/tailscale',
  '/opt/homebrew/bin/tailscale',
  '/Applications/Tailscale.app/Contents/MacOS/Tailscale',
  '/usr/bin/tailscale',
] as const;

/**
 * 呼叫 tailscale 時固定帶的環境變數。App 內建的 CLI（Tailscale.app/Contents/MacOS/Tailscale）
 * 不是從終端機執行時要設 TAILSCALE_BE_CLI=1 才會當指令用（kb/1080）；其他版本會忽略它。
 */
export const TAILSCALE_CLI_ENV: Readonly<Record<string, string>> = { TAILSCALE_BE_CLI: '1' };

/** 以 execFile 執行外部指令（不經 shell），超過 timeoutMs 自動中止；onOutput 回 true 時提早結束 */
export const execFileRunner: CommandRunner = (file, args, opts) =>
  new Promise((resolve, reject) => {
    let stoppedEarly = false;
    const child = execFile(
      file,
      [...args],
      {
        timeout: opts.timeoutMs,
        cwd: opts.cwd,
        env: opts.env ? { ...process.env, ...opts.env } : undefined,
        encoding: 'utf8',
        maxBuffer: 2 * 1024 * 1024,
      },
      (err, stdout, stderr) => {
        if (stoppedEarly) {
          resolve({ stdout, stderr, stoppedEarly: true });
          return;
        }
        if (err) {
          const wrapped = err as Error & { stdout?: string; stderr?: string };
          wrapped.stdout = stdout;
          wrapped.stderr = stderr;
          reject(wrapped);
          return;
        }
        resolve({ stdout, stderr });
      },
    );
    if (opts.onOutput) {
      const onOutput = opts.onOutput;
      let seen = '';
      const onData = (chunk: string | Buffer) => {
        if (stoppedEarly) return;
        seen += chunk.toString();
        if (onOutput(seen)) {
          stoppedEarly = true;
          child.kill('SIGTERM');
        }
      };
      child.stdout?.on('data', onData);
      child.stderr?.on('data', onData);
    }
  });

/**
 * 從 tailscale 的輸出找 Funnel 啟用網址（只接受 https://login.tailscale.com/ 開頭，見 safeTailscaleApproveUrl）。
 * CLI 第一次開 Funnel 時印出控制伺服器給的說明與網址（例如 https://login.tailscale.com/f/funnel?node=…）。
 */
export function extractApproveUrl(output: string): string | null {
  for (const match of output.matchAll(/https:\/\/[^\s"'<>`]+/g)) {
    const candidate = match[0].replace(/[).,;:!?\]}]+$/, '');
    const safe = safeTailscaleApproveUrl(candidate);
    if (safe) return safe;
  }
  return null;
}

function isExecutableFile(filePath: string): boolean {
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) return false;
    fs.accessSync(filePath, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** 依序在 PATH 與常見安裝路徑找 tailscale CLI */
export function findTailscaleCli(envPath: string | undefined = process.env.PATH): string | null {
  if (envPath) {
    for (const dir of envPath.split(path.delimiter)) {
      if (!dir) continue;
      const candidate = path.join(dir, 'tailscale');
      if (isExecutableFile(candidate)) return candidate;
    }
  }
  for (const candidate of FALLBACK_CLI_PATHS) {
    if (isExecutableFile(candidate)) return candidate;
  }
  return null;
}

export interface TailscaleStatusInfo {
  state: ServiceState;
  funnelOn: boolean;
  publicUrl: string | null;
  /** BackendState 原值；沒裝或連不上背景服務為 null */
  backendState: string | null;
  /** Self.CapMap 有 funnel 與 https＝true；缺＝false；不知道＝null */
  funnelAllowed: boolean | null;
}

interface RawTailscaleStatus {
  BackendState?: unknown;
  Self?: {
    DNSName?: unknown;
    Online?: unknown;
    CapMap?: unknown;
    Capabilities?: unknown;
  };
}

interface RawServeSection {
  Web?: Record<
    string,
    {
      Handlers?: Record<string, { Proxy?: unknown }>;
    }
  >;
  AllowFunnel?: Record<string, unknown>;
}

interface RawFunnelStatus extends RawServeSection {
  Foreground?: Record<string, RawServeSection>;
}

function normalizeDnsName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.trim().replace(/\.$/, '');
  return cleaned || null;
}

function proxyMatchesPort(proxy: unknown, targetPort: number): boolean {
  if (typeof proxy !== 'string' || !proxy.trim()) return false;
  try {
    const u = new URL(proxy.trim());
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    const host = u.hostname.toLowerCase();
    if (host !== '127.0.0.1' && host !== 'localhost' && host !== '::1' && host !== '[::1]') {
      return false;
    }
    const effectivePort = u.port ? Number(u.port) : u.protocol === 'https:' ? 443 : 80;
    return effectivePort === targetPort;
  } catch {
    return false;
  }
}

function splitHostPort(hostPort: string): { host: string; port: string | null } {
  const idx = hostPort.lastIndexOf(':');
  if (idx === -1) return { host: hostPort.replace(/\.$/, ''), port: null };
  return {
    host: hostPort.slice(0, idx).replace(/\.$/, ''),
    port: hostPort.slice(idx + 1) || null,
  };
}

function matchFunnelInSection(
  section: RawServeSection | undefined,
  targetPort: number,
  selfDnsName: string | null,
): { matched: true; publicUrl: string | null } | { matched: false } {
  if (!section?.AllowFunnel || !section.Web) return { matched: false };

  for (const [hostPort, allowed] of Object.entries(section.AllowFunnel)) {
    if (allowed !== true) continue;
    const webConfig = section.Web[hostPort];
    const handlers = webConfig?.Handlers;
    if (!handlers) continue;

    const hasMatchingProxy = Object.values(handlers).some((h) => proxyMatchesPort(h?.Proxy, targetPort));
    if (!hasMatchingProxy) continue;

    const { host, port } = splitHostPort(hostPort);
    const hostname = selfDnsName ?? (host || null);
    if (!hostname) return { matched: true, publicUrl: null };
    const publicUrl = port && port !== '443' ? `https://${hostname}:${port}` : `https://${hostname}`;
    return { matched: true, publicUrl };
  }

  return { matched: false };
}

/** Funnel 需要的兩個節點能力（tailscale 原始碼 verifyFunnelEnabled：nodecap.HTTPS、nodecap.Funnel） */
const FUNNEL_CAPS = ['funnel', 'https'] as const;

function parseFunnelAllowed(self: RawTailscaleStatus['Self']): boolean | null {
  const capMap = self?.CapMap;
  if (capMap && typeof capMap === 'object' && !Array.isArray(capMap)) {
    return FUNNEL_CAPS.every((cap) => Object.prototype.hasOwnProperty.call(capMap, cap));
  }
  const caps = self?.Capabilities;
  if (Array.isArray(caps)) {
    return FUNNEL_CAPS.every((cap) => caps.includes(cap));
  }
  return null;
}

/** 解析 `tailscale status --json` 輸出；不是 JSON 時 parsed 為 false（多半是連不上背景服務的錯誤訊息） */
export function parseTailscaleStatusJson(stdout: string): {
  parsed: boolean;
  connected: boolean;
  backendState: string | null;
  dnsName: string | null;
  funnelAllowed: boolean | null;
} {
  let parsed: RawTailscaleStatus;
  try {
    parsed = JSON.parse(stdout) as RawTailscaleStatus;
  } catch {
    return { parsed: false, connected: false, backendState: null, dnsName: null, funnelAllowed: null };
  }
  if (!parsed || typeof parsed !== 'object') {
    return { parsed: false, connected: false, backendState: null, dnsName: null, funnelAllowed: null };
  }
  const backendState = typeof parsed.BackendState === 'string' ? parsed.BackendState : null;
  const online = parsed.Self?.Online;
  const connected = backendState === 'Running' && online !== false;
  const dnsName = normalizeDnsName(parsed.Self?.DNSName);
  return { parsed: true, connected, backendState, dnsName, funnelAllowed: connected ? parseFunnelAllowed(parsed.Self) : null };
}

/** 解析 `tailscale funnel status --json` 輸出，判斷指定本機埠是否開了 Funnel */
export function parseFunnelStatusJson(
  stdout: string,
  targetPort: number,
  selfDnsName: string | null,
): { funnelOn: boolean; publicUrl: string | null } {
  if (!stdout.trim()) return { funnelOn: false, publicUrl: null };
  let parsed: RawFunnelStatus;
  try {
    parsed = JSON.parse(stdout) as RawFunnelStatus;
  } catch {
    return { funnelOn: false, publicUrl: null };
  }
  if (!parsed || typeof parsed !== 'object') return { funnelOn: false, publicUrl: null };

  const topMatch = matchFunnelInSection(parsed, targetPort, selfDnsName);
  if (topMatch.matched) return { funnelOn: true, publicUrl: topMatch.publicUrl };

  if (parsed.Foreground && typeof parsed.Foreground === 'object') {
    for (const fgSection of Object.values(parsed.Foreground)) {
      const fgMatch = matchFunnelInSection(fgSection, targetPort, selfDnsName);
      if (fgMatch.matched) return { funnelOn: true, publicUrl: fgMatch.publicUrl };
    }
  }

  return { funnelOn: false, publicUrl: null };
}

/** 每種失敗的白話說明，都要講「下一步要做什麼」 */
export function funnelErrorMessage(code: FunnelErrorCode, opts: { on?: boolean; detail?: string; backendState?: string | null } = {}): string {
  const on = opts.on ?? true;
  const detail = opts.detail ? `（Tailscale 說：${opts.detail.slice(0, 160)}）` : '';
  switch (code) {
    case 'tailscale_missing':
      return '這台電腦找不到 Tailscale。下一步：到 tailscale.com/download 下載安裝（Mac 從官網或 App Store 裝都可以），打開並登入後再試一次。';
    case 'tailscale_not_running':
      return '連不上 Tailscale。下一步：打開「Tailscale」App（選單列會出現 Tailscale 圖示），再試一次。';
    case 'tailscale_needs_login':
      return 'Tailscale 還沒登入。下一步：打開 Tailscale App，用 Google、Apple 或 Microsoft 帳號登入，再試一次。';
    case 'tailscale_needs_machine_auth':
      return '這台電腦在 Tailscale 還沒被核准。下一步：請 Tailscale 帳號的管理員到 login.tailscale.com 的 Machines 頁面核准這台電腦，再試一次。';
    case 'tailscale_stopped':
      return 'Tailscale 的連線是關著的。下一步：點選單列的 Tailscale 圖示，把連線打開，再試一次。';
    case 'tailscale_offline':
      return `Tailscale 目前沒有連線${opts.backendState ? `（狀態：${opts.backendState}）` : ''}。下一步：確認網路正常、Tailscale App 已開啟並登入，等幾秒再試一次。`;
    case 'funnel_needs_approval':
      return '這個 Tailscale 帳號第一次使用對外網址，要先到 Tailscale 網站按一下「啟用」。下一步：按「打開啟用頁」，啟用後回到這裡按「再試一次」。';
    case 'funnel_timeout':
      return on
        ? '開啟對外網址太久沒有回應。下一步：確認網路正常、Tailscale 已連線後再試一次；一直失敗就結束 Tailscale App 再打開。'
        : '關閉對外網址太久沒有回應。下一步：等一下再試一次。';
    case 'funnel_failed':
      return on
        ? `沒辦法開啟對外網址${detail}。下一步：打開 Tailscale App 確認已登入、連線開著，再試一次。`
        : `沒辦法關閉對外網址${detail}。下一步：等一下再試一次。`;
  }
}

/** 沒連線時依 BackendState 分類 */
function notConnectedCode(backendState: string | null): FunnelErrorCode {
  switch (backendState) {
    case 'NeedsLogin':
      return 'tailscale_needs_login';
    case 'NeedsMachineAuth':
      return 'tailscale_needs_machine_auth';
    case 'Stopped':
      return 'tailscale_stopped';
    case null:
      return 'tailscale_not_running';
    default:
      return 'tailscale_offline';
  }
}

export interface TailscaleClientOptions {
  findCli?: () => string | null;
  runner?: CommandRunner;
  timeoutMs?: number;
  /** 開 Funnel 的逾時（預設 FUNNEL_ON_TIMEOUT_MS） */
  funnelOnTimeoutMs?: number;
}

export type SetFunnelFailure = {
  ok: false;
  code: FunnelErrorCode;
  /** 白話說明＋下一步 */
  reason: string;
  /** 只有 funnel_needs_approval 有值，已通過白名單 */
  approveUrl: string | null;
};
export type SetFunnelResult = { ok: true } | SetFunnelFailure;

function failure(code: FunnelErrorCode, opts: Parameters<typeof funnelErrorMessage>[1] = {}, approveUrl: string | null = null): SetFunnelFailure {
  return { ok: false, code, reason: funnelErrorMessage(code, opts), approveUrl };
}

type CommandError = Error & { stdout?: string; stderr?: string; killed?: boolean; code?: unknown };

export class TailscaleClient {
  private readonly findCli: () => string | null;
  private readonly runner: CommandRunner;
  private readonly timeoutMs: number;
  private readonly funnelOnTimeoutMs: number;

  constructor(opts: TailscaleClientOptions = {}) {
    this.findCli = opts.findCli ?? (() => findTailscaleCli());
    this.runner = opts.runner ?? execFileRunner;
    this.timeoutMs = opts.timeoutMs ?? TAILSCALE_TIMEOUT_MS;
    this.funnelOnTimeoutMs = opts.funnelOnTimeoutMs ?? FUNNEL_ON_TIMEOUT_MS;
  }

  private run(cli: string, args: readonly string[], opts: Omit<CommandOptions, 'env'> = { timeoutMs: this.timeoutMs }) {
    return this.runner(cli, args, { ...opts, env: { ...TAILSCALE_CLI_ENV } });
  }

  /**
   * `tailscale status --json`。沒登入時有些版本以非 0 結束但仍印出 JSON，所以失敗時也試著解析 stdout。
   * 完全沒有 JSON（背景服務沒在跑）時 parsed 為 false。
   */
  private async readStatus(cli: string): Promise<ReturnType<typeof parseTailscaleStatusJson>> {
    try {
      const out = await this.run(cli, ['status', '--json']);
      return parseTailscaleStatusJson(out.stdout);
    } catch (err) {
      return parseTailscaleStatusJson((err as CommandError).stdout ?? '');
    }
  }

  async getStatus(port: number): Promise<TailscaleStatusInfo> {
    const cli = this.findCli();
    if (!cli) {
      return { state: 'missing', funnelOn: false, publicUrl: null, backendState: null, funnelAllowed: null };
    }

    const parsed = await this.readStatus(cli);
    if (!parsed.connected) {
      return { state: 'down', funnelOn: false, publicUrl: null, backendState: parsed.backendState, funnelAllowed: null };
    }
    const base = { state: 'ok' as const, backendState: parsed.backendState, funnelAllowed: parsed.funnelAllowed };

    let funnelOut: CommandResult;
    try {
      funnelOut = await this.run(cli, ['funnel', 'status', '--json']);
    } catch {
      return { ...base, funnelOn: false, publicUrl: null };
    }

    const funnel = parseFunnelStatusJson(funnelOut.stdout, port, parsed.dnsName);
    return { ...base, funnelOn: funnel.funnelOn, publicUrl: funnel.publicUrl };
  }

  async setFunnel(port: number, on: boolean): Promise<SetFunnelResult> {
    const cli = this.findCli();
    if (!cli) return failure('tailscale_missing', { on });

    const parsed = await this.readStatus(cli);
    if (!parsed.connected) {
      return failure(notConnectedCode(parsed.backendState), { on, backendState: parsed.backendState });
    }

    // 依 Tailscale 官方文件：開啟用 `tailscale funnel --bg <port>`，關閉用 `tailscale funnel --https=443 off`
    if (!on) {
      try {
        await this.run(cli, ['funnel', '--https=443', 'off']);
        return { ok: true };
      } catch (err) {
        const e = err as CommandError;
        if (e.killed) return failure('funnel_timeout', { on });
        return failure('funnel_failed', { on, detail: firstLine(e.stderr) || firstLine(e.stdout) });
      }
    }

    // 第一次用 Funnel 時 CLI 會印出啟用網址（stdout），然後等使用者到網站按「啟用」（或直接以 0 結束）。
    // 讀到網址就結束子程序，不等到逾時。
    let out: CommandResult;
    try {
      out = await this.run(cli, ['funnel', '--bg', String(port)], {
        timeoutMs: this.funnelOnTimeoutMs,
        onOutput: (text) => extractApproveUrl(text) !== null,
      });
    } catch (err) {
      const e = err as CommandError;
      const approveUrl = extractApproveUrl(`${e.stdout ?? ''}\n${e.stderr ?? ''}`);
      if (approveUrl) return failure('funnel_needs_approval', { on }, approveUrl);
      if (e.killed) return failure('funnel_timeout', { on });
      return failure('funnel_failed', { on, detail: firstLine(e.stderr) || firstLine(e.stdout) });
    }
    const approveUrl = extractApproveUrl(`${out.stdout}\n${out.stderr}`);
    if (approveUrl) return failure('funnel_needs_approval', { on }, approveUrl);
    return { ok: true };
  }
}

function firstLine(text: string | undefined): string {
  return (text ?? '').trim().split(/\r?\n/)[0]?.trim() ?? '';
}
