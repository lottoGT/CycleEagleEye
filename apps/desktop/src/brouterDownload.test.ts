import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  bannerText,
  downloadSegments,
  formatProgress,
  progressPercent,
  retryLabel,
  SegmentDownloadError,
  segmentsInstalled,
  TAIWAN_SEGMENTS,
  type DownloadProgress,
  type FetchLike,
} from './brouterDownload.js';

const tempDirs: string[] = [];
function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cgel-brouter-dl-'));
  tempDirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

const MB = 1024 * 1024;

/** 假的下載站：files 是 檔名 → 內容；failOnce 的檔第一次 GET 回 503 */
function fakeServer(files: Record<string, Buffer>, opts: { failOnce?: Set<string>; lie?: Record<string, number> } = {}) {
  const calls: string[] = [];
  const fetchImpl: FetchLike = async (url, init) => {
    const name = url.split('/').pop()!;
    const method = init?.method ?? 'GET';
    calls.push(`${method} ${name}`);
    const body = files[name];
    if (!body) return new Response('not found', { status: 404 });
    const length = String(opts.lie?.[name] ?? body.length);
    if (method === 'HEAD') return new Response(null, { status: 200, headers: { 'content-length': length } });
    if (opts.failOnce?.has(name)) {
      opts.failOnce.delete(name);
      return new Response('busy', { status: 503 });
    }
    return new Response(new Uint8Array(body), { status: 200, headers: { 'content-length': length } });
  };
  return { fetchImpl, calls };
}

function taiwanFiles(): Record<string, Buffer> {
  return Object.fromEntries(TAIWAN_SEGMENTS.map((s, i) => [`${s}.rd5`, Buffer.alloc((i + 1) * 1000, i + 1)]));
}

describe('progress 文字', () => {
  const base: DownloadProgress = { doneBytes: 24 * MB, totalBytes: 68 * MB, fileIndex: 2, fileCount: 4, fileName: 'E120_N25.rd5' };

  it('知道總大小：百分比＋MB', () => {
    expect(progressPercent(base)).toBe(35);
    expect(formatProgress(base)).toBe('35%（24 / 68 MB）');
  });

  it('不知道總大小：用檔案數', () => {
    const p = { ...base, totalBytes: null };
    expect(progressPercent(p)).toBe(25);
    expect(formatProgress(p)).toBe('第 2 / 4 個檔（24 MB）');
  });

  it('百分比夾在 0–100', () => {
    expect(progressPercent({ ...base, doneBytes: 100 * MB })).toBe(100);
  });

  it('提示列與按鈕的文字', () => {
    expect(bannerText({ kind: 'downloading', progress: base })).toMatch(/正在下載台灣路網 35%/);
    expect(bannerText({ kind: 'failed', stage: 'download', message: 'HTTP 503' })).toBe('台灣路網下載失敗：HTTP 503');
    expect(bannerText({ kind: 'failed', stage: 'engine', message: '結束碼 1' })).toMatch(/^路線引擎停了：結束碼 1/);
    expect(retryLabel({ kind: 'failed', stage: 'download', message: 'x' })).toBe('重試下載台灣路網');
    expect(retryLabel({ kind: 'failed', stage: 'engine', message: 'x' })).toBe('重新啟動路線引擎');
    expect(retryLabel({ kind: 'running' })).toBeNull();
    expect(bannerText({ kind: 'running' })).toBeNull();
    expect(bannerText({ kind: 'idle' })).toBeNull();
  });
});

describe('downloadSegments', () => {
  it('下載四個檔，全部完成才搬成 segments4，進度最後到 100%', async () => {
    const root = makeTempDir();
    const files = taiwanFiles();
    const { fetchImpl } = fakeServer(files);
    const staging = path.join(root, 'brouter-download');
    const finalDir = path.join(root, 'brouter', 'segments4');
    const progress: DownloadProgress[] = [];
    await downloadSegments({ stagingDir: staging, finalDir, fetchImpl, onProgress: (p) => progress.push(p) });

    expect(segmentsInstalled(finalDir)).toBe(true);
    expect(fs.existsSync(staging)).toBe(false);
    for (const [name, body] of Object.entries(files)) {
      expect(fs.readFileSync(path.join(finalDir, name)).equals(body)).toBe(true);
    }
    expect(fs.readdirSync(finalDir).some((f) => f.endsWith('.part'))).toBe(false);
    const last = progress.at(-1)!;
    expect(last.totalBytes).toBe(10_000);
    expect(last.doneBytes).toBe(10_000);
    expect(progressPercent(last)).toBe(100);
  });

  it('失敗時丟可讀的錯誤、不產生 segments4；重試只下載沒完成的檔', async () => {
    const root = makeTempDir();
    const files = taiwanFiles();
    const server = fakeServer(files, { failOnce: new Set(['E115_N20.rd5']) });
    const staging = path.join(root, 'brouter-download');
    const finalDir = path.join(root, 'brouter', 'segments4');

    const err = await downloadSegments({ stagingDir: staging, finalDir, fetchImpl: server.fetchImpl }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SegmentDownloadError);
    expect((err as Error).message).toBe('路網下載站回應 HTTP 503（E115_N20.rd5）');
    expect(fs.existsSync(path.join(root, 'brouter'))).toBe(false);
    expect(fs.readdirSync(staging).sort()).toEqual(['E120_N20.rd5', 'E120_N25.rd5']);

    server.calls.length = 0;
    await downloadSegments({ stagingDir: staging, finalDir, fetchImpl: server.fetchImpl });
    expect(segmentsInstalled(finalDir)).toBe(true);
    expect(server.calls.filter((c) => c.startsWith('GET'))).toEqual(['GET E115_N20.rd5', 'GET E115_N25.rd5']);
  });

  it('收到的大小跟 Content-Length 不合就當失敗，不留半個檔', async () => {
    const root = makeTempDir();
    const files = { 'A.rd5': Buffer.alloc(500, 1) };
    const { fetchImpl } = fakeServer(files, { lie: { 'A.rd5': 800 } });
    const staging = path.join(root, 'dl');
    const err = await downloadSegments({
      segments: ['A'],
      stagingDir: staging,
      finalDir: path.join(root, 'seg'),
      fetchImpl,
    }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SegmentDownloadError);
    expect(fs.readdirSync(staging)).toEqual([]);
    expect(fs.existsSync(path.join(root, 'seg'))).toBe(false);
  });

  it('連線錯誤也包成 SegmentDownloadError', async () => {
    const root = makeTempDir();
    const fetchImpl: FetchLike = async () => {
      throw new Error('getaddrinfo ENOTFOUND brouter.de');
    };
    const err = await downloadSegments({ segments: ['A'], stagingDir: path.join(root, 'dl'), finalDir: path.join(root, 'seg'), fetchImpl }).catch(
      (e: unknown) => e,
    );
    expect((err as Error).message).toBe('連不上路網下載站（A.rd5）：getaddrinfo ENOTFOUND brouter.de');
  });
});

describe('segmentsInstalled', () => {
  it('四個檔都在才算裝好', () => {
    const dir = makeTempDir();
    for (const s of TAIWAN_SEGMENTS.slice(0, 3)) fs.writeFileSync(path.join(dir, `${s}.rd5`), 'x');
    expect(segmentsInstalled(dir)).toBe(false);
    fs.writeFileSync(path.join(dir, `${TAIWAN_SEGMENTS[3]}.rd5`), 'x');
    expect(segmentsInstalled(dir)).toBe(true);
  });
});
