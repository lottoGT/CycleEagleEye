import { useCallback, useEffect, useRef, useState } from 'react';
import { API, MAX_ROUTE_FILE_BYTES, type PublicConfig, type RouteSummary } from '@cgel/shared';
import { Link, navigate } from '../../router.js';
import { Button, confirmDialog, Notice, Spinner, toast } from '../../ui/index.js';
import { ApiRequestError, routesApi } from './api.js';
import { formatDateTime, formatKm, formatM, SOURCE_LABELS } from './format.js';
import { HostRequired } from './HostRequired.js';
import './planner.css';

type State =
  | { kind: 'loading' }
  | { kind: 'unauthorized' }
  | { kind: 'error'; message: string }
  | { kind: 'ready'; routes: RouteSummary[] };

export default function RouteListPage() {
  const [state, setState] = useState<State>({ kind: 'loading' });
  const [importing, setImporting] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const [stravaEnabled, setStravaEnabled] = useState(false);

  const load = useCallback(async () => {
    try {
      setState({ kind: 'ready', routes: await routesApi.list() });
    } catch (err) {
      if (err instanceof ApiRequestError && err.unauthorized) setState({ kind: 'unauthorized' });
      else setState({ kind: 'error', message: (err as Error).message });
    }
  }, []);

  useEffect(() => {
    document.title = '路線 · CycleEagleEye';
    void load();
    // 沒設 Strava 金鑰就不顯示入口
    fetch(API.config)
      .then((r) => (r.ok ? (r.json() as Promise<PublicConfig>) : null))
      .then((cfg) => setStravaEnabled(cfg?.features?.strava === true))
      .catch(() => setStravaEnabled(false));
  }, [load]);

  const importFile = async (file: File) => {
    if (file.size > MAX_ROUTE_FILE_BYTES) {
      toast(`檔案超過 ${MAX_ROUTE_FILE_BYTES / 1024 / 1024} MB 上限`, 'error');
      return;
    }
    setImporting(true);
    try {
      const route = await routesApi.importFile(file);
      toast(`已匯入「${route.name}」`, 'ok');
      navigate(`/routes/${route.id}/edit`);
    } catch (err) {
      toast(`匯入失敗：${(err as Error).message}`, 'error');
    } finally {
      setImporting(false);
    }
  };

  const remove = async (r: RouteSummary) => {
    const ok = await confirmDialog({
      title: '刪除路線',
      message: `確定要刪除「${r.name}」？這個動作無法復原。`,
      confirmLabel: '刪除',
      danger: true,
    });
    if (!ok) return;
    try {
      await routesApi.remove(r.id);
      toast('已刪除', 'ok');
      void load();
    } catch (err) {
      toast(`刪除失敗：${(err as Error).message}`, 'error');
    }
  };

  if (state.kind === 'unauthorized') return <HostRequired />;

  return (
    <main className="rp-list-page">
      <header className="rp-list-header">
        <div>
          <h1>路線</h1>
          <p>規劃或匯入路線，之後在約騎活動裡選用。</p>
        </div>
        <div className="rp-list-actions">
          <input
            ref={fileRef}
            type="file"
            accept=".gpx,.tcx,.fit"
            hidden
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = '';
              if (f) void importFile(f);
            }}
          />
          <Button busy={importing} onClick={() => fileRef.current?.click()}>
            匯入檔案
          </Button>
          {stravaEnabled ? (
            <Button onClick={() => navigate('/routes/strava')}>從 Strava 匯入</Button>
          ) : null}
          <Button variant="primary" onClick={() => navigate('/routes/new')}>
            新增路線
          </Button>
        </div>
      </header>

      {state.kind === 'loading' ? (
        <div className="ui-empty">
          <Spinner label="載入中" />
        </div>
      ) : state.kind === 'error' ? (
        <Notice tone="error" title="無法載入路線">
          <p>{state.message}</p>
        </Notice>
      ) : state.routes.length === 0 ? (
        <div className="ui-empty rp-list-empty">
          <p>還沒有路線。</p>
          <p>按「新增路線」在地圖上逐點規劃，或匯入 GPX、TCX、FIT 檔。</p>
        </div>
      ) : (
        <ul className="rp-route-list">
          {state.routes.map((r) => (
            <li key={r.id} className="rp-route-row">
              <Link href={`/routes/${r.id}/edit`} className="rp-route-main">
                <span className="rp-route-name">{r.name}</span>
                <span className="rp-route-meta">
                  <span className="rp-tag">{SOURCE_LABELS[r.source]}</span>
                  <span>{formatKm(r.distanceM)}</span>
                  <span>爬升 {formatM(r.ascentM)}</span>
                  <span className="rp-route-time">更新於 {formatDateTime(r.updatedAt)}</span>
                </span>
              </Link>
              <Link href={`/routes/${r.id}/preview`} className="ui-btn ui-btn-ghost ui-btn-sm">
                3D 預覽
              </Link>
              <Button variant="ghost" size="sm" className="rp-route-delete" onClick={() => void remove(r)}>
                刪除
              </Button>
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}
