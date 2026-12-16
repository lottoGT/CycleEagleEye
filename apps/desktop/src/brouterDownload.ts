/**
 * 安裝包第一次開啟時下載台灣路網（BRouter segments4 .rd5）。下載來源與檔案清單同 scripts/brouter-setup.sh。
 *
 * - 先下載到暫存資料夾（每個檔先寫 .part，完成才改名），四個檔都完成才把整個資料夾搬成 segments4。
 *   所以 <DATA_DIR>/brouter 只在全部完成後才出現，不會半套。下載中的系統狀態由 brouterManager 寫的進度檔告訴 server。
 * - 失敗可以重試：已完成的檔案保留，只重下沒完成的。
 */
import fs from 'node:fs';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

export const BROUTER_SEGMENTS_BASE_URL = 'https://brouter.de/brouter/segments4';
/** E120_N20 本島北緯 25° 以南、E120_N25 台北／基隆／北海岸、E115_N20 澎湖與金門、E115_N25 馬祖 */
export const TAIWAN_SEGMENTS: readonly string[] = ['E120_N20', 'E120_N25', 'E115_N20', 'E115_N25'];

export function segmentFileName(segment: string): string {
  return `${segment}.rd5`;
}

/** 四個路網檔都在 segments4 裡才算裝好 */
export function segmentsInstalled(
  segmentsDir: string,
  segments: readonly string[] = TAIWAN_SEGMENTS,
  existsSync: (p: string) => boolean = fs.existsSync,
): boolean {
  return segments.every((s) => existsSync(path.join(segmentsDir, segmentFileName(s))));
}

export interface DownloadProgress {
  /** 已下載的位元組（含之前已完成的檔案） */
  doneBytes: number;
  /** 全部檔案的大小；伺服器沒給 Content-Length 時為 null */
  totalBytes: number | null;
  /** 目前在下載第幾個（從 1 開始） */
  fileIndex: number;
  fileCount: number;
  fileName: string;
}

const MB = 1024 * 1024;

/** 0–100 的整數百分比；不知道總大小時用檔案數估 */
export function progressPercent(p: DownloadProgress): number {
  if (p.totalBytes && p.totalBytes > 0) {
    return Math.max(0, Math.min(100, Math.floor((p.doneBytes / p.totalBytes) * 100)));
  }
  if (p.fileCount <= 0) return 0;
  return Math.max(0, Math.min(100, Math.floor(((p.fileIndex - 1) / p.fileCount) * 100)));
}

/** 「35%（24 / 68 MB）」；不知道總大小時「第 2 / 4 個檔（24 MB）」 */
export function formatProgress(p: DownloadProgress): string {
  const done = (p.doneBytes / MB).toFixed(0);
  if (p.totalBytes && p.totalBytes > 0) {
    return `${progressPercent(p)}%（${done} / ${(p.totalBytes / MB).toFixed(0)} MB）`;
  }
  return `第 ${p.fileIndex} / ${p.fileCount} 個檔（${done} MB）`;
}

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export interface DownloadSegmentsOptions {
  stagingDir: string;
  finalDir: string;
  segments?: readonly string[];
  baseUrl?: string;
  fetchImpl?: FetchLike;
  onProgress?: (p: DownloadProgress) => void;
  signal?: AbortSignal;
  /** 進度回報間隔（毫秒），預設 250 */
  progressIntervalMs?: number;
  now?: () => number;
}

export class SegmentDownloadError extends Error {
  constructor(
    message: string,
    public readonly segment: string,
  ) {
    super(message);
    this.name = 'SegmentDownloadError';
  }
}

function contentLength(res: Response): number | null {
  const raw = res.headers.get('content-length');
  if (!raw) return null;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** 下載前用 HEAD 問每個檔的大小，算得出總進度；任何一個問不到就回 null（改用檔案數估） */
async function probeSizes(
  urls: readonly string[],
  fetchImpl: FetchLike,
  signal: AbortSignal | undefined,
): Promise<(number | null)[]> {
  return Promise.all(
    urls.map(async (url) => {
      try {
        const res = await fetchImpl(url, { method: 'HEAD', signal });
        await res.body?.cancel().catch(() => {});
        return res.ok ? contentLength(res) : null;
      } catch {
        return null;
      }
    }),
  );
}

/**
 * 下載路網到 stagingDir，全部完成後把 stagingDir 搬成 finalDir。已存在 stagingDir 裡的完整檔案會略過。
 * 失敗丟 SegmentDownloadError（訊息可直接給使用者看）。
 */
export async function downloadSegments(opts: DownloadSegmentsOptions): Promise<void> {
  const segments = opts.segments ?? TAIWAN_SEGMENTS;
  const baseUrl = (opts.baseUrl ?? BROUTER_SEGMENTS_BASE_URL).replace(/\/+$/, '');
  const fetchImpl = opts.fetchImpl ?? ((url, init) => fetch(url, init));
  const now = opts.now ?? Date.now;
  const interval = opts.progressIntervalMs ?? 250;
  fs.mkdirSync(opts.stagingDir, { recursive: true });

  const files = segments.map((segment) => ({
    segment,
    name: segmentFileName(segment),
    url: `${baseUrl}/${segmentFileName(segment)}`,
    out: path.join(opts.stagingDir, segmentFileName(segment)),
  }));

  const sizes = await probeSizes(
    files.map((f) => f.url),
    fetchImpl,
    opts.signal,
  );
  const totalBytes = sizes.every((s): s is number => s !== null) ? sizes.reduce((a, b) => a + b, 0) : null;

  let doneBytes = 0;
  let lastReport = 0;
  const report = (fileIndex: number, fileName: string, force = false) => {
    const t = now();
    if (!force && t - lastReport < interval) return;
    lastReport = t;
    opts.onProgress?.({ doneBytes, totalBytes, fileIndex, fileCount: files.length, fileName });
  };

  for (const [i, f] of files.entries()) {
    const index = i + 1;
    if (fs.existsSync(f.out)) {
      doneBytes += fs.statSync(f.out).size;
      report(index, f.name, true);
      continue;
    }
    report(index, f.name, true);
    const part = `${f.out}.part`;
    let res: Response;
    try {
      res = await fetchImpl(f.url, { signal: opts.signal });
    } catch (err) {
      throw new SegmentDownloadError(`連不上路網下載站（${f.name}）：${(err as Error).message}`, f.segment);
    }
    if (!res.ok || !res.body) {
      await res.body?.cancel().catch(() => {});
      throw new SegmentDownloadError(`路網下載站回應 HTTP ${res.status}（${f.name}）`, f.segment);
    }
    const expected = contentLength(res);
    const before = doneBytes;
    let received = 0;
    const counter = new Transform({
      transform(chunk: Buffer, _enc, cb) {
        received += chunk.length;
        doneBytes = before + received;
        report(index, f.name);
        cb(null, chunk);
      },
    });
    try {
      await pipeline(Readable.fromWeb(res.body as never), counter, fs.createWriteStream(part));
    } catch (err) {
      fs.rmSync(part, { force: true });
      doneBytes = before;
      throw new SegmentDownloadError(`下載 ${f.name} 中斷：${(err as Error).message}`, f.segment);
    }
    if (expected !== null && received !== expected) {
      fs.rmSync(part, { force: true });
      doneBytes = before;
      throw new SegmentDownloadError(`${f.name} 不完整（${received} / ${expected} bytes）`, f.segment);
    }
    fs.renameSync(part, f.out);
    report(index, f.name, true);
  }

  // 全部完成：整個暫存資料夾搬成 segments4（同一個磁碟，rename 是原子動作）
  fs.mkdirSync(path.dirname(opts.finalDir), { recursive: true });
  fs.rmSync(opts.finalDir, { recursive: true, force: true });
  fs.renameSync(opts.stagingDir, opts.finalDir);
}

export type BrouterSetupState =
  | { kind: 'idle' }
  | { kind: 'downloading'; progress: DownloadProgress | null }
  /** stage：download＝路網下載失敗（按「重試下載台灣路網」）；engine＝Java 結束或啟動逾時（按「重新啟動路線引擎」） */
  | { kind: 'failed'; stage: 'download' | 'engine'; message: string }
  | { kind: 'starting' }
  | { kind: 'running' }
  | { kind: 'conflict'; port: number }
  | { kind: 'external' };

/** 失敗時提示列與選單列的按鈕文字 */
export function retryLabel(state: BrouterSetupState): string | null {
  if (state.kind === 'conflict') return '修改路由引擎埠號';
  if (state.kind !== 'failed') return null;
  return state.stage === 'download' ? '重試下載台灣路網' : '重新啟動路線引擎';
}

/** 儀表板底部提示列的文字；null＝不顯示 */
export function bannerText(state: BrouterSetupState): string | null {
  switch (state.kind) {
    case 'conflict':
      return `路由引擎的埠被其他程式佔用（埠 ${state.port}），目前無法規劃路線。`;
    case 'downloading':
      return `第一次開啟：正在下載台灣路網 ${state.progress ? formatProgress(state.progress) : ''}。下載完才能規劃路線，其他功能可以先用。`;
    case 'failed':
      return state.stage === 'download'
        ? `台灣路網下載失敗：${state.message}`
        : `路線引擎停了：${state.message} 可以按右邊「重新啟動路線引擎」，或點螢幕右上角選單列的 CycleEagleEye 圖示重新啟動。`;
    case 'starting':
      return '路網下載完成，路由引擎啟動中…';
    default:
      return null;
  }
}
