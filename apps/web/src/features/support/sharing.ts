import { type SupportJoinRequest, type RoomSnapshot, type SupportPosition, type SupportSharingRequest } from '@cgel/shared';
import { POSITION_MAX_AGE_MS } from '../../../../../packages/shared/src/liveSnapshot.js';

export async function post<T = void>(
  path: string, body: SupportJoinRequest | SupportSharingRequest, token?: string,
): Promise<T> {
  const response = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) },
    body: JSON.stringify(body),
    keepalive: 'sharing' in body && !body.sharing,
    signal: AbortSignal.timeout(12_000),
  }).catch(() => { throw new Error('無法連線，請檢查網路後重試'); });
  if (!response.ok) {
    const data = await response.json().catch(() => null);
    throw new Error(data?.error?.message ?? '回報失敗，請重新開啟邀請連結');
  }
  return response.status === 204 ? undefined as T : response.json();
}

/** 只顯示伺服器快照裡這台車的有效定位。斷線時也讓舊位置逾時。 */
export function sharingView(
  snapshot: RoomSnapshot | null, id: string, startedAt: number | null, now: number, serverNow: number,
) {
  if (startedAt === null) return { phase: 'offline' } as const;
  const car = snapshot?.supportVehicles?.find(v => v.id === id);
  if (car?.sharing && car.ts !== null && car.lat !== null && car.lng !== null &&
      serverNow - car.ts <= POSITION_MAX_AGE_MS) {
    const position: SupportPosition = { lat: car.lat, lng: car.lng, ts: car.ts };
    return { phase: 'sharing', position, seconds: Math.max(0, Math.floor((serverNow - car.ts) / 1000)) } as const;
  }
  return { phase: now - startedAt > POSITION_MAX_AGE_MS ? 'stale' : 'waiting' } as const;
}
