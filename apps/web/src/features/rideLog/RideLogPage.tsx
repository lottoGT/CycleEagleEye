import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { RideLogEntry, RideLogTrashEntry } from '@cgel/shared';
import { Link } from '../../router.js';
import { Button, confirmDialog, Notice, Spinner, toast } from '../../ui/index.js';
import { errorMessage, hostApi } from '../host/api.js';
import { HostShell } from '../host/HostShell.js';
import { redirectIfUnauthorized } from '../host/session.js';
import { formatEventTime, formatMonthDay } from '../host/time.js';
import { formatKm, formatM } from '../route-planner/format.js';
import { rideLogColor, summarizeRideLog } from './logic.js';
import { RideLogMap } from './RideLogMap.js';
import './rideLog.css';

type Tab = 'log' | 'trash';

type State =
  | { kind: 'loading' }
  | { kind: 'error'; message: string }
  | { kind: 'ready'; entries: RideLogEntry[]; trashEntries: RideLogTrashEntry[] };

function initialTab(): Tab {
  if (typeof window === 'undefined') return 'log';
  return new URLSearchParams(window.location.search).get('tab') === 'trash' ? 'trash' : 'log';
}

function RideLogContent() {
  const [state, setState] = useState<State>({ kind: 'loading' });
  const [tab, setTab] = useState<Tab>(initialTab);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [focusSeq, setFocusSeq] = useState(0);
  const [reopeningId, setReopeningId] = useState<string | null>(null);
  const [trashingId, setTrashingId] = useState<string | null>(null);
  const [restoringId, setRestoringId] = useState<string | null>(null);
  const cardRefs = useRef(new Map<string, HTMLLIElement>());

  const reload = useCallback(async () => {
    const [logRes, trashRes] = await Promise.all([hostApi.rideLog(), hostApi.rideLogTrash()]);
    return { entries: logRes.entries, trashEntries: trashRes.entries };
  }, []);

  useEffect(() => {
    document.title = '騎乘紀錄 · CycleEagleEye';
    let alive = true;
    reload()
      .then((data) => {
        if (alive) setState({ kind: 'ready', ...data });
      })
      .catch((err) => {
        if (!alive || redirectIfUnauthorized(err)) return;
        setState({ kind: 'error', message: errorMessage(err) });
      });
    return () => {
      alive = false;
    };
  }, [reload]);

  const handleSelect = useCallback((eventId: string, source: 'map' | 'list') => {
    setSelectedId(eventId);
    if (source === 'map') {
      const el = cardRefs.current.get(eventId);
      el?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    } else {
      setFocusSeq((n) => n + 1);
    }
  }, []);

  const handleReopen = async (eventId: string) => {
    setReopeningId(eventId);
    try {
      const res = await hostApi.reopenLinks(eventId);
      setState((prev) =>
        prev.kind === 'ready'
          ? {
              ...prev,
              entries: prev.entries.map((e) =>
                e.eventId === eventId ? { ...e, externalLinksExpireAt: res.externalLinksExpireAt } : e,
              ),
            }
          : prev,
      );
      toast(`已重新開放對外連結至 ${formatMonthDay(res.externalLinksExpireAt)}`, 'ok');
    } catch (err) {
      if (!redirectIfUnauthorized(err)) toast(`重新開放失敗：${errorMessage(err)}`, 'error');
    } finally {
      setReopeningId(null);
    }
  };

  const handleTrash = async (entry: RideLogEntry) => {
    const ok = await confirmDialog({
      title: '移到垃圾桶？',
      message: `「${entry.title}」會從列表與騎乘紀錄移除，對外連結暫停；還原後恢復。`,
      confirmLabel: '移到垃圾桶',
      danger: true,
    });
    if (!ok) return;
    setTrashingId(entry.eventId);
    try {
      await hostApi.trashEvent(entry.eventId);
      const data = await reload();
      setState({ kind: 'ready', ...data });
      setSelectedId((prev) => (prev === entry.eventId ? null : prev));
      toast('已移到垃圾桶', 'ok');
    } catch (err) {
      if (!redirectIfUnauthorized(err)) toast(`移到垃圾桶失敗：${errorMessage(err)}`, 'error');
    } finally {
      setTrashingId(null);
    }
  };

  const handleRestore = async (entry: RideLogTrashEntry) => {
    setRestoringId(entry.eventId);
    try {
      await hostApi.restoreEvent(entry.eventId);
      const data = await reload();
      setState({ kind: 'ready', ...data });
      toast('已還原活動', 'ok');
    } catch (err) {
      if (!redirectIfUnauthorized(err)) toast(`還原失敗：${errorMessage(err)}`, 'error');
    } finally {
      setRestoringId(null);
    }
  };

  const entries = state.kind === 'ready' ? state.entries : [];
  const trashEntries = state.kind === 'ready' ? state.trashEntries : [];
  const totals = useMemo(() => summarizeRideLog(entries), [entries]);
  const now = Date.now();

  return (
    <main className="host-page rl-page">
      <header className="host-page-header">
        <div className="host-title-block">
          <h1>騎乘紀錄</h1>
          {state.kind === 'ready' && tab === 'log' && entries.length > 0 ? (
            <p className="host-subtitle">
              <span>{totals.count} 場已結束約騎</span>
              {totals.distanceM > 0 ? (
                <>
                  <span>·</span>
                  <span>累計路線 {formatKm(totals.distanceM)}</span>
                </>
              ) : null}
              {totals.gainM > 0 ? (
                <>
                  <span>·</span>
                  <span>總爬升 {formatM(totals.gainM)}</span>
                </>
              ) : null}
            </p>
          ) : null}
        </div>
        <div className="rl-tabs" role="tablist" aria-label="騎乘紀錄檢視">
          <button
            type="button"
            role="tab"
            className="rl-tab"
            aria-selected={tab === 'log'}
            onClick={() => setTab('log')}
          >
            騎乘紀錄
            {state.kind === 'ready' ? <span className="rl-tab-count">{entries.length}</span> : null}
          </button>
          <button
            type="button"
            role="tab"
            className="rl-tab"
            aria-selected={tab === 'trash'}
            onClick={() => setTab('trash')}
          >
            垃圾桶
            {state.kind === 'ready' && trashEntries.length > 0 ? (
              <span className="rl-tab-count">{trashEntries.length}</span>
            ) : null}
          </button>
        </div>
      </header>

      {state.kind === 'loading' ? (
        <div className="ui-empty">
          <Spinner label="載入中" />
        </div>
      ) : state.kind === 'error' ? (
        <Notice tone="error" title="無法載入騎乘紀錄">
          <p>{state.message}</p>
        </Notice>
      ) : tab === 'trash' ? (
        <section className="rl-trash-section" aria-label="垃圾桶">
          <div className="rl-trash-notice">
            <Notice>
              <p>垃圾桶裡的活動不會出現在列表，對外連結暫停；還原後恢復。</p>
            </Notice>
          </div>
          {trashEntries.length === 0 ? (
            <div className="ui-empty">
              <p>垃圾桶是空的。</p>
            </div>
          ) : (
            <ul className="rl-list" aria-label="垃圾桶活動列表">
              {trashEntries.map((entry) => {
                const wasScheduled = entry.trashedAt < entry.startsAt;
                return (
                  <li key={entry.eventId} className="rl-card rl-card-trash">
                    <div className="rl-card-main">
                      <div className="rl-card-head">
                        <h2 className="rl-card-title">{entry.title}</h2>
                        <span className="host-status" data-status={wasScheduled ? 'scheduled' : 'ended'}>
                          {wasScheduled ? '未開始' : '已結束'}
                        </span>
                        <span className="rl-card-date">{formatEventTime(entry.startsAt, entry.endsAt, now)}</span>
                      </div>

                      <div className="rl-stats">
                        <span>{entry.distanceM !== null ? formatKm(entry.distanceM) : '無路線'}</span>
                        <span>爬升 {entry.gainM !== null ? formatM(entry.gainM) : '—'}</span>
                        <span>{entry.riderCount} 人</span>
                        <span>{entry.photoCount} 張照片</span>
                        <span>{entry.videoCount} 支影片</span>
                      </div>

                      {entry.places.length > 0 ? (
                        <div className="rl-places" aria-label="沿線地名">
                          {entry.places.map((p) => (
                            <span key={p} className="rl-place-chip">
                              {p}
                            </span>
                          ))}
                        </div>
                      ) : null}

                      <div className="rl-expiry-row">
                        <span className="rl-expiry-badge" data-expired="true">
                          於 {formatMonthDay(entry.trashedAt, now)} 移入垃圾桶 · 對外連結已暫停
                        </span>
                      </div>
                    </div>

                    <div className="rl-card-actions">
                      <Link href={`/host/events/${encodeURIComponent(entry.eventId)}`} className="ui-btn ui-btn-sm">
                        活動頁
                      </Link>
                      <Button
                        size="sm"
                        variant="primary"
                        busy={restoringId === entry.eventId}
                        onClick={() => void handleRestore(entry)}
                      >
                        還原
                      </Button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      ) : entries.length === 0 ? (
        <div className="ui-empty">
          <p>還沒有已結束的約騎紀錄。</p>
          <p>活動結束後會自動出現在這裡，包含路線地圖、照片、影片與沿線地名。</p>
        </div>
      ) : (
        <>
          <RideLogMap
            entries={entries}
            selectedId={selectedId}
            focusSeq={focusSeq}
            onSelect={handleSelect}
          />

          <ul className="rl-list" aria-label="已結束約騎列表">
            {entries.map((entry, idx) => {
              const color = rideLogColor(idx);
              const selected = selectedId === entry.eventId;
              const expired = now >= entry.externalLinksExpireAt;
              return (
                <li
                  key={entry.eventId}
                  ref={(el) => {
                    if (el) cardRefs.current.set(entry.eventId, el);
                    else cardRefs.current.delete(entry.eventId);
                  }}
                  className="rl-card"
                  data-selected={selected ? 'true' : 'false'}
                  style={{ borderLeftColor: color }}
                  onClick={() => handleSelect(entry.eventId, 'list')}
                >
                  <div className="rl-card-main">
                    <div className="rl-card-head">
                      <span className="rl-swatch" style={{ background: color }} aria-hidden="true" />
                      <h2 className="rl-card-title">{entry.title}</h2>
                      <span className="rl-card-date">{formatEventTime(entry.startsAt, entry.endsAt, now)}</span>
                    </div>

                    <div className="rl-stats">
                      <span>{entry.distanceM !== null ? formatKm(entry.distanceM) : '無路線'}</span>
                      <span>爬升 {entry.gainM !== null ? formatM(entry.gainM) : '—'}</span>
                      <span>{entry.riderCount} 人</span>
                      <span>{entry.photoCount} 張照片</span>
                      <span>{entry.videoCount} 支影片</span>
                      {entry.path.length === 0 ? <span className="host-muted">無軌跡</span> : null}
                    </div>

                    {entry.places.length > 0 ? (
                      <div className="rl-places" aria-label="沿線地名">
                        {entry.places.map((p) => (
                          <span key={p} className="rl-place-chip">
                            {p}
                          </span>
                        ))}
                      </div>
                    ) : null}

                    <div className="rl-expiry-row">
                      <span className="rl-expiry-badge" data-expired={expired ? 'true' : 'false'}>
                        {expired
                          ? `對外連結已於 ${formatMonthDay(entry.externalLinksExpireAt, now)} 失效`
                          : `對外連結到 ${formatMonthDay(entry.externalLinksExpireAt, now)} 失效`}
                      </span>
                      {expired ? (
                        <Button
                          size="sm"
                          variant="ghost"
                          busy={reopeningId === entry.eventId}
                          onClick={(ev) => {
                            ev.stopPropagation();
                            void handleReopen(entry.eventId);
                          }}
                        >
                          重新開放 7 天
                        </Button>
                      ) : null}
                    </div>
                  </div>

                  <div className="rl-card-actions" onClick={(ev) => ev.stopPropagation()}>
                    <Link href={`/host/events/${encodeURIComponent(entry.eventId)}`} className="ui-btn ui-btn-sm">
                      活動頁
                    </Link>
                    <Link
                      href={`/host/events/${encodeURIComponent(entry.eventId)}/recap`}
                      className="ui-btn ui-btn-sm ui-btn-primary"
                    >
                      回顧頁
                    </Link>
                    <Link
                      href={`/host/events/${encodeURIComponent(entry.eventId)}/replay`}
                      className="ui-btn ui-btn-sm"
                    >
                      重播
                    </Link>
                    <Button
                      size="sm"
                      variant="danger"
                      busy={trashingId === entry.eventId}
                      onClick={() => void handleTrash(entry)}
                    >
                      移到垃圾桶
                    </Button>
                  </div>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </main>
  );
}

export default function RideLogPage() {
  return (
    <HostShell>
      <RideLogContent />
    </HostShell>
  );
}
