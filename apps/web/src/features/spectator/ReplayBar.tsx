/** 重播控制列：播放／暫停、倍速、進度條、結束重播。重播的狀態與時鐘在 useReplay。 */
import { useEffect, useRef, useState } from 'react';
import type { RoomSnapshot } from '@cgel/shared';
import { Button } from '../../ui/index.js';
import { fetchReplay, type ReplayCredential } from './api.js';
import { formatElapsed } from './board.js';
import { loadReplay, recordSnapshot, replayRange, saveReplay, type ReplayLog } from './replay.js';

export const REPLAY_RATES = [1, 4, 10, 30, 60, 120, 300] as const;
export type ReplayRate = (typeof REPLAY_RATES)[number];

/** 預設自動挑選使用的倍速（保留快轉區間，1× 與 4× 供使用者手動切回看重播彈幕） */
const DEFAULT_REPLAY_RATES: readonly ReplayRate[] = [10, 30, 60, 120, 300];

/** 重播預設的目標長度：整趟大約一分半看完 */
export const REPLAY_TARGET_S = 90;

/** 挑最接近「整趟約 REPLAY_TARGET_S 秒播完」的倍速（例如 3 小時 → 120×） */
export function defaultReplayRate(durationMs: number): ReplayRate {
  const want = durationMs / 1000 / REPLAY_TARGET_S;
  let best: ReplayRate = DEFAULT_REPLAY_RATES[0]!;
  for (const r of DEFAULT_REPLAY_RATES) if (Math.abs(Math.log(r / want)) < Math.abs(Math.log(best / want))) best = r;
  return best;
}

export interface ReplayState {
  time: number;
  playing: boolean;
  rate: ReplayRate;
  /** 拖動進度條時變動，讓光點直接就位 */
  jumpKey: number;
}

/** 資料來源：伺服器（結束後）＋本機（直播中，降採樣存 localStorage），並提供重播的時鐘 */
export function useReplay(eventId: string, snapshot: RoomSnapshot | null, cred: ReplayCredential | null) {
  const logRef = useRef<ReplayLog>(loadReplay(eventId));
  const [frames, setFrames] = useState(() => logRef.current.frames.length);
  const [replay, setReplay] = useState<ReplayState | null>(null);

  useEffect(() => {
    if (!snapshot || snapshot.status !== 'live') return;
    if (recordSnapshot(logRef.current, snapshot)) {
      saveReplay(logRef.current);
      setFrames(logRef.current.frames.length);
    }
  }, [snapshot]);

  // 活動結束後向伺服器拿完整軌跡；比本機紀錄多就換掉（沒在直播時開著頁面的人也能重播）
  const ended = snapshot?.status === 'ended';
  const credKey = cred ? (cred.kind === 'host' ? 'host' : `${cred.kind}:${cred.token}`) : '';
  useEffect(() => {
    if (!ended || !cred) return;
    const ctrl = new AbortController();
    fetchReplay(eventId, cred, ctrl.signal)
      .then((log) => {
        if (log.frames.length > logRef.current.frames.length) {
          logRef.current = log;
          setFrames(log.frames.length);
        }
      })
      .catch(() => {
        /* 拿不到就用本機紀錄 */
      });
    return () => ctrl.abort();
  }, [ended, eventId, credKey]);

  const range = frames >= 2 ? replayRange(logRef.current) : null;

  // 播放時鐘：每 200 ms 前進一次（光點在兩次之間由檢視器平滑內插）
  useEffect(() => {
    if (!replay?.playing || !range) return;
    let last = performance.now();
    const id = window.setInterval(() => {
      const now = performance.now();
      const dt = now - last;
      last = now;
      setReplay((r) => {
        if (!r) return r;
        const time = Math.min(range.end, r.time + dt * r.rate);
        return { ...r, time, playing: time < range.end };
      });
    }, 200);
    return () => window.clearInterval(id);
  }, [replay?.playing, range?.start, range?.end]);

  return {
    log: logRef.current,
    range,
    replay,
    start: () =>
      range && setReplay({ time: range.start, playing: true, rate: defaultReplayRate(range.end - range.start), jumpKey: Date.now() }),
    stop: () => setReplay(null),
    setReplay,
  };
}

export function ReplayBar({
  range,
  state,
  onChange,
  onExit,
}: {
  range: { start: number; end: number };
  state: ReplayState;
  onChange: (s: ReplayState) => void;
  onExit: () => void;
}) {
  const atEnd = state.time >= range.end;
  return (
    <section className="ge-panel sp-replay" aria-label="重播">
      <div className="sp-replay-row">
        <Button
          size="sm"
          variant="primary"
          onClick={() =>
            onChange(atEnd ? { ...state, time: range.start, playing: true, jumpKey: Date.now() } : { ...state, playing: !state.playing })
          }
        >
          {state.playing ? '暫停' : atEnd ? '從頭播放' : '播放'}
        </Button>
        {REPLAY_RATES.map((r) => (
          <Button key={r} size="sm" variant={state.rate === r ? 'primary' : 'default'} aria-pressed={state.rate === r} onClick={() => onChange({ ...state, rate: r })}>
            {r}×
          </Button>
        ))}
        <Button size="sm" variant="ghost" className="sp-replay-exit" onClick={onExit}>
          結束重播
        </Button>
      </div>
      <div className="sp-replay-row">
        <span className="sp-replay-time">
          {formatElapsed(state.time - range.start)} / {formatElapsed(range.end - range.start)}
        </span>
      <input
        type="range"
        min={range.start}
        max={range.end}
        step={1000}
        value={state.time}
        aria-label="重播進度"
        onChange={(e) => onChange({ ...state, time: Number(e.currentTarget.value), jumpKey: Date.now() })}
      />
      </div>
    </section>
  );
}
