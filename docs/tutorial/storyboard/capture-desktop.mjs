#!/usr/bin/env node
/**
 * 截取主辦人桌面程式（Electron）的視窗畫面，給 V2／V4 分鏡用。
 * 只截程式自己的視窗：用桌面程式內建的 CGEL_DESKTOP_SCREENSHOT_DIR（Electron capturePage），不截全螢幕。
 * 用測試埠 3680、暫存 DATA_DIR／CGEL_ENV_FILE／userData，不碰正式的 3300 與專案根目錄的 .env。
 *
 * 兩個情境：
 *   first-run：.env 是空的 → 視窗打開就是「設定主辦人密碼」
 *   login：.env 已有主辦人密碼 → 視窗打開是主辦人登入頁
 * 每個情境跑約 35 秒後用 PID（整個程序群組）送 SIGTERM，桌面程式會一起關掉它啟動的 server。
 *
 * 需要先 npm run build（沒有 apps/web/dist 時桌面程式會先建置，會比較久）。
 * 用法：node docs/tutorial/storyboard/capture-desktop.mjs
 */
import { spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../../..');
const REFS_DIR = path.join(__dirname, 'refs');
const PORT = 3680;
const RUN_MS = 35_000;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function runScenario(name, envContent) {
  const tmp = path.join(os.tmpdir(), `cgel-desktop-${name}`);
  rmSync(tmp, { recursive: true, force: true });
  mkdirSync(path.join(tmp, 'data'), { recursive: true });
  mkdirSync(path.join(tmp, 'shots'), { recursive: true });
  writeFileSync(path.join(tmp, 'test.env'), envContent, { mode: 0o600 });

  console.log(`[desktop:${name}] 啟動桌面程式（埠 ${PORT}）...`);
  const proc = spawn('npm', ['run', 'app'], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      PORT: String(PORT),
      DATA_DIR: path.join(tmp, 'data'),
      CGEL_ENV_FILE: path.join(tmp, 'test.env'),
      CGEL_DESKTOP_USER_DATA: path.join(tmp, 'userdata'),
      CGEL_DESKTOP_SCREENSHOT_DIR: path.join(tmp, 'shots'),
      // 真正的 BRouter 不在測試範圍；指到沒人聽的埠，避免碰到正式的 17777
      BROUTER_PORT: '17790',
    },
    detached: true,
    stdio: 'ignore',
  });
  console.log(`[desktop:${name}] PID ${proc.pid}`);
  try {
    await sleep(RUN_MS);
  } finally {
    try {
      process.kill(-proc.pid, 'SIGTERM');
    } catch {
      /* 已結束 */
    }
    console.log(`[cleanup] 已送出 SIGTERM 給桌面程式程序群組 (PID ${proc.pid})`);
    await sleep(6000);
    try {
      process.kill(-proc.pid, 0);
      process.kill(-proc.pid, 'SIGKILL');
      console.log(`[cleanup] 還在，送出 SIGKILL (PID ${proc.pid})`);
    } catch {
      /* 已經結束 */
    }
  }

  const shotsDir = path.join(tmp, 'shots');
  const shots = existsSync(shotsDir) ? readdirSync(shotsDir).filter((f) => f.endsWith('.png')).sort() : [];
  // 只留最後一張（儀表板載入完成的畫面）；啟動很快時進度頁與儀表板會是同一個畫面
  const last = shots.at(-1);
  if (last) {
    const out = `desktop-${name}.png`;
    copyFileSync(path.join(shotsDir, last), path.join(REFS_DIR, out));
    console.log(`[shot] ${out}（共截到 ${shots.length} 張，取最後一張 ${last}）`);
  }
  if (shots.length === 0) console.warn(`[desktop:${name}] 沒有截到任何畫面`);
  rmSync(tmp, { recursive: true, force: true });
}

async function main() {
  mkdirSync(REFS_DIR, { recursive: true });
  await runScenario('first-run', '');
  await runScenario('login', 'ADMIN_PASSCODE=demo-storyboard-pass\n');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
