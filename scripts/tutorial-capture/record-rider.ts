/**
 * 錄 V1 S05b 的車手手機畫面（390×844 @2x）：車手騎乘頁的聊天區收到觀戰者「加油！」。
 *
 * 先準備好 3630 測試 server 與示範約騎（見 record-spectator.ts），再執行：
 *   node --import tsx scripts/tutorial-capture/record-rider.ts <車手邀請連結> <觀戰連結> [--start-km=9] [--cdp-port=9335]
 *
 * 流程：用 API 以新車手身分加入示範活動（跟加入頁一樣把身分寫進 localStorage），
 * 允許定位並用 CDP 定位模擬沿示範路線移動，打開騎乘頁；開始錄影後由觀戰者（暱稱「阿明」）
 * 透過聊天 API 真的送出「加油！」，錄下訊息出現在車手手機上的過程。沒有任何假畫面。
 *
 * 輸出（gitignore）：
 *   apps/video/public/local-assets/tutorial/rider/ride-chat.mp4（約 15 秒，訊息在第 1.5 秒送出）
 *   apps/video/public/local-assets/tutorial/rider/ride-chat.png（收到訊息後的截圖，780×1688）
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { API, type SendChatRequest } from '@cgel/shared';
import { encodeFrames, launchChrome, navigate, openPage, ScreencastRecorder, sleep } from './cdp.js';
import { inviteTokenFromUrl, joinAsRider, readGpxPoints, simulateGps } from './rider.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '../..');
export const RIDER_OUT_DIR = path.join(REPO, 'apps/video/public/local-assets/tutorial/rider');

/** 車手名稱與觀戰者送出的訊息（跟模板 S05b 的「阿明：加油！」一致） */
export const RIDER_NAME = '小安';
export const CHEER_NICKNAME = '阿明';
export const CHEER_TEXT = '加油！';

const PHONE = { width: 390, height: 844, deviceScaleFactor: 2, mobile: true };
/** S05b 鏡頭約 11–13 秒，錄長一點；片段不夠長時 OffthreadVideo 會沒有畫面 */
const RECORD_SECONDS = 15;
const SEND_AT_SECONDS = 1.5;

function arg(name: string): string | undefined {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit?.slice(name.length + 3);
}

function spectatorTokenFromUrl(url: string): string {
  const m = /\/watch\/([^/?#]+)/.exec(url);
  if (!m) throw new Error(`不是觀戰連結：${url}`);
  return m[1]!;
}

async function sendCheer(server: string, eventId: string, spectatorToken: string): Promise<void> {
  const body: SendChatRequest = { text: CHEER_TEXT, nickname: CHEER_NICKNAME, clientId: 'tutorial-capture-ameng' };
  const res = await fetch(`${server}${API.eventChat(eventId)}?t=${encodeURIComponent(spectatorToken)}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`送出加油訊息失敗：${res.status} ${await res.text()}`);
}

async function main(): Promise<void> {
  const [inviteUrl, watchUrl] = process.argv.slice(2).filter((a) => !a.startsWith('--'));
  if (!inviteUrl || !watchUrl) throw new Error('用法：record-rider.ts <車手邀請連結> <觀戰連結> [--start-km=9]');
  const origin = new URL(inviteUrl).origin;
  if (new URL(inviteUrl).port === '3300') throw new Error('不可以對 3300 正式 server 錄影，請用 3630 測試 server');
  const spectatorToken = spectatorTokenFromUrl(watchUrl);
  const startM = Number(arg('start-km') ?? 9) * 1000;
  const port = Number(arg('cdp-port') ?? 9335);

  const joined = await joinAsRider(origin, inviteTokenFromUrl(inviteUrl), RIDER_NAME);
  console.log(`[join] ${RIDER_NAME} 已加入活動 ${joined.eventId}（riderToken=${joined.riderToken}，pairingCode=${String(joined.stored.pairingCode)}，S05 回話用）`);
  const points = readGpxPoints();

  const chrome = await launchChrome({ port, width: PHONE.width, height: PHONE.height });
  try {
    const s = await openPage(port, PHONE);
    await s.send('Browser.grantPermissions', { origin, permissions: ['geolocation'] }).catch((err: Error) => {
      console.warn(`[warn] 無法預先允許定位：${err.message}`);
    });
    const stopGps = simulateGps(s, points, startM, 26);
    await navigate(s, `${origin}/`);
    await s.evaluate(`localStorage.setItem(${JSON.stringify(`cgel.rider.${joined.eventId}`)}, ${JSON.stringify(JSON.stringify(joined.stored))}); true`);
    await navigate(s, `${origin}/ride/${encodeURIComponent(joined.eventId)}`);
    await s.waitFor(`document.querySelector('.rd-ride')`, 60_000, '騎乘頁');
    console.log('[load] 騎乘頁已載入，等定位與地圖…');
    await sleep(15_000);
    fs.mkdirSync(RIDER_OUT_DIR, { recursive: true });
    await s.screenshot(path.join(RIDER_OUT_DIR, 'ride-before.png'));

    const framesDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cgel-capture-rider-'));
    const rec = new ScreencastRecorder(s, framesDir, { width: PHONE.width * PHONE.deviceScaleFactor, height: PHONE.height * PHONE.deviceScaleFactor });
    await rec.start();
    await sleep(SEND_AT_SECONDS * 1000);
    await sendCheer(origin, joined.eventId, spectatorToken);
    console.log(`[chat] ${CHEER_NICKNAME}：${CHEER_TEXT} 已送出`);
    await sleep((RECORD_SECONDS - SEND_AT_SECONDS) * 1000);
    const frames = await rec.stop();
    const video = path.join(RIDER_OUT_DIR, 'ride-chat.mp4');
    await encodeFrames(frames, video, { endAt: frames.length ? frames[0]!.t + RECORD_SECONDS : undefined });
    console.log(`[rec] ${frames.length} 張畫面 → ${video}`);
    fs.rmSync(framesDir, { recursive: true, force: true });
    await s.screenshot(path.join(RIDER_OUT_DIR, 'ride-chat.png'));
    console.log(`[snap] ${path.join(RIDER_OUT_DIR, 'ride-chat.png')}`);
    stopGps();
    s.close();
  } finally {
    await chrome.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
