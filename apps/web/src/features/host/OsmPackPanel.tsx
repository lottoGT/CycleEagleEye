import { useCallback, useEffect, useRef, useState } from 'react';
import type { OsmPackStatusResponse } from '@cgel/shared';
import { Button, confirmDialog, Panel, toast } from '../../ui/index.js';
import { errorMessage, hostApi } from './api.js';
import { redirectIfUnauthorized } from './session.js';
import {
  canStartOsmPackDownload,
  OSM_PACK_LICENSE_ACK_LABEL,
  OSM_PACK_POLL_MS,
  osmPackView,
  shouldPollOsmPack,
  type OsmPackView,
} from './osmPack.js';

export interface OsmPackSectionProps {
  view: OsmPackView;
  licenseUrl: string;
  accepted: boolean;
  onAcceptedChange: (next: boolean) => void;
  busy: boolean;
  onDownload: () => void;
  onCancel: () => void;
  onRemove: () => void;
}

/** 設定頁的「離線地圖資料」區塊（純顯示，狀態由 useOsmPack 提供；對照 VideoPackPanel.tsx） */
export function OsmPackSection({
  view,
  licenseUrl,
  accepted,
  onAcceptedChange,
  busy,
  onDownload,
  onCancel,
  onRemove,
}: OsmPackSectionProps) {
  const downloadLabel = view.actions.redownload ? '重新下載' : '下載離線地圖資料（團隊）';
  const canDownload = view.actions.download || view.actions.redownload;
  return (
    <Panel title="離線地圖資料">
      <div className="host-settings-section" data-osm-pack-state={view.kind}>
        <div className={`host-settings-current${view.tone === 'error' ? ' is-error' : ''}`}>
          <div className="host-settings-row-head">
            <strong>{view.title}</strong>
            {view.kind === 'installed' ? <span className="host-tag host-settings-badge-ok">可用</span> : null}
          </div>
          {view.lines.map((line) => (
            <p key={line} className="host-hint">
              {line}
            </p>
          ))}
          {view.kind === 'downloading' || view.kind === 'verifying' || view.kind === 'installing' ? (
            <div className="host-pack-progress">
              <div
                className={`host-pack-bar${view.progressPercent === null ? ' is-indeterminate' : ''}`}
                role="progressbar"
                aria-label="離線地圖資料下載進度"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={view.progressPercent ?? undefined}
              >
                <div className="host-pack-bar-fill" style={view.progressPercent === null ? undefined : { width: `${view.progressPercent}%` }} />
              </div>
              {view.progressLabel ? <span className="host-settings-meta">{view.progressLabel}</span> : null}
            </div>
          ) : null}
        </div>

        {view.showLicense && canDownload ? (
          <label className="host-pack-license">
            <input
              type="checkbox"
              checked={accepted}
              disabled={busy}
              onChange={(e) => onAcceptedChange(e.target.checked)}
            />
            <span>
              {OSM_PACK_LICENSE_ACK_LABEL}（{' '}
              <a href={licenseUrl} target="_blank" rel="noreferrer">
                openstreetmap.org/copyright
              </a>
              ）
            </span>
          </label>
        ) : null}

        {canDownload || view.actions.cancel || view.actions.remove ? (
        <div className="host-inline-actions">
          {canDownload ? (
            <Button
              variant={view.actions.download ? 'primary' : 'default'}
              busy={busy}
              disabled={!canStartOsmPackDownload(view, accepted, busy)}
              title={!accepted ? '請先勾選「我了解」' : undefined}
              onClick={onDownload}
            >
              {downloadLabel}
            </Button>
          ) : null}
          {view.actions.cancel ? (
            <Button variant="ghost" onClick={onCancel}>
              取消下載
            </Button>
          ) : null}
          {view.actions.remove ? (
            <Button variant="ghost" disabled={busy} onClick={onRemove}>
              移除資料
            </Button>
          ) : null}
        </div>
        ) : null}
      </div>
    </Panel>
  );
}

export interface UseOsmPackResult {
  resp: OsmPackStatusResponse | null;
  view: OsmPackView;
  accepted: boolean;
  setAccepted: (v: boolean) => void;
  busy: boolean;
  download: () => Promise<void>;
  cancel: () => Promise<void>;
  remove: () => Promise<void>;
}

/** 讀取資料包狀態；下載、驗證或安裝中每秒輪詢，結束後停止 */
export function useOsmPack(): UseOsmPackResult {
  const [resp, setResp] = useState<OsmPackStatusResponse | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [accepted, setAccepted] = useState(false);
  const [busy, setBusy] = useState(false);
  const alive = useRef(true);

  const load = useCallback(async () => {
    try {
      const next = await hostApi.osmPack();
      if (!alive.current) return;
      setResp(next);
      setLoadFailed(false);
    } catch (err) {
      if (redirectIfUnauthorized(err)) return;
      if (alive.current) setLoadFailed(true);
    }
  }, []);

  useEffect(() => {
    alive.current = true;
    void load();
    return () => {
      alive.current = false;
    };
  }, [load]);

  useEffect(() => {
    if (!shouldPollOsmPack(resp)) return;
    const timer = setInterval(() => void load(), OSM_PACK_POLL_MS);
    return () => clearInterval(timer);
  }, [resp, load]);

  const run = async (action: () => Promise<OsmPackStatusResponse>, okMessage?: string) => {
    setBusy(true);
    try {
      const next = await action();
      if (!alive.current) return;
      setResp(next);
      if (okMessage) toast(okMessage, 'ok');
    } catch (err) {
      if (redirectIfUnauthorized(err)) return;
      toast(errorMessage(err), 'error');
      await load();
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  return {
    resp,
    view: osmPackView(resp, loadFailed),
    accepted,
    setAccepted,
    busy,
    download: () => run(() => hostApi.startOsmPack()),
    cancel: () => run(() => hostApi.cancelOsmPack()),
    remove: async () => {
      const ok = await confirmDialog({
        title: '移除離線地圖資料？',
        message: '移除後查地圖會改回依賴公用資料站，要再下載時需要重新載入約 185 MB。',
        confirmLabel: '移除',
        danger: true,
      });
      if (ok) await run(() => hostApi.removeOsmPack(), '已移除離線地圖資料');
    },
  };
}
