import fs from 'node:fs';
import path from 'node:path';
import type { BrouterSetupFile, BrouterState, RuntimeMode, ServiceState, SystemStatusResponse, TdxQuotaStatus } from '@cgel/shared';
import { config } from '../config.js';
import { readBrouterSetup } from '../routes/brouterSetup.js';
import { getRuntimePort } from './restart.js';
import {
  execFileRunner,
  TailscaleClient,
  TAILSCALE_TIMEOUT_MS,
  type CommandRunner,
  type SetFunnelFailure,
  type SetFunnelResult,
  type TailscaleClientOptions,
} from './tailscale.js';

export const STATUS_CACHE_TTL_MS = 5000;
export const BROUTER_PROBE_TIMEOUT_MS = 2000;

export type ProbeFetch = (input: string, init?: RequestInit) => Promise<Response>;

export interface SystemStatusOptions {
  repoRoot?: string;
  dataDir?: string;
  brouterDir?: string;
  brouterUrl?: string;
  osmLocalDb?: string;
  osmLocalEnabled?: boolean;
  port?: number;
  startedAt?: number;
  clock?: () => number;
  cacheTtlMs?: number;
  brouterTimeoutMs?: number;
  fetchImpl?: ProbeFetch;
  runner?: CommandRunner;
  tailscale?: TailscaleClient | TailscaleClientOptions;
  existsSync?: (p: string) => boolean;
  /** 執行方式（預設 config.runtimeMode）。packaged 時不執行 git */
  mode?: RuntimeMode;
  /** 安裝包的路網下載進度（預設讀 config.brouterSetupFile） */
  readBrouterSetup?: () => BrouterSetupFile | null;
  /** 取得 TDX 月用量狀態（由 app.ts 注入 services.mapData.tdx.quotaStatus） */
  getTdxQuota?: () => TdxQuotaStatus | null;
}

export interface PackageInfo {
  version: string;
  /** 打包時寫入的 git commit 短碼（scripts/package-mac/bundle.ts）；開發模式的 package.json 沒有 */
  gitCommit: string | null;
}

/** 讀 <repoRoot>/package.json 的版本；安裝包裡是 Resources/server/package.json（打包時另外寫入 gitCommit） */
export function readPackageInfo(repoRoot: string): PackageInfo {
  try {
    const raw = fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8');
    const pkg = JSON.parse(raw) as { version?: unknown; gitCommit?: unknown };
    return {
      version: typeof pkg.version === 'string' && pkg.version ? pkg.version : '0.0.0',
      gitCommit: typeof pkg.gitCommit === 'string' && pkg.gitCommit ? pkg.gitCommit : null,
    };
  } catch {
    return { version: '0.0.0', gitCommit: null };
  }
}

export class SystemStatusService {
  private readonly repoRoot: string;
  private readonly brouterDir: string;
  private readonly brouterUrl: string;
  private readonly osmLocalDb: string;
  private readonly osmLocalEnabled: boolean;
  private readonly portOverride: number | undefined;
  private readonly startedAt: number;
  private readonly clock: () => number;
  private readonly cacheTtlMs: number;
  private readonly brouterTimeoutMs: number;
  private readonly fetchImpl: ProbeFetch;
  private readonly runner: CommandRunner;
  private readonly tailscale: TailscaleClient;
  private readonly existsSync: (p: string) => boolean;
  private readonly mode: RuntimeMode;
  private readonly readSetup: () => BrouterSetupFile | null;
  private readonly getTdxQuota: () => TdxQuotaStatus | null;

  private readonly version: string;
  private readonly packagedCommit: string | null;
  private commitPromise: Promise<string | null> | null = null;
  private cached: { at: number; data: SystemStatusResponse } | null = null;
  private inFlight: Promise<SystemStatusResponse> | null = null;

  constructor(opts: SystemStatusOptions = {}) {
    this.repoRoot = opts.repoRoot ?? config.repoRoot;
    const dataDir = opts.dataDir ?? config.dataDir;
    this.brouterDir = opts.brouterDir ?? path.join(dataDir, 'brouter');
    this.brouterUrl = opts.brouterUrl ?? config.brouterUrl;
    this.osmLocalDb = opts.osmLocalDb ?? config.osmLocalDb;
    this.osmLocalEnabled = opts.osmLocalEnabled ?? config.osmLocalEnabled;
    this.portOverride = opts.port;
    this.startedAt = opts.startedAt ?? config.startedAt;
    this.clock = opts.clock ?? Date.now;
    this.cacheTtlMs = opts.cacheTtlMs ?? STATUS_CACHE_TTL_MS;
    this.brouterTimeoutMs = opts.brouterTimeoutMs ?? BROUTER_PROBE_TIMEOUT_MS;
    this.fetchImpl = opts.fetchImpl ?? ((url, init) => fetch(url, init));
    this.runner = opts.runner ?? execFileRunner;
    this.tailscale =
      opts.tailscale instanceof TailscaleClient
        ? opts.tailscale
        : new TailscaleClient({ runner: this.runner, ...opts.tailscale });
    this.existsSync = opts.existsSync ?? fs.existsSync;
    this.mode = opts.mode ?? config.runtimeMode;
    this.readSetup = opts.readBrouterSetup ?? (() => readBrouterSetup(config.brouterSetupFile));
    this.getTdxQuota = opts.getTdxQuota ?? (() => null);
    const pkg = readPackageInfo(this.repoRoot);
    this.version = pkg.version;
    this.packagedCommit = pkg.gitCommit;
  }

  private currentPort(): number {
    return this.portOverride ?? getRuntimePort() ?? config.port;
  }

  /**
   * git commit 短碼。安裝包模式不執行 git：沒裝 Xcode 命令列工具的 Mac 上，/usr/bin/git 會跳出「安裝命令列開發者工具」視窗；
   * 改用打包時寫進 package.json 的 gitCommit。
   */
  private getCommit(): Promise<string | null> {
    if (this.mode === 'packaged') return Promise.resolve(this.packagedCommit);
    if (!this.commitPromise) {
      this.commitPromise = this.runner('git', ['rev-parse', '--short', 'HEAD'], {
        cwd: this.repoRoot,
        timeoutMs: TAILSCALE_TIMEOUT_MS,
      })
        .then((res) => res.stdout.trim() || null)
        .catch(() => null);
    }
    return this.commitPromise;
  }

  private async probeBrouter(): Promise<{
    state: BrouterState;
    percent: number | null;
    downloadError: string | null;
    external: boolean;
  }> {
    const setup = this.readSetup();
    if (setup?.kind === 'downloading') {
      return { state: 'downloading', percent: setup.percent, downloadError: null, external: false };
    }
    const probed = await this.probeBrouterEngine();
    const downloadError =
      probed.state === 'missing' && setup?.kind === 'download_failed' ? (setup.message || '下載失敗') : null;
    return { state: probed.state, percent: null, downloadError, external: probed.external };
  }

  private async probeBrouterEngine(): Promise<{ state: ServiceState; external: boolean }> {
    const hasLocalDir = this.existsSync(this.brouterDir);
    // 先實際探測 BROUTER_URL：若本機已有外部 BRouter（例如 npm 版啟動的 17777）在聽，即使 data/brouter 不存在也算正常可用
    try {
      const res = await this.fetchImpl(this.brouterUrl, {
        method: 'GET',
        signal: AbortSignal.timeout(this.brouterTimeoutMs),
      });
      await res.body?.cancel?.().catch(() => {});
      return { state: 'ok', external: !hasLocalDir };
    } catch {
      return { state: hasLocalDir ? 'down' : 'missing', external: false };
    }
  }

  private checkOsmLocal(): ServiceState {
    return this.osmLocalEnabled && this.existsSync(this.osmLocalDb) ? 'ok' : 'missing';
  }

  invalidateCache(): void {
    this.cached = null;
  }

  async getStatus(opts: { bypassCache?: boolean } = {}): Promise<SystemStatusResponse> {
    const now = this.clock();
    if (!opts.bypassCache && this.cached && now - this.cached.at < this.cacheTtlMs) {
      const setup = this.readSetup();
      if (setup?.kind === 'downloading') {
        return {
          ...this.cached.data,
          brouter: 'downloading',
          brouterDownloadPercent: setup.percent,
          brouterDownloadError: null,
          brouterExternal: false,
          tdxQuota: this.getTdxQuota(),
        };
      }
      const wasDownloading = this.cached.data.brouter === 'downloading';
      const failedChanged =
        this.cached.data.brouter === 'missing' &&
        (setup?.kind === 'download_failed') !== Boolean(this.cached.data.brouterDownloadError);
      if (!wasDownloading && !failedChanged) {
        return { ...this.cached.data, tdxQuota: this.getTdxQuota() };
      }
    }
    if (!opts.bypassCache && this.inFlight) {
      return this.inFlight;
    }

    const work = (async (): Promise<SystemStatusResponse> => {
      const port = this.currentPort();
      const [commit, brouter, tailscale] = await Promise.all([
        this.getCommit(),
        this.probeBrouter(),
        this.tailscale.getStatus(port),
      ]);
      const data: SystemStatusResponse = {
        server: {
          version: this.version,
          commit,
          port,
          startedAt: this.startedAt,
          mode: this.mode,
        },
        brouter: brouter.state,
        brouterDownloadPercent: brouter.percent,
        brouterDownloadError: brouter.downloadError,
        brouterExternal: brouter.external,
        osmLocal: this.checkOsmLocal(),
        tailscale,
        tdxQuota: this.getTdxQuota(),
      };
      this.cached = { at: this.clock(), data };
      return data;
    })();

    if (!opts.bypassCache) {
      this.inFlight = work;
    }
    try {
      return await work;
    } finally {
      if (this.inFlight === work) {
        this.inFlight = null;
      }
    }
  }

  async setFunnel(on: boolean): Promise<{ ok: true; status: SystemStatusResponse } | SetFunnelFailure> {
    const port = this.currentPort();
    const res: SetFunnelResult = await this.tailscale.setFunnel(port, on);
    if (!res.ok) {
      // 失敗也清快取：使用者剛在 Tailscale 網站按了啟用、或剛登入，下一次輪詢要拿到新狀態
      this.invalidateCache();
      return res;
    }
    this.invalidateCache();
    const status = await this.getStatus({ bypassCache: true });
    return { ok: true, status };
  }
}
