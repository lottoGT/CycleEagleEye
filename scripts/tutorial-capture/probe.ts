/**
 * 開發錄影腳本時的探針：連上已經開著的 headless Chrome（--remote-debugging-port），
 * 對第一個分頁執行動作並截圖。
 *   node --import tsx scripts/tutorial-capture/probe.ts <輸出.png> [--url=<網址>] [--eval=<JS>] [--click=<selector>] [--wait=2] [--phone]
 */
import fs from 'node:fs';
import WebSocket from 'ws';
import { CdpSession, navigate, sleep, wheel } from './cdp.js';

function arg(name: string): string | undefined {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit?.slice(name.length + 3);
}

async function main(): Promise<void> {
  const out = process.argv.slice(2).find((a) => !a.startsWith('--'));
  const port = Number(arg('cdp-port') ?? 9333);
  const list = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()) as { type: string; webSocketDebuggerUrl: string }[];
  const target = list.find((t) => t.type === 'page');
  if (!target) throw new Error('沒有分頁');
  const ws = new WebSocket(target.webSocketDebuggerUrl, { perMessageDeflate: false, maxPayload: 512 * 1024 * 1024 });
  await new Promise<void>((r, j) => {
    ws.once('open', () => r());
    ws.once('error', j);
  });
  const s = new CdpSession(ws);
  await s.send('Page.enable');
  await s.send('Runtime.enable');
  if (process.argv.includes('--phone')) {
    await s.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await s.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  } else if (process.argv.includes('--desktop')) {
    await s.send('Emulation.setDeviceMetricsOverride', { width: 1920, height: 1080, deviceScaleFactor: 1, mobile: false });
  }
  const url = arg('url');
  if (url) await navigate(s, url);
  const click = arg('click');
  if (click) await s.clickSelector(click, Number(arg('index') ?? 0));
  const type = arg('type');
  if (type) await s.typeText(type, 40);
  const wheelArg = arg('wheel');
  if (wheelArg) {
    const [dy, n] = wheelArg.split('x').map(Number);
    await wheel(s, 900, 500, dy!, n ?? 1);
  }
  const js = arg('eval');
  if (js) console.log(JSON.stringify(await s.evaluate(js), null, 1));
  await sleep(Number(arg('wait') ?? 2) * 1000);
  if (out) {
    await s.screenshot(out);
    console.log(`[probe] ${out} (${fs.statSync(out).size} bytes)`);
  }
  s.close();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
