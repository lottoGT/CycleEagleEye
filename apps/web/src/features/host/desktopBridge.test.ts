import { describe, expect, it, vi } from 'vitest';
import { canTriggerBrouterDownload, getDesktopBridge, isDesktopApp } from './desktopBridge.js';

describe('desktopBridge', () => {
  it('瀏覽器環境沒有 cgelDesktop 時回傳 null / false', () => {
    expect(getDesktopBridge(undefined)).toBeNull();
    expect(getDesktopBridge(null)).toBeNull();
    expect(getDesktopBridge({})).toBeNull();
    expect(getDesktopBridge({ cgelDesktop: null })).toBeNull();
    expect(getDesktopBridge({ cgelDesktop: { pickFolder: vi.fn() } })).toBeNull();
    expect(isDesktopApp({})).toBe(false);
  });

  it('桌面程式已注入方法時回傳橋接物件與 true', () => {
    const bridge = {
      pickFolder: vi.fn(),
      revealInFinder: vi.fn(),
      retryBrouterDownload: vi.fn(),
    };
    expect(getDesktopBridge({ cgelDesktop: bridge })).toBe(bridge);
    expect(isDesktopApp({ cgelDesktop: bridge })).toBe(true);
  });

  it('canTriggerBrouterDownload 只有在安裝包模式且有 IPC 方法時為 true', () => {
    const fullBridge = {
      pickFolder: vi.fn(),
      revealInFinder: vi.fn(),
      retryBrouterDownload: vi.fn(),
    };
    const oldBridge = {
      pickFolder: vi.fn(),
      revealInFinder: vi.fn(),
    };
    expect(canTriggerBrouterDownload(fullBridge, 'packaged')).toBe(true);
    expect(canTriggerBrouterDownload(fullBridge, 'dev')).toBe(false);
    expect(canTriggerBrouterDownload(fullBridge, 'desktop')).toBe(false);
    expect(canTriggerBrouterDownload(oldBridge, 'packaged')).toBe(false);
    expect(canTriggerBrouterDownload(null, 'packaged')).toBe(false);
  });
});
