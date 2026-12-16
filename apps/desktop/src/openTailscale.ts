/**
 * 「打開 Tailscale App」：對外網址引導的第 2 步（登入）用。
 * 先用 Electron 的 shell.openPath 開 /Applications/Tailscale.app；找不到或失敗就改跑 `open -a Tailscale`
 * （App 不在 /Applications 時，例如放在 ~/Applications，系統會自己找）。兩種都失敗就回 false，讓呼叫端記 log。
 * 這裡只「開 App」，不執行任何 tailscale 指令（登入、Funnel 都不碰）。
 */
export const TAILSCALE_APP_PATH = '/Applications/Tailscale.app';

export interface OpenTailscaleDeps {
  /** Electron shell.openPath：成功回空字串，失敗回錯誤訊息 */
  openPath: (path: string) => Promise<string>;
  /** 跑 `open -a Tailscale`；失敗要 reject */
  openByName: (appName: string) => Promise<void>;
  exists: (path: string) => boolean;
}

export async function openTailscaleApp(deps: OpenTailscaleDeps): Promise<boolean> {
  if (deps.exists(TAILSCALE_APP_PATH)) {
    const err = await deps.openPath(TAILSCALE_APP_PATH).catch((e: unknown) => String(e));
    if (err === '') return true;
  }
  try {
    await deps.openByName('Tailscale');
    return true;
  } catch {
    return false;
  }
}
