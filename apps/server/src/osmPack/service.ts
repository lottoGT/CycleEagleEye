/**
 * 離線地圖資料包的下載與安裝（契約見 packages/shared/src/osmPack.ts）。
 *
 * 流程對照 videoPack：取校驗碼 → 下載 zip 到暫存檔（邊下載邊算 SHA256）→ 比對 →
 * 解壓到 `<dbPath>.tmp`（防 zip slip）→ 驗證 manifest、資料日期、資料庫格式與 SHA256/大小 →
 * 換名安裝：舊資料庫改名 `.old`、新資料庫換名定位、呼叫 onInstalled（osmLocal 改讀新檔）、刪舊的。
 * 任何一步失敗或被取消都清掉暫存檔，舊資料庫原封不動；onInstalled（改讀）失敗也會把舊資料庫換回來。
 *
 * 下載網址只由 server 組：環境變數 OSM_PACK_URL（測試與自架）優先，否則用安裝包記錄的 GitHub 倉庫與固定的 Release tag。
 * 前端不能傳網址。
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  OSM_PACK_APPROX_DOWNLOAD_MB,
  OSM_PACK_DATA_DATE,
  OSM_PACK_DB_FILE,
  OSM_PACK_LICENSE_SUMMARY,
  OSM_PACK_LICENSE_URL,
  OSM_PACK_STALE_DAYS,
  osmPackFileName,
  osmPackReleaseTag,
  type OsmPackManifest,
  type OsmPackState,
  type OsmPackStatusResponse,
} from '@cgel/shared';
import { describeInstallError, downloadToFile, fetchChecksum, type FetchFn, PackInstallError } from '../packCore/download.js';
import { extractZip, ZipError } from '../packCore/zip.js';
import { inspectInstalled, verifyStagedPack } from './verify.js';

export interface OsmPackServiceOptions {
  /** 資料庫安裝位置（config.osmLocalDb）；null = 開發模式（資料在 data/osm/），不提供下載 */
  dbPath: string | null;
  /** 'owner/repo'；安裝包打包時寫入，開發模式沒有 */
  githubRepo: string | null;
  /** OSM_PACK_URL：直接指定 zip 的網址（校驗碼在同網址加 .sha256） */
  urlOverride: string | null;
  fetchImpl?: FetchFn;
  /** 這個 App 預期的資料日期（預設 OSM_PACK_DATA_DATE）；測試可覆寫 */
  expectedDataDate?: string;
  /** 換名安裝成功、資料庫換到新檔後呼叫（帶新資料庫路徑）；丟例外＝安裝失敗，會把舊資料庫換回來 */
  onInstalled?: (dbPath: string) => void;
}

const GITHUB_REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

export class OsmPackService {
  readonly dbPath: string | null;
  private readonly fetchImpl: FetchFn;
  private run: { abort: AbortController; state: OsmPackState; promise: Promise<void> } | null = null;
  private lastError: { message: string; next: string } | null = null;

  constructor(private readonly opts: OsmPackServiceOptions) {
    this.dbPath = opts.dbPath;
    this.fetchImpl = opts.fetchImpl ?? ((url, init) => fetch(url, init));
    this.recoverLeftovers();
  }

  get mode(): 'pack' | 'local' {
    return this.dbPath ? 'pack' : 'local';
  }

  get expectedDataDate(): string {
    return this.opts.expectedDataDate ?? OSM_PACK_DATA_DATE;
  }

  private get tmpDir(): string {
    return `${this.dbPath}.tmp`;
  }
  private get oldFile(): string {
    return `${this.dbPath}.old`;
  }
  private get partFile(): string {
    return `${this.dbPath}.zip.part`;
  }

  /** 組出下載網址；沒有設定來源回 null */
  resolveDownloadUrl(): string | null {
    const override = this.opts.urlOverride?.trim();
    if (override) return override;
    const repo = this.opts.githubRepo;
    if (!repo || !GITHUB_REPO_RE.test(repo)) return null;
    const d = this.expectedDataDate;
    return `https://github.com/${repo}/releases/download/${osmPackReleaseTag(d)}/${osmPackFileName(d)}`;
  }

  /** 上次執行到一半被中斷（當機、強制結束）留下的檔案：換名到一半的舊資料庫改回來，其餘清掉 */
  private recoverLeftovers(): void {
    if (!this.dbPath) return;
    try {
      if (!fs.existsSync(this.dbPath) && fs.existsSync(this.oldFile)) fs.renameSync(this.oldFile, this.dbPath);
      fs.rmSync(this.oldFile, { force: true });
      fs.rmSync(this.tmpDir, { recursive: true, force: true });
      fs.rmSync(this.partFile, { force: true });
    } catch {
      // 清不掉就留著，下次下載前會再清
    }
  }

  getStatus(): OsmPackStatusResponse {
    const insp = inspectInstalled(this.dbPath);
    const installedDataDate = insp.kind === 'ok' ? insp.dataDate : null;
    const dataStale =
      installedDataDate !== null &&
      (Date.now() - new Date(`${installedDataDate}T00:00:00Z`).getTime()) / 86_400_000 > OSM_PACK_STALE_DAYS;
    let status: OsmPackState;
    if (this.run) status = this.run.state;
    else if (this.lastError) status = { state: 'error', ...this.lastError };
    else if (insp.kind === 'ok' && insp.dataDate) {
      status = { state: 'installed', dataDate: insp.dataDate, installedBytes: insp.installedBytes };
    } else if (insp.kind === 'ok') {
      status = { state: 'incompatible', reason: '已安裝的資料庫沒有資料日期', next: '請重新下載離線地圖資料包' };
    } else if (insp.kind === 'incompatible') {
      status = {
        state: 'incompatible',
        reason: insp.reason,
        next: '請更新 CycleEagleEye 到支援這個資料格式的版本，或重新下載對應的資料包',
      };
    } else if (insp.kind === 'invalid') {
      status = { state: 'incompatible', reason: `已安裝的資料庫無法開啟：${insp.reason}`, next: '請按「重新下載」' };
    } else status = { state: 'not_installed' };
    return {
      mode: this.mode,
      downloadAvailable: this.dbPath !== null && this.resolveDownloadUrl() !== null,
      approxDownloadMb: OSM_PACK_APPROX_DOWNLOAD_MB,
      licenseSummary: OSM_PACK_LICENSE_SUMMARY,
      licenseUrl: OSM_PACK_LICENSE_URL,
      installedDataDate,
      dataStale,
      status,
    };
  }

  isRunning(): boolean {
    return this.run !== null;
  }

  /** 開始下載與安裝（背景執行）。回傳 reason 表示不能開始 */
  start(): { ok: true } | { ok: false; code: 'local_mode' | 'no_source' | 'busy'; message: string } {
    if (!this.dbPath) return { ok: false, code: 'local_mode', message: '開發模式使用本機 data/osm 的資料，請先執行 npm run osm:setup，不需要下載' };
    const url = this.resolveDownloadUrl();
    if (!url) return { ok: false, code: 'no_source', message: '這個版本沒有記錄資料包的下載位置，請改用安裝包版或設定 OSM_PACK_URL' };
    if (this.run) return { ok: false, code: 'busy', message: '地圖資料正在下載中' };
    this.lastError = null;
    const abort = new AbortController();
    const run = { abort, state: { state: 'downloading', receivedBytes: 0, totalBytes: null, percent: null } as OsmPackState, promise: Promise.resolve() };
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

  /** 移除已安裝的資料庫與所有暫存檔，回到未安裝狀態（osmLocal 會繼續用舊連線直到重啟） */
  remove(): { ok: true } | { ok: false; code: 'busy' | 'local_mode'; message: string } {
    if (!this.dbPath) return { ok: false, code: 'local_mode', message: '沒有可移除的資料包' };
    if (this.run) return { ok: false, code: 'busy', message: '地圖資料正在下載，請先取消' };
    fs.rmSync(this.dbPath, { force: true });
    fs.rmSync(this.tmpDir, { recursive: true, force: true });
    fs.rmSync(this.oldFile, { force: true });
    fs.rmSync(this.partFile, { force: true });
    this.lastError = null;
    return { ok: true };
  }

  // ───────────── 下載與安裝 ─────────────

  private async install(url: string, run: { abort: AbortController; state: OsmPackState }): Promise<void> {
    const { signal } = run.abort;
    const dbPath = this.dbPath!;
    const cleanup = () => {
      fs.rmSync(this.tmpDir, { recursive: true, force: true });
      fs.rmSync(this.partFile, { force: true });
    };
    try {
      cleanup();
      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
      const expectedSha = await fetchChecksum(`${url}.sha256`, this.fetchImpl, signal, { what: '資料包', subject: '離線地圖資料' });
      const actualSha = await downloadToFile(url, this.partFile, {
        fetchImpl: this.fetchImpl,
        signal,
        approxMb: OSM_PACK_APPROX_DOWNLOAD_MB,
        labels: { what: '資料包', subject: '離線地圖資料' },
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
        if (err instanceof ZipError) throw new PackInstallError(`資料包壓縮檔無法安全解開：${err.message}`, '已全部捨棄，請重新下載');
        throw err;
      }
      run.state = { state: 'verifying', step: 'manifest' };
      const verified = await verifyStagedPack(this.tmpDir, this.expectedDataDate);
      if (!verified.ok || !verified.manifest) {
        throw new PackInstallError(
          `資料包驗證失敗：${verified.reason}`,
          verified.incompatible ? '請更新 CycleEagleEye 到支援這個資料格式的版本' : '已全部捨棄，請重新下載',
        );
      }
      signal.throwIfAborted();
      run.state = { state: 'installing' };
      this.swapIn(verified.manifest);
      fs.rmSync(this.partFile, { force: true });
    } catch (err) {
      cleanup();
      if (signal.aborted) return; // 使用者取消：回到原本的狀態，不算錯誤
      this.lastError = describeInstallError(err, {
        approxMb: OSM_PACK_APPROX_DOWNLOAD_MB,
        installLabel: '安裝離線地圖資料失敗',
        keepText: '已清掉暫存檔，舊資料庫（若有）仍可使用。請再試一次',
      });
      console.error('[osm-pack] install failed:', err instanceof Error ? err.message : err);
    }
  }

  /** 換上新資料庫：舊的先改名、新的換名、讓 osmLocal 改讀、再刪舊的；任何一步失敗都把舊的換回來 */
  private swapIn(manifest: OsmPackManifest): void {
    const dbPath = this.dbPath!;
    const staged = path.join(this.tmpDir, OSM_PACK_DB_FILE);
    fs.rmSync(this.oldFile, { force: true });
    const hadOld = fs.existsSync(dbPath);
    if (hadOld) fs.renameSync(dbPath, this.oldFile);
    try {
      fs.renameSync(staged, dbPath);
    } catch (err) {
      if (hadOld) fs.renameSync(this.oldFile, dbPath);
      throw err;
    }
    try {
      this.opts.onInstalled?.(dbPath);
    } catch (err) {
      // 改讀失敗（例如新資料庫開不起來）：把舊資料庫換回來
      fs.rmSync(dbPath, { force: true });
      if (hadOld) fs.renameSync(this.oldFile, dbPath);
      throw err instanceof PackInstallError
        ? err
        : new PackInstallError(`新資料庫無法使用：${err instanceof Error ? err.message : String(err)}，已還原舊資料庫`, '請再試一次，或聯絡主辦人');
    }
    fs.rmSync(this.oldFile, { force: true });
    fs.rmSync(this.tmpDir, { recursive: true, force: true });
  }
}
