import { describe, expect, it } from 'vitest';
import { ADMIN_PASSCODE_MIN_LENGTH } from '@cgel/shared';
import {
  ATTACHED_RESET_MESSAGE,
  renderResetDialogHtml,
  resetDialogDataUrl,
} from './resetDialogPage.js';

describe('resetDialogPage', () => {
  it('一般模式產生帶 nonce CSP 的密碼輸入對話框', () => {
    const html = renderResetDialogHtml({ attached: false, nonce: 'test-nonce-123' });
    expect(html).toContain(`script-src 'nonce-test-nonce-123'`);
    expect(html).toContain('id="passcode"');
    expect(html).toContain('id="confirm"');
    expect(html).toContain(`minlength="${ADMIN_PASSCODE_MIN_LENGTH}"`);
    expect(html).not.toContain(ATTACHED_RESET_MESSAGE);
  });

  it('attached 模式不顯示密碼表單，只顯示外部 server 提示', () => {
    const html = renderResetDialogHtml({ attached: true, nonce: 'n1' });
    expect(html).toContain(ATTACHED_RESET_MESSAGE);
    expect(html).not.toContain('id="reset-form"');
    expect(html).not.toContain('id="passcode"');
  });

  it('data URL 可解回對應 HTML', () => {
    const url = resetDialogDataUrl({ attached: false, nonce: 'n2' });
    expect(url.startsWith('data:text/html;charset=utf-8;base64,')).toBe(true);
    const decoded = Buffer.from(url.split(',')[1]!, 'base64').toString('utf8');
    expect(decoded).toContain('重設主辦人密碼');
  });
});
