/**
 * 影片工具（T-20261225-03）：FFmpeg 等執行檔不隨安裝包發布，由這裡在背景從 npm 官方網址下載固定版本。
 *
 * 流程：查磁碟空間 → 下載到 `<dir>/<版本>.tgz.part`（邊下載邊算 sha512）→ 比對 → 解到 `<版本>.tmp`
 * → 設執行權限、檢查清單 → 改名成 `<版本>` → 刪舊版本資料夾。任何一步失敗或取消都清掉暫存；
 * 影片正在產生時不換、不刪。離線或失敗時安靜地自動重試（30 秒起加倍，上限 10 分鐘），也可手動重試。
 * 已安裝且快速檢查通過就完全不連網。
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  VIDEO_TOOLS_LICENSE_URL,
  VIDEO_TOOLS_PACKAGE_URL,
  VIDEO_TOOLS_SOURCE_LABEL,
  type VideoToolsState,
  type VideoToolsStatusResponse,
} from '@cgel/shared';
import { downloadToFile, PackInstallError, type FetchFn } from '../packCore/download.js';
import { extractTgz, TgzError } from '../packCore/tgz.js';
import { PINNED_VIDEO_TOOLS, videoToolsVersionDir, type VideoToolsSpec } from './spec.js';

export interface VideoToolsServiceOptions {
  /** `<userData>/video-tools`；null = 這台不用下載（開發模式） */
  dir: string | null;
  /** 影片功能現在是否需要這些工具（使用影片套件時）；預設只要有 dir 就需要 */
  isRequired?: () => boolean;
  isBusy?: () => boolean;
  /** 工具就緒時呼叫（讓等待中的影片工作開始） */
  onReady?: () => void;
  fetchImpl?: FetchFn;
  spec?: VideoToolsSpec;
  platformSupported?: boolean;
  clock?: () => number;
  /** 下面三個只給測試 */
  freeBytes?: (dir: string) => number;
  retryBaseMs?: number;
  stallMs?: number;
  log?: (message: string) => void;
}

const RETRY_BASE_MS = 30_000;
const RETRY_MAX_MS = 10 * 60_000;
/** 這麼久沒收到任何資料就放棄這次下載 */
const STALL_MS = 60_000;
/** 解開約 18 MB，留餘裕 */
const MAX_UNPACKED_BYTES = 100 * 1024 * 1024;
const MIN_FREE_BYTES = 100 * 1024 * 1024;
/** 這個資料夾裡歸本服務管理、可以清掉的名稱 */
const OWNED_NAME = /^\d+\.\d+\.\d+(\.tmp|\.tgz\.part)?$/;

function diskFreeBytes(dir: string): number {
  const s = fs.statfsSync(dir);
  return Number(s.bavail) * Number(s.bsize);
}

export class VideoToolsService {
  private readonly spec: VideoToolsSpec;
  private readonly fetchImpl: FetchFn;
  private run: { abort: AbortController; state: VideoToolsState; promise: Promise<void> } | null = null;
  private error: { message: string; next: string; retryAt: number } | null = null;
  private failures = 0;
  private timer: NodeJS.Timeout | null = null;
  private disposed = false;

  constructor(private readonly opts: VideoToolsServiceOptions) {
    this.spec = opts.spec ?? PINNED_VIDEO_TOOLS;
    this.fetchImpl = opts.fetchImpl ?? ((url, init) => fetch(url, init));
    this.removeLeftovers();
  }

  get required(): boolean {
    return this.opts.dir !== null && (this.opts.isRequired?.() ?? true);
  }

  /** 目前版本的工具資料夾；這台不用工具時是 null */
  get binariesDir(): string | null {
    return this.opts.dir ? videoToolsVersionDir(this.opts.dir, this.spec.version) : null;
  }

  /** 每次使用前的快速檢查：檔案、大小、執行權限 */
  private installedOk(): boolean {
    const dir = this.binariesDir;
    if (!dir) return false;
    try {
      for (const f of this.spec.files) {
        const p = path.join(dir, f.name);
        const st = fs.lstatSync(p);
        if (!st.isFile() || st.size !== f.size) return false;
        if (f.executable) fs.accessSync(p, fs.constants.X_OK);
      }
      return true;
    } catch {
      return false;
    }
  }

  /** 影片能不能用工具了；壞掉或缺少時順便排下載 */
  isReady(): boolean {
    if (!this.required) return true;
    if (this.installedOk()) return true;
    this.ensure();
    return false;
  }

  state(): VideoToolsState {
    if (!this.required) return { state: 'ready' };
    if (this.run) return this.run.state;
    if (this.installedOk()) return { state: 'ready' };
    if (this.error) return { state: 'error', ...this.error };
    return { state: 'missing' };
  }

  status(): VideoToolsStatusResponse {
    return {
      required: this.required,
      version: this.spec.version,
      downloadBytes: this.spec.downloadBytes,
      sourceLabel: VIDEO_TOOLS_SOURCE_LABEL,
      packageUrl: VIDEO_TOOLS_PACKAGE_URL,
      licenseUrl: VIDEO_TOOLS_LICENSE_URL,
      status: this.state(),
    };
  }

  /** 需要且還沒裝好就開始下載；上次失敗時等排定的重試時間，不重複打 */
  ensure(): void {
    if (this.disposed || !this.required || this.run) return;
    if (this.installedOk()) {
      this.error = null;
      this.removeOldVersions();
      return;
    }
    if (this.timer) return;
    this.begin();
  }

  /** 主辦人按「重試」 */
  retry(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.failures = 0;
    this.ensure();
  }

  cancel(): void {
    this.run?.abort.abort(new Error('cancelled'));
  }

  whenIdle(): Promise<void> {
    return this.run?.promise ?? Promise.resolve();
  }

  dispose(): void {
    this.disposed = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.cancel();
  }

  private removeLeftovers(): void {
    const base = this.opts.dir;
    if (!base) return;
    try {
      for (const name of fs.readdirSync(base)) {
        if (OWNED_NAME.test(name) && /\.(tmp|part)$/.test(name)) fs.rmSync(path.join(base, name), { recursive: true, force: true });
      }
    } catch {
      // 資料夾還不存在
    }
  }

  /** 目前版本可用之後才清其他版本；影片產生中不動 */
  private removeOldVersions(): void {
    const base = this.opts.dir;
    if (!base || this.opts.isBusy?.()) return;
    try {
      for (const name of fs.readdirSync(base)) {
        if (name !== this.spec.version && OWNED_NAME.test(name)) fs.rmSync(path.join(base, name), { recursive: true, force: true });
      }
    } catch {
      // 下次再清
    }
  }

  private begin(): void {
    const abort = new AbortController();
    const run = {
      abort,
      state: { state: 'downloading', receivedBytes: 0, totalBytes: this.spec.downloadBytes, percent: 0 } as VideoToolsState,
      promise: Promise.resolve(),
    };
    this.run = run;
    run.promise = this.install(run).then((ok) => {
      this.run = null;
      if (!ok || this.disposed) return;
      this.removeOldVersions();
      this.opts.onReady?.();
    });
  }

  private async install(run: { abort: AbortController; state: VideoToolsState }): Promise<boolean> {
    const base = this.opts.dir!;
    const target = this.binariesDir!;
    const tmp = `${target}.tmp`;
    const part = `${target}.tgz.part`;
    const cleanup = () => {
      fs.rmSync(tmp, { recursive: true, force: true });
      fs.rmSync(part, { force: true });
    };
    const { signal } = run.abort;
    let stalled = false;
    let stall: NodeJS.Timeout | undefined;
    const watch = () => {
      clearTimeout(stall);
      stall = setTimeout(() => {
        stalled = true;
        run.abort.abort(new Error('stalled'));
      }, this.opts.stallMs ?? STALL_MS);
    };
    try {
      if (this.opts.platformSupported === false || (this.opts.platformSupported === undefined && !(process.platform === 'darwin' && process.arch === 'arm64'))) {
        throw new PackInstallError('影片工具目前只支援 Apple 晶片的 Mac', '其他電腦無法產生紀念影片');
      }
      fs.mkdirSync(base, { recursive: true });
      cleanup();
      if ((this.opts.freeBytes ?? diskFreeBytes)(base) < MIN_FREE_BYTES) {
        throw new PackInstallError('硬碟空間不足，無法下載影片工具', '請清出至少 100 MB 的空間後再按「重試」');
      }
      watch();
      const hex = await downloadToFile(this.spec.url, part, {
        fetchImpl: this.fetchImpl,
        signal,
        algorithm: 'sha512',
        maxBytes: this.spec.downloadBytes,
        approxMb: Math.ceil(this.spec.downloadBytes / 1024 / 1024),
        labels: { what: '影片工具', subject: '影片工具' },
        onProgress: (receivedBytes) => {
          watch();
          run.state = {
            state: 'downloading',
            receivedBytes,
            totalBytes: this.spec.downloadBytes,
            percent: Math.min(100, Math.round((receivedBytes / this.spec.downloadBytes) * 1000) / 10),
          };
        },
      });
      clearTimeout(stall);
      run.state = { state: 'installing' };
      if (`sha512-${Buffer.from(hex, 'hex').toString('base64')}` !== this.spec.integrity) {
        throw new PackInstallError('下載的檔案與官方校驗碼（sha512）不一致，已捨棄', '網路可能被中途改寫，換個網路或稍後再試');
      }
      const files = await extractTgz(part, tmp, { prefix: 'package/', maxBytes: MAX_UNPACKED_BYTES });
      const expected = new Map(this.spec.files.map((f) => [f.name, f]));
      if (files.length !== expected.size || files.some((n) => expected.get(n)?.size !== fs.statSync(path.join(tmp, n)).size)) {
        throw new PackInstallError('影片工具的檔案清單與預期不符，已捨棄', '請更新 CycleEagleEye，或稍後再試');
      }
      for (const f of this.spec.files) fs.chmodSync(path.join(tmp, f.name), f.executable ? 0o755 : 0o644);
      signal.throwIfAborted();
      // 全新安裝是放進新資料夾，不影響正在用別版工具的影片；要換掉現有資料夾才需要等
      if (this.opts.isBusy?.() && fs.existsSync(target)) throw new PackInstallError('有影片正在產生，等它完成後再安裝影片工具', '稍後會自動重試');
      fs.rmSync(target, { recursive: true, force: true });
      fs.renameSync(tmp, target);
      fs.rmSync(part, { force: true });
      this.error = null;
      this.failures = 0;
      return true;
    } catch (err) {
      cleanup();
      if (signal.aborted && !stalled) return false; // 取消或程式結束，不算錯誤
      this.fail(stalled ? new PackInstallError('下載中斷（太久沒有收到資料）', '請確認網路連線') : err);
      return false;
    } finally {
      clearTimeout(stall);
    }
  }

  private fail(err: unknown): void {
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    const described =
      err instanceof PackInstallError
        ? // 共用下載器的提示寫「按下載」，這裡是自動下載
          { message: err.message, next: err.next.replace(/^請確認網路連線後再按.*$/, '請確認網路連線') }
        : err instanceof TgzError
          ? { message: `影片工具壓縮檔無法安全解開：${err.message}`, next: '稍後會自動重試' }
          : code === 'ENOSPC'
            ? { message: '硬碟空間不足', next: '請清出空間後再按「重試」' }
            : { message: `安裝影片工具失敗：${(err instanceof Error ? err.message : String(err)).slice(0, 160)}`, next: '稍後會自動重試' };
    const delay = Math.min(RETRY_MAX_MS, (this.opts.retryBaseMs ?? RETRY_BASE_MS) * 2 ** Math.min(this.failures, 10));
    this.failures++;
    this.error = { ...described, retryAt: (this.opts.clock ?? Date.now)() + delay };
    (this.opts.log ?? ((m) => console.error(m)))(`[video-tools] ${described.message}（${Math.round(delay / 1000)} 秒後重試）`);
    if (this.disposed) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.ensure();
    }, delay);
    this.timer.unref?.();
  }
}
