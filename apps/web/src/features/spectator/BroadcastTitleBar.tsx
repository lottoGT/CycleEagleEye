/**
 * 觀戰室上方置中轉播標題條：
 * - 顯示活動名稱 ▸ 經過時間（未開始顯示倒數、重播顯示重播時間）▸ 距終點 N km（自由騎顯示已騎 N km）
 * - 顯示直播／連線狀態燈號；直式自動縮成單行精簡版。
 */
import { memo } from 'react';
import type { EventStatus, RideEvent } from '@cgel/shared';
import { formatCountdown } from '../rider/rideWindow.js';
import { formatElapsed } from './board.js';
import type { TitleDistanceInfo } from './broadcast.js';
import type { LinkStatus } from './spectatorLink.js';

export interface BroadcastTitleBarProps {
  event: RideEvent;
  status: EventStatus;
  now: number;
  distanceInfo: TitleDistanceInfo | null;
  isFreeMode: boolean;
  replayElapsedMs: number | null;
  link: LinkStatus | null;
}

export function liveRideTime(link: LinkStatus | null, now: number): string {
  const snap = link?.snapshot;
  if (snap?.firstPublicAt == null) return '等待出發';
  const elapsed = snap.serverTime - snap.firstPublicAt + Math.max(0, now - (link?.lastSnapshotAt ?? now));
  return `騎乘 ${formatElapsed(elapsed)}`;
}

export const BroadcastTitleBar = memo(function BroadcastTitleBar({
  event,
  status,
  now,
  distanceInfo,
  isFreeMode,
  replayElapsedMs,
  link,
}: BroadcastTitleBarProps) {
  const reconnecting = link?.link === 'reconnecting' && status !== 'ended' && replayElapsedMs === null;
  const connecting = (!link || link.link === 'connecting') && status !== 'ended' && replayElapsedMs === null;

  const badgeStatus = replayElapsedMs !== null ? 'replay' : reconnecting ? 'warn' : status;

  let timeText: string;
  if (replayElapsedMs !== null) {
    timeText = `重播 ${formatElapsed(replayElapsedMs)}`;
  } else if (status === 'live') {
    timeText = liveRideTime(link, now);
  } else if (status === 'scheduled') {
    timeText = `倒數 ${formatCountdown(event.startsAt - now)}`;
  } else {
    timeText = '已結束';
  }

  return (
    <header className="sp-title-bar" data-status={badgeStatus}>
      <span className="sp-title-live" aria-hidden="true">
        <span className="sp-title-dot" />
        <span className="sp-title-badge-txt">
          {replayElapsedMs !== null ? 'REPLAY' : status === 'live' ? 'LIVE' : status === 'scheduled' ? 'SOON' : 'FIN'}
        </span>
      </span>

      <h1 className="sp-title-name" title={event.title}>
        {event.title}
      </h1>

      <span className="sp-title-sep" aria-hidden="true">
        ▸
      </span>
      <span className="sp-title-time">{timeText}</span>

      {distanceInfo ? (
        <>
          <span className="sp-title-sep" aria-hidden="true">
            ▸
          </span>
          <span className="sp-title-dist">
            <span className="sp-title-dist-prefix">{distanceInfo.prefix}</span>{' '}
            <strong className="sp-mono">{distanceInfo.kmText}</strong>
          </span>
        </>
      ) : isFreeMode ? (
        <>
          <span className="sp-title-sep" aria-hidden="true">
            ▸
          </span>
          <span className="sp-title-dist sp-title-mode">自由騎</span>
        </>
      ) : null}

      {reconnecting ? <span className="sp-title-conn sp-title-conn-warn">重連中…</span> : null}
      {connecting ? <span className="sp-title-conn">連線中…</span> : null}
    </header>
  );
});
