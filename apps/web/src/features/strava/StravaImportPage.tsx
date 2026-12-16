import { useCallback, useEffect, useMemo, useState } from 'react';
import { API, type StravaRouteSummary, type StravaRoutesResponse, type StravaStatus } from '@cgel/shared';
import { Link, navigate } from '../../router.js';
import { Button, confirmDialog, Notice, Select, Spinner, TextInput, toast } from '../../ui/index.js';
import { ApiRequestError } from '../route-planner/api.js';
import { formatKm, formatM } from '../route-planner/format.js';
import { HostRequired } from '../route-planner/HostRequired.js';
import '../route-planner/planner.css';
import './strava.css';
import { STRAVA_ERROR_TEXT, stravaApi } from './api.js';
import {
  STRAVA_SORT_OPTIONS,
  filterAndSortStravaRoutes,
  loadStravaListPrefs,
  saveStravaListPrefs,
  type StravaListPrefs,
  type StravaSortOrder,
} from './logic.js';

type State =
  | { kind: 'loading' }
  | { kind: 'unauthorized' }
  | { kind: 'error'; message: string }
  | { kind: 'ready'; status: StravaStatus };

type ListState =
  | { kind: 'loading' }
  | { kind: 'error'; message: string; reconnect: boolean }
  | { kind: 'ready'; data: StravaRoutesResponse };

const KIND_LABEL = { ride: '騎乘', run: '跑步', other: '其他' } as const;

function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
}

export interface StravaRoutesSectionProps {
  data: StravaRoutesResponse;
  query: string;
  prefs: StravaListPrefs;
  importingId: string | null;
  onQueryChange: (query: string) => void;
  onSortChange: (sort: StravaSortOrder) => void;
  onOnlyUnimportedChange: (onlyUnimported: boolean) => void;
  onImport: (route: StravaRouteSummary) => void;
}

export function StravaRoutesSection({
  data,
  query,
  prefs,
  importingId,
  onQueryChange,
  onSortChange,
  onOnlyUnimportedChange,
  onImport,
}: StravaRoutesSectionProps) {
  const visibleRoutes = useMemo(
    () =>
      filterAndSortStravaRoutes(data.routes, {
        query,
        sort: prefs.sort,
        onlyUnimported: prefs.onlyUnimported,
      }),
    [data.routes, query, prefs.sort, prefs.onlyUnimported],
  );

  if (data.routes.length === 0) {
    return (
      <div className="ui-empty rp-list-empty">
        <p>你的 Strava 帳號沒有路線。</p>
        <p>在 Strava 的路線規劃器建立並儲存後，按「重新整理清單」。</p>
      </div>
    );
  }

  const trimmedQuery = query.trim();

  return (
    <>
      <div className="strava-toolbar" role="region" aria-label="搜尋與排序工具列">
        <div className="strava-search-wrap">
          <TextInput
            type="text"
            role="searchbox"
            className="strava-search-input"
            value={query}
            onChange={(e) => onQueryChange(e.target.value)}
            placeholder="搜尋路線名稱…"
            aria-label="搜尋路線名稱"
          />
          {query ? (
            <button
              type="button"
              className="strava-search-clear"
              aria-label="清除搜尋"
              onClick={() => onQueryChange('')}
            >
              ×
            </button>
          ) : null}
        </div>
        <div className="strava-toolbar-controls">
          <Select
            className="strava-sort-select"
            aria-label="排序方式"
            value={prefs.sort}
            onChange={(e) => onSortChange(e.target.value as StravaSortOrder)}
          >
            {STRAVA_SORT_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </Select>
          <label className="strava-unimported-toggle">
            <input
              type="checkbox"
              checked={prefs.onlyUnimported}
              onChange={(e) => onOnlyUnimportedChange(e.target.checked)}
            />
            <span>只顯示未匯入</span>
          </label>
          <span className="strava-count">
            顯示 {visibleRoutes.length} / {data.routes.length} 條
          </span>
        </div>
      </div>

      {visibleRoutes.length === 0 ? (
        <div className="ui-empty rp-list-empty strava-empty-result">
          {trimmedQuery ? (
            <>
              <p>找不到符合『{trimmedQuery}』的路線</p>
              <Button size="sm" onClick={() => onQueryChange('')}>
                清除搜尋
              </Button>
            </>
          ) : (
            <>
              <p>沒有尚未匯入的路線</p>
              <Button size="sm" onClick={() => onOnlyUnimportedChange(false)}>
                顯示全部路線
              </Button>
            </>
          )}
        </div>
      ) : (
        <ul className="rp-route-list">
          {visibleRoutes.map((r) => (
            <li key={r.id} className="rp-route-row strava-row">
              <div className="rp-route-main">
                <span className="rp-route-name">{r.name}</span>
                <span className="rp-route-meta">
                  <span className="rp-tag">{KIND_LABEL[r.kind]}</span>
                  {r.private ? <span className="rp-tag">私人</span> : null}
                  <span>{formatKm(r.distanceM)}</span>
                  <span>爬升 {r.elevationGainM == null ? '—' : formatM(r.elevationGainM)}</span>
                  {r.importedRouteId ? <span className="strava-imported">已匯入</span> : null}
                </span>
              </div>
              <Button
                size="sm"
                variant={r.importedRouteId ? 'ghost' : 'primary'}
                busy={importingId === r.id}
                disabled={importingId !== null}
                onClick={() => onImport(r)}
              >
                匯入
              </Button>
            </li>
          ))}
        </ul>
      )}
      <p className="strava-note">
        清單暫存 5 分鐘以節省 Strava 的 API 次數。上次更新：{new Date(data.fetchedAt).toLocaleTimeString()}
      </p>
    </>
  );
}

export default function StravaImportPage() {
  const [state, setState] = useState<State>({ kind: 'loading' });
  const [list, setList] = useState<ListState>({ kind: 'loading' });
  const [importingId, setImportingId] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [prefs, setPrefs] = useState<StravaListPrefs>(() => loadStravaListPrefs());
  const [urlError] = useState(() => new URLSearchParams(window.location.search).get('strava_error'));

  const updatePrefs = useCallback((patch: Partial<StravaListPrefs>) => {
    setPrefs((prev) => {
      const next = { ...prev, ...patch };
      saveStravaListPrefs(next);
      return next;
    });
  }, []);

  const loadStatus = useCallback(async () => {
    try {
      setState({ kind: 'ready', status: await stravaApi.status() });
    } catch (err) {
      if (err instanceof ApiRequestError && err.unauthorized) setState({ kind: 'unauthorized' });
      else setState({ kind: 'error', message: (err as Error).message });
    }
  }, []);

  const loadRoutes = useCallback(async (refresh: boolean) => {
    setList({ kind: 'loading' });
    try {
      setList({ kind: 'ready', data: await stravaApi.routes(refresh) });
    } catch (err) {
      const e = err as ApiRequestError;
      if (e.code === 'strava_not_connected') void loadStatus();
      setList({ kind: 'error', message: e.message, reconnect: e.code === 'strava_not_connected' });
    }
  }, [loadStatus]);

  useEffect(() => {
    document.title = '從 Strava 匯入 · CycleEagleEye';
    void loadStatus();
  }, [loadStatus]);

  const connected = state.kind === 'ready' && state.status.connected;
  useEffect(() => {
    if (connected) void loadRoutes(false);
  }, [connected, loadRoutes]);

  const doImport = async (r: StravaRouteSummary) => {
    if (r.importedRouteId) {
      const ok = await confirmDialog({
        title: '再匯入一次？',
        message: `「${r.name}」已經匯入過了。再匯入會多一條重複的路線。`,
        confirmLabel: '仍要匯入',
      });
      if (!ok) return;
    }
    setImportingId(r.id);
    try {
      const route = await stravaApi.importRoute(r.id);
      toast(`已匯入「${route.name}」`, 'ok');
      navigate(`/routes/${route.id}/edit`);
    } catch (err) {
      toast(`匯入失敗：${(err as Error).message}`, 'error');
      setImportingId(null);
    }
  };

  const disconnect = async () => {
    const ok = await confirmDialog({
      title: '中斷 Strava 連線',
      message: '會刪除伺服器上存的授權，並通知 Strava 撤銷。已匯入的路線不受影響。',
      confirmLabel: '中斷連線',
      danger: true,
    });
    if (!ok) return;
    try {
      await stravaApi.disconnect();
      toast('已中斷連線', 'ok');
      void loadStatus();
    } catch (err) {
      toast(`中斷失敗：${(err as Error).message}`, 'error');
    }
  };

  if (state.kind === 'unauthorized') return <HostRequired />;

  return (
    <main className="rp-list-page strava-page">
      <header className="rp-list-header">
        <div>
          <h1>從 Strava 匯入</h1>
          <p>讀取你在 Strava 上的路線並複製一份到這裡。只讀取與匯入，不會上傳或同步任何東西到 Strava。</p>
        </div>
        <div className="rp-list-actions">
          <Link href="/routes" className="ui-btn ui-btn-ghost">
            回路線列表
          </Link>
        </div>
      </header>

      {urlError ? (
        <Notice tone="error" title="連結 Strava 失敗">
          <p>{STRAVA_ERROR_TEXT[urlError] ?? `發生未預期的錯誤（${urlError}）。`}</p>
        </Notice>
      ) : null}

      {state.kind === 'loading' ? (
        <div className="ui-empty">
          <Spinner label="載入中" />
        </div>
      ) : state.kind === 'error' ? (
        <Notice tone="error" title="無法取得 Strava 狀態">
          <p>{state.message}</p>
        </Notice>
      ) : !state.status.configured ? (
        <Notice title="尚未設定 Strava">
          <p>伺服器的 .env 沒有 STRAVA_CLIENT_ID 與 STRAVA_CLIENT_SECRET，所以無法使用這個功能。</p>
        </Notice>
      ) : !state.status.connected ? (
        <section className="ui-panel strava-connect">
          <h2>連結你的 Strava 帳號</h2>
          <p>
            按下後會前往 Strava 授權頁，在桌面 App 會跳出一個 Strava 登入小視窗。需要的權限只有「查看你的私人路線」（read_all），用來列出並下載你的路線。
          </p>
          <div className="strava-callback">
            <strong>第一次使用前請確認 Strava 後台</strong>
            <p>
              到 Strava 的 API 設定頁，把「Authorization Callback Domain」設成 <code>{hostOf(state.status.callbackUrl)}</code>
              （本機測試用 <code>localhost</code> 不必設定）。授權完成後 Strava 會導回：
            </p>
            <code>{state.status.callbackUrl}</code>
            <p>
              從不同網址（本機、Tailscale Funnel）打開這個頁面時，上面的網域會跟著改變，後台要對應。
            </p>
          </div>
          <a className="ui-btn ui-btn-primary" href={API.stravaConnect}>
            連結 Strava
          </a>
        </section>
      ) : (
        <>
          <div className="strava-account">
            <span>
              已連結：<strong>{state.status.athleteName ?? 'Strava 帳號'}</strong>
            </span>
            <span className="strava-account-actions">
              <Button size="sm" variant="ghost" onClick={() => void loadRoutes(true)}>
                重新整理清單
              </Button>
              <Button size="sm" variant="ghost" onClick={() => void disconnect()}>
                中斷連線
              </Button>
            </span>
          </div>

          {list.kind === 'loading' ? (
            <div className="ui-empty">
              <Spinner label="向 Strava 取得路線" />
            </div>
          ) : list.kind === 'error' ? (
            <Notice tone="error" title="無法取得 Strava 路線">
              <p>{list.message}</p>
              {list.reconnect ? (
                <a className="ui-btn ui-btn-primary ui-btn-sm" href={API.stravaConnect}>
                  重新連結 Strava
                </a>
              ) : (
                <Button size="sm" onClick={() => void loadRoutes(true)}>
                  重試
                </Button>
              )}
            </Notice>
          ) : (
            <StravaRoutesSection
              data={list.data}
              query={query}
              prefs={prefs}
              importingId={importingId}
              onQueryChange={setQuery}
              onSortChange={(sort) => updatePrefs({ sort })}
              onOnlyUnimportedChange={(onlyUnimported) => updatePrefs({ onlyUnimported })}
              onImport={(r) => void doImport(r)}
            />
          )}
        </>
      )}
    </main>
  );
}
