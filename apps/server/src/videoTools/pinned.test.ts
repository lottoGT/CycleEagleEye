import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  VIDEO_TOOLS_FILES,
  VIDEO_TOOLS_INTEGRITY,
  VIDEO_TOOLS_PACKAGE,
  VIDEO_TOOLS_URL,
  VIDEO_TOOLS_VERSION,
} from '@cgel/shared';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const lock = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8')) as {
  packages: Record<string, { version: string; resolved: string; integrity: string }>;
};

describe('影片工具固定來源', () => {
  it('版本、網址、integrity 與 package-lock.json 一致（升級 Remotion 時要一起更新常數）', () => {
    const locked = lock.packages[`node_modules/${VIDEO_TOOLS_PACKAGE}`]!;
    expect(VIDEO_TOOLS_VERSION).toBe(locked.version);
    expect(VIDEO_TOOLS_URL).toBe(locked.resolved);
    expect(VIDEO_TOOLS_INTEGRITY).toBe(locked.integrity);
    expect(lock.packages['node_modules/@remotion/renderer']!.version).toBe(VIDEO_TOOLS_VERSION);
    expect(VIDEO_TOOLS_URL.startsWith('https://registry.npmjs.org/')).toBe(true);
  });

  // 只有 Apple 晶片的 Mac 會裝到這個套件；其他平台（CI 的 Linux）略過
  const installed = path.join(root, 'node_modules', VIDEO_TOOLS_PACKAGE);
  it.skipIf(!fs.existsSync(installed))('檔案清單與大小和已安裝的套件一致', () => {
    const actual = Object.fromEntries(fs.readdirSync(installed).map((n) => [n, fs.statSync(path.join(installed, n)).size]));
    expect(Object.fromEntries(VIDEO_TOOLS_FILES.map((f) => [f.name, f.size]))).toEqual(actual);
  });
});
