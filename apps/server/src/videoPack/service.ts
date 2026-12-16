/**
 * 影片製作套件的下載與安裝（契約見 packages/shared/src/videoPack.ts）。
 *
 * 流程：取校驗碼 → 下載 zip 到暫存檔（邊下載邊算 SHA256）→ 比對 → 解壓到 `<packDir>.tmp`（防 zip slip、不解出 symlink）
 * → 驗證 manifest 與每個檔案 → 把舊套件改名 `<packDir>.old`、新套件換名成 `<packDir>`、刪舊的。
 * 任何一步失敗或被取消都清掉暫存檔與 `.tmp`，舊套件原封不動；只有最後的兩次改名之間當機才會留下 `.old`，
 * 下次啟動時 recoverLeftovers() 會把它改回來。
 *
 * 下載網址只由 server 組：環境變數 VIDEO_PACK_URL（測試與自架）優先，否則用安裝包記錄的 GitHub 倉庫與固定的 Release tag。
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  VIDEO_PACK_APPROX_DOWNLOAD_MB,
  VIDEO_PACK_LICENSE_SUMMARY,
  VIDEO_PACK_LICENSE_URL,
  VIDEO_PACK_VERSION,
  videoPackFileName,
  videoPackReleaseTag,
  type VideoPackState,
  type VideoPackStatusResponse,
} from '@cgel/shared';
import { describeInstallError, downloadToFile, fetchChecksum, type FetchFn, PackInstallError } from '../packCore/download.js';
import { extractZip, ZipError } from '../packCore/zip.js';
import { inspectPackQuick, verifyPackDeep, type PackInspection } from './verify.js';
import { selectActivePack, type ResolvedVideoPack } from './runtime.js';

export interface VideoPackServiceOptions {
  /** 使用者下載套件的安裝位置（可寫入）；null = 沒設 VIDEO_PACK_DIR */
  packDir: string | null;
  /** 安裝包內建的唯讀套件位置（Resources/video-pack）；選用，絕不寫入或刪除 */
  bundledPackDir?: string | null;
  appVersion: string;
  /** 'owner/repo'；安裝包打包時寫入，開發模式沒有 */
  githubRepo: string | null;
  /** VIDEO_PACK_URL：直接指定 zip 的網址（校驗碼在同網址加 .sha256） */
  urlOverride: string | null;
  fetchImpl?: FetchFn;
  platformSupported?: boolean;
  expectedPackVersion?: string;
  /** 影片正在渲染時不可替換或移除套件 */
  isBusy?: () => boolean;
  /** 安裝或移除後呼叫（清掉功能開關的快取） */
  onChange?: () => void;
}

const GITHUB_REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

export class VideoPackService {
  readonly packDir: string | null;
  readonly bundledPackDir: string | null;
  private readonly fetchImpl: FetchFn;
  private run: { abort: AbortController; state: VideoPackState; promise: Promise<void> } | null = null;
  private lastError: { message: string; next: string } | null = null;

  constructor(private readonly opts: VideoPackServiceOptions) {
    this.packDir = opts.packDir;
    this.bundledPackDir = opts.bundledPackDir ?? null;
    this.fetchImpl = opts.fetchImpl ?? ((url, init) => fetch(url, init));
    this.recoverLeftovers();
  }

  get mode(): 'pack' | 'local' {
    return this.packDir || this.bundledPackDir ? 'pack' : 'local';
  }

  get expectedPackVersion(): string {
    return this.opts.expectedPackVersion ?? VIDEO_PACK_VERSION;
  }

  private get tmpDir(): string {
    return `${this.packDir}.tmp`;
  }
  private get oldDir(): string {
    return `${this.packDir}.old`;
  }
  private get partFile(): string {
    return `${this.packDir}.zip.part`;
  }

  /** 組出下載網址；沒有設定來源回 null */
  resolveDownloadUrl(): string | null {
    const override = this.opts.urlOverride?.trim();
    if (override) return override;
    const repo = this.opts.githubRepo;
    if (!repo || !GITHUB_REPO_RE.test(repo)) return null;
    const v = this.expectedPackVersion;
    return `https://github.com/${repo}/releases/download/${videoPackReleaseTag(v)}/${videoPackFileName(v)}`;
  }

  /** 上次執行到一半被中斷（當機、強制結束）留下的檔案：換名到一半的舊套件改回來，其餘清掉 */
  private recoverLeftovers(): void {
    if (!this.packDir) return;
    try {
      if (!fs.existsSync(this.packDir) && fs.existsSync(this.oldDir)) fs.renameSync(this.oldDir, this.packDir);
      fs.rmSync(this.oldDir, { recursive: true, force: true });
      fs.rmSync(this.tmpDir, { recursive: true, force: true });
      fs.rmSync(this.partFile, { force: true });
    } catch {
      // 清不掉就留著，下次下載前會再清
    }
  }

  inspect(): PackInspection {
    if (!this.packDir) return { kind: 'missing' };
    return inspectPackQuick(this.packDir, this.opts.appVersion);
  }

  inspectBundled(): PackInspection {
    if (!this.bundledPackDir) return { kind: 'missing' };
    return inspectPackQuick(this.bundledPackDir, this.opts.appVersion);
  }

  /** 目前實際生效的套件（在 user 與 bundled 之間依版本與有效性挑選） */
  resolveActive(): ResolvedVideoPack | null {
    return selectActivePack(this.inspect(), this.inspectBundled());
  }

  getStatus(): VideoPackStatusResponse {
    const userInsp = this.inspect();
    const bundledInsp = this.inspectBundled();
    const active = selectActivePack(userInsp, bundledInsp);
    const installedPackVersion = active ? active.manifest.packVersion : null;
    let status: VideoPackState;
    if (this.run) status = this.run.state;
    else if (this.lastError) status = { state: 'error', ...this.lastError };
    else if (active) {
      status = {
        state: 'installed',
        packVersion: active.manifest.packVersion,
        remotionVersion: active.manifest.remotionVersion,
        templateHash: active.manifest.templateHash,
        installedBytes: active.installedBytes,
      };
    } else if (userInsp.kind === 'incompatible') {
      status = {
        state: 'incompatible',
        packVersion: userInsp.packVersion,
        reason: userInsp.reason,
        next: '請更新 CycleEagleEye 到支援這個套件的版本，或移除後重新下載對應版本的套件',
      };
    } else if (userInsp.kind === 'invalid') {
      status = {
        state: 'incompatible',
        packVersion: userInsp.packVersion,
        reason: userInsp.reason,
        next: '套件檔案不完整或已損壞，請按「重新下載」',
      };
    } else if (bundledInsp.kind === 'incompatible') {
      status = {
        state: 'incompatible',
        packVersion: bundledInsp.packVersion,
        reason: bundledInsp.reason,
        next: '請更新 CycleEagleEye 到支援這個套件的版本，或按「重新下載」取得對應版本的套件',
      };
    } else if (bundledInsp.kind === 'invalid') {
      status = {
        state: 'incompatible',
        packVersion: bundledInsp.packVersion,
        reason: bundledInsp.reason,
        next: '內建套件檔案不完整或已損壞，請重新安裝 CycleEagleEye 或按「重新下載」',
      };
    } else status = { state: 'not_installed' };
    return {
      mode: this.mode,
      platformSupported: this.opts.platformSupported ?? (process.platform === 'darwin' && process.arch === 'arm64'),
      downloadAvailable: this.packDir !== null && this.resolveDownloadUrl() !== null,
      expectedPackVersion: this.expectedPackVersion,
      approxDownloadMb: VIDEO_PACK_APPROX_DOWNLOAD_MB,
      licenseSummary: VIDEO_PACK_LICENSE_SUMMARY,
      licenseUrl: VIDEO_PACK_LICENSE_URL,
      installedPackVersion,
      status,
    };
  }

  isRunning(): boolean {
    return this.run !== null;
  }

  /** 開始下載與安裝（背景執行）。回傳 reason 表示不能開始 */
  start(): { ok: true } | { ok: false; code: 'local_mode' | 'unsupported' | 'no_source' | 'busy' | 'render_busy'; message: string } {
    if (!this.packDir) return { ok: false, code: 'local_mode', message: '這個版本使用本機的 Chrome 與 ffmpeg，不需要下載影片製作套件' };
    if (!(this.opts.platformSupported ?? (process.platform === 'darwin' && process.arch === 'arm64'))) {
      return { ok: false, code: 'unsupported', message: '影片製作套件目前只支援 Apple 晶片的 Mac' };
    }
    const url = this.resolveDownloadUrl();
    if (!url) return { ok: false, code: 'no_source', message: '這個版本沒有記錄套件的下載位置，請改用安裝包版或設定 VIDEO_PACK_URL' };
    if (this.run) return { ok: false, code: 'busy', message: '套件正在下載中' };
    if (this.opts.isBusy?.()) return { ok: false, code: 'render_busy', message: '有影片正在產生，等它完成後再安裝或更新套件' };
    this.lastError = null;
    const abort = new AbortController();
    const run = { abort, state: { state: 'downloading', receivedBytes: 0, totalBytes: null, percent: null } as VideoPackState, promise: Promise.resolve() };
    this.run = run;
    run.promise = this.install(url, run).finally(() => {
      if (this.run === run) this.run = null;
    });
    return { ok: true };
  }

  /** 等目前的下載結束（測試與關閉用） */
  async whenIdle(): Promise<void> {
    await this.run?.promise;
  }

  cancel(): boolean {
    if (!this.run) return false;
    this.run.abort.abort(new Error('cancelled'));
    return true;
  }

  /** 移除使用者下載的套件（絕不動唯讀的內建套件），或在沒有下載套件時清掉錯誤狀態 */
  remove(): { ok: true } | { ok: false; code: 'busy' | 'render_busy' | 'local_mode' | 'bundled_only'; message: string } {
    if (!this.packDir) return { ok: false, code: 'local_mode', message: '沒有可移除的套件' };
    if (this.run) return { ok: false, code: 'busy', message: '套件正在下載，請先取消' };
    if (this.opts.isBusy?.()) return { ok: false, code: 'render_busy', message: '有影片正在產生，等它完成後再移除套件' };
    const hadUserFiles =
      fs.existsSync(this.packDir) || fs.existsSync(this.tmpDir) || fs.existsSync(this.oldDir) || fs.existsSync(this.partFile);
    if (!hadUserFiles && !this.lastError && this.inspectBundled().kind === 'ok') {
      return { ok: false, code: 'bundled_only', message: '目前使用的是安裝包內建的影片製作套件，無法移除' };
    }
    fs.rmSync(this.packDir, { recursive: true, force: true });
    fs.rmSync(this.tmpDir, { recursive: true, force: true });
    fs.rmSync(this.oldDir, { recursive: true, force: true });
    fs.rmSync(this.partFile, { force: true });
    this.lastError = null;
    this.opts.onChange?.();
    return { ok: true };
  }

  // ───────────── 下載與安裝 ─────────────

  private async install(url: string, run: { abort: AbortController; state: VideoPackState }): Promise<void> {
    const { signal } = run.abort;
    const packDir = this.packDir!;
    const cleanup = () => {
      fs.rmSync(this.tmpDir, { recursive: true, force: true });
      fs.rmSync(this.partFile, { force: true });
    };
    try {
      cleanup();
      fs.mkdirSync(path.dirname(packDir), { recursive: true });
      const expectedSha = await fetchChecksum(`${url}.sha256`, this.fetchImpl, signal, { what: '套件', subject: '影片製作套件' });
      const actualSha = await downloadToFile(url, this.partFile, {
        fetchImpl: this.fetchImpl,
        signal,
        approxMb: VIDEO_PACK_APPROX_DOWNLOAD_MB,
        labels: { what: '套件', subject: '影片製作套件' },
        onProgress: (receivedBytes, totalBytes) => {
          run.state = {
            state: 'downloading',
            receivedBytes,
            totalBytes,
            percent: totalBytes ? Math.min(100, Math.round((receivedBytes / totalBytes) * 1000) / 10) : null,
          };
        },
      });
      run.state = { state: 'verifying', step: 'checksum' };
      if (actualSha !== expectedSha) {
        throw new PackInstallError(
          '下載的檔案與官方校驗碼（SHA256）不一致，已捨棄',
          '請再試一次；若一直失敗，可能是網路被中途改寫，換個網路或稍後再試',
        );
      }
      run.state = { state: 'verifying', step: 'extract' };
      try {
        await extractZip(this.partFile, this.tmpDir, { signal });
      } catch (err) {
        if (err instanceof ZipError) throw new PackInstallError(`套件壓縮檔無法安全解開：${err.message}`, '已全部捨棄，請重新下載');
        throw err;
      }
      run.state = { state: 'verifying', step: 'manifest' };
      const verified = await verifyPackDeep(this.tmpDir, this.opts.appVersion, signal);
      if (!verified.ok) {
        throw new PackInstallError(
          `套件驗證失敗：${verified.reason}`,
          verified.incompatible ? '請更新 CycleEagleEye 到支援這個套件的版本' : '已全部捨棄，請重新下載',
        );
      }
      if (verified.inspection.manifest.packVersion !== this.expectedPackVersion) {
        throw new PackInstallError(
          `下載到的套件版本是 ${verified.inspection.manifest.packVersion}，但這個 App 需要 ${this.expectedPackVersion}`,
          '請更新 CycleEagleEye，或稍後再試',
        );
      }
      signal.throwIfAborted();
      run.state = { state: 'verifying', step: 'swap' };
      this.swapIn();
      fs.rmSync(this.partFile, { force: true });
      this.opts.onChange?.();
    } catch (err) {
      cleanup();
      if (signal.aborted) return; // 使用者取消：回到原本的狀態，不算錯誤
      const described = describeInstallError(err, {
        approxMb: VIDEO_PACK_APPROX_DOWNLOAD_MB,
        installLabel: '安裝影片製作套件失敗',
        keepText: '已清掉暫存檔，舊套件（若有）仍可使用。請再試一次',
      });
      // 若有內建套件且遠端尚未建立 Release（HTTP 404），給出明確提示並說明內建套件不受影響
      if (err instanceof PackInstallError && err.message.includes('404') && this.inspectBundled().kind === 'ok') {
        this.lastError = {
          message: '目前尚未發佈可下載的更新版套件（404）',
          next: '內建的影片製作套件仍可正常使用，之後有新版 Release 時再回來下載即可',
        };
      } else {
        this.lastError = described;
      }
      console.error('[video-pack] install failed:', err instanceof Error ? err.message : err);
    }
  }

  /** 換上新套件：舊的先改名、新的換名、再刪舊的；第二步失敗就把舊的改回來 */
  private swapIn(): void {
    const packDir = this.packDir!;
    fs.rmSync(this.oldDir, { recursive: true, force: true });
    const hadOld = fs.existsSync(packDir);
    if (hadOld) fs.renameSync(packDir, this.oldDir);
    try {
      fs.renameSync(this.tmpDir, packDir);
    } catch (err) {
      if (hadOld) fs.renameSync(this.oldDir, packDir);
      throw err;
    }
    fs.rmSync(this.oldDir, { recursive: true, force: true });
  }
}
