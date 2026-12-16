import { describe, expect, it } from 'vitest';
import { openTailscaleApp, TAILSCALE_APP_PATH, type OpenTailscaleDeps } from './openTailscale.js';

function deps(over: Partial<OpenTailscaleDeps> = {}): OpenTailscaleDeps & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    exists: () => true,
    openPath: async (p) => {
      calls.push(`openPath:${p}`);
      return '';
    },
    openByName: async (n) => {
      calls.push(`open -a ${n}`);
    },
    ...over,
  };
}

describe('openTailscaleApp', () => {
  it('App 在 /Applications：用 shell.openPath 打開，不再試其他方式', async () => {
    const d = deps();
    expect(await openTailscaleApp(d)).toBe(true);
    expect(d.calls).toEqual([`openPath:${TAILSCALE_APP_PATH}`]);
  });

  it('openPath 失敗：改用 open -a Tailscale', async () => {
    const d = deps({
      openPath: async () => 'The file does not exist',
    });
    expect(await openTailscaleApp(d)).toBe(true);
    expect(d.calls).toEqual(['open -a Tailscale']);
  });

  it('/Applications 沒有 App：直接用 open -a Tailscale', async () => {
    const d = deps({ exists: () => false });
    expect(await openTailscaleApp(d)).toBe(true);
    expect(d.calls).toEqual(['open -a Tailscale']);
  });

  it('兩種都失敗：回 false，不丟錯', async () => {
    const d = deps({
      exists: () => false,
      openByName: async () => {
        throw new Error('Unable to find application named Tailscale');
      },
    });
    expect(await openTailscaleApp(d)).toBe(false);
  });
});
