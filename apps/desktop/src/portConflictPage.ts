import { randomBytes } from 'node:crypto';
import { actionUrl, escapeHtml } from './statusPage.js';

export function portReminder(port: number): string {
  return `如果有使用 Tailscale Funnel，請將本機轉送目標改為 127.0.0.1:${port}。對外網址通常不變。若 Karoo 綁定網址含原本的伺服器埠號，也請改成 ${port}。`;
}

export function portConflictDataUrl(port: number, owner: string | null, engine = false): string {
  const nonce = randomBytes(16).toString('base64');
  const title = engine ? '路由引擎的埠被其他程式佔用' : '伺服器的埠被其他程式佔用';
  const html = `<!doctype html>
<html lang="zh-Hant"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'">
<title>${title}</title>
<style>
  *{box-sizing:border-box}
  body{margin:0;background:#0f172a;color:#f8fafc;font:15px/1.6 -apple-system,"PingFang TC",sans-serif;
    min-height:100vh;display:grid;place-items:center;padding:24px}
  main{width:min(100%,560px)}
  header{color:#fbbf24;font-weight:600;display:flex;align-items:center;gap:8px}
  header::before{content:"!";border:2px solid;border-radius:50%;width:17px;text-align:center;line-height:17px}
  h1{font-size:25px;margin:8px 0}
  p{margin:0;color:#cbd5e1;overflow-wrap:anywhere}
  form{background:#172338;border:1px solid #334155;border-radius:14px;padding:22px;margin:22px 0}
  label{font-weight:600} small{color:#a8b9d1;margin-left:8px;font-size:13px}
  .row,footer{display:flex;align-items:center;gap:12px}
  .row{margin:9px 0 16px}
  input,button,a{font:inherit;border:1px solid #475569;border-radius:8px;padding:9px 16px;color:inherit}
  input{flex:1;min-width:0;background:#0f172a;font-variant-numeric:tabular-nums}
  input:focus-visible,button:focus-visible,a:focus-visible{outline:2px solid #93c5fd;outline-offset:2px}
  button,a{background:#293a51;cursor:pointer;white-space:nowrap;text-decoration:none}
  button:hover,a:hover{background:#374c67}
  button[type=submit]{background:#2563eb;border-color:#3b82f6;width:100%;font-weight:600}
  button[type=submit]:hover{background:#1d4ed8}
  button:disabled{opacity:.6;cursor:wait}
  #error{color:#fca5a5;margin-bottom:12px}
  #error:empty{display:none}
  footer{justify-content:space-between;font-size:14px}
  @media(max-height:490px){body{padding:14px}form{margin:12px 0;padding:16px}}
</style></head>
<body><main>
<header>CycleEagleEye · ${engine ? 'BRouter' : '伺服器啟動失敗'}</header>
<h1>${title}</h1>
<p>${owner ? '「' + escapeHtml(owner) + '」正在使用' : '其他程式正在使用'}埠 ${port}。${engine ? '改埠後會重新啟動路由引擎和伺服器。' : '選擇其他埠號即可繼續啟動。'}</p>
<form novalidate>
  <label for="port">新埠號</label><small>1024–65535</small>
  <div class="row"><input id="port" inputmode="numeric" autocomplete="off" placeholder="輸入埠號" aria-describedby="error" autofocus>
    <button id="find" type="button">自動找空的埠</button></div>
  <p id="error" role="alert"></p>
  <button type="submit">改用這個埠並重新啟動</button>
</form>
<footer>${engine
  ? '<p>也可以先關閉此視窗，繼續使用其他功能。</p><button id="close">稍後處理</button>'
  : '<p>想繼續使用埠 ' + port + '？請先關掉佔用它的程式。</p><a href="' + actionUrl('restart-server') + '">重新啟動</a>'}</footer>
</main>
<script nonce="${nonce}">
  const api = window.cgelDesktopInternal;
  const input = document.querySelector('input');
  const error = document.getElementById('error');
  async function run(find) {
    error.textContent = '';
    document.querySelectorAll('button,input').forEach(el => el.disabled = true);
    try {
      if (find) {
        const port = await api.findPort();
        if (port === null) error.textContent = '找不到可用的埠，請手動輸入。';
        else input.value = String(port);
      } else {
        const value = input.value.trim();
        if (!/^[0-9]+$/.test(value)) {
          error.textContent = '請輸入 1024 到 65535 之間的整數。';
          return;
        }
        const result = await api.changePort(Number(value));
        if (!result.ok) error.textContent = result.message;
      }
    } catch {
      error.textContent = find ? '無法檢查埠號，請稍後再試。' : '無法變更埠號，請檢查設定檔權限後再試。';
    } finally {
      document.querySelectorAll('button,input').forEach(el => el.disabled = false);
      input.focus();
    }
  }
  document.getElementById('close')?.addEventListener('click', () => window.close());
  document.getElementById('find').onclick = () => run(true);
  document.querySelector('form').onsubmit = event => { event.preventDefault(); run(false); };
</script></body></html>`;
  return 'data:text/html;charset=utf-8;base64,' + Buffer.from(html).toString('base64');
}
