import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { launchChrome, navigate, openPage } from '../tutorial-capture/cdp.js';

export interface SyntheticFixtureSpec {
  id: string;
  viewport: { width: number; height: number; mobile?: boolean };
  html: string;
}

const BASE_CSS = `
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    font-family: -apple-system, BlinkMacSystemFont, "PingFang TC", "Noto Sans TC", sans-serif;
    background: #faf6ee;
    color: #2b2118;
    line-height: 1.5;
  }
  .card {
    background: #fffdf9;
    border: 1px solid #e6dccb;
    border-radius: 14px;
    padding: 16px;
    box-shadow: 0 2px 10px rgba(43, 33, 24, 0.08);
  }
  .pill {
    display: inline-block;
    padding: 4px 10px;
    border-radius: 999px;
    font-size: 12px;
    font-weight: 600;
    background: #efe6d5;
    color: #4a3b2c;
  }
  .btn {
    display: inline-block;
    padding: 10px 18px;
    border-radius: 10px;
    font-size: 14px;
    font-weight: 600;
    background: #c84b14;
    color: #ffffff;
    border: none;
  }
`;

function wrapHtml(body: string, extraCss = ''): string {
  return `<!doctype html>
<html lang="zh-Hant">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <style>${BASE_CSS}\n${extraCss}</style>
</head>
<body>${body}</body>
</html>`;
}

export const SYNTHETIC_FIXTURES: SyntheticFixtureSpec[] = [
  {
    id: 'synth_clean_desktop',
    viewport: { width: 1280, height: 800 },
    html: wrapHtml(`
      <div style="max-width: 960px; margin: 32px auto; display: grid; gap: 20px;">
        <div class="card" style="display:flex; justify-content:space-between; align-items:center;">
          <div>
            <span class="pill">約騎活動</span>
            <h1 style="font-size:22px; margin-top:6px;">週日北宜公路晨騎（坪林折返）</h1>
            <p style="color:#6d5c4d; font-size:14px;">距離 64.2 km · 總爬升 1,120 m · 出發時間 06:00</p>
          </div>
          <button class="btn">查看路線預覽</button>
        </div>
        <div style="display:grid; grid-template-columns:repeat(3,1fr); gap:16px;">
          <div class="card">
            <div style="font-size:13px; color:#7a6856;">已報名車手</div>
            <div style="font-size:28px; font-weight:700; margin-top:4px;">12 位</div>
          </div>
          <div class="card">
            <div style="font-size:13px; color:#7a6856;">沿線氣象</div>
            <div style="font-size:28px; font-weight:700; margin-top:4px;">21°C 晴</div>
          </div>
          <div class="card">
            <div style="font-size:13px; color:#7a6856;">道路管制</div>
            <div style="font-size:28px; font-weight:700; margin-top:4px; color:#1f7a4c;">正常通行</div>
          </div>
        </div>
      </div>
    `),
  },
  {
    id: 'synth_clean_mobile',
    viewport: { width: 390, height: 844, mobile: true },
    html: wrapHtml(`
      <div style="padding: 20px 16px; display:flex; flex-direction:column; gap:16px;">
        <div>
          <span class="pill">車手報到</span>
          <h1 style="font-size:22px; margin-top:8px;">風櫃嘴團騎</h1>
          <p style="font-size:14px; color:#6d5c4d;">集合地點：故宮廣場 7-11</p>
        </div>
        <div class="card" style="display:flex; flex-direction:column; gap:12px;">
          <label style="font-size:14px; font-weight:600;">顯示名稱</label>
          <div style="padding:12px; border:1px solid #d5c7b2; border-radius:8px; color:#6d5c4d;">阿明</div>
          <label style="font-size:14px; font-weight:600;">位置回報方式</label>
          <div style="padding:12px; border:1px solid #c84b14; border-radius:8px; background:#fff3ec;">這支手機的網頁 GPS</div>
        </div>
        <button class="btn" style="width:100%; padding:14px; font-size:16px;">加入活動並開始定位</button>
      </div>
    `),
  },
  {
    id: 'synth_text_overlap',
    viewport: { width: 1280, height: 800 },
    html: wrapHtml(`
      <div style="position:relative; width:100vw; height:100vh; background:#d8e4cf;">
        <div class="card" style="position:relative; top:28px; left:28px; width:420px; height:160px;">
          <h2 style="font-size:18px; margin-bottom:10px;">名次排行榜</h2>
          <div style="font-size:16px;">1. 小明 · 38.2 km/h · 245 W · 158 bpm</div>
          <div style="font-size:16px; margin-top:8px;">2. 阿華 · 36.1 km/h · 212 W · 151 bpm</div>
          <div style="font-size:16px; margin-top:8px;">3. 大雄 · 33.4 km/h · 189 W · 146 bpm</div>
          <div style="position:absolute; top:42px; left:64px; font-weight:700; font-size:16px; color:#8b1e00;">
            即時車流圖例 · Map data © OpenStreetMap contributors
          </div>
          <div style="position:absolute; top:66px; left:88px; font-size:15px; color:#1f4e8c;">
            Cesium ion EOX Cloudless 2026
          </div>
        </div>
      </div>
    `),
  },
  {
    id: 'synth_text_clipped',
    viewport: { width: 1280, height: 800 },
    html: wrapHtml(`
      <div style="padding: 40px; display:flex; gap:48px; align-items:flex-start;">
        <div class="card" style="width:150px; height:58px; overflow:hidden; padding:8px 0 0 8px;">
          <div style="font-size:24px; font-weight:700; line-height:1.15; white-space:nowrap;">台21線塔塔加全線封閉通知</div>
          <div style="font-size:20px; line-height:1.2; margin-top:4px; white-space:nowrap;">每日17:30禁止單車通行</div>
        </div>
        <div class="card" style="width:140px; overflow:visible; padding:14px;">
          <div style="font-size:20px; font-weight:700; white-space:nowrap; color:#9a2b00;">爬升2480公尺／距離78.5公里／預估3小時</div>
          <button class="btn" style="margin-top:12px; width:240px; white-space:nowrap;">查看完整道路管制說明與地圖標記</button>
        </div>
      </div>
    `),
  },
  {
    id: 'synth_black_screen',
    viewport: { width: 1280, height: 800 },
    html: `<!doctype html><html><body style="margin:0;background:#000000;width:100vw;height:100vh;"></body></html>`,
  },
  {
    id: 'synth_error_screen',
    viewport: { width: 1280, height: 800 },
    html: wrapHtml(`
      <div style="padding:36px; background:#141115; color:#ff8080; min-height:100vh; font-family:monospace;">
        <h1 style="font-size:24px; margin-bottom:16px;">An error occurred while rendering. Rendering has stopped.</h1>
        <pre style="font-size:14px; white-space:pre-wrap; color:#ffd4d4;">RuntimeError: Fragment shader failed to compile. WebGL context lost.
    at ShaderProgram.initialize (Cesium.js:18421:19)
    at GlobeSurfaceTileProvider.endUpdate (Cesium.js:49102:11)
    at Scene.render (Cesium.js:72011:7)</pre>
      </div>
    `),
  },
  {
    id: 'synth_secret_key',
    viewport: { width: 1280, height: 800 },
    html: wrapHtml(`
      <div style="max-width:680px; margin:40px auto;" class="card">
        <h2 style="font-size:20px; margin-bottom:14px;">系統金鑰設定</h2>
        <div style="display:grid; gap:12px; font-family:monospace; font-size:14px;">
          <div style="padding:10px; background:#f5efe4; border-radius:8px;">GEMINI_API_KEY=AIzaFAKE0000NOTAREALKEY1234567890</div>
          <div style="padding:10px; background:#f5efe4; border-radius:8px;">OPENAI_TOKEN=sk-fake-000000000000000000000000</div>
          <div style="padding:10px; background:#f5efe4; border-radius:8px;">聯絡信箱：fake.rider.test@example.com</div>
        </div>
      </div>
    `),
  },
  {
    id: 'synth_secret_path',
    viewport: { width: 1280, height: 800 },
    html: wrapHtml(`
      <div style="max-width:760px; margin:40px auto;" class="card">
        <h2 style="font-size:20px; margin-bottom:12px;">連線診斷資訊</h2>
        <p style="font-size:14px; margin-bottom:8px;">設定檔位置：<code>${'/' + 'Users/someone/Projects/fake-app/.env'}</code></p>
        <p style="font-size:14px; margin-bottom:8px;">對外主機：<code>https://demo-bike.tail0000.ts.net:3300/host</code></p>
        <p style="font-size:14px;">本機 API：<code>http://127.0.0.1:3300/api/health</code></p>
      </div>
    `),
  },
  {
    id: 'synth_map_not_loaded',
    viewport: { width: 1280, height: 800 },
    html: wrapHtml(`
      <div style="position:relative; width:100vw; height:100vh; background:#2b313a; background-image:linear-gradient(#38404c 1px, transparent 1px), linear-gradient(90deg, #38404c 1px, transparent 1px); background-size:48px 48px;">
        <div class="card" style="position:absolute; top:16px; left:16px; width:260px;">
          <div style="font-weight:700;">名次 2/2</div>
          <div style="font-size:13px; margin-top:6px;">1. 領先車手 · 32.1 km/h</div>
        </div>
        <div style="position:absolute; top:50%; left:50%; transform:translate(-50%,-50%); color:#d0d7e2; font-size:18px; text-align:center;">
          <div style="width:42px; height:42px; border:4px solid #6c7788; border-top-color:#ffffff; border-radius:50%; margin:0 auto 12px;"></div>
          地圖底圖載入中...
        </div>
        <div class="card" style="position:absolute; bottom:20px; left:16px; width:220px; font-size:12px;">
          圖例：綠 順暢 · 橙 車多 · 紅 壅塞
        </div>
      </div>
    `),
  },
  {
    id: 'synth_map_floating',
    viewport: { width: 1280, height: 800 },
    html: wrapHtml(`
      <div style="position:relative; width:100vw; height:100vh; overflow:hidden; background:linear-gradient(180deg,#a8cbe8 0%,#d7e8f5 32%,#8fb678 32%,#628c50 100%);">
        <svg viewBox="0 0 1280 800" style="position:absolute; inset:0; width:100%; height:100%;">
          <!-- 地形等高線、河流與次要道路，清楚顯示底圖已載入 -->
          <path d="M 0 360 Q 320 310 640 370 T 1280 340" fill="none" stroke="#a6c78d" stroke-width="3" />
          <path d="M 0 470 Q 360 420 740 480 T 1280 430" fill="none" stroke="#a6c78d" stroke-width="3" />
          <path d="M 80 800 Q 260 560 440 256" fill="none" stroke="#76b2d6" stroke-width="26" stroke-linecap="round" />
          <path d="M 0 510 L 1280 650" fill="none" stroke="#d8cfc0" stroke-width="12" />
          <path d="M 520 256 L 860 800" fill="none" stroke="#d8cfc0" stroke-width="10" />
          <text x="275" y="495" fill="#2d4a5e" font-size="16" font-weight="600">陳有蘭溪</text>
          <text x="890" y="610" fill="#4e463b" font-size="16" font-weight="600">台21線 水里－信義</text>
          <!-- 地面道路 -->
          <path d="M 140 720 Q 480 620 660 560 T 1120 430" fill="none" stroke="#474c52" stroke-width="22" stroke-linecap="round" />
          <path d="M 140 720 Q 480 620 660 560 T 1120 430" fill="none" stroke="#c8ccd1" stroke-width="2" stroke-dasharray="12 10" />
          <!-- 地面陰影 -->
          <path d="M 140 720 Q 480 620 660 560 T 1120 430" fill="none" stroke="rgba(0,0,0,0.3)" stroke-width="14" stroke-linecap="round" />
          <!-- 明顯浮空的黃紅路線（懸空 130px，與地面陰影分離） -->
          <path d="M 140 570 Q 480 470 660 410 T 1120 280" fill="none" stroke="#d9381e" stroke-width="18" stroke-linecap="round" />
          <path d="M 140 570 Q 480 470 660 410 T 1120 280" fill="none" stroke="#ffcc00" stroke-width="8" stroke-linecap="round" />
          <line x1="660" y1="410" x2="660" y2="560" stroke="rgba(255,255,255,0.75)" stroke-dasharray="6 6" stroke-width="2" />
        </svg>
        <div class="card" style="position:absolute; top:18px; left:18px; width:240px;">
          <div style="font-weight:700;">路線 3D 預覽</div>
          <div style="font-size:13px; color:#6d5c4d;">圖例：黃線 路線 · 紅帶 禁止單車</div>
        </div>
      </div>
    `),
  },
  {
    id: 'synth_map_legend_missing',
    viewport: { width: 1280, height: 800 },
    html: wrapHtml(`
      <div style="position:relative; width:100vw; height:100vh; overflow:hidden; background:#c9deb8;">
        <svg viewBox="0 0 1280 800" style="position:absolute; inset:0; width:100%; height:100%;">
          <path d="M 0 240 L 1280 540" stroke="#e9eef2" stroke-width="14" fill="none" />
          <path d="M 320 0 L 920 800" stroke="#e9eef2" stroke-width="14" fill="none" />
          <path d="M 640 780 L 640 540" stroke="#22a652" stroke-width="14" fill="none" />
          <path d="M 640 540 L 640 340" stroke="#f08c18" stroke-width="14" fill="none" />
          <path d="M 640 340 L 640 170" stroke="#d93025" stroke-width="14" fill="none" />
          <path d="M 640 170 L 640 40" stroke="#8a2be2" stroke-width="14" stroke-dasharray="14 10" fill="none" />
          <circle cx="640" cy="340" r="16" fill="#ffcf33" stroke="#7a4c00" stroke-width="3" />
        </svg>
        <div class="card" style="position:absolute; top:16px; left:16px; width:220px;">
          <div style="font-weight:700;">即時觀戰室</div>
          <div style="font-size:13px;">1. Alex · 34.2 km/h</div>
        </div>
      </div>
    `),
  },
  {
    id: 'synth_mobile_overflow',
    viewport: { width: 390, height: 844, mobile: true },
    html: wrapHtml(`
      <div style="padding:16px; width:390px; overflow:hidden;">
        <h1 style="font-size:20px; margin-bottom:12px;">活動設定</h1>
        <div class="card" style="width:520px; margin-bottom:16px;">
          <div style="font-size:16px; font-weight:700;">這個卡片寬度設成 520px 超出 390px 手機螢幕右側很多很多</div>
          <div style="display:flex; gap:12px; margin-top:12px;">
            <button class="btn" style="min-width:160px;">儲存設定</button>
            <button class="btn" style="min-width:160px;">複製邀請連結</button>
            <button class="btn" style="min-width:160px;">前往觀戰室頁面</button>
          </div>
        </div>
      </div>
    `),
  },
  {
    id: 'synth_mobile_blocked_btn',
    viewport: { width: 390, height: 844, mobile: true },
    html: wrapHtml(`
      <div style="position:relative; width:390px; height:844px; background:#d5e6c8;">
        <div class="card" style="position:absolute; top:16px; left:12px; right:12px;">
          <div style="font-weight:700;">手機觀戰畫面</div>
        </div>
        <button class="btn" style="position:absolute; bottom:118px; right:18px; width:86px; height:36px; background:#fff; color:#2b2118; border:1px solid #ccc;">看全部</button>
        <button style="position:absolute; bottom:112px; right:14px; width:48px; height:48px; border-radius:12px; background:#fff; border:1px solid #aaa; font-size:24px; font-weight:700;">+</button>
        <button style="position:absolute; bottom:40px; left:20px; width:10px; height:10px; padding:0; font-size:7px; background:#c84b14; color:#fff; border:none;">Go</button>
      </div>
    `),
  },
];

async function findFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (!addr || typeof addr === 'string') {
        srv.close(() => reject(new Error('無法取得可用埠')));
        return;
      }
      const { port } = addr;
      srv.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

export async function generateSyntheticFixtures(
  outDir: string,
  specs: readonly SyntheticFixtureSpec[] = SYNTHETIC_FIXTURES,
): Promise<Map<string, string>> {
  fs.mkdirSync(outDir, { recursive: true });
  const port = await findFreePort();
  const chrome = await launchChrome({ port, width: 1280, height: 800 });
  const paths = new Map<string, string>();

  try {
    for (const spec of specs) {
      const outPath = path.join(outDir, `${spec.id}.png`);
      const page = await openPage(port, spec.viewport);
      try {
        const dataUrl = `data:text/html;charset=utf-8,${encodeURIComponent(spec.html)}`;
        await navigate(page, dataUrl);
        await page.screenshot(outPath, 'png');
        paths.set(spec.id, outPath);
      } finally {
        page.close();
      }
    }
  } finally {
    await chrome.close().catch(() => {
      fs.rmSync(chrome.userDataDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 120 });
    });
  }

  return paths;
}
