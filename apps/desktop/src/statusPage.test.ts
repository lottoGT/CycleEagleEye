import { inflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import {
  actionUrl,
  appendProgressLog,
  attachedBannerScript,
  ERROR_STATUS_ACTIONS,
  escapeHtml,
  parseDesktopAction,
  renderStatusPage,
  statusPageDataUrl,
} from './statusPage.js';
import { drawWheel, encodePng, trayIconPng } from './trayIcon.js';

describe('狀態頁', () => {
  it('動作網址可以來回解析，未知動作與其他協議回 null', () => {
    expect(parseDesktopAction(actionUrl('restart-server'))).toBe('restart-server');
    expect(parseDesktopAction(actionUrl('open-logs'))).toBe('open-logs');
    expect(parseDesktopAction('cgel-desktop://rm-rf')).toBeNull();
    expect(parseDesktopAction('https://restart-server')).toBeNull();
    expect(parseDesktopAction('not a url')).toBeNull();
  });

  it('log 與訊息會跳脫 HTML', () => {
    const html = renderStatusPage({
      kind: 'error',
      title: '<b>t</b>',
      message: 'a & b',
      log: '<script>alert(1)</script>',
      actions: [{ action: 'restart-server', label: '重新啟動' }],
    });
    expect(html).not.toContain('<script>alert');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).toContain('a &amp; b');
    expect(html).toContain('href="cgel-desktop://restart-server"');
    expect(html).toContain("default-src 'none'");
    expect(escapeHtml(`"'`)).toBe('&quot;&#39;');
  });

  it('data URL 可以解回原本的 HTML', () => {
    const url = statusPageDataUrl({ kind: 'progress', title: '建置中', message: '請稍候' });
    const b64 = url.split(',')[1]!;
    expect(Buffer.from(b64, 'base64').toString('utf8')).toContain('建置中');
  });

  it('進度 log 只保留尾巴', () => {
    expect(appendProgressLog('abc', 'def', 4)).toBe('cdef');
    expect(appendProgressLog('a', 'b')).toBe('ab');
  });

  it('提示列腳本用 textContent 放文字', () => {
    const script = attachedBannerScript('"><img src=x>');
    expect(script).toContain('textContent = "\\"><img src=x>"');
    expect(script).not.toContain('innerHTML');
  });
});

describe('選單列圖示', () => {
  it('產生合法 PNG（簽章、尺寸、像素資料長度）', () => {
    const png = trayIconPng(16);
    expect(png.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    expect(png.readUInt32BE(16)).toBe(16);
    expect(png.readUInt32BE(20)).toBe(16);
    const idatLen = png.readUInt32BE(33);
    expect(png.toString('ascii', 37, 41)).toBe('IDAT');
    const raw = inflateSync(png.subarray(41, 41 + idatLen));
    expect(raw.length).toBe((16 * 4 + 1) * 16);
  });

  it('車輪：中心（輪轂）不透明、角落透明', () => {
    const size = 32;
    const px = drawWheel(size);
    const alpha = (x: number, y: number) => px[(y * size + x) * 4 + 3]!;
    expect(alpha(16, 16)).toBe(255);
    expect(alpha(0, 0)).toBe(0);
  });

  it('像素長度不符會丟錯', () => {
    expect(() => encodePng(2, 2, new Uint8Array(3))).toThrow();
  });
});

describe('安裝包模式：重試下載路網與底部提示列', () => {
  it('只有無破壞性的動作能從本機頁面觸發（重試下載路網、打開 Tailscale）', async () => {
    const { PAGE_SAFE_ACTIONS, brouterBannerScript } = await import('./statusPage.js');
    expect(parseDesktopAction(actionUrl('retry-brouter-download'))).toBe('retry-brouter-download');
    expect(PAGE_SAFE_ACTIONS).toEqual(['retry-brouter-download', 'open-tailscale']);
    expect(parseDesktopAction(actionUrl('open-tailscale'))).toBe('open-tailscale');
    // 重新啟動、結束、開紀錄檔、重設密碼、打開設定檔不開放給網頁
    for (const a of ['restart-server', 'quit', 'open-logs', 'reset-passcode', 'reveal-env'] as const) {
      expect(PAGE_SAFE_ACTIONS).not.toContain(a);
    }
    expect(parseDesktopAction(actionUrl('reset-passcode'))).toBe('reset-passcode');
    expect(parseDesktopAction(actionUrl('reveal-env'))).toBe('reveal-env');
    expect(ERROR_STATUS_ACTIONS.map((a) => a.action)).toContain('reset-passcode');
    expect(ERROR_STATUS_ACTIONS.map((a) => a.action)).toContain('reveal-env');
    const script = brouterBannerScript('下載中 <b>x</b>', false);
    // 文字經 JSON 字串化、用 textContent 設定，不會變成 HTML
    expect(script).toContain(JSON.stringify('下載中 <b>x</b>'));
    expect(script).not.toContain('innerHTML');
    expect(script).toContain('cgel-desktop://retry-brouter-download');
    expect(brouterBannerScript(null, false)).toContain('const text = null;');
  });
});

describe('埠號衝突狀態頁', () => {
  it('顯示佔用程式、改埠操作及原埠重試，程式名稱不當作 HTML', async () => {
    const { portConflictDataUrl, portReminder } = await import('./portConflictPage.js');
    const url = portConflictDataUrl(3900, '<test>');
    const html = Buffer.from(url.split(',')[1]!, 'base64').toString();
    expect(html).toContain('&lt;test&gt;');
    expect(html).toContain('3900');
    expect(html).toContain('自動找空的埠');
    expect(html).toContain('改用這個埠並重新啟動');
    expect(html).toContain('cgel-desktop://restart-server');
    expect(html).toContain("script-src 'nonce-");
    expect(portReminder(3901)).toContain('127.0.0.1:3901');
    expect(portReminder(3901)).toContain('Karoo');
  });

  it('路由引擎衝突頁且查無佔用程式名稱時不顯示程式名稱，並改提供關閉視窗按鈕', async () => {
    const { portConflictDataUrl } = await import('./portConflictPage.js');
    const url = portConflictDataUrl(3920, null, true);
    const html = Buffer.from(url.split(',')[1]!, 'base64').toString();
    expect(html).toContain('路由引擎的埠被其他程式佔用');
    expect(html).toContain('其他程式正在使用埠 3920');
    expect(html).toContain('稍後處理');
    expect(html).not.toContain('cgel-desktop://restart-server');
  });
});
