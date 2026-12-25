/**
 * 打包擋關（T-20261225-03）：我們發布的 .app 與影片套件裡不可以有 Remotion compositor 或任何 FFmpeg 檔案。
 * 使用者的電腦第一次啟動時才從 npm 下載（apps/server/src/videoTools/）。
 * Electron 與 Chrome Headless Shell 自帶的 libffmpeg.dylib 是另一套（Chromium 的媒體解碼函式庫），不在此限。
 *
 *   node --import tsx scripts/package-mac/check-forbidden-files.ts <資料夾>
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const FORBIDDEN_DIR = /^compositor-(darwin|linux|win32)/i;
const FORBIDDEN_FILE = /^(ffmpeg(\.exe)?|ffprobe(\.exe)?|remotion(\.exe)?)$|^lib(av[a-z]+|sw(scale|resample)|x264|x265|postproc)[.\-0-9]*\.(dylib|so|a)|fdk/i;

function forbidden(segments: string[]): boolean {
  return segments.some((s) => FORBIDDEN_DIR.test(s)) || FORBIDDEN_FILE.test(segments.at(-1)!);
}

type AsarNode = { files?: Record<string, AsarNode> };

/** 只讀 asar 開頭的 JSON 目錄 */
function asarEntries(file: string): string[] {
  const fd = fs.openSync(file, 'r');
  try {
    const head = Buffer.alloc(16);
    fs.readSync(fd, head, 0, 16, 0);
    const json = Buffer.alloc(head.readUInt32LE(12));
    fs.readSync(fd, json, 0, json.length, 16);
    const out: string[] = [];
    const walk = (node: AsarNode, prefix: string) => {
      for (const [name, child] of Object.entries(node.files ?? {})) {
        if (child.files) walk(child, `${prefix}${name}/`);
        else out.push(`${prefix}${name}`);
      }
    };
    walk(JSON.parse(json.toString('utf8')) as AsarNode, '');
    return out;
  } finally {
    fs.closeSync(fd);
  }
}

/** 回傳違規檔案的相對路徑（不跟著符號連結走；連結本身照名稱檢查） */
export function findForbiddenFiles(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string, rel: string[]) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const segs = [...rel, e.name];
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) {
        walk(abs, segs);
        continue;
      }
      if (forbidden(segs)) out.push(segs.join('/'));
      if (e.isFile() && e.name.endsWith('.asar')) {
        for (const inner of asarEntries(abs)) {
          if (forbidden(inner.split('/'))) out.push(`${segs.join('/')}/${inner}`);
        }
      }
    }
  };
  walk(root, []);
  return out.sort();
}

export function assertNoForbiddenFiles(root: string): void {
  const found = findForbiddenFiles(root);
  if (found.length > 0) {
    throw new Error(`打包內容裡有不可發布的 FFmpeg／compositor 檔案（${found.length} 個）：\n${found.slice(0, 20).join('\n')}`);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const target = path.resolve(process.argv[2] ?? '.');
  assertNoForbiddenFiles(target);
  console.log(`沒有 FFmpeg／compositor 檔案：${target}`);
}
