#!/usr/bin/env node
/**
 * 把安裝精靈的預覽輸出存成文字，給 V2 分鏡用 HTML 重排成終端機畫面。
 * 執行 `安裝-Mac.command --dry-run --assume-missing --yes`：只檢查、列出會執行的指令，不安裝任何東西。
 * log 與 .app 位置指到暫存資料夾；輸出裡的本機路徑換成範例路徑，去掉色碼，存到 refs/installer-dryrun.txt。
 *
 * 用法：node docs/tutorial/storyboard/capture-installer.mjs
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../../..');
const OUT = path.join(__dirname, 'refs', 'installer-dryrun.txt');
const EXAMPLE_REPO = '~/Documents/cycle-gods-eye-live';
const EXAMPLE_APPS = '~/Applications';

const tmp = mkdtempSync(path.join(os.tmpdir(), 'cgel-installer-'));
try {
  const res = spawnSync('bash', [path.join(REPO_ROOT, '安裝-Mac.command'), '--dry-run', '--assume-missing', '--yes'], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      CGEL_INSTALL_LOG: path.join(tmp, 'install.log'),
      CGEL_APP_DIR: path.join(tmp, 'Applications'),
    },
    encoding: 'utf8',
  });
  if (res.status !== 0) {
    console.error(res.stdout, res.stderr);
    throw new Error(`安裝精靈預覽結束碼 ${res.status}`);
  }
  const text = `${res.stdout}${res.stderr}`
    .replace(/\x1b\[[0-9;]*m/g, '')
    .split(path.join(tmp, 'Applications')).join(EXAMPLE_APPS)
    .split(path.join(tmp, 'install.log')).join(`${EXAMPLE_REPO}/data/logs/install.log`)
    .split(REPO_ROOT).join(EXAMPLE_REPO)
    .split(os.homedir()).join('~')
    // 這台 Mac 的系統版本與剩餘空間換成一般的示範值
    .replace(/✓ macOS [0-9.]+/, '✓ macOS 15.5')
    .replace(/磁碟剩餘 \d+ GB/, '磁碟剩餘 120 GB');
  writeFileSync(OUT, text);
  console.log(`[done] ${OUT}（${text.split('\n').length} 行）`);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
