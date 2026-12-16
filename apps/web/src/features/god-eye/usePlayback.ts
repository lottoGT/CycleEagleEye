import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { buildTimeline, distanceAtTime, timeAtDistance, type RoutePoint } from '@cgel/shared';

export const PLAYBACK_RATES = [1, 4, 16, 64] as const;
export type PlaybackRate = (typeof PLAYBACK_RATES)[number];

/** 畫面上的數值每秒更新幾次；光點本身由檢視器在兩次更新之間內插 */
const UI_HZ = 15;

/**
 * 預覽播放：以坡度速度模型的模擬時間推進，回傳目前里程。
 * React 狀態以 UI_HZ 更新，避免整頁每一幀重繪。
 */
export function usePlayback(points: readonly RoutePoint[]) {
  const timeline = useMemo(() => buildTimeline(points), [points]);
  const [distM, setDistM] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [rate, setRate] = useState<PlaybackRate>(16);
  const [jumpKey, setJumpKey] = useState(0);
  const simTimeRef = useRef(0);
  const rateRef = useRef<PlaybackRate>(rate);
  rateRef.current = rate;

  useEffect(() => {
    simTimeRef.current = 0;
    setDistM(points[0]?.distM ?? 0);
    setPlaying(false);
  }, [timeline, points]);

  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    let last = performance.now();
    let lastUi = 0;
    const tick = (now: number) => {
      const dt = Math.min(0.25, (now - last) / 1000);
      last = now;
      simTimeRef.current = Math.min(timeline.totalS, simTimeRef.current + dt * rateRef.current);
      const done = simTimeRef.current >= timeline.totalS;
      if (now - lastUi >= 1000 / UI_HZ || done) {
        lastUi = now;
        setDistM(distanceAtTime(timeline, simTimeRef.current));
      }
      if (done) {
        setPlaying(false);
        return;
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, timeline]);

  const seek = useCallback(
    (d: number) => {
      simTimeRef.current = timeAtDistance(timeline, d);
      setDistM(distanceAtTime(timeline, simTimeRef.current));
      setJumpKey((k) => k + 1);
    },
    [timeline],
  );

  const toggle = useCallback(() => {
    setPlaying((p) => {
      if (!p && simTimeRef.current >= timeline.totalS) {
        simTimeRef.current = 0;
        setDistM(distanceAtTime(timeline, 0));
        setJumpKey((k) => k + 1);
      }
      return !p;
    });
  }, [timeline]);

  return {
    distM,
    playing,
    rate,
    setRate,
    toggle,
    seek,
    jumpKey,
    simTimeS: simTimeRef.current,
    totalS: timeline.totalS,
  };
}
