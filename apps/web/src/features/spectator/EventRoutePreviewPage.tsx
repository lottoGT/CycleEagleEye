/**
 * 給車手與觀戰者的 3D 路線預覽（主辦人的 /routes/:id/preview 需要登入）。
 * - /watch/:token/preview：觀戰連結的 token
 * - /ride/:eventId/preview：這支手機加入活動時存下的 riderToken
 * 路線從 API.eventRoute 取得，畫面沿用 god-eye 的 RoutePreview。
 */
import { useEffect, useState } from 'react';
import { REGION_BOUNDS, type EventRegion, type Route } from '@cgel/shared';
import { Link, navigate, useParams } from '../../router.js';
import { RoutePreview, type PreviewBack } from '../god-eye/RoutePreviewPage.js';
import { useMapConfig } from '../god-eye/mapConfig.js';
import type { MapDataScope } from '../map-data/api.js';
import type { RoadAlertEventWindow } from '../map-data/roadAlerts3d.js';
import { loadRider } from '../rider/storage.js';
import { errorMessage, fetchEventByToken, fetchEventRoute } from './api.js';
import { isLinkExpiredError, LINK_EXPIRED_BODY, LINK_EXPIRED_TITLE } from './linkExpired.js';
import '../god-eye/godEye.css';

type State =
  | { state: 'loading' }
  | { state: 'ready'; route: Route; region: EventRegion; back: PreviewBack; mapScope: MapDataScope; eventWindow: RoadAlertEventWindow | null }
  | { state: 'error'; message: string; back: PreviewBack | null; expired?: boolean };

function resolveRegion(region: unknown): EventRegion {
  return typeof region === 'string' && region in REGION_BOUNDS ? (region as EventRegion) : 'TW';
}

function useEventRoute(params: { token?: string; eventId?: string }): State {
  const { token, eventId } = params;
  const [st, setSt] = useState<State>({ state: 'loading' });
  useEffect(() => {
    const ctrl = new AbortController();
    const run = async (): Promise<State> => {
      if (token) {
        const back = { href: `/watch/${encodeURIComponent(token)}`, label: '回觀戰室' };
        const info = await fetchEventByToken(token, ctrl.signal);
        if (info.role !== 'spectator') {
          navigate(`/join/${encodeURIComponent(token)}`, { replace: true });
          return { state: 'loading' };
        }
        const cred = { kind: 'spectator' as const, token };
        const route = await fetchEventRoute(info.event.id, cred, ctrl.signal);
        return route
          ? {
              state: 'ready',
              route,
              region: resolveRegion(info.event.region),
              back,
              mapScope: { kind: 'event', eventId: info.event.id, cred },
              eventWindow: { startsAt: info.event.startsAt, endsAt: info.event.endsAt },
            }
          : { state: 'error', message: '這個活動沒有設定路線', back };
      }
      const stored = eventId ? loadRider(eventId) : null;
      if (!stored) {
        return { state: 'error', message: '這支手機還沒加入這個活動，請先用邀請連結加入', back: null };
      }
      const back = { href: `/ride/${encodeURIComponent(stored.eventId)}`, label: '回騎乘頁' };
      const cred = { kind: 'rider' as const, token: stored.riderToken };
      const route = await fetchEventRoute(stored.eventId, cred, ctrl.signal);
      return route
        ? {
            state: 'ready',
            route,
            region: resolveRegion(stored.event?.region),
            back,
            mapScope: { kind: 'event', eventId: stored.eventId, cred },
            eventWindow: stored.event ? { startsAt: stored.event.startsAt, endsAt: stored.event.endsAt } : null,
          }
        : { state: 'error', message: '這個活動沒有設定路線', back };
    };
    setSt({ state: 'loading' });
    run()
      .then((s) => !ctrl.signal.aborted && setSt(s))
      .catch((err: unknown) => {
        if (ctrl.signal.aborted) return;
        const expired = isLinkExpiredError(err);
        const back = !expired && token ? { href: `/watch/${encodeURIComponent(token)}`, label: '回觀戰室' } : null;
        setSt({ state: 'error', message: expired ? LINK_EXPIRED_BODY : errorMessage(err), back, expired });
      });
    return () => ctrl.abort();
  }, [token, eventId]);
  return st;
}

export default function EventRoutePreviewPage() {
  const params = useParams<{ token?: string; eventId?: string }>();
  const route = useEventRoute(params);
  const config = useMapConfig();

  useEffect(() => {
    document.title = route.state === 'ready' ? `路線預覽・${route.route.name}` : '路線預覽';
  }, [route]);

  if (route.state === 'error' || config.state === 'error') {
    const back = route.state === 'error' ? route.back : null;
    const expired = route.state === 'error' && Boolean(route.expired);
    return (
      <div className="ge-root ge-center">
        <div className="ge-panel ge-error" role="alert">
          <h2>{expired ? LINK_EXPIRED_TITLE : '無法顯示路線預覽'}</h2>
          <p>{route.state === 'error' ? route.message : `無法取得地圖設定：${config.state === 'error' ? config.message : ''}`}</p>
          {back ? (
            <Link href={back.href} className="ui-btn">
              {back.label}
            </Link>
          ) : null}
        </div>
      </div>
    );
  }
  if (route.state === 'loading' || config.state === 'loading') {
    return <div className="ge-root ge-center ge-muted">載入路線中…</div>;
  }
  if (route.route.points.length < 2) {
    return (
      <div className="ge-root ge-center">
        <div className="ge-panel ge-error" role="alert">這條路線沒有足夠的點可以預覽</div>
      </div>
    );
  }
  return (
    <RoutePreview
      route={route.route}
      config={config.value}
      back={route.back}
      mapScope={route.mapScope}
      bounds={REGION_BOUNDS[route.region]}
      eventWindow={route.eventWindow}
    />
  );
}
