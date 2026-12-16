/** 騎乘頁的顯示邏輯（純函式）：車友列表排序、狀態列文字、個人資料驗證、退出確認文字。 */
import { signalText } from '../spectator/liveState.js';
import type { Rider, RiderState, RoomSnapshot } from '@cgel/shared';
import type { RiderDevice } from './riderDevice.js';
import type { RideStatus } from './rideSession.js';

/** 手機直式地圖優先版面的最大視窗寬度（px） */
export const RIDER_MOBILE_MAX_WIDTH_PX = 600;

/** 判斷車手頁目前是否啟用「地圖優先＋上下半透明疊層」模式（手機直式 ≤ 600px 或全螢幕） */
export function isRiderMapOverlayMode(viewportWidthPx: number, fullscreen: boolean): boolean {
  return fullscreen || viewportWidthPx <= RIDER_MOBILE_MAX_WIDTH_PX;
}

export interface RiderRow {
  rider: Rider;
  state: RiderState | null;
  groupLabel: string | null;
  isSelf: boolean;
  signal?: string | null;
}

/** 依名次排序；沒有名次的（不在路線上或還沒回報）排後面，再依名字 */
export function riderRows(snapshot: RoomSnapshot | null, selfId: string): RiderRow[] {
  if (!snapshot) return [];
  const states = new Map(snapshot.states.map((s) => [s.riderId, s]));
  const groups = new Map<string, string>();
  for (const g of snapshot.groups) for (const id of g.riderIds) groups.set(id, g.label);
  const rows = snapshot.riders.map((rider) => {
    const state = states.get(rider.id) ?? null;
    const signal = state && snapshot.status !== 'ended' && rider.finishedAt == null && !state.trackingPaused
      ? signalText(state.lastSeenAt, snapshot.serverTime) : null;
    return { rider, state, signal, groupLabel: groups.get(rider.id) ?? null, isSelf: rider.id === selfId };
  });
  const rankOf = (r: RiderRow) => r.state?.rank ?? Number.POSITIVE_INFINITY;
  const seen = (r: RiderRow) => (r.state ? 0 : 1);
  return rows.sort(
    (a, b) => rankOf(a) - rankOf(b) || seen(a) - seen(b) || a.rider.name.localeCompare(b.rider.name, 'zh-Hant'),
  );
}

export type StatusTone = 'ok' | 'warn' | 'error' | 'idle' | 'done';

export function statusLabel(s: RideStatus, device: RiderDevice, online: boolean): { text: string; tone: StatusTone } {
  if (s.fatal) return { text: '身分失效', tone: 'error' };
  if (s.phase === 'ended') return { text: '已結束', tone: 'idle' };
  if (s.finished) return { text: '已完成約騎', tone: 'done' };
  if (s.phase === 'waiting') return { text: '等待開始', tone: 'idle' };
  if (device === 'web') return { text: '網頁定位已停用', tone: 'warn' };
  const name = device === 'traccar' ? 'Traccar' : device === 'garmin' ? 'Garmin' : 'Karoo';
  return online ? { text: `${name} 回報中`, tone: 'ok' } : { text: `等待 ${name} 位置`, tone: 'warn' };
}

/** 「剛剛」「12 秒前」「3 分前」 */
export function agoText(ts: number | null, now: number): string {
  if (ts == null) return '—';
  const s = Math.max(0, Math.round((now - ts) / 1000));
  if (s < 3) return '剛剛';
  if (s < 60) return `${s} 秒前`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} 分前`;
  return `${Math.floor(m / 60)} 小時前`;
}

export interface ProfileDraft {
  name: string;
  height: string;
  weight: string;
  ftp: string;
}

export type ProfileValidation =
  | {
      ok: true;
      patch: { name: string; heightCm: number | null; weightKg: number; ftpW: number };
      problems: [];
      nameBad: false;
      heightBad: false;
      weightBad: false;
      ftpBad: false;
    }
  | {
      ok: false;
      problems: string[];
      nameBad: boolean;
      heightBad: boolean;
      weightBad: boolean;
      ftpBad: boolean;
    };

export function validateProfileDraft(draft: ProfileDraft): ProfileValidation {
  const trimmedName = draft.name.trim();
  const nameEmpty = trimmedName.length === 0;
  const nameTooLong = trimmedName.length > 24;
  const nameBad = nameEmpty || nameTooLong;

  const heightTrim = draft.height.trim();
  const heightNum = heightTrim ? Number(heightTrim) : null;
  const heightBad = heightNum !== null && !(Number.isFinite(heightNum) && heightNum >= 120 && heightNum <= 220);

  const weightTrim = draft.weight.trim();
  const weightNum = weightTrim ? Number(weightTrim) : Number.NaN;
  const weightBad = !(Number.isFinite(weightNum) && weightNum >= 30 && weightNum <= 200);

  const ftpTrim = draft.ftp.trim();
  const ftpNum = ftpTrim ? Number(ftpTrim) : Number.NaN;
  const ftpBad = !(Number.isInteger(ftpNum) && ftpNum >= 50 && ftpNum <= 600);

  const problems = [
    nameEmpty && '填名字',
    nameTooLong && '名字最多 24 字',
    heightBad && '身高要在 120–220 cm',
    weightBad && '體重要在 30–200 kg',
    ftpBad && 'FTP 要是 50–600 W 的整數',
  ].filter(Boolean) as string[];

  if (problems.length > 0) {
    return { ok: false, problems, nameBad, heightBad, weightBad, ftpBad };
  }
  return {
    ok: true,
    patch: {
      name: trimmedName,
      heightCm: heightNum,
      weightKg: weightNum,
      ftpW: ftpNum,
    },
    problems: [],
    nameBad: false,
    heightBad: false,
    weightBad: false,
    ftpBad: false,
  };
}

export const FINISH_CONFIRM_MESSAGE =
  '完成後停止回報位置，已記錄的資料都會保留。活動結束前可以按『繼續騎』。';

export function leaveConfirmMessage(device: RiderDevice): string {
  const extra = device !== 'web' ? 'Karoo／Traccar 也會停止上傳（需要的話重新配對）。' : '';
  return `退出活動會刪除你的位置紀錄與成績，並讓你從車友名單消失，這支手機停止回報位置。${extra}如果只是騎完了，請改按「完成約騎」。確定退出？`;
}

/** 驗證取回密碼長度（4–64 字，與 @cgel/shared RecoveryPassword 一致） */
export function validateRecoveryPassword(password: string): string | null {
  if (password.length < 4) return '取回密碼至少要 4 個字';
  if (password.length > 64) return '取回密碼最多 64 字';
  return null;
}

export function stopReminder(device: RiderDevice): string {
  switch (device) {
    case 'traccar': return '請到 Traccar App 按停止（關閉「持續追蹤」）';
    case 'karoo': return '請在 Karoo 結束騎乘';
    case 'garmin': return '請在 Garmin 結束騎乘';
    case 'web': return '';
  }
}
