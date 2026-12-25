/**
 * 各種「下載 → 驗證」資料包（影片製作套件、離線地圖資料包）共用的部分：
 * 取校驗碼檔、下載到暫存檔並邊下載邊算 SHA256、給人看的失敗訊息包装。
 * 每個套件傳自己的用詞（labels），錯誤訊息維持各套件的原有講法。
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

export type FetchFn = (url: string, init?: { signal?: AbortSignal; redirect?: 'follow' }) => Promise<Response>;

/** 給人看的失敗：message 說原因，next 說下一步 */
export class PackInstallError extends Error {
  constructor(
    message: string,
    readonly next: string,
  ) {
    super(message);
    this.name = 'PackInstallError';
  }
}

/** 套件的用詞：what 是錯誤裡的名詞（'套件'、'地圖資料包'），subject 是全名（'影片製作套件'、'離線地圖資料'） */
export interface PackLabels {
  what: string;
  subject: string;
}

function networkError(err: unknown, subject: string): PackInstallError {
  const cause = err instanceof Error ? err.message : String(err);
  return new PackInstallError(`下載中斷或連不上下載位置（${cause.slice(0, 120)}）`, `請確認網路連線後再按「下載${subject}」，已下載一半的檔案會被清掉`);
}

function httpError(status: number, what: string, subject: string): PackInstallError {
  if (status === 404) {
    return new PackInstallError(`找不到${what}（404）`, `這個版本的${subject}可能還沒上傳；請確認 App 是最新版本，或稍後再試`);
  }
  return new PackInstallError(`下載${what}失敗（HTTP ${status}）`, '請稍後再試');
}

/** 取校驗碼檔（同網址加 .sha256）；回傳小寫 hex 的 SHA256 */
export async function fetchChecksum(url: string, fetchImpl: FetchFn, signal: AbortSignal, labels: PackLabels): Promise<string> {
  let res: Response;
  try {
    res = await fetchImpl(url, { signal, redirect: 'follow' });
  } catch (err) {
    if (signal.aborted) throw err;
    throw networkError(err, labels.subject);
  }
  if (!res.ok) throw httpError(res.status, '校驗碼檔', labels.subject);
  const text = (await res.text()).trim();
  const m = /^([0-9a-fA-F]{64})(?:\s|$)/.exec(text);
  if (!m) throw new PackInstallError(`${labels.what}的校驗碼檔格式不正確`, '請稍後再試，或回報給維護者');
  return m[1]!.toLowerCase();
}

/** 下載到 destFile 並邊下載邊算雜湊（預設 SHA256）；onProgress 回報進度；回傳下載內容雜湊的 hex */
export async function downloadToFile(
  url: string,
  destFile: string,
  opts: {
    fetchImpl: FetchFn;
    signal: AbortSignal;
    labels: PackLabels;
    /** 概估總大小（MB）；硬碟滿了用來告訴使用者要清多少空間 */
    approxMb: number;
    onProgress: (receivedBytes: number, totalBytes: number | null) => void;
    algorithm?: 'sha256' | 'sha512';
    /** 超過這個位元組數就中止（來源大小固定時用） */
    maxBytes?: number;
  },
): Promise<string> {
  let res: Response;
  try {
    res = await opts.fetchImpl(url, { signal: opts.signal, redirect: 'follow' });
  } catch (err) {
    if (opts.signal.aborted) throw err;
    throw networkError(err, opts.labels.subject);
  }
  if (!res.ok || !res.body) throw httpError(res.status, opts.labels.what, opts.labels.subject);
  const len = Number(res.headers.get('content-length'));
  const total = Number.isFinite(len) && len > 0 ? len : null;
  const hash = createHash(opts.algorithm ?? 'sha256');
  let received = 0;
  const meter = new Transform({
    transform: (chunk: Buffer, _enc, cb) => {
      received += chunk.length;
      if (opts.maxBytes !== undefined && received > opts.maxBytes) {
        cb(new PackInstallError(`下載到的${opts.labels.what}比預期大，已捨棄`, '請稍後再試'));
        return;
      }
      hash.update(chunk);
      opts.onProgress(received, total);
      cb(null, chunk);
    },
  });
  try {
    await pipeline(
      Readable.fromWeb(res.body as import('node:stream/web').ReadableStream<Uint8Array>),
      meter,
      fs.createWriteStream(destFile, { flags: 'w' }),
      { signal: opts.signal },
    );
  } catch (err) {
    if (opts.signal.aborted) throw err;
    if (err instanceof PackInstallError) throw err;
    if ((err as NodeJS.ErrnoException).code === 'ENOSPC') {
      throw new PackInstallError(`硬碟空間不足，無法下載${opts.labels.what}`, `請清出至少 ${opts.approxMb * 3} MB 的空間後再試`);
    }
    throw networkError(err, opts.labels.subject);
  }
  if (total !== null && received !== total) {
    throw new PackInstallError(`下載中斷（收到 ${received} / ${total} 位元組）`, '請確認網路連線後再按一次下載');
  }
  return hash.digest('hex');
}

/** 把任何失敗轉成人看的 { message, next } */
export function describeInstallError(
  err: unknown,
  opts: { approxMb: number; installLabel: string; keepText: string },
): { message: string; next: string } {
  if (err instanceof PackInstallError) return { message: err.message, next: err.next };
  const code = (err as NodeJS.ErrnoException | undefined)?.code;
  if (code === 'ENOSPC') return { message: '硬碟空間不足', next: `請清出至少 ${opts.approxMb * 3} MB 的空間後再試` };
  const msg = err instanceof Error ? err.message : String(err);
  return { message: `${opts.installLabel}：${msg.slice(0, 160)}`, next: opts.keepText };
}
