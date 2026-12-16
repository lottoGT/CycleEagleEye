import { useMemo, useState, type ReactNode } from 'react';
import type { TrackerInfoResponse } from '@cgel/shared';
import { Button, toast } from '../../ui/index.js';
import { qrMatrix } from './qr.js';
import { AndroidPermissionMock, PermissionShot, Pulse, SettingsMock, TrackingSwitchShot } from './TraccarScreens.js';
import './rider.css';
import './traccar.css';

const APP_STORE_URL = 'https://apps.apple.com/app/traccar-client/id843156974';
const PLAY_STORE_URL = 'https://play.google.com/store/apps/details?id=org.traccar.client';

async function copyText(text: string, what: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast(`已複製${what}`, 'ok');
  } catch {
    // 非 https 或權限被擋：退回選取文字的舊作法
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    toast(ok ? `已複製${what}` : `無法複製，請長按文字手動複製`, ok ? 'ok' : 'error');
  }
}

export function TraccarSetup({ info, onBack, support = false, children }: {
  info: TrackerInfoResponse;
  onBack: () => void;
  support?: boolean;
  children?: ReactNode;
}) {
  const [platform, setPlatform] = useState<'ios' | 'android'>(() =>
    typeof navigator !== 'undefined' && /android/i.test(navigator.userAgent) ? 'android' : 'ios',
  );

  return (
    <main className="rd-page tg-page">
      <header className="tg-heading">
        <Button onClick={onBack}>← 返回</Button>
        <h1>Traccar 背景定位</h1>
      </header>
      <a className="ui-btn ui-btn-primary tg-launch" href={info.setupUrl}>一鍵設定 Traccar</a>
      <div className="tg-download">
        還沒安裝？先下載 Traccar Client
        <div>
          <a href={APP_STORE_URL} target="_blank" rel="noreferrer">iPhone</a>
          <a href={PLAY_STORE_URL} target="_blank" rel="noreferrer">Android</a>
        </div>
      </div>
      <ol className="tg-steps">
        <li>下載 Traccar Client。</li>
        <li>按「一鍵設定」，再按確定。</li>
        <li>打開「持續追蹤」並允許定位。
          <TrackingSwitchShot />
        </li>
      </ol>
      {children}
      <details className="tg-help">
        <summary>設定不成功？看詳細說明</summary>
        <section>
          <h2>手動設定</h2>
          <p>在 App 點「變更設定」，複製下方兩項，分別貼到同名欄位，再按「儲存」。</p>
          <CopyField label="伺服器網址" value={info.serverUrl} />
          <CopyField label="裝置識別碼" value={info.trackerId} />
          <p>請勿分享識別碼或 QR code。</p>
          <SettingsMock serverUrl={info.serverUrl} trackerId={info.trackerId}>
            <Pulse x={82} y={37.5} dir="right" />
            <Pulse x={82} y={62.5} dir="right" />
          </SettingsMock>
          <h2>用另一台裝置開這頁？</h2>
          <p>在手機 App 點「變更設定」右上角的掃描圖示，掃下方 QR code。</p>
          <Qr text={info.setupUrl} />
          <h2>關掉螢幕後收不到位置？</h2>
          <div className="tg-tabs" role="tablist" aria-label="手機系統">
            <button role="tab" aria-selected={platform === 'ios'} onClick={() => setPlatform('ios')}>
              iPhone
            </button>
            <button role="tab" aria-selected={platform === 'android'} onClick={() => setPlatform('android')}>
              Android
            </button>
          </div>
          {platform === 'ios' ? (
            <>
              <p>
                先選<strong>「使用 App 期間允許」</strong>。
              </p>
              <PermissionShot>
                <Pulse x={24} y={82.5} dir="right" />
              </PermissionShot>
              <p>
                再選<strong>「永遠允許」</strong>。沒看到選項？到<strong>設定 › Traccar Client › 位置</strong>，改為「永遠」並開啟「精確位置」。
              </p>
            </>
          ) : (
            <>
              <p>
                詢問定位權限時選<strong>「一律允許」</strong>。
              </p>
              <AndroidPermissionMock>
                <Pulse x={76} y={37.5} dir="left" />
              </AndroidPermissionMock>
              <p>
                到<strong>設定 › 應用程式 › Traccar Client › 電池</strong>，選「不受限制」（或關閉電池最佳化）。
              </p>
            </>
          )}
        </section>
      </details>
      <footer className="tg-done">
        <Button variant="primary" onClick={onBack}>
          {support ? '✓ 設定好了，回到補給車頁' : '✓ 設定好了，回到騎乘頁'}
        </Button>
      </footer>
    </main>
  );
}

function CopyField({ label, value }: { label: string; value: string }) {
  return (
    <div className="tg-copy">
      <div className="tg-copy-text">
        <span className="rd-hint">{label}</span>
        <code>{value}</code>
      </div>
      <Button size="sm" onClick={() => void copyText(value, label)}>
        複製{label}
      </Button>
    </div>
  );
}

function Qr({ text }: { text: string }) {
  const rows = useMemo(() => {
    try {
      return qrMatrix(text);
    } catch {
      return null;
    }
  }, [text]);
  if (!rows) return <p className="rd-hint">設定網址太長，無法產生 QR code，請改用上面的複製按鈕。</p>;
  const q = 4;
  const n = rows.length + q * 2;
  const path = rows
    .flatMap((row, y) => row.map((dark, x) => (dark ? `M${x + q} ${y + q}h1v1h-1z` : '')))
    .join('');
  return (
    <svg className="tg-qr" viewBox={`0 0 ${n} ${n}`} role="img" aria-label="Traccar Client 設定 QR code" shapeRendering="crispEdges">
      <rect width={n} height={n} fill="#fff" />
      <path d={path} fill="#000" />
    </svg>
  );
}
