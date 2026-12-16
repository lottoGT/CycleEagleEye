/**
 * 安裝包模式的路線引擎：路網沒裝就先下載，下載完才用安裝包裡的 jre/bin/java 啟動 BRouter。不依賴 scripts/brouter-start.sh。
 *
 * 下載進度寫在 paths.brouterSetupFile（shared 的 BrouterSetupFile），server 讀它回報系統狀態「路網下載中 37%」、
 * 規劃路線時回 engine_downloading。下載完成、開始啟動 Java 或程式結束就刪掉。
 */
import fs from 'node:fs';
import path from 'node:path';
import type { BrouterSetupFile } from '@cgel/shared';
import { spawnLogged, stopChild, type LoggedChild } from './childProcess.js';
import {
  downloadSegments,
  progressPercent,
  segmentsInstalled,
  type BrouterSetupState,
  type DownloadProgress,
  type DownloadSegmentsOptions,
} from './brouterDownload.js';
import { buildBrouterLaunch, type PackagedPaths } from './packaged.js';
import { detectExistingBrouter, isPortListening } from './probe.js';

export interface PackagedBrouterOptions {
  paths: PackagedPaths;
  port: number;
  onState: (state: BrouterSetupState) => void;
  log?: (message: string) => void;
  /** 測試用：換掉下載與等待 */
  download?: (opts: DownloadSegmentsOptions) => Promise<void>;
  startTimeoutMs?: number;
  /** 寫進度檔的程序（預設 process.pid）；server 用它判斷檔案是不是當掉留下的 */
  pid?: number;
}

/** 先寫暫存檔再 rename，server 不會讀到寫一半的 JSON */
export function writeSetupFile(file: string, content: BrouterSetupFile): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(content)}\n`);
  fs.renameSync(tmp, file);
}

export function removeSetupFile(file: string): void {
  fs.rmSync(file, { force: true });
}

export class PackagedBrouter {
  private stateValue: BrouterSetupState = { kind: 'idle' };
  /** 上次寫進度檔的內容（kind＋百分比），相同就不重寫 */
  private lastSetupKey: string | null = null;
  private java: LoggedChild | null = null;
  private abort: AbortController | null = null;
  private stopped = false;
  private triggering = false;

  constructor(private readonly opts: PackagedBrouterOptions) {}

  get state(): BrouterSetupState {
    return this.stateValue;
  }

  private setState(state: BrouterSetupState): void {
    this.stateValue = state;
    this.opts.onState(state);
  }

  private log(message: string): void {
    this.opts.log?.(`BRouter：${message}`);
  }

  private writeSetup(kind: BrouterSetupFile['kind'], percent: number | null, message: string | null): void {
    const key = `${kind}|${percent}|${message}`;
    if (key === this.lastSetupKey) return;
    try {
      writeSetupFile(this.opts.paths.brouterSetupFile, {
        kind,
        percent,
        message,
        pid: this.opts.pid ?? process.pid,
        updatedAt: Date.now(),
      });
      this.lastSetupKey = key;
    } catch (err) {
      this.log(`寫不了下載進度檔：${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private clearSetup(): void {
    this.lastSetupKey = null;
    try {
      removeSetupFile(this.opts.paths.brouterSetupFile);
    } catch {
      // 刪不掉也沒關係：server 會檢查寫檔的程序還在不在
    }
  }

  /** 有服務在聽時，只有確認為 BRouter 才能沿用。 */
  private async checkListener(): Promise<boolean> {
    const { port } = this.opts;
    const result = await detectExistingBrouter(port);
    if (this.stopped) return true;
    if (result === 'free') return false;
    this.clearSetup();
    this.log(`埠 ${port}：${result}`);
    this.setState(result === 'external' ? { kind: 'external' } : { kind: 'conflict', port });
    return true;
  }

  /** 開啟程式時呼叫一次；失敗後由 retry() 再跑 */
  async start(): Promise<void> {
    if (this.stopped || this.triggering) return;
    this.triggering = true;
    try {
      this.clearSetup();
      if (await this.checkListener()) return;
      if (segmentsInstalled(this.opts.paths.brouterSegmentsDir)) await this.launchJava();
      else await this.runDownload();
    } finally {
      this.triggering = false;
    }
  }

  async retry(): Promise<void> {
    if (this.stateValue.kind === 'failed' || this.stateValue.kind === 'conflict') await this.start();
  }

  /**
   * 由頁面按鈕（IPC）觸發下載或重啟：立即檢查狀態並在背景啟動下載／Java，不卡住 IPC 等整個檔案下完。
   * - 下載中或啟動中直接回 ok（冪等，不重複下載）
   * - 若原本偵測到外部 BRouter，但後來外部程序關掉了，也會在這裡補下載或啟動
   */
  async requestRetry(): Promise<{ ok: boolean; message?: string }> {
    if (this.stopped) return { ok: false, message: '程式正在結束，無法開始下載。' };
    if (this.stateValue.kind === 'downloading' || this.stateValue.kind === 'starting' || this.triggering) {
      return { ok: true };
    }
    this.triggering = true;
    try {
      if (this.stateValue.kind === 'running' && this.java) return { ok: true };
      if (await this.checkListener()) {
        return this.stateValue.kind === 'conflict'
          ? { ok: false, message: '路由引擎的埠被其他程式佔用，請在桌面版修改埠號。' }
          : { ok: true };
      }
      if (segmentsInstalled(this.opts.paths.brouterSegmentsDir)) {
        void this.launchJava().catch((err: unknown) => this.log(`啟動路線引擎失敗：${String(err)}`));
        return { ok: true };
      }
      void this.runDownload().catch((err: unknown) => this.log(`路網下載異常：${String(err)}`));
      return { ok: true };
    } finally {
      this.triggering = false;
    }
  }

  private onDownloadProgress(progress: DownloadProgress | null): void {
    this.setState({ kind: 'downloading', progress });
    this.writeSetup('downloading', progress ? progressPercent(progress) : null, null);
  }

  private async runDownload(): Promise<void> {
    const { paths } = this.opts;
    this.abort = new AbortController();
    this.onDownloadProgress(null);
    this.log('開始下載台灣路網');
    try {
      await (this.opts.download ?? downloadSegments)({
        stagingDir: paths.brouterDownloadDir,
        finalDir: paths.brouterSegmentsDir,
        signal: this.abort.signal,
        onProgress: (progress) => {
          if (!this.stopped) this.onDownloadProgress(progress);
        },
      });
    } catch (err) {
      if (this.stopped) return;
      const message = err instanceof Error ? err.message : String(err);
      this.log(`下載失敗：${message}`);
      this.writeSetup('download_failed', null, message);
      this.setState({ kind: 'failed', stage: 'download', message });
      return;
    } finally {
      this.abort = null;
    }
    if (this.stopped) return;
    this.log('路網下載完成');
    if (!(await this.checkListener())) await this.launchJava();
  }

  private async launchJava(): Promise<void> {
    if (this.stopped) return;
    const { paths, port } = this.opts;
    this.clearSetup();
    this.setState({ kind: 'starting' });
    fs.mkdirSync(paths.brouterCustomProfilesDir, { recursive: true });
    const launch = buildBrouterLaunch(paths, port);
    const handle = spawnLogged(launch.command, launch.args, {
      cwd: paths.brouterDir,
      env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined },
      logFile: paths.brouterLogFile,
    });
    this.java = handle;
    let exited = false;
    void handle.exited.then(({ code, signal }) => {
      exited = true;
      this.log(`Java 結束：code=${code} signal=${signal}`);
      if (this.java === handle) this.java = null;
      if (!this.stopped && this.stateValue.kind !== 'failed') {
        this.setState({ kind: 'failed', stage: 'engine', message: `路由引擎結束了（結束碼 ${code ?? signal ?? '未知'}），詳見紀錄檔 brouter.log。` });
      }
    });
    const deadline = Date.now() + (this.opts.startTimeoutMs ?? 60_000);
    while (Date.now() < deadline && !exited && !this.stopped) {
      if (await isPortListening(port)) {
        this.log(`已啟動（PID ${handle.child.pid}，埠 ${port}）`);
        this.setState({ kind: 'running' });
        return;
      }
      await new Promise((r) => setTimeout(r, 500));
    }
    if (!exited && !this.stopped) {
      this.setState({ kind: 'failed', stage: 'engine', message: '路由引擎啟動逾時，詳見紀錄檔 brouter.log。' });
      await stopChild(handle, 3000);
    }
  }

  /** 程式結束：中止下載、刪進度檔、停自己啟動的 Java（SIGTERM→SIGKILL，只針對自己的 PID） */
  async stop(): Promise<void> {
    this.stopped = true;
    this.abort?.abort();
    this.clearSetup();
    if (this.java) await stopChild(this.java, 5000);
  }
}
