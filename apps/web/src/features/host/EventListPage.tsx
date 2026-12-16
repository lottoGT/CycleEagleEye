import { useEffect, useState } from 'react';
import type { RideEvent, RouteSummary } from '@cgel/shared';
import { Link, navigate } from '../../router.js';
import { Button, Notice, Spinner } from '../../ui/index.js';
import { routesApi } from '../route-planner/api.js';
import { SystemStatusStrip } from '../setup/SystemStatusPanel.js';
import { errorMessage, hostApi } from './api.js';
import { redirectIfUnauthorized } from './session.js';
import { routeSummaryText } from './format.js';
import { HostShell } from './HostShell.js';
import { formatEventTime, groupEvents, STATUS_LABELS } from './time.js';

interface Row {
  event: RideEvent;
  route: RouteSummary | null;
  riderCount: number | null;
}

type State = { kind: 'loading' } | { kind: 'error'; message: string } | { kind: 'ready'; rows: Row[] };

async function load(): Promise<Row[]> {
  const [events, routes] = await Promise.all([hostApi.events(), routesApi.list()]);
  const routeById = new Map(routes.map((r) => [r.id, r]));
  return events.map((event) => ({
    event,
    route: event.routeId ? (routeById.get(event.routeId) ?? null) : null,
    riderCount: event.riderCount,
  }));
}

function EventList() {
  const [state, setState] = useState<State>({ kind: 'loading' });

  useEffect(() => {
    document.title = '活動 · CycleEagleEye';
    load()
      .then((rows) => setState({ kind: 'ready', rows }))
      .catch((err) => {
        if (!redirectIfUnauthorized(err)) setState({ kind: 'error', message: errorMessage(err) });
      });
  }, []);

  return (
    <main className="host-page">
      <header className="host-page-header">
        <h1>活動</h1>
        <div className="host-inline-actions">
          <Link href="/host/settings" className="ui-btn">
            紀念影片存放位置
          </Link>
          <Button variant="primary" onClick={() => navigate('/host/events/new')}>
            新增活動
          </Button>
        </div>
      </header>

      <SystemStatusStrip />

      {state.kind === 'loading' ? (
        <div className="ui-empty">
          <Spinner label="載入中" />
        </div>
      ) : state.kind === 'error' ? (
        <Notice tone="error" title="無法載入活動">
          <p>{state.message}</p>
        </Notice>
      ) : state.rows.length === 0 ? (
        <div className="ui-empty">
          <p>還沒有活動。</p>
          <p>按「新增活動」設定時間、集合點與路線，再把邀請連結傳給車友。</p>
        </div>
      ) : (
        groupEvents(state.rows.map((r) => r.event)).map((group) =>
          group.events.length === 0 ? null : (
            <section key={group.status} className="host-section">
              <h2 className="host-section-title">
                {STATUS_LABELS[group.status]}
                <span className="host-count">{group.events.length}</span>
              </h2>
              <ul className="host-event-list">
                {group.events.map((event) => {
                  const row = state.rows.find((r) => r.event.id === event.id) as Row;
                  return (
                    <li key={event.id}>
                      <Link href={`/host/events/${event.id}`} className="host-event-card" data-status={event.status}>
                        <span className="host-event-title">{event.title}</span>
                        <span className="host-event-time">{formatEventTime(event.startsAt, event.endsAt)}</span>
                        <span className="host-event-meta">
                          {event.meetingPoint ? <span>集合：{event.meetingPoint}</span> : null}
                          <span>
                            {row.route
                              ? `${row.route.name}（${routeSummaryText(row.route)}）`
                              : event.routeId
                                ? '路線已刪除'
                                : '尚未選路線'}
                          </span>
                          <span>{row.riderCount == null ? '人數未知' : `${row.riderCount} 人加入`}</span>
                        </span>
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </section>
          ),
        )
      )}
    </main>
  );
}

export default function EventListPage() {
  return (
    <HostShell>
      <EventList />
    </HostShell>
  );
}
