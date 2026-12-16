/**
 * 錄車手手機畫面用：以 API 加入示範活動、把身分寫進手機分頁的 localStorage（跟加入頁存的格式一樣），
 * 再用 CDP 的定位模擬沿示範路線 GPX 移動，騎乘頁就會像真的手機一樣回報位置。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { API, haversineM, type EventByTokenResponse, type JoinEventRequest, type JoinEventResponse } from '@cgel/shared';
import type { CdpSession } from './cdp.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const DEMO_GPX = path.resolve(HERE, '../demo/dadaocheng-tamsui.gpx');

export interface JoinedRider {
  eventId: string;
  inviteToken: string;
  /** 寫進 localStorage `cgel.rider.<eventId>` 的內容（web 的 StoredRider 格式） */
  stored: Record<string, unknown>;
  riderToken: string;
}

/** 從邀請連結取出 token（`…/join/<token>`） */
export function inviteTokenFromUrl(url: string): string {
  const m = /\/join\/([^/?#]+)/.exec(url);
  if (!m) throw new Error(`不是邀請連結：${url}`);
  return m[1]!;
}

export async function joinAsRider(server: string, inviteToken: string, name: string): Promise<JoinedRider> {
  const info = (await (await fetch(`${server}${API.eventByToken(inviteToken)}`)).json()) as EventByTokenResponse;
  if (info.role !== 'rider') throw new Error('這不是車手邀請連結');
  const body: JoinEventRequest = { inviteToken, name, acceptedRules: true };
  const res = await fetch(`${server}${API.joinEvent(info.event.id)}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`加入失敗：${res.status} ${await res.text()}`);
  const joined = (await res.json()) as JoinEventResponse;
  return {
    eventId: info.event.id,
    inviteToken,
    riderToken: joined.riderToken,
    stored: {
      version: 1,
      eventId: info.event.id,
      inviteToken,
      riderToken: joined.riderToken,
      pairingCode: joined.pairingCode,
      rider: joined.rider,
      event: info.event,
      savedAt: Date.now(),
      hasRecoveryPassword: false,
    },
  };
}

/** 讀 GPX 的 trkpt（只取經緯度） */
export function readGpxPoints(file = DEMO_GPX): { lat: number; lng: number }[] {
  const xml = fs.readFileSync(file, 'utf8');
  const out: { lat: number; lng: number }[] = [];
  for (const m of xml.matchAll(/<trkpt\s+lat="([-\d.]+)"\s+lon="([-\d.]+)"/g)) {
    out.push({ lat: Number(m[1]), lng: Number(m[2]) });
  }
  if (out.length < 2) throw new Error(`GPX 沒有軌跡點：${file}`);
  return out;
}

/** 沿折線走到第 distM 公尺的位置 */
export function pointAlong(points: { lat: number; lng: number }[], distM: number): { lat: number; lng: number } {
  let left = Math.max(0, distM);
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!;
    const b = points[i]!;
    const seg = haversineM(a, b);
    if (left <= seg && seg > 0) {
      const t = left / seg;
      return { lat: a.lat + (b.lat - a.lat) * t, lng: a.lng + (b.lng - a.lng) * t };
    }
    left -= seg;
  }
  return points[points.length - 1]!;
}

/**
 * 每秒更新一次定位模擬，從 startM 以 speedKmh 沿路線前進。回傳停止函式。
 */
export function simulateGps(
  s: CdpSession,
  points: { lat: number; lng: number }[],
  startM: number,
  speedKmh: number,
): () => void {
  const t0 = Date.now();
  const tick = () => {
    const d = startM + ((Date.now() - t0) / 3_600_000) * speedKmh * 1000;
    const p = pointAlong(points, d);
    void s.send('Emulation.setGeolocationOverride', { latitude: p.lat, longitude: p.lng, accuracy: 6 }).catch(() => {});
  };
  tick();
  const timer = setInterval(tick, 1000);
  return () => clearInterval(timer);
}
