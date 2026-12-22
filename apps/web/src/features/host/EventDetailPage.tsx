import { useEffect, useMemo, useState } from 'react';
import {
  eventStatusAt,
  RECAP_PHOTOS_PER_RIDER_MAX,
  type HostRider,
  type RideEvent,
  type RoomSnapshot,
  type Route,
  type RouteSummary,
} from '@cgel/shared';
import { Link, navigate, useParams } from '../../router.js';
import { Button, confirmDialog, Notice, Panel, Spinner, toast } from '../../ui/index.js';
import type { RoadAlertsScope } from '../map-data/api.js';
import { HostRoadAlertsSection } from './HostRoadAlertsSection.js';
import { useRoadAlerts } from '../map-data/useRoadAlerts.js';
import '../map-data/mapData.css';
import { RecapPhotosSection } from '../recap/photos/index.js';
import { isRecapVideoVisible, RecapVideoHostPanel, useRecapVideoFlag } from '../recap/video/index.js';
import { routesApi } from '../route-planner/api.js';
import { ApiRequestError, errorMessage, hostApi } from './api.js';
import {
  EXTEND_30_MIN_MS,
  EXTEND_60_MIN_MS,
  EXTEND_REMINDER_TITLE,
  shouldRemindExtendEvent,
} from './eventExtend.js';
import { routeSummaryText } from './format.js';
import { HostChatPanel } from './HostChatPanel.js';
import { HostShell } from './HostShell.js';
import { LeaderTrackingPanel } from './LeaderTrackingPanel.js';
import { formatRiderCapSummary, RidersPanel } from './RidersPanel.js';
import { redirectIfUnauthorized } from './session.js';
import { ShareLinks } from './ShareLinks.js';
import { SimulatorPanel } from './SimulatorPanel.js';
import { formatEventTime, STATUS_LABELS } from './time.js';

const HOST_PHOTO_CRED = { kind: 'host' as const };
const HOST_PHOTO_VIEWER = { kind: 'host' as const };

type State =
  | { kind: 'loading' }
  | { kind: 'error'; message: string }
  | { kind: 'ready'; event: RideEvent; route: RouteSummary | null | 'missing'; fullRoute: Route | null };

function EventDetail() {
  const { eventId } = useParams<{ eventId: string }>();
  const [state, setState] = useState<State>({ kind: 'loading' });
  const [riders, setRiders] = useState<HostRider[]>([]);
  const [ridersLoaded, setRidersLoaded] = useState(false);
  const [snapshot, setSnapshot] = useState<RoomSnapshot | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [clockOffset, setClockOffset] = useState(0);
  const [deleting, setDeleting] = useState(false);
  const [finishing, setFinishing] = useState(false);
  const [extending, setExtending] = useState<'30m' | '60m' | null>(null);
  const [trashing, setTrashing] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const recapVideoVisible = isRecapVideoVisible(useRecapVideoFlag());

  useEffect(() => {
    let alive = true;
    setRidersLoaded(false);
    (async () => {
      const event = await hostApi.event(eventId);
      let route: RouteSummary | null | 'missing' = null;
      let fullRoute: Route | null = null;
      if (event.routeId) {
        // 列表不含路線點，比取整條路線輕
        route = (await routesApi.list()).find((r) => r.id === event.routeId) ?? 'missing';
        if (route !== 'missing') {
          fullRoute = await routesApi.get(event.routeId).catch(() => null);
        }
      }
      if (alive) {
        setState({ kind: 'ready', event, route, fullRoute });
        document.title = `${event.title} · CycleEagleEye`;
      }
    })().catch((err) => {
      if (!alive || redirectIfUnauthorized(err)) return;
      const notFound = err instanceof ApiRequestError && err.status === 404;
      setState({ kind: 'error', message: notFound ? '找不到這個活動，可能已被刪除。' : errorMessage(err) });
    });
    return () => {
      alive = false;
    };
  }, [eventId]);

  const readyEvent = state.kind === 'ready' ? state.event : null;
  const readyRouteId = state.kind === 'ready' && state.route && state.route !== 'missing' ? state.route.id : null;
  const roadAlertsScope = useMemo<RoadAlertsScope | null>(
    () => (readyRouteId ? { kind: 'route', routeId: readyRouteId } : null),
    [readyRouteId],
  );
  const roadAlerts = useRoadAlerts(roadAlertsScope);
  const eventWindow = useMemo(
    () => (readyEvent ? { startsAt: readyEvent.startsAt, endsAt: readyEvent.endsAt } : null),
    [readyEvent?.startsAt, readyEvent?.endsAt],
  );
  const refNow = now + clockOffset;
  const effectiveStatus = readyEvent
    ? readyEvent.status === 'ended' || snapshot?.status === 'ended'
      ? 'ended'
      : eventStatusAt(readyEvent.startsAt, readyEvent.endsAt, refNow)
    : null;

  useEffect(() => {
    if (!readyEvent || readyEvent.trashedAt != null || effectiveStatus === 'ended') return;
    let alive = true;
    const pollSnapshot = () => {
      if (effectiveStatus !== 'live' || document.visibilityState !== 'visible') return;
      hostApi
        .snapshot(eventId)
        .then((snap) => {
          if (!alive) return;
          setSnapshot(snap);
          setClockOffset(snap.serverTime - Date.now());
          setNow(Date.now());
        })
        .catch((err) => {
          redirectIfUnauthorized(err);
        });
    };
    pollSnapshot();
    const timer = window.setInterval(() => {
      setNow(Date.now());
      pollSnapshot();
    }, 5000);
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        setNow(Date.now());
        pollSnapshot();
      }
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      alive = false;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [eventId, readyEvent?.id, readyEvent?.trashedAt, effectiveStatus]);

  if (state.kind === 'loading') {
    return (
      <main className="host-page">
        <div className="ui-empty">
          <Spinner label="載入中" />
        </div>
      </main>
    );
  }
  if (state.kind === 'error') {
    return (
      <main className="host-page">
        <Link href="/host/events" className="host-back">
          ← 活動
        </Link>
        <Notice tone="error" title="無法載入活動">
          <p>{state.message}</p>
        </Notice>
      </main>
    );
  }

  const { event, route, fullRoute } = state;
  const isTrashed = event.trashedAt != null;
  const displayStatus = effectiveStatus ?? event.status;
  const remindExtend = shouldRemindExtendEvent({ event, snapshot, riders, now: refNow });

  const extendEvent = async (deltaMs: number, key: '30m' | '60m', okMessage: string) => {
    setExtending(key);
    try {
      const updated = await hostApi.updateEvent(event.id, { endsAt: event.endsAt + deltaMs });
      setState((prev) => (prev.kind === 'ready' ? { ...prev, event: updated } : prev));
      toast(okMessage, 'ok');
    } catch (err) {
      if (!redirectIfUnauthorized(err)) toast(`延長活動失敗：${errorMessage(err)}`, 'error');
    } finally {
      setExtending(null);
    }
  };

  const finish = async () => {
    const ok = await confirmDialog({
      title: '完成活動？',
      message: '活動會立刻結束，車手停止回報位置。資料都會保留。',
      confirmLabel: '完成活動',
    });
    if (!ok) return;
    setFinishing(true);
    try {
      const updated = await hostApi.finishEvent(event.id);
      setState((prev) => (prev.kind === 'ready' ? { ...prev, event: updated } : prev));
      toast('活動已結束', 'ok');
    } catch (err) {
      if (!redirectIfUnauthorized(err)) toast(`完成活動失敗：${errorMessage(err)}`, 'error');
    } finally {
      setFinishing(false);
    }
  };

  const moveToTrash = async () => {
    const ok = await confirmDialog({
      title: '移到垃圾桶？',
      message: '垃圾桶裡的活動不會出現在列表，對外連結暫停；還原後恢復。',
      confirmLabel: '移到垃圾桶',
      danger: true,
    });
    if (!ok) return;
    setTrashing(true);
    try {
      await hostApi.trashEvent(event.id);
      toast('已移到垃圾桶', 'ok');
      navigate('/host/events', { replace: true });
    } catch (err) {
      if (!redirectIfUnauthorized(err)) toast(`移到垃圾桶失敗：${errorMessage(err)}`, 'error');
      setTrashing(false);
    }
  };

  const restoreFromTrash = async () => {
    setRestoring(true);
    try {
      const updated = await hostApi.restoreEvent(event.id);
      setState((prev) => (prev.kind === 'ready' ? { ...prev, event: updated } : prev));
      toast('已還原活動', 'ok');
    } catch (err) {
      if (!redirectIfUnauthorized(err)) toast(`還原失敗：${errorMessage(err)}`, 'error');
    } finally {
      setRestoring(false);
    }
  };

  const remove = async () => {
    const ok = await confirmDialog({
      title: '刪除活動？',
      message: `「${event.title}」與所有已加入的車手都會被刪除，邀請與觀戰連結也會失效。這個動作無法復原。`,
      confirmLabel: '刪除活動',
      danger: true,
    });
    if (!ok) return;
    setDeleting(true);
    try {
      await hostApi.deleteEvent(event.id);
      toast('已刪除活動', 'ok');
      navigate('/host/events', { replace: true });
    } catch (err) {
      if (!redirectIfUnauthorized(err)) toast(`刪除失敗：${errorMessage(err)}`, 'error');
      setDeleting(false);
    }
  };

  return (
    <main className="host-page">
      <header className="host-page-header">
        <div className="host-title-block">
          <Link href="/host/events" className="host-back">
            ← 活動
          </Link>
          <h1>{event.title}</h1>
          <p className="host-subtitle">
            <span className="host-status" data-status={displayStatus}>
              {STATUS_LABELS[displayStatus]}
            </span>
            {isTrashed ? <span className="host-tag">垃圾桶</span> : null}
            {formatEventTime(event.startsAt, event.endsAt)}
          </p>
        </div>
        <div className="host-inline-actions">
          {isTrashed ? (
            <Button variant="primary" busy={restoring} onClick={() => void restoreFromTrash()}>
              還原
            </Button>
          ) : displayStatus === 'live' ? (
            <>
              <Button variant="primary" busy={finishing} disabled={extending !== null} onClick={() => void finish()}>
                完成活動
              </Button>
              <Button
                busy={extending === '30m'}
                disabled={finishing || extending !== null}
                onClick={() => void extendEvent(EXTEND_30_MIN_MS, '30m', '已延長 30 分鐘')}
              >
                延長 30 分鐘
              </Button>
              <Button
                busy={extending === '60m'}
                disabled={finishing || extending !== null}
                onClick={() => void extendEvent(EXTEND_60_MIN_MS, '60m', '已延長 1 小時')}
              >
                延長 1 小時
              </Button>
            </>
          ) : displayStatus === 'ended' ? (
            <Link href={`/host/events/${encodeURIComponent(event.id)}/recap`} className="ui-btn ui-btn-primary">
              看回顧
            </Link>
          ) : null}
          {displayStatus !== 'ended' ? (
            <a
              href={`/host/events/${encodeURIComponent(event.id)}/replay`}
              target="_blank"
              rel="noopener"
              className="ui-btn"
            >
              開啟觀戰室
            </a>
          ) : null}
          <Link href={`/host/events/${event.id}/edit`} className="ui-btn">
            編輯
          </Link>
          {!isTrashed && displayStatus !== 'live' ? (
            <Button variant="danger" busy={trashing} onClick={() => void moveToTrash()}>
              移到垃圾桶
            </Button>
          ) : null}
        </div>
      </header>

      {isTrashed ? (
        <div className="host-trash-banner">
          <Notice title="這個活動目前在垃圾桶中">
            <p>垃圾桶裡的活動不會出現在列表，對外連結暫停；還原後恢復。</p>
          </Notice>
        </div>
      ) : remindExtend ? (
        <div className="host-trash-banner">
          <Notice title={EXTEND_REMINDER_TITLE}>
            <p>距離預計結束不到 15 分鐘，仍有車手在線移動中。可按「延長 30 分鐘」或「延長 1 小時」，避免活動結束後停止接收位置。</p>
          </Notice>
        </div>
      ) : null}

      <div className="host-detail-grid">
        <div className="host-detail-col">
          <ShareLinks eventId={event.id} endsAt={event.endsAt} />
          <LeaderTrackingPanel
            event={event}
            riders={riders}
            onEventChange={(updated) => setState((prev) => (prev.kind === 'ready' ? { ...prev, event: updated } : prev))}
          />
          <RidersPanel
            eventId={event.id}
            leaderRiderId={event.leaderRiderId ?? null}
            maxRiders={event.maxRiders}
            onRidersChange={(nextRiders) => {
              setRiders(nextRiders);
              setRidersLoaded(true);
              setState((prev) => {
                if (prev.kind !== 'ready' || !prev.event.leaderRiderId) return prev;
                if (nextRiders.some((r) => r.id === prev.event.leaderRiderId)) return prev;
                return { ...prev, event: { ...prev.event, leaderRiderId: null } };
              });
            }}
          />
          <RecapPhotosSection
            eventId={event.id}
            cred={HOST_PHOTO_CRED}
            viewer={HOST_PHOTO_VIEWER}
            event={event}
            route={fullRoute}
            riders={riders}
            variant="host"
          />
          {recapVideoVisible ? (
            <RecapVideoHostPanel eventId={event.id} eventTitle={event.title} riders={riders} />
          ) : null}
          <HostChatPanel event={event} />
          <SimulatorPanel event={event} />
        </div>

        <div className="host-detail-col">
          <Panel title="活動資訊">
            <dl className="host-dl">
              <dt>時間</dt>
              <dd>{formatEventTime(event.startsAt, event.endsAt)}</dd>
              <dt>集合點</dt>
              <dd>{event.meetingPoint || <span className="host-muted">未填</span>}</dd>
              <dt>車手人數</dt>
              <dd>
                {ridersLoaded
                  ? formatRiderCapSummary(riders, event.maxRiders)
                  : `已加入 — / 上限 ${event.maxRiders}`}
              </dd>
              <dt>車友照片上限</dt>
              <dd>
                {(event.recapPhotosPerRider ?? RECAP_PHOTOS_PER_RIDER_MAX) === 0
                  ? '不開放車友上傳'
                  : `每人 ${event.recapPhotosPerRider ?? RECAP_PHOTOS_PER_RIDER_MAX} 張`}
              </dd>
              <dt>領騎人</dt>
              <dd>
                {event.leaderRiderId
                  ? (riders.find((r) => r.id === event.leaderRiderId)?.name ?? '已指定')
                  : <span className="host-muted">不指定</span>}
              </dd>
              <dt>追蹤範圍</dt>
              <dd>
                {event.leaderTrackingRadiusKm != null
                  ? `偏離領騎人超過 ${event.leaderTrackingRadiusKm} 公里暫停`
                  : '全程追蹤'}
              </dd>
              {event.description ? (
                <>
                  <dt>說明</dt>
                  <dd className="host-prewrap">{event.description}</dd>
                </>
              ) : null}
            </dl>
          </Panel>

          <Panel title="路線">
            {route === null ? (
              <p className="host-muted">
                尚未選路線。<Link href={`/host/events/${event.id}/edit`}>編輯活動</Link>選一條。
              </p>
            ) : route === 'missing' ? (
              <p className="host-field-error">
                這個活動的路線已被刪除。<Link href={`/host/events/${event.id}/edit`}>重新選擇</Link>
              </p>
            ) : (
              <>
                <div className="host-route-summary">
                  <span>
                    <strong>{route.name}</strong>
                    <span className="host-muted">{routeSummaryText(route)}</span>
                  </span>
                  <span className="host-inline-actions">
                    <Link href={`/routes/${route.id}/preview`} className="ui-btn ui-btn-sm">
                      3D 預覽
                    </Link>
                    <Link href={`/routes/${route.id}/edit`} className="ui-btn ui-btn-sm ui-btn-ghost">
                      編輯路線
                    </Link>
                  </span>
                </div>
                <HostRoadAlertsSection
                  slot={roadAlerts}
                  eventWindow={eventWindow}
                  onReload={roadAlerts.reload}
                />
              </>
            )}
          </Panel>

          <Panel title={`規則與免責條款（${event.rules.length}）`}>
            {event.rules.length === 0 ? (
              <p className="host-muted">
                沒有條款。<Link href={`/host/events/${event.id}/edit`}>編輯活動</Link>加入常用條款。
              </p>
            ) : (
              <ol className="host-rules-view">
                {event.rules.map((r, i) => (
                  <li key={i}>{r}</li>
                ))}
              </ol>
            )}
          </Panel>

          <div className="host-danger-zone">
            <Button variant="danger" busy={deleting} onClick={() => void remove()}>
              刪除活動
            </Button>
          </div>
        </div>
      </div>
    </main>
  );
}

export default function EventDetailPage() {
  return (
    <HostShell>
      <EventDetail />
    </HostShell>
  );
}
