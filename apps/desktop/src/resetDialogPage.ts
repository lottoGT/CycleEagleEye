import { randomBytes } from 'node:crypto';
import { ADMIN_PASSCODE_MIN_LENGTH } from '@cgel/shared';
import { escapeHtml } from './statusPage.js';

export const ATTACHED_RESET_MESSAGE = '目前連的是外部 server，請在它的 .env 修改';
export const RESET_SUCCESS_MESSAGE = '已重設，請用新密碼登入';

export interface ResetDialogInput {
  attached: boolean;
  nonce?: string;
}

export function renderResetDialogHtml(input: ResetDialogInput): string {
  const nonce = input.nonce ?? randomBytes(16).toString('base64');
  const minLen = ADMIN_PASSCODE_MIN_LENGTH;
  const bodyContent = input.attached
    ? `<div class="notice">${escapeHtml(ATTACHED_RESET_MESSAGE)}</div>
       <div class="actions">
         <button type="button" id="close-btn" class="btn primary" autofocus>關閉</button>
       </div>`
    : `<p class="desc">請輸入新的主辦人密碼（至少 ${minLen} 個字，不可含雙引號 &quot; 或反斜線 \\）。重設後會自動重新啟動伺服器，原本的登入狀態會失效。</p>
       <form id="reset-form" novalidate>
         <label class="field">
           <span>新密碼</span>
           <input id="passcode" type="password" autocomplete="new-password" minlength="${minLen}" required autofocus>
         </label>
         <label class="field">
           <span>確認新密碼</span>
           <input id="confirm" type="password" autocomplete="new-password" minlength="${minLen}" required>
         </label>
         <div id="status" class="status" role="alert" aria-live="polite" hidden></div>
         <div class="actions" id="form-actions">
           <button type="button" id="cancel-btn" class="btn secondary">取消</button>
           <button type="submit" id="submit-btn" class="btn primary">重設並重新啟動</button>
         </div>
       </form>
       <div id="done-box" hidden>
         <div class="success" id="done-msg"></div>
         <div class="actions">
           <button type="button" id="done-close-btn" class="btn primary">關閉</button>
         </div>
       </div>`;

  return `<!doctype html>
<html lang="zh-Hant"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${escapeHtml(nonce)}'">
<title>重設主辦人密碼</title>
<style>
  *{box-sizing:border-box}
  body{font-family:-apple-system,BlinkMacSystemFont,"PingFang TC","Noto Sans TC",sans-serif;background:#0f172a;color:#e2e8f0;margin:0;padding:24px;}
  h1{font-size:18px;margin:0 0 10px;color:#f8fafc;}
  .desc{font-size:13px;line-height:1.55;color:#cbd5e1;margin:0 0 16px;}
  .field{display:block;margin-bottom:12px;}
  .field span{display:block;font-size:13px;color:#cbd5e1;margin-bottom:5px;}
  .field input{width:100%;padding:9px 11px;border-radius:8px;border:1px solid #334155;background:#020617;color:#f8fafc;font-size:14px;outline:none;}
  .field input:focus{border-color:#60a5fa;}
  .status{margin:10px 0 0;padding:9px 11px;border-radius:8px;font-size:13px;line-height:1.45;background:#450a0a;border:1px solid #991b1b;color:#fecaca;}
  .status.busy{background:#172554;border-color:#1d4ed8;color:#bfdbfe;}
  .notice{margin:8px 0 16px;padding:12px 14px;border-radius:8px;font-size:14px;line-height:1.55;background:#451a03;border:1px solid #b45309;color:#fde68a;}
  .success{margin:8px 0 16px;padding:12px 14px;border-radius:8px;font-size:14px;line-height:1.55;background:#052e16;border:1px solid #15803d;color:#bbf7d0;}
  .actions{display:flex;justify-content:flex-end;gap:10px;margin-top:18px;}
  .btn{padding:8px 16px;border-radius:8px;border:0;font-size:14px;cursor:pointer;}
  .btn:disabled{opacity:0.55;cursor:not-allowed;}
  .btn.primary{background:#2563eb;color:#fff;}
  .btn.primary:hover:not(:disabled){background:#1d4ed8;}
  .btn.secondary{background:#334155;color:#e2e8f0;}
  .btn.secondary:hover:not(:disabled){background:#475569;}
</style></head>
<body>
<h1>重設主辦人密碼</h1>
${bodyContent}
<script nonce="${escapeHtml(nonce)}">
(() => {
  const api = window.cgelDesktopInternal;
  const closeWin = () => {
    if (api && typeof api.closeResetDialog === 'function') {
      void api.closeResetDialog();
    } else {
      window.close();
    }
  };

  let busy = false;
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !busy) closeWin();
  });

  const closeBtn = document.getElementById('close-btn');
  if (closeBtn) {
    closeBtn.addEventListener('click', closeWin);
    return;
  }

  const form = document.getElementById('reset-form');
  const passEl = document.getElementById('passcode');
  const confirmEl = document.getElementById('confirm');
  const statusEl = document.getElementById('status');
  const cancelBtn = document.getElementById('cancel-btn');
  const submitBtn = document.getElementById('submit-btn');
  const doneBox = document.getElementById('done-box');
  const doneMsg = document.getElementById('done-msg');
  const doneCloseBtn = document.getElementById('done-close-btn');

  cancelBtn.addEventListener('click', closeWin);
  doneCloseBtn.addEventListener('click', closeWin);

  const showStatusMsg = (msg, isBusy) => {
    statusEl.hidden = false;
    statusEl.textContent = msg;
    statusEl.className = isBusy ? 'status busy' : 'status';
  };

  const setDisabled = (nextBusy) => {
    busy = nextBusy;
    passEl.disabled = nextBusy;
    confirmEl.disabled = nextBusy;
    cancelBtn.disabled = nextBusy;
    submitBtn.disabled = nextBusy;
  };

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (busy) return;
    if (!api || typeof api.resetPasscode !== 'function') {
      showStatusMsg('無法連線到桌面主程式，請關閉後重試', false);
      return;
    }
    const p1 = passEl.value;
    const p2 = confirmEl.value;
    if (p1.trim().length < ${minLen}) {
      showStatusMsg('主辦人密碼至少需要 ${minLen} 個字', false);
      passEl.focus();
      return;
    }
    if (p1.trim() !== p2.trim()) {
      showStatusMsg('兩次輸入的密碼不一樣', false);
      confirmEl.focus();
      return;
    }
    setDisabled(true);
    showStatusMsg('正在儲存並重新啟動伺服器…', true);
    try {
      const res = await api.resetPasscode(p1, p2);
      if (res && res.ok) {
        passEl.value = '';
        confirmEl.value = '';
        form.hidden = true;
        doneMsg.textContent = res.message || ${JSON.stringify(RESET_SUCCESS_MESSAGE)};
        doneBox.hidden = false;
        busy = false;
        doneCloseBtn.focus();
      } else {
        setDisabled(false);
        showStatusMsg((res && res.message) || '重設失敗，請稍後再試', false);
      }
    } catch (err) {
      setDisabled(false);
      showStatusMsg(err instanceof Error ? err.message : '重設失敗，請稍後再試', false);
    }
  });
})();
</script>
</body></html>`;
}

export function resetDialogDataUrl(input: ResetDialogInput): string {
  return `data:text/html;charset=utf-8;base64,${Buffer.from(renderResetDialogHtml(input), 'utf8').toString('base64')}`;
}
