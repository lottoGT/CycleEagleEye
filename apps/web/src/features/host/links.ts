import type { EventLinks } from '@cgel/shared';

export function shareUrls(origin: string, links: EventLinks) {
  return {
    rider: `${origin}/join/${links.riderInviteToken}`,
    spectator: `${origin}/watch/${links.spectatorToken}`,
  };
}

/**
 * 目前網址能不能分享給外面的人：
 * - local：localhost 或區網位址，外面連不到
 * - insecure：外面可能連得到，但不是 https，手機瀏覽器不給定位
 * - ok：https 公開網址（例如 Tailscale Funnel）
 */
export type Reachability = 'ok' | 'local' | 'insecure';

export function linkReachability(origin: string): Reachability {
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return 'local';
  }
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const isLocal =
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host === '::1' ||
    /^127\./.test(host) ||
    /^10\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
    /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(host); // Tailscale 的 100.64/10，只有 tailnet 內連得到
  if (isLocal) return 'local';
  return url.protocol === 'https:' ? 'ok' : 'insecure';
}

/**
 * 分享連結要用哪個網址開頭：目前網址外面連不到（例如桌面程式的 localhost 視窗），
 * 而 Tailscale Funnel 已開、有對外網址時，改用對外網址；否則維持目前網址。
 */
export function shareOrigin(origin: string, publicUrl: string | null | undefined): string {
  if (!publicUrl || linkReachability(origin) === 'ok') return origin;
  if (linkReachability(publicUrl) !== 'ok') return origin;
  return publicUrl.replace(/\/+$/, '');
}
