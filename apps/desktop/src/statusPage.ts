/**
 * 視窗內的狀態頁（啟動中、建置中、錯誤）。用 data: URL 載入，不需要 preload。
 * 按鈕是特殊網址 cgel-desktop://<動作>，主行程在 will-navigate 攔下來執行，不會真的導航。
 */

export const DESKTOP_ACTION_SCHEME = 'cgel-desktop:';
export type DesktopAction =
  | 'restart-server'
  | 'open-logs'
  | 'quit'
  | 'retry-brouter-download'
  | 'open-tailscale'
  | 'reset-passcode'
  | 'reveal-env';
const ACTIONS: readonly DesktopAction[] = [
  'restart-server',
  'open-logs',
  'quit',
  'retry-brouter-download',
  'open-tailscale',
  'reset-passcode',
  'reveal-env',
];

/** 錯誤狀態頁顯示的操作按鈕（只會在 App 自己的 data: 狀態頁呈現，不開放給本機網頁） */
export const ERROR_STATUS_ACTIONS: readonly { action: DesktopAction; label: string }[] = [
  { action: 'restart-server', label: '重新啟動' },
  { action: 'reset-passcode', label: '重設主辦人密碼…' },
  { action: 'reveal-env', label: '打開設定檔所在資料夾' },
  { action: 'open-logs', label: '打開紀錄檔資料夾' },
  { action: 'quit', label: '結束程式' },
];

/**
 * 可以從本機 server 的頁面（不只狀態頁）觸發的動作，都沒有破壞性：
 * 重試下載路網、打開 Tailscale App（對外網址引導的「登入」步驟）
 */
export const PAGE_SAFE_ACTIONS: readonly DesktopAction[] = ['retry-brouter-download', 'open-tailscale'];

export function actionUrl(action: DesktopAction): string {
  return `cgel-desktop://${action}`;
}

/** cgel-desktop://<動作> → 動作名稱；不是就回 null */
export function parseDesktopAction(rawUrl: string): DesktopAction | null {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }
  if (parsed.protocol !== DESKTOP_ACTION_SCHEME) return null;
  const name = parsed.hostname || parsed.pathname.replace(/^\/+/, '');
  return (ACTIONS as readonly string[]).includes(name) ? (name as DesktopAction) : null;
}

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export interface StatusPageInput {
  kind: 'progress' | 'error';
  title: string;
  message: string;
  /** 顯示在 <pre id="log"> 的文字（錯誤頁＝最後 50 行 log；進度頁＝建置輸出） */
  log?: string;
  actions?: readonly { action: DesktopAction; label: string }[];
}

export function renderStatusPage(input: StatusPageInput): string {
  const actions = (input.actions ?? [])
    .map((a) => `<a class="btn" href="${actionUrl(a.action)}">${escapeHtml(a.label)}</a>`)
    .join('');
  const spinner = input.kind === 'progress' ? '<div class="spinner" aria-hidden="true"></div>' : '';
  const log = input.log !== undefined ? `<pre id="log">${escapeHtml(input.log)}</pre>` : '';
  return `<!doctype html>
<html lang="zh-Hant"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>${escapeHtml(input.title)}</title>
<style>
  body{font-family:-apple-system,BlinkMacSystemFont,"PingFang TC","Noto Sans TC",sans-serif;background:#0f172a;color:#e2e8f0;margin:0;padding:48px;}
  h1{font-size:22px;margin:0 0 12px;display:flex;align-items:center;gap:12px;color:${input.kind === 'error' ? '#fca5a5' : '#e2e8f0'};}
  p{font-size:15px;line-height:1.6;color:#cbd5e1;max-width:760px;}
  pre{background:#020617;border:1px solid #1e293b;border-radius:8px;padding:12px;font-size:12px;line-height:1.5;max-height:55vh;overflow:auto;white-space:pre-wrap;word-break:break-all;color:#94a3b8;}
  .btn{display:inline-block;margin:8px 12px 0 0;padding:10px 18px;border-radius:8px;background:#2563eb;color:#fff;text-decoration:none;font-size:15px;}
  .btn:hover{background:#1d4ed8;}
  .spinner{width:18px;height:18px;border:3px solid #334155;border-top-color:#60a5fa;border-radius:50%;animation:spin 0.9s linear infinite;}
  @keyframes spin{to{transform:rotate(360deg)}}
</style></head>
<body>
<h1>${spinner}<span id="title">${escapeHtml(input.title)}</span></h1>
<p id="message">${escapeHtml(input.message)}</p>
${actions ? `<div>${actions}</div>` : ''}
${log}
</body></html>`;
}

export function statusPageDataUrl(input: StatusPageInput): string {
  return `data:text/html;charset=utf-8;base64,${Buffer.from(renderStatusPage(input), 'utf8').toString('base64')}`;
}

/** 進度頁的 log 只保留最後 maxChars 個字元，避免無限長 */
export function appendProgressLog(current: string, chunk: string, maxChars = 20_000): string {
  const next = current + chunk;
  return next.length > maxChars ? next.slice(next.length - maxChars) : next;
}

/** 「連到現有 server」模式注入到儀表板頂端的提示列（文字用 textContent 設定，不經 innerHTML） */
export const ATTACHED_BANNER_TEXT = '已有伺服器在執行（不是由這個程式啟動的），重新啟動請先關掉它。';

export function attachedBannerScript(text: string = ATTACHED_BANNER_TEXT): string {
  return `(() => {
  if (document.getElementById('cgel-desktop-banner')) return;
  const bar = document.createElement('div');
  bar.id = 'cgel-desktop-banner';
  bar.setAttribute('role', 'status');
  bar.style.cssText = 'position:fixed;top:0;left:0;right:0;z-index:2147483647;background:#f59e0b;color:#111827;font:14px/1.4 -apple-system,BlinkMacSystemFont,"PingFang TC",sans-serif;padding:8px 40px 8px 16px;box-shadow:0 2px 6px rgba(0,0,0,.25);';
  bar.textContent = ${JSON.stringify(text)};
  const close = document.createElement('button');
  close.textContent = '×';
  close.setAttribute('aria-label', '關閉提示');
  close.style.cssText = 'position:absolute;right:8px;top:4px;border:0;background:transparent;font-size:20px;cursor:pointer;color:#111827;';
  close.onclick = () => bar.remove();
  bar.appendChild(close);
  document.body.appendChild(bar);
})();`;
}

/**
 * 安裝包模式：儀表板底部的路網下載提示列。text 為 null 就移除。
 * 文字用 textContent 設定；「重試下載」是 cgel-desktop:// 連結，由主行程攔下（只允許 PAGE_SAFE_ACTIONS）。
 */
export function brouterBannerScript(text: string | null, showRetry: boolean, retryText = '重試下載'): string {
  return `(() => {
  const id = 'cgel-brouter-banner';
  let bar = document.getElementById(id);
  const text = ${JSON.stringify(text)};
  if (text === null) { if (bar) bar.remove(); return; }
  if (!bar) {
    bar = document.createElement('div');
    bar.id = id;
    bar.setAttribute('role', 'status');
    bar.style.cssText = 'position:fixed;left:0;right:0;bottom:0;z-index:2147483647;background:#1e3a8a;color:#f8fafc;font:14px/1.4 -apple-system,BlinkMacSystemFont,"PingFang TC",sans-serif;padding:8px 16px;box-shadow:0 -2px 6px rgba(0,0,0,.25);display:flex;gap:12px;align-items:center;';
    const span = document.createElement('span');
    span.className = 'cgel-text';
    bar.appendChild(span);
    const link = document.createElement('a');
    link.className = 'cgel-retry';
    link.href = ${JSON.stringify(actionUrl('retry-brouter-download'))};
    link.textContent = '重試下載';
    link.style.cssText = 'color:#fff;background:#2563eb;border-radius:6px;padding:4px 12px;text-decoration:none;';
    bar.appendChild(link);
    document.body.appendChild(bar);
  }
  bar.style.background = ${JSON.stringify(showRetry ? '#991b1b' : '#1e3a8a')};
  bar.querySelector('.cgel-text').textContent = text;
  bar.querySelector('.cgel-retry').style.display = ${JSON.stringify(showRetry ? 'inline-block' : 'none')};
  bar.querySelector('.cgel-retry').textContent = ${JSON.stringify(retryText)};
})();`;
}
