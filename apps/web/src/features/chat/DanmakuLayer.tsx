/**
 * 車手訊息彈幕層：
 * - kind = rider 的新訊息從右往左飄過地圖：最多 3 條軌道，約 7 秒，位置避開左側名次圖卡
 * - 彈幕開關關掉時不飄，也不會影響聊天清單
 * - 開啟 prefers-reduced-motion 時改顯示 3 秒靜態提示
 * - 文字一律以純文字呈現，不使用 dangerouslySetInnerHTML
 */
import { useCallback, useEffect, useState, type CSSProperties } from 'react';
import type { ChatMessage } from '@cgel/shared';
import {
  DANMAKU_DURATION_MS,
  DANMAKU_LANE_COUNT,
  DANMAKU_MIN_HEADWAY_MS,
  DANMAKU_REDUCED_DURATION_MS,
  initialDanmakuState,
  nextDanmakuWakeMs,
  pushDanmakuMessage,
  tickDanmaku,
  type DanmakuItem,
  type DanmakuState,
} from './logic.js';
import './chat.css';

const DEFAULT_RIDER_COLOR = '#38bdf8';

function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(() => {
    try {
      return typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    } catch {
      return false;
    }
  });
  useEffect(() => {
    try {
      const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
      const onChange = () => setReduced(mq.matches);
      mq.addEventListener('change', onChange);
      return () => mq.removeEventListener('change', onChange);
    } catch {
      return undefined;
    }
  }, []);
  return reduced;
}

export interface DanmakuQueue {
  items: readonly DanmakuItem[];
  reducedMotion: boolean;
  push: (message: ChatMessage) => void;
  clear: () => void;
}

export function useDanmakuQueue(enabled: boolean): DanmakuQueue {
  const reducedMotion = usePrefersReducedMotion();
  const [state, setState] = useState<DanmakuState>(() => initialDanmakuState());

  const durationMs = reducedMotion ? DANMAKU_REDUCED_DURATION_MS : DANMAKU_DURATION_MS;
  const headwayMs = reducedMotion ? 1000 : DANMAKU_MIN_HEADWAY_MS;

  // 關閉彈幕開關時立刻清空畫面上進行中與待播的彈幕
  useEffect(() => {
    if (!enabled) {
      setState(initialDanmakuState());
    }
  }, [enabled]);

  // 排程到期清理與待播補軌
  useEffect(() => {
    const wakeMs = nextDanmakuWakeMs(state, Date.now(), headwayMs);
    if (wakeMs === null) return;
    const id = window.setTimeout(() => {
      setState((prev) =>
        tickDanmaku(prev, Date.now(), {
          laneCount: DANMAKU_LANE_COUNT,
          durationMs,
          headwayMs,
        }),
      );
    }, wakeMs + 16);
    return () => window.clearTimeout(id);
  }, [state, durationMs, headwayMs]);

  const push = useCallback(
    (message: ChatMessage) => {
      if (!enabled || message.kind !== 'rider') return;
      setState((prev) =>
        pushDanmakuMessage(prev, message, Date.now(), {
          laneCount: DANMAKU_LANE_COUNT,
          durationMs,
          headwayMs,
        }),
      );
    },
    [enabled, durationMs, headwayMs],
  );

  const clear = useCallback(() => {
    setState(initialDanmakuState());
  }, []);

  return {
    items: enabled ? state.active : [],
    reducedMotion,
    push,
    clear,
  };
}

export interface DanmakuLayerProps {
  items: readonly DanmakuItem[];
  reducedMotion: boolean;
  riderColors?: ReadonlyMap<string, string>;
}

export function DanmakuLayer({ items, reducedMotion, riderColors }: DanmakuLayerProps) {
  if (items.length === 0) return null;

  return (
    <div
      className="ch-danmaku-layer"
      data-reduced={reducedMotion ? 'true' : undefined}
      aria-live="off"
      aria-hidden="true"
    >
      {items.map((item) => {
        const { message } = item;
        const isMechanical = message.quickId === 'mechanical';
        const color =
          (message.riderId ? riderColors?.get(message.riderId) : undefined) ?? DEFAULT_RIDER_COLOR;
        const style: CSSProperties = reducedMotion
          ? {}
          : ({
              '--ch-lane': item.lane,
              animationDuration: `${item.durationMs}ms`,
            } as CSSProperties);

        return (
          <div
            key={item.key}
            className={reducedMotion ? 'ch-danmaku-static ch-sender' : 'ch-danmaku-item ch-sender'}
            data-kind={message.kind}
            data-lane={item.lane}
            data-mechanical={isMechanical ? 'true' : undefined}
            style={style}
          >
            <span
              className="ch-danmaku-bar"
              style={{ backgroundColor: isMechanical ? '#ef4444' : color }}
            />
            {isMechanical ? <span className="ch-danmaku-warn">⚠</span> : null}
            <span className="ch-danmaku-name">
              {message.nickname}
            </span>
            <span className="ch-danmaku-text">{message.text}</span>
          </div>
        );
      })}
    </div>
  );
}
