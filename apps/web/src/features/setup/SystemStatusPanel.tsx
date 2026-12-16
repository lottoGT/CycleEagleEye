import { useCallback, useState, type ReactNode } from 'react';
import type { SystemStatusResponse } from '@cgel/shared';
import { Link } from '../../router.js';
import { Button, Spinner, toast } from '../../ui/index.js';
import { canTriggerBrouterDownload, getDesktopBridge, type CgelDesktopBridge } from '../host/desktopBridge.js';
import { copyHostLoginUrl, externalHostLoginUrl, localHostLoginUrl } from './copy.js';
import { FunnelGuideCard } from './FunnelGuideCard.js';
import { IconCopy, ToneIcon } from './icons.js';
import {
  BROUTER_DOWNLOAD_APPROX_MB,
  brouterStatusText,
  formatUptime,
  osmText,
  tailscaleText,
  tdxQuotaText,
  type StatusText,
  type Tone,
} from './logic.js';
import { useSystemStatus, type SystemStatusState } from './useSystemStatus.js';
import './setup.css';

function serverText(data: SystemStatusResponse, now: number): StatusText {
  return { label: `正常，${formatUptime(data.server.startedAt, now)}`, tone: 'ok', help: null };
}

function useBrouterDownloadAction(desktop: CgelDesktopBridge | null, refresh: () => Promise<void>) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const trigger = useCallback(async () => {
    const fn = desktop?.retryBrouterDownload;
    if (!fn || busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fn();
      if (!res.ok) {
        const msg = res.message ?? '無法開始下載台灣路網';
        setError(msg);
        toast(msg, 'error');
        return;
      }
      await refresh();
      setTimeout(() => void refresh(), 500);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg);
      toast(`無法開始下載台灣路網：${msg}`, 'error');
    } finally {
      setBusy(false);
    }
  }, [desktop, busy, refresh]);

  return { busy, error, trigger };
}

function StatusTile({
  title,
  text,
  detail,
  action,
  children,
}: {
  title: string;
  text: StatusText;
  detail?: ReactNode;
  action?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="setup-tile" data-tone={text.tone}>
      <div className="setup-tile-head">
        <span className="setup-tone-icon" data-tone={text.tone}>
          <ToneIcon tone={text.tone} />
        </span>
        <span className="setup-tile-title">{title}</span>
      </div>
      <p className="setup-tile-label">{text.label}</p>
      {detail ? <p className="setup-tile-detail">{detail}</p> : null}
      {action}
      {text.help ? <p className="setup-tile-help">{text.help}</p> : null}
      {children}
    </div>
  );
}

function BrouterTileAction({
  data,
  canDownloadInApp,
  busy,
  error,
  onDownload,
}: {
  data: SystemStatusResponse;
  canDownloadInApp: boolean;
  busy: boolean;
  error: string | null;
  onDownload: () => void;
}) {
  if (data.brouter === 'downloading') {
    const pct = data.brouterDownloadPercent === null ? null : Math.max(0, Math.min(100, Math.floor(data.brouterDownloadPercent)));
    return (
      <div className="setup-brouter-progress">
        <div
          className={`setup-progress-bar${pct === null ? ' is-indeterminate' : ''}`}
          role="progressbar"
          aria-label="台灣路網下載進度"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={pct ?? undefined}
        >
          <div className="setup-progress-fill" style={pct === null ? undefined : { width: `${pct}%` }} />
        </div>
        <span className="setup-progress-pct">{pct === null ? '準備中…' : `${pct}%`}</span>
      </div>
    );
  }
  if (data.brouter !== 'missing') return null;

  if (canDownloadInApp) {
    return (
      <div className="setup-tile-action">
        <Button size="sm" variant="primary" busy={busy} onClick={onDownload}>
          下載台灣路網（約 {BROUTER_DOWNLOAD_APPROX_MB} MB）
        </Button>
        {error ? (
          <p className="setup-field-error" role="alert">
            {error}
          </p>
        ) : null}
      </div>
    );
  }
  if (data.server.mode !== 'packaged') {
    return (
      <p className="setup-tile-cmd">
        在終端機執行 <code>npm run brouter:setup</code>
      </p>
    );
  }
  return null;
}

/** 設定頁上方的完整系統狀態 */
export function SystemStatusPanel({
  status,
  desktop: desktopOverride,
}: {
  status: ReturnType<typeof useSystemStatus>;
  desktop?: CgelDesktopBridge | null;
}) {
  const { state, replace, refresh } = status;
  const desktop = desktopOverride !== undefined ? desktopOverride : getDesktopBridge();
  return (
    <section className="setup-status" aria-labelledby="setup-status-title">
      <header className="setup-section-head">
        <h2 id="setup-status-title">系統狀態</h2>
        <span className="host-hint">每 10 秒自動更新</span>
      </header>
      <StatusBody state={state} desktop={desktop} onChange={replace} refresh={refresh} />
    </section>
  );
}

function StatusBody({
  state,
  desktop,
  onChange,
  refresh,
}: {
  state: SystemStatusState;
  desktop: CgelDesktopBridge | null;
  onChange: (d: SystemStatusResponse) => void;
  refresh: () => Promise<void>;
}) {
  const brouterDownload = useBrouterDownloadAction(desktop, refresh);

  if (state.kind === 'loading') {
    return (
      <div className="setup-status-loading">
        <Spinner label="讀取系統狀態" />
      </div>
    );
  }
  if (state.kind !== 'ready') {
    return (
      <p className="host-hint">
        {state.kind === 'error' ? `暫時讀不到系統狀態：${state.message}` : '系統狀態只能在主辦人電腦上查看。'}
      </p>
    );
  }
  const { data, fetchedAt } = state;
  const canDownloadInApp = canTriggerBrouterDownload(desktop, data.server.mode);
  const brouterTextRaw = brouterStatusText(data, { canDownloadInApp });
  const brouterTextForTile: StatusText =
    data.brouter === 'missing' && !canDownloadInApp && data.server.mode !== 'packaged' && !data.brouterDownloadError
      ? { ...brouterTextRaw, help: null }
      : brouterTextRaw;

  return (
    <>
      <div className="setup-status-grid">
        <StatusTile
          title="伺服器"
          text={serverText(data, fetchedAt)}
          detail={`版本 ${data.server.version}${data.server.commit ? `（${data.server.commit}）` : ''} · 埠 ${data.server.port}`}
        />
        <StatusTile
          title="路線引擎（BRouter）"
          text={brouterTextForTile}
          detail={data.brouter === 'ok' && data.brouterExternal ? '沿用外部路由引擎' : undefined}
          action={
            <BrouterTileAction
              data={data}
              canDownloadInApp={canDownloadInApp}
              busy={brouterDownload.busy}
              error={brouterDownload.error}
              onDownload={() => void brouterDownload.trigger()}
            />
          }
        />
        <StatusTile title="本機地圖資料（OSM）" text={osmText(data.osmLocal)} />
        <StatusTile title="Tailscale" text={tailscaleText(data.tailscale)} />
        <StatusTile
          title="TDX 月用量"
          text={tdxQuotaText(data.tdxQuota)}
          detail={data.tdxQuota?.enabled ? `統計月份 ${data.tdxQuota.month}` : undefined}
        />
      </div>
      <FunnelGuideCard data={data} onChange={onChange} refresh={refresh} />
    </>
  );
}

function Chip({ label, tone, value }: { label: string; tone: Tone; value: string }) {
  return (
    <span className="setup-chip" data-tone={tone}>
      <span className="setup-tone-icon" data-tone={tone}>
        <ToneIcon tone={tone} />
      </span>
      <span className="setup-chip-label">{label}</span>
      <span className="setup-chip-value">{value}</span>
    </span>
  );
}

function BrouterStripItem({
  data,
  br,
  desktop,
  refresh,
}: {
  data: SystemStatusResponse;
  br: StatusText;
  desktop: CgelDesktopBridge | null;
  refresh: () => Promise<void>;
}) {
  const brouterDownload = useBrouterDownloadAction(desktop, refresh);
  const canDownloadInApp = canTriggerBrouterDownload(desktop, data.server.mode);
  const stripValue = data.brouter === 'ok' && data.brouterExternal ? '正常（外部）' : br.label;
  return (
    <span className="setup-chip-group">
      <Chip label="路線引擎" tone={br.tone} value={stripValue} />
      {data.brouter === 'missing' ? (
        canDownloadInApp ? (
          <Button
            size="sm"
            variant="primary"
            className="setup-strip-download"
            busy={brouterDownload.busy}
            onClick={() => void brouterDownload.trigger()}
          >
            下載
          </Button>
        ) : data.server.mode !== 'packaged' ? (
          <span className="setup-chip-hint">
            在終端機執行 <code>npm run brouter:setup</code>
          </span>
        ) : null
      ) : null}
    </span>
  );
}

export function SystemStatusStripView({
  data,
  guideOpen,
  onToggleGuide,
  onChange,
  refresh,
  desktop = null,
}: {
  data: SystemStatusResponse;
  guideOpen: boolean;
  onToggleGuide: () => void;
  onChange: (d: SystemStatusResponse) => void;
  refresh: () => Promise<void>;
  desktop?: CgelDesktopBridge | null;
}) {
  const br = brouterStatusText(data, { canDownloadInApp: canTriggerBrouterDownload(desktop, data.server.mode) });
  const ts = tailscaleText(data.tailscale);
  const tdx = data.tdxQuota?.enabled ? tdxQuotaText(data.tdxQuota) : null;
  const needsAttention =
    br.tone === 'bad' || ts.tone === 'bad' || ts.tone === 'warn' || tdx?.tone === 'bad' || tdx?.tone === 'warn';
  const localLoginUrl = localHostLoginUrl(data.server.port);
  const publicUrl = data.tailscale.funnelOn && data.tailscale.publicUrl ? data.tailscale.publicUrl : null;
  const externalLoginUrl = publicUrl ? externalHostLoginUrl(publicUrl) : null;

  return (
    <section className="setup-strip" aria-label="系統狀態">
      <div className="setup-strip-chips">
        <Chip label="伺服器" tone="ok" value="正常" />
        <BrouterStripItem data={data} br={br} desktop={desktop} refresh={refresh} />
        <Chip label="Tailscale" tone={ts.tone} value={ts.label} />
        {tdx && data.tdxQuota ? (
          <Chip
            label="TDX"
            tone={tdx.tone}
            value={`${Math.round(Math.max(data.tdxQuota.callRatio, data.tdxQuota.byteRatio) * 100)}%`}
          />
        ) : null}
      </div>
      <button
        type="button"
        className="setup-strip-guide"
        aria-expanded={guideOpen}
        aria-controls="setup-strip-guide"
        onClick={onToggleGuide}
        data-attention={ts.tone !== 'ok'}
      >
        {guideOpen ? '收起對外網址引導' : '對外網址引導'}
      </button>
      <Link href="/host/setup" className="setup-strip-link">
        {needsAttention ? '看怎麼處理 →' : '系統設定 →'}
      </Link>
      <div className="setup-strip-urls">
        {publicUrl ? (
          <div className="setup-strip-url-item">
            <span className="setup-strip-url-label">對外主機網址</span>
            <code className="setup-url">{publicUrl}</code>
            <span className="setup-strip-url-warn">
              這是你主機的網址，<strong>不要直接分享</strong>。要給車友與親友的是每個活動裡的「邀請連結」和「觀戰連結」。
            </span>
          </div>
        ) : null}
        <div className="setup-strip-url-item">
          <span className="setup-strip-url-label">主辦人登入網址</span>
          <span className="setup-strip-login-item">
            <span className="setup-strip-login-scope">本機</span>
            <code className="setup-url">{localLoginUrl}</code>
          </span>
          {externalLoginUrl ? (
            <span className="setup-strip-login-item">
              <span className="setup-strip-login-scope">外部</span>
              <code className="setup-url">{externalLoginUrl}</code>
            </span>
          ) : null}
          <Button size="sm" onClick={() => void copyHostLoginUrl(externalLoginUrl ?? localLoginUrl)}>
            <IconCopy />
            複製主辦人登入網址
          </Button>
          {!externalLoginUrl ? (
            <span className="setup-strip-url-hint">開啟對外網址後，這裡會顯示從別台電腦或手機登入用的外部網址。</span>
          ) : null}
        </div>
      </div>
      {guideOpen ? (
        <div className="setup-strip-guide-panel" id="setup-strip-guide">
          <FunnelGuideCard data={data} onChange={onChange} refresh={refresh} />
        </div>
      ) : null}
    </section>
  );
}

/** 活動列表（儀表板）頂端的精簡版。不是本機打開或沒權限時整塊不顯示。 */
export function SystemStatusStrip({
  statusOverride,
  desktop: desktopOverride,
}: {
  statusOverride?: ReturnType<typeof useSystemStatus>;
  desktop?: CgelDesktopBridge | null;
} = {}) {
  const liveStatus = useSystemStatus(!statusOverride);
  const { state, replace, refresh } = statusOverride ?? liveStatus;
  const desktop = desktopOverride !== undefined ? desktopOverride : getDesktopBridge();
  const [guideOpen, setGuideOpen] = useState(false);
  if (state.kind !== 'ready') return null;
  return (
    <SystemStatusStripView
      data={state.data}
      guideOpen={guideOpen}
      onToggleGuide={() => setGuideOpen((v) => !v)}
      onChange={replace}
      refresh={refresh}
      desktop={desktop}
    />
  );
}
