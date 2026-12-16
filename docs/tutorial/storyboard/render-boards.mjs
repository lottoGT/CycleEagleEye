#!/usr/bin/env node
/**
 * 將 docs/tutorial/storyboard/v*.html 用單一 headless Chrome 轉成高解析度分鏡總表 PNG，
 * 預設輸出到本資料夾的 out/（可用 STORYBOARD_OUT_DIR 改），檔名 V1-分鏡.png ... V5-分鏡.png。
 *
 * 用法：
 *   node docs/tutorial/storyboard/render-boards.mjs           # 全部存在檔
 *   node docs/tutorial/storyboard/render-boards.mjs v1 v2     # 只渲染指定集數
 *   STORYBOARD_OUT_DIR=/tmp/x node docs/tutorial/storyboard/render-boards.mjs v1   # 輸出到別的資料夾（預覽用）
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_DIR = process.env.STORYBOARD_OUT_DIR || path.join(__dirname, 'out');
const TMP_CHROME = path.join(os.tmpdir(), 'cgel-storyboard-render-chrome');
const CHROME_BIN = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const CDP_PORT = 9234;
const VIEWPORT_WIDTH = 1600;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class CdpClient {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.id = 0;
    this.pending = new Map();
    this.ready = new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve, { once: true });
      this.ws.addEventListener('error', reject, { once: true });
    });
    this.ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message));
        else resolve(msg.result);
      }
    });
  }
  async send(method, params = {}) {
    await this.ready;
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  close() {
    try {
      this.ws.close();
    } catch {
      /* ignore */
    }
  }
}

async function waitHttp(url, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      /* retry */
    }
    await sleep(250);
  }
  throw new Error(`等待 ${url} 超時`);
}

async function main() {
  const requested = process.argv.slice(2);
  const targetsList = requested.length > 0 ? requested : ['v1', 'v2', 'v3', 'v4', 'v5'];
  const jobs = targetsList
    .map((id) => {
      const num = id.toLowerCase().replace(/^v/, '');
      const html = path.join(__dirname, `v${num}.html`);
      const png = path.join(OUT_DIR, `V${num}-分鏡.png`);
      return { id: `V${num}`, html, png };
    })
    .filter((j) => existsSync(j.html));

  if (jobs.length === 0) {
    console.error('找不到任何可渲染的 v*.html');
    process.exit(1);
  }

  mkdirSync(OUT_DIR, { recursive: true });
  rmSync(TMP_CHROME, { recursive: true, force: true });

  const chromeProc = spawn(
    CHROME_BIN,
    [
      '--headless=new',
      `--remote-debugging-port=${CDP_PORT}`,
      `--user-data-dir=${TMP_CHROME}`,
      `--window-size=${VIEWPORT_WIDTH},1200`,
      '--no-first-run',
      '--no-default-browser-check',
      '--hide-scrollbars',
      '--allow-file-access-from-files',
      'about:blank',
    ],
    { detached: true, stdio: 'ignore' },
  );

  let cdp = null;
  try {
    await waitHttp(`http://127.0.0.1:${CDP_PORT}/json/version`);
    const list = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json();
    const pageTarget = list.find((t) => t.type === 'page');
    if (!pageTarget) throw new Error('找不到 Chrome 分頁');

    cdp = new CdpClient(pageTarget.webSocketDebuggerUrl);
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');

    for (const job of jobs) {
      const fileUrl = pathToFileURL(job.html).href;
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: VIEWPORT_WIDTH,
        height: 1200,
        deviceScaleFactor: 2,
        mobile: false,
      });
      await cdp.send('Page.navigate', { url: fileUrl });
      await sleep(700);
      await cdp.send('Runtime.evaluate', {
        expression: `Promise.all([...document.images].map(img => img.complete ? null : new Promise(r => { img.onload = r; img.onerror = r; })))`,
        awaitPromise: true,
      });
      await sleep(200);

      const metrics = await cdp.send('Runtime.evaluate', {
        expression: `JSON.stringify({ width: ${VIEWPORT_WIDTH}, height: Math.ceil(document.documentElement.scrollHeight) })`,
        returnByValue: true,
      });
      const { height } = JSON.parse(metrics.result.value);
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: VIEWPORT_WIDTH,
        height,
        deviceScaleFactor: 2,
        mobile: false,
      });
      await sleep(150);

      const { data } = await cdp.send('Page.captureScreenshot', {
        format: 'png',
        captureBeyondViewport: true,
      });
      writeFileSync(job.png, Buffer.from(data, 'base64'));
      console.log(`[render] ${job.id} -> ${job.png} (${VIEWPORT_WIDTH}x${height} @2x)`);
    }
  } finally {
    if (cdp) cdp.close();
    try {
      process.kill(-chromeProc.pid, 'SIGTERM');
    } catch {
      try {
        chromeProc.kill('SIGTERM');
      } catch {
        /* ignore */
      }
    }
    await sleep(400);
    rmSync(TMP_CHROME, { recursive: true, force: true });
    console.log(`[cleanup] 已關閉 render Chrome (PID ${chromeProc.pid})`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
