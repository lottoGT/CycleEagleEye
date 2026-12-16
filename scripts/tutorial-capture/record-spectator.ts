/**
 * 錄 V1 S02–S05 的觀戰室畫面（1920×1080，錄影模式 ?capture=eox：EOX Sentinel-2 cloudless + Cesium 地形，不用 Google 3D／OSM 圖磚）。
 *
 * 先準備（不要碰 3300 正式 server）：
 *   1. 測試 server：PORT=3630 DATA_DIR=<暫存目錄> ADMIN_PASSCODE=<自設> node --import tsx apps/server/src/index.ts
 *   2. 示範約騎：node --import tsx scripts/demo-ride.ts --server http://127.0.0.1:3630 --passcode <自設> --reset
 *   3. 本腳本：node --import tsx scripts/tutorial-capture/record-spectator.ts <觀戰連結> [--only=S02,S04] [--cdp-port=9334] [--wait-remaining-km=6.5] [--reply-token=<車手 riderToken>]
 *
 * --wait-remaining-km：等領先車手的「距終點」小於這個值才開始錄（S04 要車手在真實 CCTV 附近：
 *   示範路線的公開攝影機在 2.3 km 國道高架與 15.2 km 以後的關渡橋／淡水，觀戰頁只列車手 3 公里內的攝影機）。
 *
 * 輸出：apps/video/public/local-assets/tutorial/spectator/<鏡號>.mp4（gitignore）
 * 每段比劇本長 3–5 秒，模板依旁白長度裁切。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { API, type EventByTokenResponse, type SendChatRequest } from '@cgel/shared';
import { type CdpSession, encodeFrames, launchChrome, navigate, openPage, ScreencastRecorder, sleep, wheel } from './cdp.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '../..');
export const SPECTATOR_OUT_DIR = path.join(REPO, 'apps/video/public/local-assets/tutorial/spectator');
const W = 1920;
const H = 1080;

/** 觀眾的聊天暱稱與 S05 送出的彈幕（跟模板 S05b 裝置畫面的「阿明：加油！」對上） */
export const SPECTATOR_NICKNAME = '阿明';
export const S05_MESSAGE = '在家喝咖啡看你們騎車，加油！';
/** S05 車手的回話（用 --reply-token 指定車手的 riderToken，走真的聊天 API） */
export const S05_RIDER_REPLY = '謝謝阿明！騎到淡水了';

let replyCtx: { origin: string; eventId: string; riderToken: string } | null = null;

async function sendRiderReply(): Promise<void> {
  if (!replyCtx) return;
  const body: SendChatRequest = { text: S05_RIDER_REPLY };
  const res = await fetch(`${replyCtx.origin}${API.eventChat(replyCtx.eventId)}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${replyCtx.riderToken}` },
    body: JSON.stringify(body),
  });
  if (!res.ok) console.warn(`[S05] 車手回話失敗：${res.status} ${await res.text()}`);
}

function arg(name: string): string | undefined {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit?.slice(name.length + 3);
}

/** 在頁面注入「點擊漣漪」：headless 沒有滑鼠游標，觀眾看得到點了哪裡 */
const TAP_RIPPLE_JS = `(() => {
  if (window.__tapRipple) return true;
  const style = document.createElement('style');
  style.textContent = '@keyframes cgelTap{0%{transform:translate(-50%,-50%) scale(.4);opacity:.95}100%{transform:translate(-50%,-50%) scale(1.6);opacity:0}}' +
    '.cgel-tap{position:fixed;z-index:2147483647;width:56px;height:56px;border-radius:50%;pointer-events:none;' +
    'border:5px solid #fde047;background:rgba(253,224,71,.35);box-shadow:0 0 0 3px rgba(15,23,42,.5);animation:cgelTap .9s ease-out forwards}';
  document.head.appendChild(style);
  window.__tapRipple = (x, y) => {
    for (const delay of [0, 260]) {
      setTimeout(() => {
        const d = document.createElement('div');
        d.className = 'cgel-tap';
        d.style.left = x + 'px';
        d.style.top = y + 'px';
        document.body.appendChild(d);
        setTimeout(() => d.remove(), 1000);
      }, delay);
    }
  };
  return true;
})()`;

/** 找元素中心，畫漣漪再用滑鼠事件點下去 */
async function tap(s: CdpSession, selector: string, index = 0): Promise<void> {
  const box = await s.evaluate<{ x: number; y: number } | null>(`(() => {
    const el = document.querySelectorAll(${JSON.stringify(selector)})[${index}];
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  })()`);
  if (!box) throw new Error(`找不到元素：${selector}[${index}]`);
  await s.evaluate(`window.__tapRipple && window.__tapRipple(${box.x}, ${box.y})`);
  await sleep(150);
  await s.clickAt(box.x, box.y);
}

/** 用 JS click（被其他浮層蓋住的按鈕，例如「看全部」） */
async function jsClick(s: CdpSession, selector: string): Promise<void> {
  const ok = await s.evaluate<boolean>(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return false;
    el.click();
    return true;
  })()`);
  if (!ok) throw new Error(`找不到元素：${selector}`);
}

interface ShotPlan {
  id: string;
  seconds: number;
  /** 錄影開始前的準備（鏡頭模式、縮放） */
  prepare: (s: CdpSession) => Promise<void>;
  /** 錄影中的動作：[錄影開始後第幾秒, 動作] */
  actions: [number, (s: CdpSession) => Promise<void>][];
}

const PLANS: ShotPlan[] = [
  {
    id: 'S02',
    seconds: 15,
    // 全景：看全部 + 拉遠，整條河濱路線、起終點與光點
    prepare: async (s) => {
      await jsClick(s, '.sp-show-all-btn');
      await sleep(2500);
      await wheel(s, W / 2, H / 2, 300, 6);
      await sleep(9000);
    },
    actions: [],
  },
  {
    id: 'S03',
    seconds: 16,
    // 回自動導播、拉近一點：光點、名次榜、集團、坡度剖面
    prepare: async (s) => {
      await jsClick(s, '.sp-show-all-btn');
      await sleep(2000);
      await wheel(s, W / 2, H / 2, -300, 3);
      await sleep(8000);
    },
    actions: [[8, (s) => tap(s, '.sp-bc-row', 1)]],
  },
  {
    id: 'S04',
    seconds: 13,
    // 旁白第一句（約 0.4–4 秒）看右上「CCTV 路況」；第二句「點一下車友」時點名次榜上的車手 → CCTV 切到他附近的攝影機
    prepare: async (s) => {
      await jsClick(s, '.sp-cam-auto').catch(() => undefined);
      await sleep(5000);
    },
    actions: [[4.6, (s) => tap(s, '.sp-bc-row', 3)]],
  },
  {
    id: 'S05',
    seconds: 12,
    // 觀眾在聊天欄打字送出 → 聊天室出現訊息；有 --reply-token 時車手接著回話 → 車手訊息變彈幕飛過畫面
    // （彈幕只顯示車手的訊息，觀戰者的訊息只進聊天室與車手裝置，這是產品行為）
    prepare: async (s) => {
      await sleep(1500);
    },
    actions: [
      [0.5, (s) => tap(s, '.ch-input')],
      [0.9, (s) => s.typeText(S05_MESSAGE, 80)],
      [2.6, (s) => tap(s, '.ch-send-btn')],
      [3.8, () => sendRiderReply()],
    ],
  },
];

/** 讀上方 HUD 的「距終點 X km」，等到小於 km 才回傳 */
async function waitRemainingKm(s: CdpSession, km: number): Promise<void> {
  for (;;) {
    const left = await s.evaluate<number | null>(`(() => {
      const m = /距終點\\s*([\\d.]+)\\s*km/.exec(document.body.innerText);
      return m ? Number(m[1]) : null;
    })()`);
    if (left !== null && left <= km) {
      console.log(`[wait] 距終點 ${left} km，開始錄`);
      return;
    }
    console.log(`[wait] 距終點 ${left ?? '?'} km，等到 ${km} km 以內…`);
    await sleep(10_000);
  }
}

async function recordShot(s: CdpSession, plan: ShotPlan): Promise<string> {
  console.log(`[${plan.id}] 準備…`);
  await plan.prepare(s);
  const framesDir = fs.mkdtempSync(path.join(os.tmpdir(), `cgel-capture-${plan.id}-`));
  const rec = new ScreencastRecorder(s, framesDir, { width: W, height: H });
  await rec.start();
  const t0 = Date.now();
  for (const [at, act] of plan.actions) {
    const wait = at * 1000 - (Date.now() - t0);
    if (wait > 0) await sleep(wait);
    await act(s);
  }
  const rest = plan.seconds * 1000 - (Date.now() - t0);
  if (rest > 0) await sleep(rest);
  const frames = await rec.stop();
  const endAt = frames.length ? frames[0]!.t + plan.seconds : undefined;
  const out = path.join(SPECTATOR_OUT_DIR, `${plan.id}.mp4`);
  await encodeFrames(frames, out, { endAt });
  const span = frames.length > 1 ? frames[frames.length - 1]!.t - frames[0]!.t : 0;
  console.log(`[${plan.id}] ${frames.length} 張畫面／${span.toFixed(1)} 秒（平均 ${(frames.length / Math.max(span, 0.001)).toFixed(1)} fps）→ ${out}`);
  fs.rmSync(framesDir, { recursive: true, force: true });
  return out;
}

async function main(): Promise<void> {
  const watchUrl = process.argv.slice(2).find((a) => !a.startsWith('--'));
  if (!watchUrl || !/\/watch\//.test(watchUrl)) throw new Error('用法：record-spectator.ts <觀戰連結 http://127.0.0.1:3630/watch/…> [--only=S02,S04]');
  const url = new URL(watchUrl);
  if (url.port === '3300') throw new Error('不可以對 3300 正式 server 錄影，請用 3630 測試 server');
  url.searchParams.set('capture', 'eox');
  const only = arg('only')?.split(',');
  const port = Number(arg('cdp-port') ?? 9334);
  const replyToken = arg('reply-token');
  if (replyToken) {
    const info = (await (await fetch(`${url.origin}${API.eventByToken(url.pathname.split('/')[2]!)}`)).json()) as EventByTokenResponse;
    replyCtx = { origin: url.origin, eventId: info.event.id, riderToken: replyToken };
  }

  const chrome = await launchChrome({ port, width: W, height: H });
  try {
    const s = await openPage(port, { width: W, height: H });
    // 先到同網域設定聊天暱稱，再載入觀戰頁
    await navigate(s, `${url.origin}/`);
    await s.evaluate(`localStorage.setItem('cgel.chat.nickname', ${JSON.stringify(SPECTATOR_NICKNAME)}); true`);
    await navigate(s, url.toString());
    await s.waitFor(`document.querySelector('.sp-bc-row')`, 60_000, '名次榜');
    await s.evaluate(TAP_RIPPLE_JS);
    console.log('[load] 觀戰頁已載入，等地形與影像圖磚…');
    await sleep(20_000);
    const waitKm = arg('wait-remaining-km');
    if (waitKm) await waitRemainingKm(s, Number(waitKm));
    for (const plan of PLANS) {
      if (only && !only.includes(plan.id)) continue;
      await recordShot(s, plan);
    }
    s.close();
  } finally {
    await chrome.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
