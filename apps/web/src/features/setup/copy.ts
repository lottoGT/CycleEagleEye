import { toast } from '../../ui/index.js';

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  }
}

export function localHostLoginUrl(port: number): string {
  return `http://127.0.0.1:${port}/host`;
}

export function externalHostLoginUrl(publicUrl: string): string {
  return `${publicUrl.replace(/\/+$/, '')}/host`;
}

export async function copyHostLoginUrl(url: string) {
  if (await copyText(url)) toast('已複製主辦人登入網址', 'ok');
  else toast('沒辦法自動複製，請手動選取網址複製', 'error');
}
