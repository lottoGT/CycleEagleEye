/**
 * 機械故障即時提示橫幅：
 * 收到 quickId = mechanical 的即時車手訊息時，向所有觀戰者顯示一次
 * 「⚠ {名字}：機械故障了」，點一下立刻關注該車手並展開附近 CCTV。
 */
import { useEffect } from 'react';
import type { ChatMessage } from '@cgel/shared';
import './chat.css';

export const MECHANICAL_ALERT_MS = 12_000;

export interface MechanicalAlertBannerProps {
  message: ChatMessage | null;
  onFocusRider: (riderId: string) => void;
  onDismiss: () => void;
}

export function MechanicalAlertBanner({ message, onFocusRider, onDismiss }: MechanicalAlertBannerProps) {
  useEffect(() => {
    if (!message) return;
    const id = window.setTimeout(onDismiss, MECHANICAL_ALERT_MS);
    return () => window.clearTimeout(id);
  }, [message?.id, onDismiss]);

  if (!message) return null;

  return (
    <div className="ch-mech-alert" role="alert" aria-live="assertive">
      <button
        type="button"
        className="ch-mech-alert-main"
        onClick={() => {
          if (message.riderId) onFocusRider(message.riderId);
          onDismiss();
        }}
        title={message.riderId ? `點擊關注 ${message.nickname}` : undefined}
      >
        <span className="ch-mech-alert-text">⚠ {message.nickname}：機械故障了</span>
        {message.riderId ? <span className="ch-mech-alert-cta">點此關注</span> : null}
      </button>
      <button
        type="button"
        className="ch-mech-alert-close"
        aria-label="關閉機械故障提示"
        onClick={onDismiss}
      >
        ✕
      </button>
    </div>
  );
}
