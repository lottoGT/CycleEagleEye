/**
 * 路線引擎的「準備中」狀態與依執行方式而定的錯誤訊息。
 *
 * Mac 安裝包第一次開啟時，桌面程式下載台灣路網，進度寫在 BrouterSetupFile（路徑由 CGEL_BROUTER_SETUP_FILE 告訴 server）。
 * 這裡讀那個檔；寫檔的桌面程式已經不在（當掉沒刪檔）就當作沒有。
 */
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Hono, type MiddlewareHandler } from 'hono';
import { API, BrouterSetupFile, type BrouterRecoveryStatus, type RuntimeMode } from '@cgel/shared';
import { requireHost } from '../auth/hostSession.js';
import { config } from '../config.js';
import { apiError } from '../errors.js';
import { isLocalRequest } from '../setup/localOnly.js';

export interface BrouterSetupReaderDeps {
  readFile?: (file: string) => string;
  isAlive?: (pid: number) => boolean;
}

/** 程序還在不在（signal 0 只檢查，不送訊號）。EPERM＝在但不是我們的使用者，也算在 */
export function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException)?.code === 'EPERM';
  }
}

/** 讀下載進度檔；沒有檔、格式不對、寫檔的程序不在 → null */
export function readBrouterSetup(file: string | null, deps: BrouterSetupReaderDeps = {}): BrouterSetupFile | null {
  if (!file) return null;
  let raw: string;
  try {
    raw = (deps.readFile ?? ((f) => fs.readFileSync(f, 'utf8')))(file);
  } catch {
    return null;
  }
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return null;
  }
  const parsed = BrouterSetupFile.safeParse(json);
  if (!parsed.success) return null;
  if (!(deps.isAlive ?? isProcessAlive)(parsed.data.pid)) return null;
  return parsed.data;
}

/** 開發模式（終端機）維持原本的說明；桌面程式與安裝包叫使用者用選單列 */
export function engineOfflineMessage(mode: RuntimeMode): string {
  if (mode === 'dev') return '連不上路由引擎 BRouter。請在終端機執行 npm run brouter:start 後再試一次。';
  return '路線引擎沒有在執行，請點螢幕右上角選單列的 CycleEagleEye 圖示重新啟動，或結束後再打開程式。';
}

export function downloadingMessage(percent: number | null): string {
  return `台灣路網下載中${percent === null ? '' : `（${Math.floor(percent)}%）`}，下載完成後就能規劃路線。`;
}

export function downloadFailedMessage(message: string | null): string {
  return `台灣路網下載失敗${message ? `（${message}）` : ''}，請到「設定 → 系統狀態」按「下載台灣路網」。`;
}

type State = BrouterRecoveryStatus['state'];
interface Runner {
  mode: RuntimeMode;
  probe(): Promise<'running' | 'offline' | 'unavailable'>;
  check(): Promise<State>;
  launch(action: 'start' | 'download'): ChildProcess;
  setup(): BrouterSetupFile | null;
}

const startScript = path.join(config.repoRoot, 'scripts/brouter-start.sh');
const runner: Runner = {
  mode: config.runtimeMode,
  setup: () => readBrouterSetup(config.brouterSetupFile),
  async probe() {
    try {
      // BRouter 根路徑也可能回 4xx。逾時或 5xx 不能當成埠是空的，也不能宣告已就緒。
      const res = await fetch(config.brouterUrl, { signal: AbortSignal.timeout(1000), redirect: 'manual' });
      await res.body?.cancel().catch(() => {});
      return res.status < 500 ? 'running' : 'unavailable';
    } catch (err) {
      const code = (err as { cause?: NodeJS.ErrnoException }).cause?.code;
      return code === 'ECONNREFUSED' ? 'offline' : 'unavailable';
    }
  },
  async check() {
    const url = new URL(config.brouterUrl);
    if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(url.hostname) || url.pathname !== '/') {
      return 'external';
    }
    if (config.packaged) {
      const dir = path.join(config.dataDir, 'brouter', 'segments4');
      return ['E120_N20', 'E120_N25', 'E115_N20', 'E115_N25'].every((id) => fs.existsSync(path.join(dir, id + '.rd5')))
        ? 'stopped' : 'missing';
    }
    return new Promise<State>((resolve) => {
      execFile('bash', [startScript, '--check'], { timeout: 5000 }, (err) => {
        resolve(!err ? 'stopped' : err.code === 2 ? 'missing' : err.code === 3 ? 'java_missing' : 'failed');
      });
    });
  },
  launch(action) {
    const args = action === 'download'
      ? [path.join(config.repoRoot, 'scripts/brouter-setup.sh')]
      : [startScript, '--server', new URL(config.brouterUrl).port || '80'];
    return spawn('bash', args, { cwd: config.repoRoot, stdio: ['ignore', 'inherit', 'inherit'] });
  },
};

/** 只保留自己 spawn 的 handle。腳本用 exec 換成 Java，整段生命週期都是同一個 PID。 */
export class BrouterController {
  private owned: ChildProcess | null = null;
  private pending: Promise<BrouterRecoveryStatus> | null = null;
  private closing = false;
  private downloading = false;

  constructor(private readonly run: Runner) {}

  private result(state: State, percent: number | null = null): BrouterRecoveryStatus {
    return { mode: this.run.mode, state, percent };
  }

  private async inspect(): Promise<BrouterRecoveryStatus> {
    const setup = this.run.setup();
    if (setup?.kind === 'downloading') return this.result('downloading', setup.percent);
    const probe = await this.run.probe();
    if (probe === 'running') return this.result('running');
    if (probe === 'unavailable') return this.result('failed');
    return this.result(await this.run.check());
  }

  async status(): Promise<BrouterRecoveryStatus> {
    if (this.downloading) return this.result('downloading');
    if (this.pending) return this.result('starting');
    return this.inspect().catch(() => this.result('failed'));
  }

  start(download = false): Promise<BrouterRecoveryStatus> {
    if (this.pending) return this.pending;
    if (this.downloading) return Promise.resolve(this.result('downloading'));
    this.pending = this.perform(download)
      .catch(() => this.result('failed'))
      .finally(() => { this.pending = null; });
    return this.pending;
  }

  private async perform(download: boolean): Promise<BrouterRecoveryStatus> {
    const status = await this.inspect();
    if (this.closing) return this.result('failed');
    if (this.run.mode !== 'dev') return status;
    if (download ? status.state !== 'missing' : status.state !== 'stopped') return status;
    if (this.owned) return this.result('failed');
    const child = this.run.launch(download ? 'download' : 'start');
    this.owned = child;
    this.downloading = download;
    const finished = (code: number | null) => {
      if (this.owned !== child) return;
      this.owned = null;
      this.downloading = false;
      if (download && code === 0 && !this.closing) void this.start();
    };
    child.once('error', () => finished(null));
    child.once('exit', finished);
    if (download) return this.result('downloading');

    const deadline = Date.now() + 20_000;
    while (!this.closing && this.owned === child && Date.now() < deadline) {
      if (await this.run.probe() === 'running') return this.result('running');
      await delay(300);
    }
    if (!this.closing && this.owned === child) await this.stopOwned();
    return this.result('failed');
  }

  private async stopOwned(): Promise<void> {
    const child = this.owned;
    if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        if (this.owned === child) child.kill('SIGKILL');
        resolve();
      }, 3000);
      child.once('close', () => {
        clearTimeout(timer);
        resolve();
      });
      child.kill('SIGTERM');
    });
  }

  /** 無法等候非同步清理的 exit 事件也只對自己的子程序送訊號。 */
  onExit(): void {
    this.owned?.kill('SIGTERM');
  }

  async shutdown(): Promise<void> {
    this.closing = true;
    await this.stopOwned();
  }
}

export const brouter = new BrouterController(runner);

const recoveryGuard: MiddlewareHandler = async (c, next) => {
  const forbidden = () => apiError(c, 403, 'forbidden', '只允許主辦人從本機或同源操作');
  const url = new URL(c.req.url);
  const host = c.req.header('host') ?? url.host;
  const site = c.req.header('sec-fetch-site');
  const origin = c.req.header('origin');
  const protocol = c.req.header('x-forwarded-proto') === 'https' ? 'https:' : url.protocol;
  if (site && site !== 'same-origin' && site !== 'none') return forbidden();
  // 同源 GET 常省略 Origin。提供 Origin 時即使是本機，也不可接受跨來源請求。
  if (origin !== undefined) {
    if (origin !== `${protocol}//${host}`) return forbidden();
  } else if (!(site === 'same-origin' && c.req.method === 'GET')) {
    if (!isLocalRequest({ host, headers: c.req.raw.headers })) return forbidden();
    const peer = c.env?.incoming?.socket?.remoteAddress;
    if (peer && !['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(peer)) return forbidden();
  }
  // requireHost 預設拒絕時回 401，此管理端點統一回 403。
  const denied = await requireHost(c, async () => {
    if (url.search || (c.req.method === 'POST' && (await c.req.arrayBuffer()).byteLength)) {
      c.res = apiError(c, 400, 'bad_request', '此操作不接受參數');
      return;
    }
    c.header('Cache-Control', 'no-store');
    await next();
  });
  if (denied) return forbidden();
};

export function brouterRoutes(controller = brouter) {
  const app = new Hono();
  app.get(API.brouterStatus, recoveryGuard, async (c) => c.json(await controller.status()));
  app.post(API.brouterStart, recoveryGuard, async (c) => c.json(await controller.start()));
  app.post(API.brouterDownload, recoveryGuard, async (c) => c.json(await controller.start(true)));
  return app;
}
