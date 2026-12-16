import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export const DEFAULT_MAX_LONG_EDGE = 1600;
export const SIPS_PATH = '/usr/bin/sips';

const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg']);

export function isSupportedImagePath(filePath: string): boolean {
  return IMAGE_EXTS.has(path.extname(filePath).toLowerCase());
}

export function collectImageFiles(inputs: readonly string[]): string[] {
  const collected: string[] = [];
  const seen = new Set<string>();

  for (const rawInput of inputs) {
    const resolved = path.resolve(rawInput);
    if (!fs.existsSync(resolved)) {
      throw new Error(`找不到檔案或資料夾：${rawInput}`);
    }
    const stat = fs.statSync(resolved);
    if (stat.isDirectory()) {
      const entries = fs
        .readdirSync(resolved, { withFileTypes: true })
        .filter((d) => d.isFile() && isSupportedImagePath(d.name))
        .map((d) => path.join(resolved, d.name))
        .sort((a, b) => a.localeCompare(b));
      for (const entry of entries) {
        if (!seen.has(entry)) {
          seen.add(entry);
          collected.push(entry);
        }
      }
      continue;
    }

    if (!stat.isFile()) {
      throw new Error(`不支援的路徑類型：${rawInput}`);
    }
    if (!isSupportedImagePath(resolved)) {
      throw new Error(`僅支援 PNG 與 JPG 圖片：${rawInput}`);
    }
    if (!seen.has(resolved)) {
      seen.add(resolved);
      collected.push(resolved);
    }
  }

  return collected;
}

export function detectMimeType(filePath: string): 'image/png' | 'image/jpeg' {
  const ext = path.extname(filePath).toLowerCase();
  return ext === '.png' ? 'image/png' : 'image/jpeg';
}

export interface PreparedImage {
  base64: string;
  mimeType: 'image/png' | 'image/jpeg';
  width: number | null;
  height: number | null;
  resized: boolean;
}

export interface PrepareImageDeps {
  execSips?: (args: string[]) => Promise<string>;
}

async function defaultExecSips(args: string[]): Promise<string> {
  const { stdout } = await execFileAsync(SIPS_PATH, args, { maxBuffer: 1024 * 1024 });
  return stdout;
}

export function parseSipsDimensions(stdout: string): { width: number | null; height: number | null } {
  const wMatch = stdout.match(/pixelWidth:\s*(\d+)/);
  const hMatch = stdout.match(/pixelHeight:\s*(\d+)/);
  return {
    width: wMatch ? Number(wMatch[1]) : null,
    height: hMatch ? Number(hMatch[1]) : null,
  };
}

export async function prepareImageForApi(
  filePath: string,
  opts: { maxLongEdge?: number; deps?: PrepareImageDeps } = {},
): Promise<PreparedImage> {
  const maxLongEdge = opts.maxLongEdge ?? DEFAULT_MAX_LONG_EDGE;
  const mimeType = detectMimeType(filePath);
  const execSips = opts.deps?.execSips ?? (fs.existsSync(SIPS_PATH) ? defaultExecSips : null);

  if (!execSips) {
    const raw = fs.readFileSync(filePath);
    return {
      base64: raw.toString('base64'),
      mimeType,
      width: null,
      height: null,
      resized: false,
    };
  }

  let dims: { width: number | null; height: number | null } = { width: null, height: null };
  try {
    const infoOut = await execSips(['-g', 'pixelWidth', '-g', 'pixelHeight', filePath]);
    dims = parseSipsDimensions(infoOut);
  } catch {
    // 讀取尺寸失敗時直接傳原檔
  }

  const longEdge = Math.max(dims.width ?? 0, dims.height ?? 0);
  if (longEdge > maxLongEdge) {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cgel-shot-qa-'));
    const outPath = path.join(tmpDir, path.basename(filePath));
    try {
      await execSips(['-Z', String(maxLongEdge), filePath, '--out', outPath]);
      const resizedBytes = fs.readFileSync(outPath);
      return {
        base64: resizedBytes.toString('base64'),
        mimeType,
        width: dims.width,
        height: dims.height,
        resized: true,
      };
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }

  const raw = fs.readFileSync(filePath);
  return {
    base64: raw.toString('base64'),
    mimeType,
    width: dims.width,
    height: dims.height,
    resized: false,
  };
}
