/** 影片製作套件打包用的純函式與檔案工具（測試見 packLib.test.ts） */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  VIDEO_PACK_ARCH,
  VIDEO_PACK_LICENSE_SUMMARY,
  VIDEO_PACK_LICENSE_URL,
  VIDEO_PACK_PLATFORM,
  type VideoPackManifest,
} from '@cgel/shared';

export const DEFAULT_SSD_OUT_DIR = '/Volumes/AI-SSD/God-eye-rider/安裝包/video-pack';

/** 輸出資料夾：--out 優先；否則 SSD 有接就放 SSD，沒接退回暫存目錄 */
export function resolveOutDir(opts: { out?: string | null; tmpDir: string; exists?: (p: string) => boolean }): string {
  if (opts.out) return path.resolve(opts.out);
  const exists = opts.exists ?? ((p: string) => fs.existsSync(p));
  const ssdRoot = DEFAULT_SSD_OUT_DIR.split('/').slice(0, 3).join('/');
  return exists(ssdRoot) ? DEFAULT_SSD_OUT_DIR : path.join(opts.tmpDir, 'cgel-video-pack-out');
}

export function parseArgs(argv: string[]): { out: string | null; keepStage: boolean } {
  let out: string | null = null;
  let keepStage = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === '--out') out = argv[++i] ?? null;
    else if (a.startsWith('--out=')) out = a.slice(6);
    else if (a === '--keep-stage') keepStage = true;
    else throw new Error(`不認得的參數：${a}`);
  }
  if (argv.includes('--out') && !out) throw new Error('--out 後面要接資料夾');
  return { out, keepStage };
}

interface PkgJson {
  name?: string;
  dependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
}

export interface PackagePlacement {
  name: string;
  srcDir: string;
  /** 套件內的相對位置，例如 node_modules/@remotion/renderer */
  destRel: string;
}

function readPkg(dir: string): PkgJson {
  return JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')) as PkgJson;
}

/** 像 Node 一樣從 fromDir 往上找 node_modules/<name> */
export function resolvePackageDir(name: string, fromDir: string, stopAt: string): string | null {
  let dir = fromDir;
  for (;;) {
    const cand = path.join(dir, 'node_modules', name);
    if (fs.existsSync(path.join(cand, 'package.json'))) return cand;
    if (dir === stopAt || path.dirname(dir) === dir) return null;
    dir = path.dirname(dir);
  }
}

/**
 * 從起點套件開始，找出執行時需要的所有相依套件（dependencies 與符合 optionalFilter 的 optionalDependencies；
 * 不含 peerDependencies 與 devDependencies）。同名但來源不同的套件巢狀放在要它的套件底下；頂層同名衝突的情況丟錯。
 */
export function collectDependencyClosure(opts: {
  roots: string[];
  repoRoot: string;
  optionalFilter?: (name: string) => boolean;
}): PackagePlacement[] {
  const { repoRoot } = opts;
  const optionalFilter = opts.optionalFilter ?? (() => false);
  const placed = new Map<string, PackagePlacement>(); // srcDir → placement
  const topLevel = new Map<string, string>(); // name → srcDir
  const queue: { name: string; fromDir: string; parentDest: string | null }[] = opts.roots.map((name) => ({ name, fromDir: repoRoot, parentDest: null }));
  while (queue.length > 0) {
    const { name, fromDir, parentDest } = queue.shift()!;
    const srcDir = resolvePackageDir(name, fromDir, repoRoot);
    if (!srcDir) throw new Error(`找不到套件 ${name}（從 ${path.relative(repoRoot, fromDir) || '.'} 往上找）`);
    const real = fs.realpathSync(srcDir);
    if (placed.has(real)) continue;
    const isTop = path.dirname(srcDir) === path.join(repoRoot, 'node_modules') || path.dirname(path.dirname(srcDir)) === path.join(repoRoot, 'node_modules');
    let destRel: string;
    if (isTop || parentDest === null) {
      if (topLevel.has(name) && topLevel.get(name) !== real) {
        throw new Error(`頂層套件 ${name} 有兩個不同來源，無法放進同一個 node_modules`);
      }
      topLevel.set(name, real);
      destRel = `node_modules/${name}`;
    } else {
      destRel = `${parentDest}/node_modules/${name}`;
    }
    placed.set(real, { name, srcDir: real, destRel });
    const pkg = readPkg(srcDir);
    const deps = [
      ...Object.keys(pkg.dependencies ?? {}),
      ...Object.keys(pkg.optionalDependencies ?? {}).filter(optionalFilter),
    ];
    for (const dep of deps) queue.push({ name: dep, fromDir: srcDir, parentDest: destRel });
  }
  return [...placed.values()].sort((a, b) => a.destRel.localeCompare(b.destRel));
}

export function sha256OfFile(file: string): string {
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

/** 列出資料夾裡所有檔案的相對路徑（posix 分隔）；遇到符號連結或特殊檔就丟錯（套件不允許） */
export function listStageFiles(dir: string, base = dir, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isSymbolicLink()) throw new Error(`套件內容不可有符號連結：${path.relative(base, p)}`);
    if (e.isDirectory()) listStageFiles(p, base, out);
    else if (e.isFile()) out.push(path.relative(base, p).split(path.sep).join('/'));
    else throw new Error(`套件內容有不支援的檔案類型：${path.relative(base, p)}`);
  }
  return out.sort();
}

export interface ManifestInput {
  packVersion: string;
  appVersionMin: string;
  appVersionMax: string | null;
  templateHash: string;
  remotionVersion: string;
  chromeVersion: string | null;
  builtAt: string;
  videoToolsVersion: string;
  entries: VideoPackManifest['entries'];
  stageDir: string;
}

export function buildManifest(input: ManifestInput): VideoPackManifest {
  const files: VideoPackManifest['files'] = {};
  for (const rel of listStageFiles(input.stageDir)) {
    if (rel === 'manifest.json') continue;
    const abs = path.join(input.stageDir, rel);
    files[rel] = { sha256: sha256OfFile(abs), size: fs.statSync(abs).size };
  }
  return {
    schemaVersion: 1,
    packVersion: input.packVersion,
    appVersionMin: input.appVersionMin,
    appVersionMax: input.appVersionMax,
    platform: VIDEO_PACK_PLATFORM,
    arch: VIDEO_PACK_ARCH,
    templateHash: input.templateHash,
    remotionVersion: input.remotionVersion,
    chromeVersion: input.chromeVersion,
    builtAt: input.builtAt,
    entries: input.entries,
    videoToolsVersion: input.videoToolsVersion,
    files,
    license: { summary: VIDEO_PACK_LICENSE_SUMMARY, url: VIDEO_PACK_LICENSE_URL },
  };
}

export function dirSizeBytes(dir: string): number {
  let total = 0;
  for (const rel of listStageFiles(dir)) total += fs.statSync(path.join(dir, rel)).size;
  return total;
}

export function formatMb(bytes: number): string {
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
