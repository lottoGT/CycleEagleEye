/**
 * 程式內更新的介面：主辦人頁面頂端的橫幅與設定頁區塊。
 * 只在桌面程式的視窗裡顯示（有 preload 橋接）；API 另外限本機＋主辦人。更新說明一律當純文字。
 */
import { useCallback, useEffect, useState } from 'react';
import type { UpdateStatusResponse } from '@cgel/shared';
import { Link } from '../../router.js';
import { Button, Panel, toast } from '../../ui/index.js';
import { errorMessage, hostApi } from './api.js';
import { isDesktopApp } from './desktopBridge.js';
import { latestGreeting, updatePollMs, updateView, versionBadge, type UpdateView } from './update.js';

const LATER_KEY = 'cgel-update-later';
const GREETED_KEY = 'cgel-update-greeted';
/** 每頁各自掛一次外框；留著上次的狀態，換頁時版本標示才不會閃一下 */
let lastResponse: UpdateStatusResponse | null = null;

export function useUpdate() {
  const [resp, setResp] = useState<UpdateStatusResponse | null>(lastResponse);
  const enabled = isDesktopApp();

  const load = useCallback(async () => {
    if (!enabled) return;
    try {
      lastResponse = await hostApi.update();
      setResp(lastResponse);
    } catch {
      // 安裝中 server 會停掉、或還沒登入：保留上一次的畫面
    }
  }, [enabled]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    const ms = updatePollMs(resp);
    if (!enabled || ms === null) return;
    const timer = setTimeout(() => void load(), ms);
    return () => clearTimeout(timer);
  }, [enabled, resp, load]);

  const run = async (action: () => Promise<unknown>) => {
    try {
      await action();
    } catch (err) {
      toast(errorMessage(err), 'error');
    }
    // 指令是轉給桌面程式執行的，稍等再讀狀態
    setTimeout(() => void load(), 300);
  };

  return {
    view: updateView(resp),
    check: () => run(() => hostApi.checkUpdate()),
    install: (version: string) => run(() => hostApi.installUpdate(version)),
    cancel: () => run(() => hostApi.cancelUpdate()),
    setAutoCheck: (autoCheck: boolean) => run(() => hostApi.updateUpdateSettings(autoCheck)),
  };
}

export type UpdateControls = ReturnType<typeof useUpdate>;
type Actions = Omit<UpdateControls, 'view'>;

function Progress({ view }: { view: UpdateView }) {
  if (!view.busy || view.status.phase === 'checking') return null;
  const percent = view.progressPercent;
  return (
    <div className="host-pack-progress">
      <div
        className={`host-pack-bar${percent === null ? ' is-indeterminate' : ''}`}
        role="progressbar"
        aria-label="更新下載進度"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent ?? undefined}
      >
        <div className="host-pack-bar-fill" style={percent === null ? undefined : { width: `${percent}%` }} />
      </div>
    </div>
  );
}

/** 失敗原因、手動安裝說明、安裝被擋的原因 */
function Messages({ view }: { view: UpdateView }) {
  return (
    <>
      {view.status.error && !view.busy ? <p className="host-hint">{view.status.error.next}</p> : null}
      {view.status.manualInstall ? <p className="host-hint">{view.status.manualInstall}</p> : null}
      {view.blockedText ? <p className="host-hint">{view.blockedText}</p> : null}
    </>
  );
}

export function UpdateBannerView({
  view,
  actions,
  dismissed,
  onDismiss,
}: {
  view: UpdateView;
  actions: Actions;
  dismissed: string | null;
  onDismiss: (key: string) => void;
}) {
  const { available, error, manualInstall } = view.status;
  const key = `${available?.version ?? ''}|${error?.message ?? ''}`;
  if (!available && !error) return null;
  if (dismissed === key && !view.busy) return null;
  return (
    <section className={`host-update-banner${error ? ' is-error' : ''}`} aria-label="程式更新">
      <div className="host-update-text">
        <strong>{view.statusText}</strong>
        {available && !error && !view.busy && !manualInstall ? <p className="host-update-notes">{available.notes}</p> : null}
        <Messages view={view} />
        <Progress view={view} />
      </div>
      <div className="host-inline-actions">
        {available && !view.busy ? (
          <Button
            variant="primary"
            disabled={!view.canInstall}
            title={view.blockedText ?? undefined}
            onClick={() => void actions.install(available.version)}
          >
            {error ? '再試一次' : '立即更新'}
          </Button>
        ) : null}
        {view.canCancel ? (
          <Button variant="ghost" onClick={() => void actions.cancel()}>
            取消
          </Button>
        ) : null}
        {!view.busy ? (
          <Button variant="ghost" onClick={() => onDismiss(key)}>
            稍後
          </Button>
        ) : null}
      </div>
    </section>
  );
}

export function UpdateBanner({ controls }: { controls: UpdateControls }) {
  const { view, ...actions } = controls;
  const [dismissed, setDismissed] = useState(() => sessionStorage.getItem(LATER_KEY));
  if (!view) return null;
  return (
    <>
      <LatestGreeting view={view} />
      <UpdateBannerView
        view={view}
        actions={actions}
        dismissed={dismissed}
        onDismiss={(key) => {
          sessionStorage.setItem(LATER_KEY, key);
          setDismissed(key);
        }}
      />
    </>
  );
}

/** 頂部導覽右側：目前版本與是不是最新，按了到設定頁的版本卡 */
export function VersionBadgeView({ view, now }: { view: UpdateView; now: number }) {
  const badge = versionBadge(view, now);
  return (
    <Link href="/host/setup" className={`host-version is-${badge.kind}`} title="到設定頁看版本與檢查更新">
      {badge.text}
    </Link>
  );
}

export function VersionBadge({ controls: { view } }: { controls: UpdateControls }) {
  return view ? <VersionBadgeView view={view} now={Date.now()} /> : null;
}

const GREETING_SHOW_MS = 8000;

/** 每次開程式提示一次「已是最新版本」，放在頁面最上方，幾秒後自己收起 */
function LatestGreeting({ view }: { view: UpdateView }) {
  const [shown, setShown] = useState<string | null>(null);
  const greeting = latestGreeting(view, Date.now());
  useEffect(() => {
    if (!greeting || sessionStorage.getItem(GREETED_KEY)) return;
    sessionStorage.setItem(GREETED_KEY, '1');
    setShown(greeting);
  }, [greeting]);
  useEffect(() => {
    if (!shown) return;
    const timer = setTimeout(() => setShown(null), GREETING_SHOW_MS);
    return () => clearTimeout(timer);
  }, [shown]);
  if (!shown) return null;
  return (
    <section className="host-update-banner is-latest" role="status">
      <strong>{shown}</strong>
      <Button variant="ghost" onClick={() => setShown(null)}>
        知道了
      </Button>
    </section>
  );
}

export function UpdatePanelView({ view, actions }: { view: UpdateView; actions: Actions }) {
  const { currentVersion, lastCheckedAt, autoCheck, available } = view.status;
  return (
    <Panel title="版本與更新">
      <div className="host-settings-section" data-update-phase={view.status.phase}>
        <div className={`host-settings-current${view.status.error ? ' is-error' : ''}`}>
          <div className="host-version-head">
            <span className="host-version-number">CycleEagleEye {currentVersion}</span>
            <strong className={`host-version is-${versionBadge(view, Date.now()).kind}`}>{view.statusText}</strong>
          </div>
          <div className="host-settings-meta">
            <span>最後檢查：{lastCheckedAt === null ? '—' : new Date(lastCheckedAt).toLocaleString('zh-TW', { hour12: false })}</span>
          </div>
          {available && !view.busy ? <p className="host-update-notes">{available.notes}</p> : null}
          <Messages view={view} />
          <Progress view={view} />
        </div>
        <label className="host-pack-license">
          <input type="checkbox" checked={autoCheck} onChange={(e) => void actions.setAutoCheck(e.target.checked)} />
          <span>自動檢查更新（啟動時與每 24 小時，只向 GitHub 讀取版本資訊，不傳送任何資料）</span>
        </label>
        <div className="host-inline-actions">
          {available ? (
            <Button
              variant="primary"
              disabled={!view.canInstall}
              title={view.blockedText ?? undefined}
              onClick={() => void actions.install(available.version)}
            >
              立即更新
            </Button>
          ) : null}
          <Button disabled={view.busy} onClick={() => void actions.check()}>
            檢查更新
          </Button>
          {view.canCancel ? (
            <Button variant="ghost" onClick={() => void actions.cancel()}>
              取消
            </Button>
          ) : null}
        </div>
      </div>
    </Panel>
  );
}

export function UpdatePanel() {
  const { view, ...actions } = useUpdate();
  return view ? <UpdatePanelView view={view} actions={actions} /> : null;
}
