import type { EventStatus, RideEvent } from '@cgel/shared';

/** 台灣沒有日光節約時間，固定 UTC+8 */
const TAIPEI_OFFSET_MS = 8 * 60 * 60 * 1000;

/** epoch 毫秒 → `<input type="datetime-local">` 的值（台灣時間，到分鐘） */
export function toTaipeiInput(ms: number): string {
  return new Date(ms + TAIPEI_OFFSET_MS).toISOString().slice(0, 16);
}

/** `YYYY-MM-DDTHH:mm`（台灣時間）→ epoch 毫秒；格式不對回 null */
export function fromTaipeiInput(value: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(value);
  if (!m) return null;
  const [y, mo, d, h, mi] = m.slice(1).map(Number) as [number, number, number, number, number];
  const ms = Date.UTC(y, mo - 1, d, h, mi) - TAIPEI_OFFSET_MS;
  // 擋掉 2 月 30 日這類會被 Date.UTC 進位的日期
  return toTaipeiInput(ms) === value ? ms : null;
}

const WEEKDAYS = ['日', '一', '二', '三', '四', '五', '六'];

function parts(ms: number) {
  const d = new Date(ms + TAIPEI_OFFSET_MS);
  const pad = (n: number) => String(n).padStart(2, '0');
  return {
    year: d.getUTCFullYear(),
    date: `${d.getUTCMonth() + 1}/${d.getUTCDate()}`,
    weekday: WEEKDAYS[d.getUTCDay()] as string,
    time: `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`,
    day: Math.floor((ms + TAIPEI_OFFSET_MS) / 86_400_000),
  };
}

/** 例如「11/20（六）07:00–12:30」；跨日「11/20（六）07:00 – 11/21（日）09:00」；不同年加上年份 */
export function formatEventTime(startsAt: number, endsAt: number, now = Date.now()): string {
  const a = parts(startsAt);
  const b = parts(endsAt);
  const year = a.year !== parts(now).year ? `${a.year}/` : '';
  const head = `${year}${a.date}（${a.weekday}）${a.time}`;
  if (a.day === b.day) return `${head}–${b.time}`;
  return `${head} – ${b.date}（${b.weekday}）${b.time}`;
}

/** 例如「12 月 3 日」；不同年加上年份「2027 年 1 月 3 日」（台灣時間） */
export function formatMonthDay(ms: number, now = Date.now()): string {
  const d = new Date(ms + TAIPEI_OFFSET_MS);
  const y = d.getUTCFullYear();
  const m = d.getUTCMonth() + 1;
  const day = d.getUTCDate();
  const curYear = new Date(now + TAIPEI_OFFSET_MS).getUTCFullYear();
  return y !== curYear ? `${y} 年 ${m} 月 ${day} 日` : `${m} 月 ${day} 日`;
}

export const STATUS_LABELS: Record<EventStatus, string> = {
  live: '進行中',
  scheduled: '即將開始',
  ended: '已結束',
};

/** 分成進行中、即將開始、已結束；即將開始最近的在前，已結束最近的在前 */
export function groupEvents(events: RideEvent[]): { status: EventStatus; events: RideEvent[] }[] {
  const by = (status: EventStatus) => events.filter((e) => e.status === status);
  return [
    { status: 'live' as const, events: by('live').sort((x, y) => x.startsAt - y.startsAt) },
    { status: 'scheduled' as const, events: by('scheduled').sort((x, y) => x.startsAt - y.startsAt) },
    { status: 'ended' as const, events: by('ended').sort((x, y) => y.startsAt - x.startsAt) },
  ];
}
