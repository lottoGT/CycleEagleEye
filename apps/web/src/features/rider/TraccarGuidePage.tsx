/**
 * Traccar Client 圖解引導頁 /ride/:eventId/traccar。需要這支手機加入時存下的 riderToken。
 * 輪詢快照與測試回報，收到這位車手的位置才打勾。
 */
import { useEffect, useMemo, useState } from 'react';
import type { RideEvent, RoomSnapshot, TrackerInfoResponse } from '@cgel/shared';
import { Link, navigate, useParams } from '../../router.js';
import { Notice, Spinner } from '../../ui/index.js';
import { isLinkExpiredError, LINK_EXPIRED_BODY, LINK_EXPIRED_TITLE } from '../spectator/linkExpired.js';
import { errorMessage, riderApi } from './api.js';
import { saveDevice } from './riderDevice.js';
import { ridePhase } from './rideWindow.js';
import { TraccarSetup } from './TraccarSetup.js';
import { loadRider, updateRider } from './storage.js';
import {
  receiptFor,
  sourceLabel,
  TRACCAR_STOP_REMINDER,
  TRACKER_POLL_MS,
  traccarGuideReceiptState,
  type TraccarGuideStatus,
} from './traccarView.js';
import { signalText } from '../spectator/liveState.js';
import { agoText } from './view.js';
import './rider.css';
import './traccar.css';

export default function TraccarGuidePage() {
  const { eventId = '' } = useParams<{ eventId: string }>();
  const stored = useMemo(() => loadRider(eventId), [eventId]);

  useEffect(() => {
    document.title = 'Traccar Client 設定教學';
    window.scrollTo(0, 0);
    // 包含從舊網頁定位切換的車手
    if (stored) saveDevice(eventId, 'traccar');
  }, [eventId, stored]);

  if (!stored) {
    return (
      <main className="rd-page">
        <Notice title="這支手機還沒加入這個活動">
          <p>請先打開主辦人傳的車手邀請連結加入，再回到這一頁。</p>
        </Notice>
      </main>
    );
  }
  return (
    <Guide
      eventId={eventId}
      inviteToken={stored.inviteToken}
      riderToken={stored.riderToken}
      riderId={stored.rider.id}
      initialEvent={stored.event}
    />
  );
}

function Guide({
  eventId,
  inviteToken,
  riderToken,
  riderId,
  initialEvent,
}: {
  eventId: string;
  inviteToken: string;
  riderToken: string;
  riderId: string;
  initialEvent: RideEvent;
}) {
  const [event, setEvent] = useState<RideEvent>(initialEvent);
  const [info, setInfo] = useState<TrackerInfoResponse | null>(null);
  const [error, setError] = useState<{ message: string; expired: boolean } | null>(null);
  const [snapshot, setSnapshot] = useState<RoomSnapshot | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [clockOffset, setClockOffset] = useState(0);
  useEffect(() => {
    let alive = true;
    riderApi
      .eventByToken(inviteToken)
      .then((res) => {
        if (!alive || res.event.id !== eventId) return;
        setEvent(res.event);
        updateRider(eventId, { event: res.event });
      })
      .catch((e) => {
        if (alive && isLinkExpiredError(e)) {
          setError({ message: errorMessage(e), expired: true });
        }
      });
    return () => {
      alive = false;
    };
  }, [eventId, inviteToken]);

  // 初次載入並每 5 秒輪詢 riderTracker，更新測試定位 lastPingAt
  useEffect(() => {
    let alive = true;
    let loaded = false;
    const pollTracker = async () => {
      try {
        const r = await riderApi.tracker(eventId, riderToken);
        if (!alive) return;
        loaded = true;
        setInfo(r);
      } catch (e) {
        if (!alive) return;
        if (!loaded || isLinkExpiredError(e)) {
          setError({ message: errorMessage(e), expired: isLinkExpiredError(e) });
        }
      }
    };
    void pollTracker();
    const id = window.setInterval(() => {
      if (document.visibilityState === 'visible') void pollTracker();
    }, TRACKER_POLL_MS);
    const onVisible = () => {
      if (document.visibilityState === 'visible') void pollTracker();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      alive = false;
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [eventId, riderToken]);

  // 每 3 秒讀一次快照，看活動狀態與開騎後位置；每秒更新時鐘以刷新 3 分鐘提示
  useEffect(() => {
    let alive = true;
    const tick = async () => {
      const res = await riderApi.snapshot(eventId, riderToken);
      if (alive && res.ok) {
        setSnapshot(res.data);
        setClockOffset(res.data.serverTime - Date.now());
      }
      if (alive) setNow(Date.now());
    };
    void tick();
    const snapId = window.setInterval(() => void tick(), 3000);
    const clockId = window.setInterval(() => setNow(Date.now()), 1000);
    return () => {
      alive = false;
      window.clearInterval(snapId);
      window.clearInterval(clockId);
    };
  }, [eventId, riderToken]);

  const refNow = now + clockOffset;
  const effectiveEndsAt = snapshot?.endsAt ?? event.endsAt;
  const phase =
    snapshot?.status === 'ended' ? 'ended' : ridePhase({ startsAt: event.startsAt, endsAt: effectiveEndsAt }, refNow);
  const ended = phase === 'ended';
  const finished = snapshot?.riders.find(r => r.id === riderId)?.finishedAt != null;
  const ridePath = `/ride/${encodeURIComponent(eventId)}`;
  const receipt = receiptFor(snapshot && { ...snapshot, serverTime: refNow }, riderId);
  const guideStatus = traccarGuideReceiptState({
    phase,
    receipt,
    lastPingAt: info?.lastPingAt,
    now: refNow,
  });

  if (error) {
    return (
      <main className="rd-page">
        <Link className="ui-btn tg-back" href={ridePath}>← 返回</Link>
        <Notice tone="error" title={error.expired ? LINK_EXPIRED_TITLE : '讀不到裝置識別碼'}>
          <p>{error.expired ? LINK_EXPIRED_BODY : error.message}</p>
        </Notice>
      </main>
    );
  }
  if (!info) {
    return (
      <main className="rd-center">
        <Spinner label="載入中" />
      </main>
    );
  }

  if (ended || finished) {
    return (
      <main className="rd-page tg-page">
        <Link className="ui-btn tg-back" href={ridePath}>← 返回</Link>
        <Notice title={ended ? '活動已結束' : '已完成約騎'}>
          <p>{TRACCAR_STOP_REMINDER}，伺服器已不再接收位置。</p>
        </Notice>
      </main>
    );
  }
  return (
    <TraccarSetup info={info} onBack={() => { window.scrollTo(0, 0); navigate(ridePath); }}>
      <ReceiptBox status={guideStatus} now={refNow} />
    </TraccarSetup>
  );
}

function ReceiptBox({ status, now }: { status: TraccarGuideStatus; now: number }) {
  if (status.kind === 'receiving') {
    return (
      <div className="tg-receipt" data-state="ok" role="status">
        <strong>✓ 已收到位置</strong>
        <span>
          最後一筆：{agoText(status.lastSeenAt, now)}（{sourceLabel(status.source)}）
        </span>
      </div>
    );
  }
  if (status.kind === 'stale') {
    return (
      <div className="tg-receipt" data-state="warn" role="status">
        <strong>{signalText(status.lastSeenAt, now)}</strong>
        <span>最後一筆：{agoText(status.lastSeenAt, now)}。確認「持續追蹤」還開著、手機有網路。</span>
      </div>
    );
  }
  if (status.kind === 'ping_ok') {
    return (
      <>
        <div className="tg-receipt" data-state="ok" role="status">
          <strong>✅ 定位成功，已記錄裝置</strong>
          <span>最後收到：{agoText(status.lastPingAt, now)}</span>
          {status.openedWithoutLiveData ? (
            <span>現在已進入開騎前 30 分鐘，請確認 Traccar Client 的「持續追蹤」已打開。</span>
          ) : null}
        </div>
        {status.turnOffReminder ? (
          <div className="tg-receipt tg-turnoff" data-state="warn" role="status">
            <strong>測試完成，可以先關閉 Traccar 省電。</strong>
            <span>開騎前 30 分鐘會再提醒你打開。</span>
          </div>
        ) : null}
      </>
    );
  }
  if (status.kind === 'ended') {
    return (
      <div className="tg-receipt" data-state="wait" role="status">
        <strong>活動已結束</strong>
        <span>{TRACCAR_STOP_REMINDER}</span>
      </div>
    );
  }
  return (
    <div className="tg-receipt" data-state="wait" role="status">
      <strong>{status.phase === 'waiting' ? '等待測試位置' : '還沒收到位置'}</strong>
      <span>
        {status.phase === 'waiting'
          ? '按「傳送位置」測試，開騎前 30 分鐘才會公開。'
          : '在 App 按「傳送位置」試試看。'}
      </span>
    </div>
  );
}
