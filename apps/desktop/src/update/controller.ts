/**
 * 更新流程的狀態機（檢查 → 下載 → 驗證 → 停服務、備份 → 交給替換小程式）。
 * 不依賴 electron：停服務、結束程式、開檔案等由呼叫端注入。
 */
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  UPDATE_APP_ID,
  UPDATE_BLOCKER_TEXT,
  UPDATE_MANIFEST_MAX_BYTES,
  type DesktopUpdateStatus,
  type UpdateBlocker,
  type UpdateManifest,
  type UpdateProblem,
} from '@cgel/shared';
import {
  APPLY_RESULT_FILE,
  BACKUP_PREFIX,
  readApplyResult,
  STAGED_PREFIX,
  START_FAILED_FILE,
  STARTED_OK_FILE,
  type ApplyArgs,
} from './apply.js';
import { extractApp, type RunFn } from './dmg.js';
import { UpdateError } from './errors.js';
import { appPathFromExecPath, backupDatabases, checkReplaceable, downloadDmg } from './files.js';
import { evaluateUpdate, updateUrls, verifyManifest } from './manifest.js';

export const CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;
const CHECK_TIMEOUT_MS = 20_000;
const EXIT_TIMEOUT_S = 60;
const START_TIMEOUT_S = 120;

export interface UpdateDeps {
  currentVersion: string;
  arch: string;
  osVersion: string;
  publicKey: string;
  /** https://github.com/<owner>/<repo> */
  baseUrl: string;
  userDataDir: string;
  execPath: string;
  pid: number;
  dataDir: () => string;
  fetch: (url: string, init: { signal: AbortSignal }) => Promise<Response>;
  run: RunFn;
  freeBytes: (dir: string) => number;
  /** 問 server 現在能不能安裝；問不到要丟錯 */
  queryBlocker: () => Promise<UpdateBlocker | null>;
  stopServices: () => Promise<void>;
  restartServices: () => Promise<void>;
  launchHelper: (args: ApplyArgs) => void;
  quit: () => void;
  openFile: (file: string) => Promise<string>;
  onStatus: (status: DesktopUpdateStatus) => void;
  log: (message: string) => void;
  now: () => number;
}

interface Pending {
  toVersion: string;
  fromVersion: string;
  /** 複製到一半被關掉時，下次啟動清掉的暫存資料夾 */
  stagedPath?: string;
}

const REASONS: Record<string, string> = {
  new_exited: '新版一啟動就結束了',
  new_timeout: '新版太久沒有啟動完成',
  new_reported_failure: '新版的伺服器起不來',
  swap_failed: '沒辦法把新版換上去',
  old_still_running: '舊版沒有正常結束',
  rollback_failed: '換回舊版時出錯',
  bad_path: '安裝位置異常',
};

export class UpdateController {
  private phase: DesktopUpdateStatus['phase'] = 'idle';
  private manifest: UpdateManifest | null = null;
  private autoCheck = true;
  private lastCheckedAt: number | null = null;
  private progress: DesktopUpdateStatus['progress'] = null;
  private error: UpdateProblem | null = null;
  /** error 目前是「新版不適用」：下次檢查結果不同時要收掉，其他錯誤不動 */
  private incompatible = false;
  private manualInstall: string | null = null;
  private abort: AbortController | null = null;
  private trial = false;
  private timers: NodeJS.Timeout[] = [];
  private readonly workDir: string;

  constructor(private readonly deps: UpdateDeps) {
    this.workDir = path.join(deps.userDataDir, 'updates');
    const saved = this.readJson<{ autoCheck?: unknown; lastCheckedAt?: unknown }>(this.settingsFile());
    if (typeof saved?.autoCheck === 'boolean') this.autoCheck = saved.autoCheck;
    if (typeof saved?.lastCheckedAt === 'number') this.lastCheckedAt = saved.lastCheckedAt;
  }

  private settingsFile(): string {
    return path.join(this.deps.userDataDir, 'update-settings.json');
  }

  private readJson<T>(file: string): T | null {
    try {
      return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
    } catch {
      return null;
    }
  }

  private saveSettings(): void {
    try {
      fs.writeFileSync(this.settingsFile(), JSON.stringify({ autoCheck: this.autoCheck, lastCheckedAt: this.lastCheckedAt }));
    } catch (err) {
      this.deps.log(`更新設定寫入失敗：${String(err)}`);
    }
  }

  status(): DesktopUpdateStatus {
    const m = this.manifest;
    return {
      currentVersion: this.deps.currentVersion,
      autoCheck: this.autoCheck,
      phase: this.phase,
      available: m ? { version: m.version, notes: m.notes, publishedAt: m.publishedAt, size: m.size } : null,
      lastCheckedAt: this.lastCheckedAt,
      progress: this.progress,
      error: this.error,
      manualInstall: this.manualInstall,
    };
  }

  private emit(): void {
    this.deps.onStatus(this.status());
  }

  setAutoCheck(enabled: boolean): void {
    this.autoCheck = enabled;
    this.saveSettings();
    this.emit();
  }

  /** 啟動後過一會兒查一次，之後每 24 小時 */
  schedule(initialDelayMs = 10_000): void {
    const auto = () => {
      if (this.autoCheck) void this.check({ manual: false });
    };
    this.timers = [setTimeout(auto, initialDelayMs), setInterval(auto, CHECK_INTERVAL_MS)];
    for (const t of this.timers) t.unref();
  }

  dispose(): void {
    for (const t of this.timers) clearTimeout(t);
    this.abort?.abort();
  }

  private async fetchSmall(url: string, signal: AbortSignal): Promise<Buffer> {
    const res = await this.deps.fetch(url, { signal });
    if (!res.ok || !res.body) {
      throw new UpdateError(
        `找不到更新資訊（HTTP ${res.status}）`,
        res.status === 404 ? '可能還沒有發布版本；目前版本照常可用' : '請稍後再試',
      );
    }
    const chunks: Uint8Array[] = [];
    let total = 0;
    for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
      total += chunk.length;
      if (total > UPDATE_MANIFEST_MAX_BYTES) throw new UpdateError('更新清單太大，不處理', '請稍後再試');
      chunks.push(chunk);
    }
    return Buffer.concat(chunks);
  }

  async check({ manual }: { manual: boolean }): Promise<void> {
    if (this.phase !== 'idle') return;
    this.phase = 'checking';
    if (manual) {
      this.error = null;
      this.incompatible = false;
      this.manualInstall = null;
    }
    this.emit();
    try {
      const urls = updateUrls(this.deps.baseUrl);
      const signal = AbortSignal.timeout(CHECK_TIMEOUT_MS);
      const raw = await this.fetchSmall(urls.manifest, signal);
      const signature = (await this.fetchSmall(urls.signature, signal)).toString('utf8');
      const manifest = verifyManifest(raw, signature, this.deps.publicKey);
      const result = evaluateUpdate(manifest, this.deps);
      this.manifest = result.kind === 'update' ? manifest : null;
      this.lastCheckedAt = this.deps.now();
      this.saveSettings();
      if (result.kind === 'incompatible') {
        this.deps.log(`更新不適用：${result.reason}`);
        // 自動檢查也要說：不然畫面會顯示「已是最新」，其實有新版只是這台裝不了
        if (manual || !this.error) {
          this.error = { message: result.reason, next: '目前版本照常可用' };
          this.incompatible = true;
        }
      } else if (this.incompatible) {
        this.error = null;
        this.incompatible = false;
      }
    } catch (err) {
      const problem = describe(err, '連不上更新伺服器', '請確認網路後再按「檢查更新」');
      this.deps.log(`檢查更新失敗：${problem.message}（${err instanceof Error ? err.message : String(err)}）`);
      if (manual) this.error = problem;
    } finally {
      this.phase = 'idle';
      this.emit();
    }
  }

  cancel(): void {
    if (this.phase === 'downloading' || this.phase === 'verifying') this.abort?.abort();
  }

  private async assertInstallable(): Promise<void> {
    let blocker: UpdateBlocker | null;
    try {
      blocker = await this.deps.queryBlocker();
    } catch {
      throw new UpdateError('無法確認有沒有進行中的活動或影片工作，沒有安裝', '請確認伺服器正常執行後再試');
    }
    if (blocker) throw new UpdateError(UPDATE_BLOCKER_TEXT[blocker], '完成後再按「立即更新」');
  }

  async install(version: string): Promise<void> {
    const manifest = this.manifest;
    if (this.phase !== 'idle' || !manifest || manifest.version !== version) {
      throw new UpdateError('目前不能安裝這個版本', '請先按「檢查更新」');
    }
    const abort = new AbortController();
    this.abort = abort;
    this.phase = 'downloading';
    this.error = null;
    this.manualInstall = null;
    this.progress = { receivedBytes: 0, totalBytes: manifest.size };
    this.emit();

    const downloadDir = path.join(this.workDir, 'download');
    let staged: string | null = null;
    let stopped = false;
    let handedOff = false;
    try {
      await this.assertInstallable();
      fs.rmSync(downloadDir, { recursive: true, force: true });
      fs.mkdirSync(downloadDir, { recursive: true });
      const dmg = path.join(downloadDir, manifest.dmgName);
      let lastEmit = 0;
      await downloadDmg({
        url: updateUrls(this.deps.baseUrl).dmg(manifest.version, manifest.arch),
        dest: dmg,
        size: manifest.size,
        sha256: manifest.sha256,
        fetch: this.deps.fetch,
        signal: abort.signal,
        freeBytes: this.deps.freeBytes,
        onProgress: (receivedBytes) => {
          this.progress = { receivedBytes, totalBytes: manifest.size };
          if (receivedBytes === manifest.size || Date.now() - lastEmit > 300) {
            lastEmit = Date.now();
            this.emit();
          }
        },
      });
      this.phase = 'verifying';
      this.progress = null;
      this.emit();

      const appPath = appPathFromExecPath(this.deps.execPath);
      const replace = appPath
        ? checkReplaceable(appPath)
        : ({ ok: false, reason: '找不到目前程式的位置' } as const);
      const extract = {
        dmg,
        mountDir: path.join(this.workDir, `mnt-${randomBytes(4).toString('hex')}`),
        appId: UPDATE_APP_ID,
        version: manifest.version,
        run: this.deps.run,
        freeBytes: this.deps.freeBytes,
        signal: abort.signal,
      };
      if (!appPath || !replace.ok) {
        await extractApp(extract);
        const failed = await this.deps.openFile(dmg);
        if (failed) throw new UpdateError(`打不開安裝映像檔（${failed}）`, `請在 Finder 打開 ${dmg}`);
        this.manualInstall = `${replace.ok ? '' : replace.reason}。已下載並打開新版的安裝映像檔：請先結束 CycleEagleEye，再把它拖進「應用程式」覆蓋舊版。`;
        handedOff = true; // dmg 要留著給使用者
        return;
      }

      const token = randomBytes(6).toString('hex');
      staged = path.join(path.dirname(appPath), `${STAGED_PREFIX}${token}.app`);
      const backup = path.join(path.dirname(appPath), `${BACKUP_PREFIX}${token}.app`);
      const pending: Pending = { toVersion: manifest.version, fromVersion: this.deps.currentVersion, stagedPath: staged };
      fs.writeFileSync(this.pendingFile(), JSON.stringify(pending));
      const newExecutable = await extractApp({ ...extract, copyTo: staged });

      // 安裝前一刻再問一次；這之後就不能取消
      await this.assertInstallable();
      abort.signal.throwIfAborted();
      this.phase = 'installing';
      this.emit();
      stopped = true;
      await this.deps.stopServices();
      const dbBackupDir = backupDatabases(
        this.deps.dataDir(),
        path.join(this.deps.userDataDir, 'update-backups'),
        this.deps.now(),
      );
      this.deps.launchHelper({
        oldPid: this.deps.pid,
        appPath,
        stagedPath: staged,
        backupPath: backup,
        newExecutable,
        oldExecutable: path.basename(this.deps.execPath),
        workDir: this.workDir,
        dataDir: this.deps.dataDir(),
        dbBackupDir,
        exitTimeoutS: EXIT_TIMEOUT_S,
        startTimeoutS: START_TIMEOUT_S,
      });
      handedOff = true;
      this.deps.quit();
    } catch (err) {
      if (abort.signal.aborted) {
        this.deps.log('已取消更新');
      } else {
        this.error = describe(err, '更新沒有完成', '目前版本照常可用，請稍後再試');
        this.deps.log(`更新失敗：${this.error.message}（${err instanceof Error ? err.message : String(err)}）`);
      }
    } finally {
      this.abort = null;
      if (!handedOff) {
        if (staged) fs.rmSync(staged, { recursive: true, force: true });
        fs.rmSync(this.pendingFile(), { force: true });
        fs.rmSync(downloadDir, { recursive: true, force: true });
      }
      if (this.phase !== 'installing' || !handedOff) {
        this.phase = 'idle';
        this.progress = null;
        this.emit();
        if (stopped) await this.deps.restartServices();
      }
    }
  }

  private pendingFile(): string {
    return path.join(this.workDir, 'pending.json');
  }

  /**
   * 啟動時呼叫一次：剛換上的新版要回報啟動結果；剛被換回來的舊版要顯示原因；
   * 其他情況清掉上次的殘留。
   */
  resume(): void {
    const pending = this.readJson<Pending>(this.pendingFile());
    if (!pending) return;
    const result = readApplyResult(this.workDir);
    if (pending.toVersion === this.deps.currentVersion && !result) {
      this.trial = true;
      return;
    }
    if (result && !result.ok && pending.fromVersion === this.deps.currentVersion) {
      this.error = {
        message: `更新到 ${pending.toVersion} 沒有成功（${REASONS[result.reason ?? ''] ?? '原因不明'}），已換回目前版本`,
        next: '活動與設定都是更新前的狀態；可以稍後再試，或到下載頁手動安裝',
      };
    }
    this.cleanup(pending);
    this.emit();
  }

  private cleanup(pending: Pending): void {
    const appPath = appPathFromExecPath(this.deps.execPath);
    const staged = pending.stagedPath;
    // 只刪自己建立的暫存資料夾，而且要在目前 .app 旁邊
    if (
      appPath &&
      staged &&
      path.dirname(staged) === path.dirname(appPath) &&
      path.basename(staged).startsWith(STAGED_PREFIX) &&
      staged.endsWith('.app')
    ) {
      fs.rmSync(staged, { recursive: true, force: true });
    }
    fs.rmSync(path.join(this.workDir, 'download'), { recursive: true, force: true });
    for (const name of ['pending.json', APPLY_RESULT_FILE, STARTED_OK_FILE, START_FAILED_FILE]) {
      fs.rmSync(path.join(this.workDir, name), { force: true });
    }
  }

  /** 主視窗與 server 都就緒 */
  confirmStarted(): void {
    if (!this.trial) return;
    this.trial = false;
    fs.writeFileSync(path.join(this.workDir, STARTED_OK_FILE), this.deps.currentVersion);
    fs.rmSync(this.pendingFile(), { force: true });
    fs.rmSync(path.join(this.workDir, 'download'), { recursive: true, force: true });
    this.deps.log(`更新到 ${this.deps.currentVersion} 完成`);
  }

  /** 確定起不來：讓替換小程式不用等到逾時 */
  reportStartFailed(): void {
    if (!this.trial) return;
    fs.writeFileSync(path.join(this.workDir, START_FAILED_FILE), this.deps.currentVersion);
  }
}

function describe(err: unknown, fallback: string, next: string): UpdateProblem {
  if (err instanceof UpdateError) return { message: err.message, next: err.next };
  if ((err as NodeJS.ErrnoException | undefined)?.code === 'ENOSPC') {
    return { message: '硬碟空間不足', next: '請清出空間後再試' };
  }
  return { message: fallback, next };
}
