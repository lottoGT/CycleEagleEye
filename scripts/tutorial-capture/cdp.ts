/**
 * 教學影片錄影用的極簡 Chrome DevTools Protocol 用戶端（只用 repo 已有的 `ws`，不另裝 puppeteer）。
 *
 * - `launchChrome()`：開一個獨立設定檔的 headless Chrome（暫存 user-data-dir），回傳 DevTools 埠與 PID。
 * - `openPage()`：開新分頁並連上它的 CDP WebSocket。
 * - `ScreencastRecorder`：用 `Page.startScreencast` 收畫面，連同時間戳寫到資料夾，
 *   `encodeFrames()` 再用 ffmpeg concat（每張圖依實際間隔）組成 30 fps 的 MP4。
 */
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import WebSocket from 'ws';

export const DEFAULT_CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
export const DEFAULT_FFMPEG = '/opt/homebrew/bin/ffmpeg';

export interface ChromeHandle {
  proc: ChildProcess;
  port: number;
  userDataDir: string;
  close(): Promise<void>;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function launchChrome(opts: { port: number; chromePath?: string; width?: number; height?: number }): Promise<ChromeHandle> {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cgel-capture-chrome-'));
  const args = [
    '--headless=new',
    `--remote-debugging-port=${opts.port}`,
    '--remote-debugging-address=127.0.0.1',
    `--user-data-dir=${userDataDir}`,
    `--window-size=${opts.width ?? 1920},${opts.height ?? 1080}`,
    '--use-angle=metal',
    '--ignore-gpu-blocklist',
    '--enable-gpu-rasterization',
    '--no-first-run',
    '--no-default-browser-check',
    '--hide-scrollbars',
    '--mute-audio',
    '--autoplay-policy=no-user-gesture-required',
    '--lang=zh-TW',
    'about:blank',
  ];
  const proc = spawn(opts.chromePath ?? DEFAULT_CHROME, args, { stdio: ['ignore', 'ignore', 'pipe'] });
  proc.stderr?.on('data', () => {});
  // 腳本被 Ctrl-C 或 kill 時一起關掉 Chrome，不留孤兒程序
  for (const sig of ['SIGINT', 'SIGTERM'] as const) {
    process.once(sig, () => {
      if (proc.exitCode === null) proc.kill('SIGTERM');
      process.exit(130);
    });
  }
  for (let i = 0; i < 100; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${opts.port}/json/version`);
      if (res.ok) break;
    } catch {
      // 還沒起來
    }
    await sleep(100);
  }
  return {
    proc,
    port: opts.port,
    userDataDir,
    async close() {
      if (proc.exitCode === null) {
        proc.kill('SIGTERM');
        await new Promise((r) => proc.once('exit', r));
      }
      fs.rmSync(userDataDir, { recursive: true, force: true });
    },
  };
}

type Listener = (params: any) => void;

export class CdpSession {
  private nextId = 1;
  private pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  private listeners = new Map<string, Set<Listener>>();
  constructor(private ws: WebSocket) {
    ws.on('message', (raw) => {
      const msg = JSON.parse(String(raw));
      if (msg.id !== undefined) {
        const p = this.pending.get(msg.id);
        if (!p) return;
        this.pending.delete(msg.id);
        if (msg.error) p.reject(new Error(`${msg.error.message} (${msg.error.code})`));
        else p.resolve(msg.result);
      } else if (msg.method) {
        for (const l of this.listeners.get(msg.method) ?? []) l(msg.params);
      }
    });
  }

  send<T = any>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  on(method: string, fn: Listener): () => void {
    let set = this.listeners.get(method);
    if (!set) this.listeners.set(method, (set = new Set()));
    set.add(fn);
    return () => set!.delete(fn);
  }

  /** 在頁面裡執行運算式，回傳 JSON 值；例外時丟錯 */
  async evaluate<T = unknown>(expression: string): Promise<T> {
    const r = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(`evaluate 失敗：${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
    return r.result.value as T;
  }

  /** 等到運算式為真（逾時丟錯） */
  async waitFor(expression: string, timeoutMs = 30_000, label = expression): Promise<void> {
    const t0 = Date.now();
    while (Date.now() - t0 < timeoutMs) {
      try {
        if (await this.evaluate<boolean>(`Boolean(${expression})`)) return;
      } catch {
        // 頁面切換中
      }
      await sleep(200);
    }
    throw new Error(`等待逾時：${label}`);
  }

  /** 用滑鼠事件點擊元素中心（比 element.click() 更接近真人，Cesium 與 React 都收得到） */
  async clickSelector(selector: string, index = 0): Promise<void> {
    const box = await this.evaluate<{ x: number; y: number } | null>(`(() => {
      const el = document.querySelectorAll(${JSON.stringify(selector)})[${index}];
      if (!el) return null;
      el.scrollIntoView({ block: 'nearest' });
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`);
    if (!box) throw new Error(`找不到元素：${selector}[${index}]`);
    await this.clickAt(box.x, box.y);
  }

  async clickAt(x: number, y: number): Promise<void> {
    await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    await this.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
    await this.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
  }

  /** 一個字一個字輸入（觸發 React onChange） */
  async typeText(text: string, perCharMs = 90): Promise<void> {
    for (const ch of text) {
      await this.send('Input.insertText', { text: ch });
      await sleep(perCharMs);
    }
  }

  async pressEnter(): Promise<void> {
    await this.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' });
    await this.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
  }

  async screenshot(file: string, format: 'png' | 'jpeg' = 'png'): Promise<void> {
    const r = await this.send<{ data: string }>('Page.captureScreenshot', { format, quality: format === 'jpeg' ? 92 : undefined });
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, Buffer.from(r.data, 'base64'));
  }

  close(): void {
    this.ws.close();
  }
}

export interface Viewport {
  width: number;
  height: number;
  deviceScaleFactor?: number;
  mobile?: boolean;
}

/** 開新分頁、設定視窗大小，回傳 CDP session */
export async function openPage(port: number, viewport: Viewport): Promise<CdpSession> {
  const res = await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' });
  const target = (await res.json()) as { webSocketDebuggerUrl: string };
  const ws = new WebSocket(target.webSocketDebuggerUrl, { perMessageDeflate: false, maxPayload: 512 * 1024 * 1024 });
  await new Promise<void>((resolve, reject) => {
    ws.once('open', () => resolve());
    ws.once('error', reject);
  });
  const s = new CdpSession(ws);
  await s.send('Page.enable');
  await s.send('Runtime.enable');
  await s.send('Emulation.setDeviceMetricsOverride', {
    width: viewport.width,
    height: viewport.height,
    deviceScaleFactor: viewport.deviceScaleFactor ?? 1,
    mobile: viewport.mobile ?? false,
  });
  if (viewport.mobile) {
    await s.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  }
  return s;
}

export async function navigate(s: CdpSession, url: string): Promise<void> {
  const loaded = new Promise<void>((resolve) => {
    const off = s.on('Page.loadEventFired', () => {
      off();
      resolve();
    });
  });
  await s.send('Page.navigate', { url });
  await loaded;
}

/**
 * 用 screencast 錄影：每張畫面存成 JPEG，記下 Chrome 給的時間戳。
 * `stop()` 回傳畫面清單，交給 `encodeFrames()`。
 */
export class ScreencastRecorder {
  private frames: { file: string; t: number }[] = [];
  private off: (() => void) | null = null;
  constructor(
    private s: CdpSession,
    private dir: string,
    private size: { width: number; height: number },
  ) {}

  async start(): Promise<void> {
    fs.rmSync(this.dir, { recursive: true, force: true });
    fs.mkdirSync(this.dir, { recursive: true });
    this.frames = [];
    this.off = this.s.on('Page.screencastFrame', (p: { data: string; sessionId: number; metadata: { timestamp?: number } }) => {
      const file = path.join(this.dir, `f${String(this.frames.length).padStart(6, '0')}.jpg`);
      fs.writeFileSync(file, Buffer.from(p.data, 'base64'));
      this.frames.push({ file, t: p.metadata.timestamp ?? Date.now() / 1000 });
      void this.s.send('Page.screencastFrameAck', { sessionId: p.sessionId }).catch(() => {});
    });
    await this.s.send('Page.startScreencast', {
      format: 'jpeg',
      quality: 92,
      maxWidth: this.size.width,
      maxHeight: this.size.height,
      everyNthFrame: 1,
    });
  }

  async stop(): Promise<{ file: string; t: number }[]> {
    await this.s.send('Page.stopScreencast');
    this.off?.();
    this.off = null;
    return this.frames;
  }
}

/** 依每張畫面的實際時間間隔組成固定 fps 的 MP4（H.264，yuv420p） */
export async function encodeFrames(
  frames: { file: string; t: number }[],
  outFile: string,
  opts: { fps?: number; ffmpegPath?: string; endAt?: number } = {},
): Promise<void> {
  if (frames.length < 2) throw new Error(`畫面太少（${frames.length} 張），無法組成影片`);
  const list = path.join(path.dirname(frames[0]!.file), 'concat.txt');
  const lines: string[] = [];
  for (let i = 0; i < frames.length; i++) {
    const f = frames[i]!;
    const next = frames[i + 1]?.t ?? opts.endAt ?? f.t + 1 / (opts.fps ?? 30);
    const dur = Math.max(0.001, next - f.t);
    lines.push(`file '${f.file.replace(/'/g, "'\\''")}'`, `duration ${dur.toFixed(4)}`);
  }
  // concat demuxer 會忽略最後一筆的 duration，最後一張再列一次
  lines.push(`file '${frames[frames.length - 1]!.file.replace(/'/g, "'\\''")}'`);
  fs.writeFileSync(list, lines.join('\n'));
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  await new Promise<void>((resolve, reject) => {
    const ff = spawn(
      opts.ffmpegPath ?? DEFAULT_FFMPEG,
      [
        '-y',
        '-loglevel', 'error',
        '-f', 'concat',
        '-safe', '0',
        '-i', list,
        '-vf', `fps=${opts.fps ?? 30},scale=trunc(iw/2)*2:trunc(ih/2)*2`,
        '-c:v', 'libx264',
        '-preset', 'medium',
        '-crf', '18',
        '-pix_fmt', 'yuv420p',
        '-movflags', '+faststart',
        outFile,
      ],
      { stdio: ['ignore', 'inherit', 'inherit'] },
    );
    ff.once('error', reject);
    ff.once('exit', (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg 結束碼 ${code}`))));
  });
}

export { sleep };

/** 在 (x, y) 送滾輪事件（deltaY > 0 拉遠） */
export async function wheel(s: CdpSession, x: number, y: number, deltaY: number, times = 1, gapMs = 120): Promise<void> {
  for (let i = 0; i < times; i++) {
    await s.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: 0, deltaY });
    await sleep(gapMs);
  }
}
