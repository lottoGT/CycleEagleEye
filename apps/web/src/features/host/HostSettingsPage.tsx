import { useEffect, useState, type FormEvent } from 'react';
import type { HostSettingsResponse } from '@cgel/shared';
import { Link } from '../../router.js';
import { Button, Notice, Panel, Spinner, TextInput, toast } from '../../ui/index.js';
import { useRecapVideoFlag } from '../recap/video/index.js';
import { useOsmPack, OsmPackSection, type OsmPackSectionProps } from './OsmPackPanel.js';
import { VideoToolsStatus } from './VideoToolsStatus.js';
import { useVideoPack, VideoPackSection, type VideoPackSectionProps } from './VideoPackPanel.js';
import { videoPackNotice } from './videoPack.js';
import { errorMessage, hostApi } from './api.js';
import { getDesktopBridge, type CgelDesktopBridge } from './desktopBridge.js';
import { HostShell } from './HostShell.js';
import { redirectIfUnauthorized } from './session.js';
import { formatStorageBytes, isSuggestionSelected, storageStatusText } from './settings.js';

type LoadState =
  | { kind: 'loading' }
  | { kind: 'error'; message: string }
  | { kind: 'ready'; data: HostSettingsResponse };

/** 讀不到影片製作套件狀態、而且影片功能是關閉的時候的備用說明 */
export const PACKAGED_VIDEO_DISABLED_TEXT = '目前版本尚未開放產生紀念影片，存放位置先設好，開放後就會用到';
export const BROWSER_FOLDER_PICKER_HINT = '在主辦人電腦的桌面程式裡可以直接選資料夾。';
export const FOLDER_INPUT_PLACEHOLDER = '/Volumes/我的硬碟/紀念影片';

export interface HostSettingsPanelProps {
  data: HostSettingsResponse;
  customPath: string;
  onCustomPathChange: (next: string) => void;
  saving: boolean;
  picking: boolean;
  saveError: string | null;
  savedNotice: string | null;
  recapVideoFlag: boolean | null;
  /** 影片製作套件區塊；不傳（或讀不到）就只顯示存放位置 */
  videoPack?: VideoPackSectionProps | null;
  /** 離線地圖資料區塊；不傳（或讀不到）就只顯示存放位置 */
  osmPack?: OsmPackSectionProps | null;
  desktop: CgelDesktopBridge | null;
  onSubmit: (e: FormEvent) => void;
  onApplyDir: (nextDir: string | null) => void;
  onPickFolder: () => void;
  onRevealInFinder: () => void;
}

export function HostSettingsPanel({
  data,
  customPath,
  onCustomPathChange,
  saving,
  picking,
  saveError,
  savedNotice,
  recapVideoFlag,
  videoPack = null,
  osmPack = null,
  desktop,
  onSubmit,
  onApplyDir,
  onPickFolder,
  onRevealInFinder,
}: HostSettingsPanelProps) {
  return (
    <div className="host-settings-stack">
      {(() => {
        // 依套件狀態顯示（取代固定的「這個版本還不能產生紀念影片」）；讀不到套件狀態時才用旗標的備用說明
        const notice = videoPack
          ? videoPackNotice(videoPack.view, recapVideoFlag)
          : recapVideoFlag === false
            ? { title: '目前版本尚未開放產生紀念影片', text: PACKAGED_VIDEO_DISABLED_TEXT }
            : null;
        return notice ? (
          <Notice title={notice.title}>
            <p>{notice.text}</p>
          </Notice>
        ) : null;
      })()}

      {videoPack && videoPack.view.kind !== 'loading' && videoPack.view.kind !== 'unavailable' ? (
        <VideoPackSection {...videoPack} />
      ) : null}

      <VideoToolsStatus />

      {osmPack && osmPack.view.kind !== 'loading' && osmPack.view.kind !== 'unavailable' ? (
        <OsmPackSection {...osmPack} />
      ) : null}

      <Panel title="紀念影片存放位置">
        <div className="host-settings-section">
          <div className="host-settings-current">
            <div className="host-settings-row-head">
              <strong>目前位置：{data.current.label}</strong>
              <span
                className={`host-tag ${data.current.writable ? 'host-settings-badge-ok' : 'host-settings-badge-bad'}`}
              >
                {storageStatusText(data.current)}
              </span>
              {desktop ? (
                <Button
                  size="sm"
                  disabled={saving || picking || !data.current.exists}
                  title={!data.current.exists ? '資料夾尚未建立' : undefined}
                  onClick={onRevealInFinder}
                >
                  在 Finder 中顯示
                </Button>
              ) : null}
            </div>
            <code className="host-settings-path">{data.current.path}</code>
            <div className="host-settings-meta">
              <span>剩餘空間：{formatStorageBytes(data.current.freeBytes)}</span>
            </div>
          </div>

          {!data.current.writable ? (
            <Notice tone="error" title="目前存放位置無法寫入">
              <p>請確認外接硬碟已連接，或改選下方其他可寫入的位置；無法寫入時，新的影片工作會直接失敗而不會改存他處。</p>
            </Notice>
          ) : null}

          <p className="host-hint">
            改位置後，舊影片留在原處、照樣可以下載；新產生的影片會存到新位置，依「YYYY-MM-DD 活動名稱 / 公版或照片版-車手名-風格.mp4」分類存放。
          </p>

          <div className="host-settings-suggestions">
            <h3 className="host-settings-subhead">建議位置（一鍵套用）</h3>
            <ul className="host-settings-list">
              {data.suggestions.map((loc, idx) => {
                const active = isSuggestionSelected(loc, idx, data);
                const targetValue = idx === 0 ? null : loc.path;
                return (
                  <li key={loc.path} className={`host-settings-item${active ? ' is-active' : ''}`}>
                    <div className="host-settings-item-info">
                      <div className="host-settings-row-head">
                        <strong>{loc.label}</strong>
                        {active ? <span className="host-tag host-settings-badge-active">使用中</span> : null}
                        {!loc.writable ? <span className="host-tag host-settings-badge-bad">無法寫入</span> : null}
                      </div>
                      <code className="host-settings-path">{loc.path}</code>
                      <div className="host-settings-meta">
                        <span>剩餘空間：{formatStorageBytes(loc.freeBytes)}</span>
                        <span>{storageStatusText(loc)}</span>
                      </div>
                    </div>
                    <Button
                      variant={active ? 'ghost' : 'default'}
                      size="sm"
                      disabled={active || !loc.writable || saving || picking}
                      onClick={() => onApplyDir(targetValue)}
                    >
                      {active ? '使用中' : '選擇此位置'}
                    </Button>
                  </li>
                );
              })}
            </ul>
          </div>

          <form className="host-settings-form" onSubmit={onSubmit}>
            <div className="ui-field">
              <label htmlFor="recap-video-dir">
                {desktop ? '存放資料夾（server 電腦上的絕對路徑）' : '手動輸入存放資料夾（server 電腦上的絕對路徑）'}
              </label>
              <div className="host-settings-input-row">
                <TextInput
                  id="recap-video-dir"
                  value={customPath}
                  onChange={(e) => onCustomPathChange(e.target.value)}
                  placeholder={FOLDER_INPUT_PLACEHOLDER}
                  aria-invalid={saveError ? 'true' : undefined}
                  disabled={saving || picking}
                />
                {desktop ? (
                  <Button type="button" disabled={saving || picking} onClick={onPickFolder}>
                    選擇資料夾…
                  </Button>
                ) : null}
              </div>
              {!desktop ? <p className="host-hint">{BROWSER_FOLDER_PICKER_HINT}</p> : null}
            </div>
            <div className="host-inline-actions">
              <Button type="submit" variant="primary" busy={saving} disabled={!customPath.trim() || picking}>
                儲存路徑
              </Button>
              {data.settings.recapVideoDir !== null ? (
                <Button variant="ghost" disabled={saving || picking} onClick={() => onApplyDir(null)}>
                  恢復預設
                </Button>
              ) : null}
            </div>
          </form>

          {saveError ? (
            <Notice tone="error" title="設定未儲存">
              <p>{saveError}</p>
            </Notice>
          ) : null}

          {savedNotice ? (
            <Notice tone="info" title="已儲存設定">
              <p>{savedNotice}</p>
            </Notice>
          ) : null}
        </div>
      </Panel>
    </div>
  );
}

function HostSettingsContent() {
  const recapVideoFlag = useRecapVideoFlag();
  const pack = useVideoPack();
  const osm = useOsmPack();
  const desktop = getDesktopBridge();
  const [state, setState] = useState<LoadState>({ kind: 'loading' });
  const [customPath, setCustomPath] = useState('');
  const [saving, setSaving] = useState(false);
  const [picking, setPicking] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);

  useEffect(() => {
    document.title = '設定 · CycleEagleEye';
    let alive = true;
    setState({ kind: 'loading' });
    hostApi
      .settings()
      .then((data) => {
        if (!alive) return;
        setState({ kind: 'ready', data });
        setCustomPath(data.settings.recapVideoDir ?? data.current.path);
      })
      .catch((err) => {
        if (!alive || redirectIfUnauthorized(err)) return;
        setState({ kind: 'error', message: errorMessage(err) });
      });
    return () => {
      alive = false;
    };
  }, []);

  const applyDir = async (nextDir: string | null) => {
    setSaving(true);
    setSaveError(null);
    setSavedNotice(null);
    try {
      const updated = await hostApi.updateSettings({ recapVideoDir: nextDir });
      setState({ kind: 'ready', data: updated });
      setCustomPath(updated.settings.recapVideoDir ?? updated.current.path);
      const msg =
        updated.settings.recapVideoDir === null
          ? `已恢復預設位置：${updated.current.path}`
          : `已更新存放位置：${updated.current.path}`;
      setSavedNotice(msg);
      toast(msg, 'ok');
    } catch (err) {
      if (redirectIfUnauthorized(err)) return;
      const msg = errorMessage(err);
      setSaveError(msg);
      toast(`儲存失敗：${msg}`, 'error');
    } finally {
      setSaving(false);
    }
  };

  const handlePickFolder = async () => {
    if (!desktop || state.kind !== 'ready') return;
    setPicking(true);
    try {
      const picked = await desktop.pickFolder(customPath.trim() || state.data.current.path);
      if (picked) {
        setCustomPath(picked);
        setSaveError(null);
      }
    } catch (err) {
      toast(`無法開啟資料夾選擇器：${errorMessage(err)}`, 'error');
    } finally {
      setPicking(false);
    }
  };

  const handleRevealInFinder = async () => {
    if (!desktop || state.kind !== 'ready') return;
    try {
      const ok = await desktop.revealInFinder(state.data.current.path);
      if (!ok) {
        toast('無法在 Finder 中開啟此資料夾（可能尚未建立）', 'error');
      }
    } catch (err) {
      toast(`無法在 Finder 中顯示：${errorMessage(err)}`, 'error');
    }
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    void applyDir(customPath.trim());
  };

  return (
    <main className="host-page">
      <header className="host-page-header">
        <div className="host-title-block">
          <Link href="/host/setup" className="host-back">
            ← 密碼、金鑰與系統狀態
          </Link>
          <h1>設定</h1>
          <p className="host-subtitle">紀念影片製作與存放位置</p>
        </div>
      </header>

      {state.kind === 'loading' ? (
        <div className="ui-empty">
          <Spinner label="載入設定中" />
        </div>
      ) : state.kind === 'error' ? (
        <Notice tone="error" title="無法載入設定">
          <p>{state.message}</p>
        </Notice>
      ) : (
        <HostSettingsPanel
          data={state.data}
          customPath={customPath}
          onCustomPathChange={setCustomPath}
          saving={saving}
          picking={picking}
          saveError={saveError}
          savedNotice={savedNotice}
          recapVideoFlag={recapVideoFlag}
          videoPack={{
            view: pack.view,
            licenseUrl: pack.resp?.licenseUrl ?? 'https://www.remotion.dev/license',
            accepted: pack.accepted,
            onAcceptedChange: pack.setAccepted,
            busy: pack.busy,
            onDownload: () => void pack.download(),
            onCancel: () => void pack.cancel(),
            onRemove: () => void pack.remove(),
          }}
          osmPack={{
            view: osm.view,
            licenseUrl: osm.resp?.licenseUrl ?? 'https://www.openstreetmap.org/copyright',
            accepted: osm.accepted,
            onAcceptedChange: osm.setAccepted,
            busy: osm.busy,
            onDownload: () => void osm.download(),
            onCancel: () => void osm.cancel(),
            onRemove: () => void osm.remove(),
          }}
          desktop={desktop}
          onSubmit={handleSubmit}
          onApplyDir={(nextDir) => void applyDir(nextDir)}
          onPickFolder={() => void handlePickFolder()}
          onRevealInFinder={() => void handleRevealInFinder()}
        />
      )}
    </main>
  );
}

export default function HostSettingsPage() {
  return (
    <HostShell>
      <HostSettingsContent />
    </HostShell>
  );
}
