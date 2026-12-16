/**
 * 車手騎乘頁 /ride/:eventId。需要這支手機在加入時存下的 riderToken。
 * 定位由 Traccar 或車錶回報，這裡只顯示伺服器快照。
 */
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type FormEvent } from 'react';
import { eventStatusAt, WS_PATH, type ChatMessage, type LatLng, type RankingMode, type RideEvent, type Rider, type Route, type RouteTrafficResponse } from '@cgel/shared';
import { ageSnapshot, offRouteText } from '../spectator/liveState.js';
import { routeProgress } from '../../../../../packages/shared/src/liveSnapshot.js';
import { RiderBadge } from '../../components/RiderBadge.js';
import { Link, navigate, useParams } from '../../router.js';
import { Button, confirmDialog, Field, Notice, Spinner, TextInput, toast } from '../../ui/index.js';
import { MechanicalAlertBanner, type ChatWsEvent } from '../chat/index.js';
import { formatEventTime } from '../host/time.js';
import type { FollowedRiderTarget } from '../map-data/nearbyCctvFollow.js';
import { NearbyCctvPanel } from '../map-data/NearbyCctvPanel.js';
import { useEventTraffic } from '../map-data/useEventTraffic.js';
import { useRoadAlerts } from '../map-data/useRoadAlerts.js';
import { useNearbyCctv } from '../map-data/useNearbyCctv.js';
import '../map-data/mapData.css';
import { formatKm } from '../route-planner/format.js';
import { isLinkExpiredError, LINK_EXPIRED_BODY, LINK_EXPIRED_TITLE } from '../spectator/linkExpired.js';
import { ApiRequestError, errorMessage, riderApi } from './api.js';
import { FinishRideBar } from './FinishRideBar.js';
import { DeviceChoice, LegacyDeviceNotice } from './DeviceChoice.js';
import { PrivacyZonesSection } from './PrivacyZonesSection.js';
import { RecapPhotosSection } from '../recap/photos/index.js';
import { RiderChatSection } from './RiderChatSection.js';
import { loadDevice, saveDevice, type RiderDevice } from './riderDevice.js';
import { RideMap } from './RideMap.js';
import { RideSession, type RideSessionDeps, type RideStatus, type SocketLike } from './rideSession.js';
import { formatCountdown, opensAt } from './rideWindow.js';
import { forgetRider, loadRider, updateRider, type StoredRider } from './storage.js';
import { TRACCAR_OPEN_REMINDER, TRACCAR_STOP_REMINDER } from './traccarView.js';
import {
  agoText,
  stopReminder,
  isRiderMapOverlayMode,
  leaveConfirmMessage,
  riderRows,
  statusLabel,
  validateProfileDraft,
  validateRecoveryPassword,
  type ProfileDraft,
  type StatusTone,
} from './view.js';
import './rider.css';
import './traccar.css';

export default function RidePage() {
  const { eventId = '' } = useParams<{ eventId: string }>();
  const [stored, setStored] = useState<StoredRider | null>(() => loadRider(eventId));

  useEffect(() => {
    document.title = stored ? `騎乘中・${stored.event.title}` : '騎乘頁';
  }, [stored]);

  if (!stored) {
    return (
      <main className="rd-page">
        <Notice title="這支手機還沒加入這個活動">
          <p>請打開主辦人傳的車手邀請連結加入。加入後，同一支手機再開連結就會直接回到這一頁。</p>
        </Notice>
      </main>
    );
  }
  return <Ride key={stored.riderToken} stored={stored} onStoredChange={setStored} />;
}

// ───────────────────────── 瀏覽器相依 ─────────────────────────

function wsUrl(): string {
  return `${window.location.protocol === 'https:' ? 'wss' : 'ws'}://${window.location.host}${WS_PATH}`;
}

function browserDeps(
  stored: StoredRider,
  event: Pick<RideEvent, 'startsAt' | 'endsAt'>,
): RideSessionDeps {
  return {
    eventId: stored.eventId,
    riderToken: stored.riderToken,
    riderId: stored.rider.id,
    initialFinished: stored.rider.finishedAt != null,
    event,
    openSocket: typeof WebSocket === 'undefined' ? null : () => new WebSocket(wsUrl()) as unknown as SocketLike,
    fetchSnapshot: () => riderApi.snapshot(stored.eventId, stored.riderToken),
    now: () => Date.now(),
    setTimeout: (fn, ms) => window.setTimeout(fn, ms),
    clearTimeout: (h) => window.clearTimeout(h as number),
  };
}

function useNow(intervalMs = 1000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(id);
  }, [intervalMs]);
  return now;
}

function useViewportWidth(): number {
  const [width, setWidth] = useState(() => (typeof window === 'undefined' ? 390 : window.innerWidth));
  useEffect(() => {
    const update = () => setWidth(window.innerWidth);
    window.addEventListener('resize', update);
    window.addEventListener('orientationchange', update);
    window.visualViewport?.addEventListener('resize', update);
    return () => {
      window.removeEventListener('resize', update);
      window.removeEventListener('orientationchange', update);
      window.visualViewport?.removeEventListener('resize', update);
    };
  }, []);
  return width;
}

// ───────────────────────── 主畫面 ─────────────────────────

function Ride({ stored, onStoredChange }: { stored: StoredRider; onStoredChange: (s: StoredRider | null) => void }) {
  const { eventId, riderToken } = stored;
  const [event, setEvent] = useState<RideEvent>(stored.event);
  const [eventChecked, setEventChecked] = useState(false);
  const [linkExpired, setLinkExpired] = useState(false);
  const [route, setRoute] = useState<Route | null>(null);
  const [routeError, setRouteError] = useState<string | null>(null);
  const [status, setStatus] = useState<RideStatus | null>(null);
  const sessionRef = useRef<RideSession | null>(null);
  const [focus, setFocus] = useState<{ riderId: string; key: number } | null>(null);
  const [cctvRiderId, setCctvRiderId] = useState<string | null>(null);
  const [cctvCollapsed, setCctvCollapsed] = useState(false);
  const [device, setDevice] = useState<RiderDevice>(() => loadDevice(eventId));
  const [sessionKey, setSessionKey] = useState(0);
  const [leaving, setLeaving] = useState(false);
  const [finishBusy, setFinishBusy] = useState(false);
  const [chatWsSeq, setChatWsSeq] = useState(0);
  const [mechAlert, setMechAlert] = useState<ChatMessage | null>(null);
  const [showPrivacyTip, setShowPrivacyTip] = useState(false);
  const onZoneCount = useCallback((count: number) => {
    if (count > 0) setShowPrivacyTip(false);
    else if (!stored.privacyStep && !loadRider(eventId)?.privacyStep) {
      setShowPrivacyTip(true);
      updateRider(eventId, { privacyStep: 'done' });
    }
  }, [eventId, stored.privacyStep]);
  const [mapFullscreen, setMapFullscreen] = useState(false);
  const [topInsetPx, setTopInsetPx] = useState(78);
  const [bottomInsetPx, setBottomInsetPx] = useState(236);
  const topOverlayRef = useRef<HTMLDivElement | null>(null);
  const chatOverlayRef = useRef<HTMLElement | null>(null);
  const chatListenersRef = useRef(new Set<(ev: ChatWsEvent) => void>());
  const trafficListenersRef = useRef(new Set<(traffic: RouteTrafficResponse) => void>());
  const now = useNow();
  const viewportWidth = useViewportWidth();
  const overlayMode = isRiderMapOverlayMode(viewportWidth, mapFullscreen);

  const subscribeChatWs = useCallback((listener: (ev: ChatWsEvent) => void) => {
    chatListenersRef.current.add(listener);
    return () => {
      chatListenersRef.current.delete(listener);
    };
  }, []);

  const subscribeTrafficWs = useCallback((listener: (traffic: RouteTrafficResponse) => void) => {
    trafficListenersRef.current.add(listener);
    return () => {
      trafficListenersRef.current.delete(listener);
    };
  }, []);

  const focusRiderOnMap = useCallback((riderId: string) => {
    setFocus({ riderId, key: Date.now() });
    setCctvRiderId(riderId);
    setCctvCollapsed(false);
    document.querySelector('.rd-hero-stage, .rd-map')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, []);

  useEffect(() => {
    const el = topOverlayRef.current;
    if (!el || !overlayMode || typeof ResizeObserver === 'undefined') return;
    const measure = () => setTopInsetPx(Math.ceil(el.getBoundingClientRect().height));
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [overlayMode, status?.phase, status?.finished, device]);

  useEffect(() => {
    const el = chatOverlayRef.current;
    if (!el || !overlayMode || typeof ResizeObserver === 'undefined') return;
    const measure = () => setBottomInsetPx(Math.ceil(el.getBoundingClientRect().height));
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [overlayMode, status !== null]);

  // 用邀請 token 重新讀一次活動（主辦人可能改了時間）；若對外連結已過期（410）則顯示過期頁
  useEffect(() => {
    let alive = true;
    riderApi
      .eventByToken(stored.inviteToken)
      .then((res) => {
        if (!alive || res.event.id !== eventId) return;
        setEvent(res.event);
        const next = updateRider(eventId, { event: res.event });
        if (next) onStoredChange(next);
      })
      .catch((err) => {
        if (alive && isLinkExpiredError(err)) setLinkExpired(true);
      })
      .finally(() => alive && setEventChecked(true));
    return () => {
      alive = false;
    };
    // 只在進頁面時讀一次
  }, [eventId]);

  useEffect(() => {
    let alive = true;
    riderApi
      .route(eventId, riderToken)
      .then((r) => alive && setRoute(r))
      .catch((err) => {
        if (!alive) return;
        if (isLinkExpiredError(err)) setLinkExpired(true);
        else if (err instanceof ApiRequestError && err.code === 'route_not_found') setRoute(null);
        else setRouteError(errorMessage(err));
      });
    return () => {
      alive = false;
    };
  }, [eventId, riderToken]);

  // 等活動資訊確認後再連線
  useEffect(() => {
    if (!eventChecked) return;
    const session = new RideSession(browserDeps(stored, { startsAt: event.startsAt, endsAt: event.endsAt }));
    sessionRef.current = session;
    let prevOpenSeq = 0;
    const unsub = session.subscribe((next) => {
      setStatus(next);
      const curOpenSeq = next.wsOpenSeq ?? 0;
      if (curOpenSeq > prevOpenSeq) {
        prevOpenSeq = curOpenSeq;
        setChatWsSeq((n) => n + 1);
      }
    });
    const unsubChat = session.subscribeChat((ev) => {
      for (const fn of chatListenersRef.current) fn(ev);
    });
    const unsubTraffic = session.subscribeTraffic((traffic) => {
      for (const fn of trafficListenersRef.current) fn(traffic);
    });
    session.start();
    const onVisible = () => {
      if (document.visibilityState === 'visible') session.onVisible();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      unsubTraffic();
      unsubChat();
      unsub();
      session.dispose();
      sessionRef.current = null;
    };
    // stored 只取 token，換 token 時整個元件會以新的 key 重建
  }, [eventChecked, event.startsAt, event.endsAt, sessionKey]);

  const applySelfRider = useCallback(
    (rider: Rider, extra?: { hasRecoveryPassword?: boolean }) => {
      const next = updateRider(eventId, { rider, ...extra });
      if (next) onStoredChange(next);
      setStatus((prev) =>
        prev?.snapshot
          ? {
              ...prev,
              snapshot: {
                ...prev.snapshot,
                riders: prev.snapshot.riders.map((r) => (r.id === rider.id ? rider : r)),
              },
            }
          : prev,
      );
    },
    [eventId, onStoredChange],
  );

  const onFinished = (rider: Rider) => {
    sessionRef.current?.setFinished(true);
    applySelfRider(rider);
  };

  const handleResumeRide = async () => {
    setFinishBusy(true);
    try {
      const updated = await riderApi.resume(eventId, riderToken);
      sessionRef.current?.setFinished(false);
      applySelfRider(updated);
      toast('已恢復騎乘，繼續回報位置', 'ok');
    } catch (err) {
      if (err instanceof ApiRequestError && err.code === 'event_not_live') {
        toast('只有活動進行中才能繼續騎', 'error');
      } else {
        toast(`無法繼續騎：${errorMessage(err)}`, 'error');
      }
    } finally {
      setFinishBusy(false);
    }
  };

  const handleLeave = async () => {
    const ok = await confirmDialog({
      title: '退出活動？',
      message: leaveConfirmMessage(device),
      confirmLabel: '退出活動',
      danger: true,
    });
    if (!ok) return;
    setLeaving(true);
    sessionRef.current?.dispose();
    sessionRef.current = null;
    try {
      await riderApi.leave(eventId, riderToken);
    } catch (err) {
      if (!(err instanceof ApiRequestError && err.status === 401)) {
        setLeaving(false);
        setSessionKey((k) => k + 1);
        toast(`退出失敗：${errorMessage(err)}`, 'error');
        return;
      }
    }
    forgetRider(eventId);
    navigate(`/join/${encodeURIComponent(stored.inviteToken)}`, { replace: true });
  };

  const snapshot = useMemo(() => ageSnapshot(status?.snapshot ?? null, status?.lastSnapshotAt, now),
    [status?.snapshot, status?.lastSnapshotAt, now]);
  const rows = useMemo(() => riderRows(snapshot, stored.rider.id), [snapshot, stored.rider.id]);
  const selfRow = rows.find((r) => r.isSelf) ?? null;
  const selfRider = selfRow?.rider ?? stored.rider;
  const riderCred = useMemo(() => ({ kind: 'rider' as const, token: riderToken }), [riderToken]);
  const trafficSlot = useEventTraffic({
    eventId,
    enabled: Boolean(route && route.points.length >= 2),
    cred: riderCred,
    subscribeWs: subscribeTrafficWs,
    reconnectSeq: chatWsSeq,
  });
  const roadAlertsScope = useMemo(
    () =>
      route && route.points.length >= 2
        ? { kind: 'event' as const, eventId, cred: riderCred }
        : null,
    [route, eventId, riderCred],
  );
  const roadAlertsSlot = useRoadAlerts(roadAlertsScope);
  const rideEventWindow = useMemo(
    () => ({ startsAt: event.startsAt, endsAt: event.endsAt }),
    [event.startsAt, event.endsAt],
  );
  const photoViewer = useMemo(() => ({ kind: 'rider' as const, riderId: selfRider.id }), [selfRider.id]);
  const selfPos = useMemo(() => selfRow?.state
    ? { lat: selfRow.state.lat, lng: selfRow.state.lng } : null, [selfRow]);
  const followedRider = useMemo<FollowedRiderTarget | null>(() => {
    if (!cctvRiderId) return null;
    if (cctvRiderId === selfRider.id) {
      return { riderId: selfRider.id, name: selfRider.name, pos: selfPos };
    }
    const row = rows.find((r) => r.rider.id === cctvRiderId);
    if (!row) return null;
    return {
      riderId: row.rider.id,
      name: row.rider.name,
      pos: row.state ? { lat: row.state.lat, lng: row.state.lng } : null,
    };
  }, [cctvRiderId, selfRider.id, selfRider.name, selfPos, rows]);
  const nearbyCctv = useNearbyCctv(eventId, riderCred, followedRider);
  const mapOverlayInsets = useMemo(
    () => (overlayMode ? { top: topInsetPx, bottom: bottomInsetPx } : undefined),
    [overlayMode, topInsetPx, bottomInsetPx],
  );

  if (linkExpired || status?.fatal === 'link_expired') {
    return (
      <main className="rd-page">
        <Notice tone="error" title={LINK_EXPIRED_TITLE}>
          <p>{LINK_EXPIRED_BODY}</p>
        </Notice>
      </main>
    );
  }

  if (!status) {
    return (
      <main className="rd-center">
        <Spinner label="載入中" />
      </main>
    );
  }

  if (status.fatal) {
    return (
      <main className="rd-page">
        <Notice tone="error" title={status.fatal === 'unauthorized' ? '這支手機的加入資料已失效' : '找不到這個活動'}>
          <p>
            {status.fatal === 'unauthorized'
              ? '主辦人可能把你從活動移除了。已停止定位，請重新從邀請連結加入。'
              : '活動可能已被主辦人刪除。已停止定位。'}
          </p>
        </Notice>
        {status.fatal === 'unauthorized' ? (
          <Button
            variant="primary"
            className="rd-big rd-mt"
            onClick={() => {
              forgetRider(eventId);
              navigate(`/join/${encodeURIComponent(stored.inviteToken)}`);
            }}
          >
            重新加入
          </Button>
        ) : null}
      </main>
    );
  }

  const finishBar = status.phase !== 'ended' && !status.finished
    ? <FinishRideBar eventId={eventId} riderToken={riderToken} device={device} onFinished={onFinished} />
    : null;
  const st = selfRow?.state ?? null;
  const signal = status.phase === 'open' && !status.finished ? selfRow?.signal : null;
  const label = signal && device !== 'web' ? { text: signal, tone: 'warn' as const }
    : statusLabel(status, device, !!st?.online);
  const rankingMode: RankingMode = snapshot?.rankingMode ?? 'route';
  const isFree = rankingMode === 'free';
  const speedKph = signal ? null : (st?.speedKph ?? null);
  const distance = isFree ? st?.riddenM : st && routeProgress(st);
  const ranked = rows.filter((r) => r.state?.rank != null).length;
  const canResumeRide = eventStatusAt(event.startsAt, status.endsAt, now) === 'live';
  const stageStyle: CSSProperties | undefined = overlayMode
    ? ({
        '--rd-top-inset': `${topInsetPx}px`,
        '--rd-bottom-inset': `${bottomInsetPx}px`,
      } as CSSProperties)
    : undefined;

  return (
    <main className="rd-ride" data-fullscreen={mapFullscreen ? 'true' : undefined}>
      <RideStatusBar
        className="rd-statusbar rd-statusbar-page"
        label={label}
        status={status}
        selfLastSeenAt={selfRow?.state?.lastSeenAt ?? null}
        eventTitle={event.title}
        now={now}
      />

      <div className="rd-layout">
        <div className="rd-main">
          <div
            className="rd-hero-stage"
            data-overlay={overlayMode ? 'true' : undefined}
            data-fullscreen={mapFullscreen ? 'true' : undefined}
            style={stageStyle}
          >
            <div className="rd-hero-inner">
              <div ref={topOverlayRef} className="rd-top-overlay">
                <RideStatusBar
                  className="rd-statusbar rd-statusbar-overlay"
                  label={label}
                  status={status}
                  selfLastSeenAt={selfRow?.state?.lastSeenAt ?? null}
                  eventTitle={event.title}
                  now={now}
                />

                {showPrivacyTip && status.phase !== 'ended' && !mapFullscreen && (
                  <div className="rd-home-tip" role="status">
                    <strong>建議設定住家隱私區</strong>
                    <Button size="sm" onClick={() => {
                      setShowPrivacyTip(false);
                      document.getElementById('rider-privacy')?.scrollIntoView({ block: 'center' });
                    }}>前往設定</Button>
                    <Button size="sm" variant="ghost" aria-label="關閉隱私提醒" onClick={() => setShowPrivacyTip(false)}>✕</Button>
                  </div>
                )}
                {status.phase !== 'ended' ? (
                  <section className="rd-metrics" aria-label="我的狀態">
                    <Metric label="速度" value={speedKph != null ? speedKph.toFixed(1) : '—'} unit="km/h" />
                    <Metric
                      label={isFree ? '已騎' : offRouteText(st) ? '最後里程' : '里程'}
                      value={distance != null ? (distance / 1000).toFixed(1) : '—'}
                      unit={distance != null ? 'km' : !isFree && st ? '不在路線上' : ''}
                    />
                    <Metric label="名次" value={st?.rank != null ? String(st.rank) : '—'} unit={st?.rank != null ? `/ ${ranked}` : ''} />
                    <Metric label="集團" value={selfRow?.groupLabel ?? '—'} small />
                  </section>
                ) : null}

                {offRouteText(st) && <div className="rd-position-note">{offRouteText(st)}</div>}
                {finishBar}

                {status.phase !== 'ended' && !status.finished && (
                  <LegacyDeviceNotice device={device} eventId={eventId} />
                )}
                <RideNotices
                  status={status}
                  event={event}
                  now={now}
                  device={device}
                  selfOnline={Boolean(st?.online && !signal)}
                  eventId={eventId}
                  canResumeRide={canResumeRide}
                  finishBusy={finishBusy}
                  onResumeRide={() => void handleResumeRide()}
                />
              </div>

              <div className="rd-map-stage">
                <RideMap
                  trailSource={{ eventId, cred: riderCred, snapshot, ended: status.phase === 'ended' }}
                  route={route}
                  rows={rows}
                  selfId={selfRider.id}
                  selfColor={selfRider.color}
                  selfFix={null}
                  region={event.region}
                  focus={focus}
                  traffic={trafficSlot.data}
                  roadAlerts={roadAlertsSlot.data}
                  eventWindow={rideEventWindow}
                  overlayInsets={mapOverlayInsets}
                  onFullscreenChange={setMapFullscreen}
                  onFocusSelf={() => {
                    setCctvRiderId((prev) => (prev !== null ? selfRider.id : prev));
                    setCctvCollapsed(false);
                  }}
                />
                <MechanicalAlertBanner
                  message={mechAlert}
                  onFocusRider={focusRiderOnMap}
                  onDismiss={() => setMechAlert(null)}
                />
              </div>

              <RiderChatSection
                eventId={eventId}
                cred={riderCred}
                event={event}
                now={now}
                selfRiderId={selfRider.id}
                riders={snapshot?.riders ?? [selfRider]}
                phase={status.phase}
                selfState={st}
                subscribeWs={subscribeChatWs}
                reconnectSeq={chatWsSeq}
                onFocusRider={focusRiderOnMap}
                onMechanicalAlert={setMechAlert}
                overlay={overlayMode}
                containerRef={chatOverlayRef}
              />
            </div>
          </div>

          {followedRider ? (
            <div className="rd-cctv-wrap">
              <NearbyCctvPanel
                riderId={followedRider.riderId}
                riderName={followedRider.name}
                hasPosition={followedRider.pos !== null}
                state={nearbyCctv}
                variant="card"
                collapsible
                collapsed={cctvCollapsed}
                onToggleCollapsed={() => setCctvCollapsed((c) => !c)}
                onClose={() => setCctvRiderId(null)}
                onRetry={nearbyCctv.retry}
              />
            </div>
          ) : null}
          {route ? (
            <p className="rd-hint rd-pad">
              <Link href={`/ride/${encodeURIComponent(eventId)}/preview`}>3D 路線預覽</Link>
            </p>
          ) : null}
          {routeError ? <p className="rd-hint rd-pad">路線載入失敗：{routeError}</p> : null}
          {!route && !routeError ? <p className="rd-hint rd-pad">這個活動沒有設定路線，地圖只顯示車友位置。</p> : null}
        </div>

        <aside className="rd-side">
          <DeviceChoice
            eventId={eventId}
            value={device}
            pairingCode={stored.pairingCode}
            onChange={(d) => {
              saveDevice(eventId, d);
              setDevice(d);
            }}
          />
          {!mapFullscreen && finishBar}
          <RiderList rows={rows} rankingMode={rankingMode} onPick={focusRiderOnMap} />
          {now >= event.startsAt ? (
            <RecapPhotosSection
              eventId={eventId}
              cred={riderCred}
              viewer={photoViewer}
              event={event}
              route={route}
              fallbackCenter={selfPos}
              variant="rider"
            />
          ) : null}
          <Settings
            onZoneCount={onZoneCount}
            stored={stored}
            event={event}
            route={route}
            rider={selfRider}
            currentPos={selfPos}
            ended={status.phase === 'ended'}
            leaving={leaving}
            sendPrivacyWs={(patch) => sessionRef.current?.setPrivacy(patch) ?? false}
            onRiderChange={applySelfRider}
            onLeave={() => void handleLeave()}
          />
        </aside>
      </div>
    </main>
  );
}

function RideStatusBar({
  className,
  label,
  status,
  selfLastSeenAt,
  eventTitle,
  now,
}: {
  className: string;
  label: { text: string; tone: StatusTone };
  status: RideStatus;
  selfLastSeenAt: number | null;
  eventTitle: string;
  now: number;
}) {
  return (
    <header className={className} data-tone={label.tone}>
      <span className="rd-status">
        <span className="rd-dot" aria-hidden />
        {label.text}
      </span>
      <span className="rd-status-right">
        <span className="rd-status-meta">
          {status.phase === 'open' && !status.finished ? (
            <span>最後位置 {agoText(selfLastSeenAt, now)}</span>
          ) : (
            <span className="rd-ellipsis">{eventTitle}</span>
          )}
        </span>
      </span>
    </header>
  );
}

function Metric({ label, value, unit, small }: { label: string; value: string; unit?: string; small?: boolean }) {
  return (
    <div className="rd-metric">
      <span className="rd-metric-label">{label}</span>
      <span className="rd-metric-reading">
        <span className={small ? 'rd-metric-value rd-metric-small' : 'rd-metric-value'}>{value}</span>
        {unit ? <span className="rd-metric-unit">{unit}</span> : null}
      </span>
    </div>
  );
}

// ───────────────────────── 提示 ─────────────────────────

function RideNotices({
  status,
  event,
  now,
  device,
  selfOnline,
  eventId,
  canResumeRide,
  finishBusy,
  onResumeRide,
}: {
  status: RideStatus;
  event: RideEvent;
  now: number;
  device: RiderDevice;
  selfOnline: boolean;
  eventId: string;
  canResumeRide: boolean;
  finishBusy: boolean;
  onResumeRide: () => void;
}) {
  if (status.phase === 'ended') {
    return (
      <div className="rd-notices">
        <Notice title={device === 'traccar' ? '活動已結束' : '活動已結束，已停止定位'}>
          {device === 'traccar' ? (
            <p>{TRACCAR_STOP_REMINDER}，不然手機會繼續定位耗電（伺服器已不再接收）。謝謝參加。</p>
          ) : (
            <p>這支手機不會再回報位置，可以關掉這個頁面了。謝謝參加。</p>
          )}
          <p className="rd-mt">
            <Link href={`/ride/${encodeURIComponent(eventId)}/recap`} className="ui-btn ui-btn-primary ui-btn-sm">
              看回顧
            </Link>
          </p>
        </Notice>
      </div>
    );
  }
  if (status.finished) {
    return (
      <div className="rd-notices">
        <Notice title="已完成約騎，伺服器已停止接收位置">
          <p>
            已記錄的位置與成績都會保留，你可以繼續看車友戰況。
            {device !== 'web' ? <strong> {stopReminder(device)}。</strong> : null}
          </p>
          <div className="rd-row rd-mt">
            <Button
              variant="primary"
              size="sm"
              busy={finishBusy}
              disabled={!canResumeRide}
              onClick={onResumeRide}
            >
              繼續騎
            </Button>
            {!canResumeRide ? <span className="rd-hint">活動開始後才能按「繼續騎」</span> : null}
          </div>
        </Notice>
      </div>
    );
  }
  if (status.phase === 'waiting') {
    return (
      <div className="rd-notices">
        <div className="rd-countdown">
          <span className="rd-hint">開始回報位置還有</span>
          <strong>{formatCountdown(opensAt(event) - now)}</strong>
          <span className="rd-hint">
            {formatEventTime(event.startsAt, event.endsAt)} 出發，開始前 30 分鐘才開始接收位置。
          </span>
        </div>
      </div>
    );
  }

  if (device === 'web') return null;
  return (
    <div className="rd-notices">
      <ExternalNotice device={device} eventId={eventId} selfOnline={selfOnline} />
    </div>
  );
}

function ExternalNotice({
  device,
  eventId,
  selfOnline,
}: {
  device: RiderDevice;
  eventId: string;
  selfOnline: boolean;
}) {
  if (device === 'traccar') {
    if (!selfOnline) {
      return (
        <Notice title={TRACCAR_OPEN_REMINDER}>
          <p>現在已進入開騎前 30 分鐘，請到 Traccar Client 打開「持續追蹤」。這個頁面只看戰況，不會用手機網頁定位。</p>
          <p className="rd-mt">
            <Link href={`/ride/${encodeURIComponent(eventId)}/traccar`}>打開設定教學，確認有沒有收到位置</Link>
          </p>
        </Notice>
      );
    }
    return (
      <Notice title="用 Traccar Client 回報位置">
        <p>這個頁面只看戰況，不會用手機網頁定位。請確認 Traccar Client 已設定好、「持續追蹤」是開著的。</p>
        <p className="rd-mt">
          <Link href={`/ride/${encodeURIComponent(eventId)}/traccar`}>打開設定教學，確認有沒有收到位置</Link>
        </p>
      </Notice>
    );
  }
  if (device === 'garmin') {
    return (
      <Notice title="用 Garmin 車錶回報位置">
        <p>這個頁面只看戰況，不會用手機網頁定位。騎車時手機要帶著、藍牙開著，Garmin Connect App 不要關。</p>
      </Notice>
    );
  }
  return (
    <Notice title="用 Karoo 回報位置">
      <p>這個頁面只看戰況，不會用手機網頁定位。位置由 Karoo 車錶回報。</p>
    </Notice>
  );
}

// ───────────────────────── 車友列表 ─────────────────────────

function RiderList({
  rows,
  rankingMode,
  onPick,
}: {
  rows: ReturnType<typeof riderRows>;
  rankingMode: RankingMode;
  onPick: (riderId: string) => void;
}) {
  return (
    <section className="rd-section rd-list-section">
      <h2 className="rd-list-title">
        <span>
          車友 {rows.length} 人
          <span className="rd-muted rd-normal">・在線 {rows.filter((r) => r.state?.online).length}</span>
        </span>
        {rankingMode === 'free' ? <span className="rd-tag">自由騎</span> : null}
      </h2>
      {rows.length === 0 ? (
        <p className="rd-hint">還沒有車友資料。</p>
      ) : (
        <ol className="rd-riders">
          {rows.map(({ rider, state, groupLabel, isSelf, signal }) => (
            <li key={rider.id}>
              <button
                type="button"
                className="rd-rider"
                data-self={isSelf || undefined}
                data-online={state?.online && !state?.trackingPaused ? 'true' : 'false'}
                data-paused={state?.trackingPaused ? 'true' : undefined}
                disabled={!state}
                onClick={() => onPick(rider.id)}
              >
                <span className="rd-rank">{state?.rank ?? '–'}</span>
                <RiderBadge name={rider.name} color={rider.color} size={36} className="rd-rider-avatar" />
                <span className="rd-rider-main">
                  <span className="rd-rider-name">
                    {rider.name}
                    {isSelf ? <span className="rd-tag">我</span> : null}
                    {rider.finishedAt != null ? <span className="rd-tag rd-tag-done">已完成</span> : null}
                    {state?.trackingPaused ? <span className="rd-tag rd-tag-warn">暫停追蹤</span> : null}
                  </span>
                  <span className="rd-rider-meta">
                    {!state ? (
                      '尚未回報位置'
                    ) : (
                      <>
                        {rider.finishedAt != null ? null : state.trackingPaused ? (
                          <span>暫停追蹤</span>
                        ) : signal ? (
                          <span>{signal} · — km/h · — W · — bpm</span>
                        ) : state.online ? null : (
                          <span>離線</span>
                        )}
                        <span>
                          {offRouteText(state) ?? (rankingMode === 'free'
                            ? state.riddenM != null
                              ? `已騎 ${(state.riddenM / 1000).toFixed(1)} km`
                              : '—'
                            : state.routeDistM != null
                              ? formatKm(state.routeDistM)
                              : '不在路線上')}
                        </span>
                        {state.speedKph != null ? <span>{state.speedKph.toFixed(1)} km/h</span> : null}
                        {state.hrBpm != null ? <span>{state.hrBpm} bpm</span> : null}
                        {state.powerW != null ? (
                          <span>
                            {state.powerW} W{state.powerEstimated ? '（估）' : ''}
                          </span>
                        ) : null}
                        {groupLabel ? <span>{groupLabel}</span> : null}
                      </>
                    )}
                  </span>
                </span>
                <span className="rd-swatch" style={{ background: rider.color, opacity: state?.online ? 1 : 0.4 }} aria-hidden />
              </button>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

// ───────────────────────── 設定 ─────────────────────────

function toProfileDraft(rider: Rider): ProfileDraft {
  return {
    name: rider.name,
    height: rider.heightCm != null ? String(rider.heightCm) : '',
    weight: String(rider.weightKg),
    ftp: String(Math.round(rider.ftpW)),
  };
}

function Settings({
  onZoneCount,
  stored,
  event,
  route,
  rider,
  currentPos,
  ended,
  leaving,
  sendPrivacyWs,
  onRiderChange,
  onLeave,
}: {
  stored: StoredRider;
  event: RideEvent;
  route: Route | null;
  rider: Rider;
  currentPos: LatLng | null;
  ended: boolean;
  leaving: boolean;
  onZoneCount: (count: number) => void;
  sendPrivacyWs: (patch: { shareHeartRate?: boolean; sharePower?: boolean }) => boolean;
  onRiderChange: (rider: StoredRider['rider'], extra?: { hasRecoveryPassword?: boolean }) => void;
  onLeave: () => void;
}) {
  // 舊版 localStorage 資料可能還沒有分開欄位，退回 shareMetrics
  const serverHr = rider.shareHeartRate ?? rider.shareMetrics;
  const serverPower = rider.sharePower ?? rider.shareMetrics;
  const [pendingHr, setPendingHr] = useState<boolean | null>(null);
  const [pendingPower, setPendingPower] = useState<boolean | null>(null);
  const [busyHr, setBusyHr] = useState(false);
  const [busyPower, setBusyPower] = useState(false);

  const [draft, setDraft] = useState<ProfileDraft>(() => toProfileDraft(rider));
  const [dirty, setDirty] = useState(false);
  const [triedProfile, setTriedProfile] = useState(false);
  const [busyProfile, setBusyProfile] = useState(false);
  const [profileError, setProfileError] = useState<string | null>(null);

  const [recoveryPassword, setRecoveryPassword] = useState('');
  const [showRecoveryPassword, setShowRecoveryPassword] = useState(false);
  const [triedRecovery, setTriedRecovery] = useState(false);
  const [busyRecovery, setBusyRecovery] = useState(false);
  const [recoveryError, setRecoveryError] = useState<string | null>(null);
  const hasRecoveryPassword = Boolean(stored.hasRecoveryPassword);

  useEffect(() => {
    if (!dirty) setDraft(toProfileDraft(rider));
  }, [rider.name, rider.heightCm, rider.weightKg, rider.ftpW, dirty]);

  useEffect(() => {
    if (pendingHr !== null && serverHr === pendingHr) setPendingHr(null);
  }, [serverHr, pendingHr]);

  useEffect(() => {
    if (pendingPower !== null && serverPower === pendingPower) setPendingPower(null);
  }, [serverPower, pendingPower]);

  const shownHr = pendingHr ?? serverHr;
  const shownPower = pendingPower ?? serverPower;

  const toggleHr = async (next: boolean) => {
    setPendingHr(next);
    if (sendPrivacyWs({ shareHeartRate: next })) {
      toast(next ? '已公開心率' : '已關閉公開心率', 'ok');
      return;
    }
    setBusyHr(true);
    try {
      const updated = await riderApi.updateSettings(stored.eventId, stored.riderToken, { shareHeartRate: next });
      onRiderChange(updated);
      toast(updated.shareHeartRate ? '已公開心率' : '已關閉公開心率', 'ok');
    } catch (err) {
      toast(`設定沒有改成功：${errorMessage(err)}`, 'error');
    } finally {
      setBusyHr(false);
      setPendingHr(null);
    }
  };

  const togglePower = async (next: boolean) => {
    setPendingPower(next);
    if (sendPrivacyWs({ sharePower: next })) {
      toast(next ? '已公開功率' : '已關閉公開功率', 'ok');
      return;
    }
    setBusyPower(true);
    try {
      const updated = await riderApi.updateSettings(stored.eventId, stored.riderToken, { sharePower: next });
      onRiderChange(updated);
      toast(updated.sharePower ? '已公開功率' : '已關閉公開功率', 'ok');
    } catch (err) {
      toast(`設定沒有改成功：${errorMessage(err)}`, 'error');
    } finally {
      setBusyPower(false);
      setPendingPower(null);
    }
  };

  const validation = validateProfileDraft(draft);
  const unchanged =
    validation.ok &&
    validation.patch.name === rider.name &&
    validation.patch.heightCm === rider.heightCm &&
    validation.patch.weightKg === rider.weightKg &&
    validation.patch.ftpW === Math.round(rider.ftpW);

  const saveProfile = async (e: FormEvent) => {
    e.preventDefault();
    setTriedProfile(true);
    if (!validation.ok) return;
    if (unchanged) {
      setDirty(false);
      return;
    }
    setBusyProfile(true);
    setProfileError(null);
    try {
      const updated = await riderApi.updateSettings(stored.eventId, stored.riderToken, validation.patch);
      onRiderChange(updated);
      setDraft(toProfileDraft(updated));
      setDirty(false);
      setTriedProfile(false);
      toast('已更新我的資料', 'ok');
    } catch (err) {
      const msg =
        err instanceof ApiRequestError && err.code === 'name_taken'
          ? '這個名字已經有人用了，請換一個名字。'
          : errorMessage(err);
      setProfileError(msg);
      toast(`儲存失敗：${msg}`, 'error');
    } finally {
      setBusyProfile(false);
    }
  };

  const updateDraft = (patch: Partial<ProfileDraft>) => {
    setDirty(true);
    setProfileError(null);
    setDraft((prev) => ({ ...prev, ...patch }));
  };

  const recoveryProblem = validateRecoveryPassword(recoveryPassword);
  const saveRecoveryPassword = async (e: FormEvent) => {
    e.preventDefault();
    setTriedRecovery(true);
    setRecoveryError(null);
    if (recoveryProblem !== null) return;
    setBusyRecovery(true);
    try {
      const updated = await riderApi.updateSettings(stored.eventId, stored.riderToken, { recoveryPassword });
      onRiderChange(updated, { hasRecoveryPassword: true });
      setRecoveryPassword('');
      setShowRecoveryPassword(false);
      setTriedRecovery(false);
      toast(hasRecoveryPassword ? '已更換取回密碼' : '已設定取回密碼', 'ok');
    } catch (err) {
      const msg = errorMessage(err);
      setRecoveryError(msg);
      toast(`設定失敗：${msg}`, 'error');
    } finally {
      setBusyRecovery(false);
    }
  };

  const meParts = [
    rider.name,
    rider.heightCm != null ? `${rider.heightCm} cm` : null,
    rider.weightKg != null ? `${rider.weightKg} kg` : null,
    `FTP ${rider.ftpW} W`,
  ].filter(Boolean);

  return (
    <section className="rd-section">
      <h2>設定</h2>
      <label className="rd-switch-row">
        <span>
          <strong>公開心率</strong>
          <span className="rd-hint">關閉後只有你自己看得到。</span>
        </span>
        <input
          type="checkbox"
          role="switch"
          aria-checked={shownHr}
          className="rd-switch"
          checked={shownHr}
          disabled={busyHr || ended}
          aria-busy={busyHr || undefined}
          onChange={(e) => void toggleHr(e.target.checked)}
        />
      </label>
      <label className="rd-switch-row rd-switch-divider">
        <span>
          <strong>公開功率</strong>
          <span className="rd-hint">包含估算功率與 W/kg。關閉後只有你自己看得到。</span>
        </span>
        <input
          type="checkbox"
          role="switch"
          aria-checked={shownPower}
          className="rd-switch"
          checked={shownPower}
          disabled={busyPower || ended}
          aria-busy={busyPower || undefined}
          onChange={(e) => void togglePower(e.target.checked)}
        />
      </label>

      <PrivacyZonesSection
        onZoneCount={onZoneCount}
        eventId={stored.eventId}
        riderToken={stored.riderToken}
        event={event}
        route={route}
        currentPos={currentPos}
      />

      <form className="rd-profile" onSubmit={(e) => void saveProfile(e)} noValidate>
        <h3 className="rd-profile-head">我的資料</h3>
        <Field label="名字">
          <TextInput
            value={draft.name}
            maxLength={24}
            placeholder="車友會看到的名字"
            aria-invalid={triedProfile && validation.nameBad}
            onChange={(e) => updateDraft({ name: e.target.value })}
          />
        </Field>
        <div className="rd-three">
          <Field label="身高（cm）">
            <TextInput
              inputMode="decimal"
              value={draft.height}
              placeholder="選填"
              aria-invalid={triedProfile && validation.heightBad}
              onChange={(e) => updateDraft({ height: e.target.value })}
            />
          </Field>
          <Field label="體重（kg）">
            <TextInput
              inputMode="decimal"
              value={draft.weight}
              placeholder="30–200"
              aria-invalid={triedProfile && validation.weightBad}
              onChange={(e) => updateDraft({ weight: e.target.value })}
            />
          </Field>
          <Field label="FTP（W）">
            <TextInput
              inputMode="numeric"
              value={draft.ftp}
              placeholder="50–600"
              aria-invalid={triedProfile && validation.ftpBad}
              onChange={(e) => updateDraft({ ftp: e.target.value })}
            />
          </Field>
        </div>
        {triedProfile && !validation.ok ? (
          <p className="rd-error-text">請檢查：{validation.problems.join('、')}</p>
        ) : null}
        {profileError ? <p className="rd-error-text">{profileError}</p> : null}
        <div className="rd-profile-actions">
          <Button type="submit" size="sm" variant={dirty && !unchanged ? 'primary' : 'default'} busy={busyProfile} disabled={!dirty || unchanged}>
            儲存資料
          </Button>
        </div>
      </form>

      <form className="rd-profile" onSubmit={(e) => void saveRecoveryPassword(e)} noValidate>
        <div className="rd-recovery-head">
          <h3 className="rd-profile-head">取回密碼</h3>
          {!hasRecoveryPassword ? <span className="rd-tag rd-tag-warn">未設定</span> : null}
        </div>
        {!hasRecoveryPassword ? (
          <Notice title="設定取回密碼">
            <p>
              你還沒設定取回密碼。設定後，關掉網頁或換手機都可以用名字和這組密碼取回身分與配對碼。
              <strong>請不要用你平常的密碼</strong>，設一組就算外洩也沒關係的。
            </p>
          </Notice>
        ) : (
          <p className="rd-hint">已設定取回密碼。需要時可以在下方更換（請不要用你平常的密碼）。</p>
        )}
        <Field label={hasRecoveryPassword ? '新取回密碼' : '取回密碼'}>
          <div className="rd-pw-row">
            <TextInput
              type={showRecoveryPassword ? 'text' : 'password'}
              value={recoveryPassword}
              minLength={4}
              maxLength={64}
              autoComplete="new-password"
              placeholder="至少 4 個字"
              aria-invalid={triedRecovery && recoveryProblem !== null}
              onChange={(e) => {
                setRecoveryPassword(e.target.value);
                setRecoveryError(null);
              }}
            />
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="rd-pw-toggle"
              aria-label={showRecoveryPassword ? '隱藏取回密碼' : '顯示取回密碼'}
              onClick={() => setShowRecoveryPassword((v) => !v)}
            >
              {showRecoveryPassword ? '隱藏' : '顯示'}
            </Button>
          </div>
        </Field>
        {triedRecovery && recoveryProblem !== null ? <p className="rd-error-text">{recoveryProblem}</p> : null}
        {recoveryError ? <p className="rd-error-text">{recoveryError}</p> : null}
        <div className="rd-profile-actions">
          <Button
            type="submit"
            size="sm"
            variant={!hasRecoveryPassword || recoveryPassword.length > 0 ? 'primary' : 'default'}
            busy={busyRecovery}
            disabled={recoveryPassword.length === 0}
          >
            {hasRecoveryPassword ? '更換取回密碼' : '設定取回密碼'}
          </Button>
        </div>
      </form>

      <details className="rd-details">
        <summary>Karoo 配對碼</summary>
        <p className="rd-pair-code rd-pair-small">{stored.pairingCode}</p>
        <p className="rd-hint">
          打開 Karoo 上的約騎擴充 →（上一場還在就按「配對新活動」）→ 輸入這組碼，車錶就會以你的身分回報，帶上心率與功率。
        </p>
      </details>

      <details className="rd-details">
        <summary>活動資訊</summary>
        <dl className="rd-dl">
          <dt>活動</dt>
          <dd>{event.title}</dd>
          <dt>時間</dt>
          <dd>{formatEventTime(event.startsAt, event.endsAt)}</dd>
          {event.meetingPoint ? (
            <>
              <dt>集合</dt>
              <dd>{event.meetingPoint}</dd>
            </>
          ) : null}
          <dt>我</dt>
          <dd>{meParts.join('・')}</dd>
        </dl>
        {event.description ? <p className="rd-desc">{event.description}</p> : null}
      </details>

      <details className="rd-details rd-leave-details">
        <summary>進階：退出活動（會刪除紀錄）</summary>
        <p className="rd-hint">
          退出會刪除你在這場活動的位置紀錄與成績；如果只是騎完了，請用上方的「完成約騎」。
        </p>
        <div className="rd-mt">
          <Button variant="danger" size="sm" className="rd-leave-btn" busy={leaving} onClick={onLeave}>
            退出活動並刪除紀錄
          </Button>
        </div>
      </details>
    </section>
  );
}
