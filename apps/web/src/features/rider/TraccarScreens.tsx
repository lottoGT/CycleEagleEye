/**
 * 引導頁的圖：實際截圖（iOS）加上用 HTML／CSS 畫的簡化 App 畫面。
 * 文字與 Traccar Client 繁中介面一致（lib/l10n/app_zh_TW.arb）。
 * 要點的位置用 <Pulse> 標出（脈動圓圈加箭頭，prefers-reduced-motion 時不動）。
 */
import type { ReactNode } from 'react';

type Dir = 'up' | 'down' | 'left' | 'right';

/** x、y 是相對於 <Screen> 的百分比，指向要點的位置 */
export function Pulse({ x, y, dir = 'up' }: { x: number; y: number; dir?: Dir }) {
  return (
    <span className="tg-pulse" data-dir={dir} style={{ left: `${x}%`, top: `${y}%` }} aria-hidden>
      <span className="tg-ring" />
      <span className="tg-arrow" />
    </span>
  );
}

/** 手機外框。children 內用絕對定位的 <Pulse> 標位置 */
export function Screen({ children, label, ratio = '640 / 1174' }: { children: ReactNode; label: string; ratio?: string }) {
  return (
    <figure className="tg-screen" style={{ aspectRatio: ratio }} aria-label={label}>
      {children}
    </figure>
  );
}

// ───────────────────────── 實際截圖 ─────────────────────────

/** 只顯示主畫面上的開關，避開上方的裝置識別碼。 */
export function TrackingSwitchShot() {
  return (
    <figure className="tg-switch-shot" aria-label="Traccar 主畫面的持續追蹤開關">
      <img src="/guide/traccar/ios-main.jpg" alt="" />
      <Pulse x={84} y={50} dir="right" />
    </figure>
  );
}

/** iOS 主畫面截圖；原本的裝置識別碼已經塗掉，換成這位車手自己的 */
export function MainShot({
  trackerId,
  label = 'Traccar Client 主畫面（iOS 截圖）',
  children,
}: {
  trackerId: string;
  label?: string;
  children?: ReactNode;
}) {
  return (
    <Screen label={label}>
      <img src="/guide/traccar/ios-main.jpg" alt="" />
      <span className="tg-overlay-id" aria-hidden>
        {trackerId}
      </span>
      {children}
    </Screen>
  );
}

/** 引導開騎前測試定位：標出主畫面的「傳送位置」按鈕 */
export function SendPositionShot({ trackerId }: { trackerId: string }) {
  return (
    <MainShot trackerId={trackerId} label="Traccar Client 傳送位置按鈕（iOS 截圖）">
      <Pulse x={23.5} y={45} dir="up" />
    </MainShot>
  );
}

export function PermissionShot({ children }: { children?: ReactNode }) {
  return (
    <Screen label="定位權限詢問（iOS 截圖）" ratio="640 / 1182">
      <img src="/guide/traccar/ios-permission.jpg" alt="" />
      {children}
    </Screen>
  );
}

// ───────────────────────── HTML／CSS 簡化畫面 ─────────────────────────

/** 主畫面（沒有實際截圖時用，例如「持續追蹤」已打開的樣子） */
export function MainMock({
  trackerId,
  tracking,
  children,
}: {
  trackerId: string;
  tracking: boolean;
  children?: ReactNode;
}) {
  return (
    <Screen label="Traccar Client 主畫面（示意）" ratio="640 / 560">
      <div className="tg-mock">
        <p className="tg-mock-title">Traccar Client</p>
        <div className="tg-mock-card">
          <h4>追蹤</h4>
          <p className="tg-mock-label">裝置識別碼</p>
          <p className="tg-mock-value">{trackerId}</p>
          <div className="tg-mock-row">
            <span>持續追蹤</span>
            <span className="tg-switch" data-on={tracking} />
          </div>
          <div className="tg-mock-btns">
            <span>傳送位置</span>
            <span>顯示狀態</span>
          </div>
        </div>
      </div>
      {children}
    </Screen>
  );
}

/** 設定畫面：伺服器網址與裝置識別碼 */
export function SettingsMock({
  serverUrl,
  trackerId,
  children,
}: {
  serverUrl: string;
  trackerId: string;
  children?: ReactNode;
}) {
  return (
    <Screen label="Traccar Client 設定畫面（示意）" ratio="auto">
      <div className="tg-mock">
        <p className="tg-mock-title tg-mock-bar">
          <span>設定</span>
          <span className="tg-qr-icon" aria-hidden />
        </p>
        <div className="tg-mock-card">
          <p className="tg-mock-label">裝置識別碼</p>
          <p className="tg-mock-field">{trackerId}</p>
          <p className="tg-mock-label">伺服器網址</p>
          <p className="tg-mock-field">{serverUrl}</p>
          <div className="tg-mock-btns">
            <span>儲存</span>
            <span>取消</span>
          </div>
        </div>
      </div>
      {children}
    </Screen>
  );
}

/** Android 的定位權限畫面（沒有實際截圖，先用示意） */
export function AndroidPermissionMock({ children }: { children?: ReactNode }) {
  return (
    <Screen label="Android 定位權限（示意）" ratio="auto">
      <div className="tg-mock tg-mock-dim">
        <div className="tg-mock-dialog">
          <p className="tg-mock-label">Traccar Client 的位置資訊存取權</p>
          <ul className="tg-mock-options">
            <li data-picked>一律允許</li>
            <li>僅在使用應用程式時允許</li>
            <li>不允許</li>
          </ul>
        </div>
      </div>
      {children}
    </Screen>
  );
}

/** 商店頁示意：App 名稱與圖示 */
export function StoreMock() {
  return (
    <Screen label="商店中的 Traccar Client（示意）" ratio="640 / 300">
      <div className="tg-mock tg-store">
        <span className="tg-store-icon" aria-hidden />
        <div>
          <p className="tg-store-name">Traccar Client</p>
          <p className="tg-mock-label">Traccar</p>
          <span className="tg-store-btn">取得</span>
        </div>
      </div>
    </Screen>
  );
}
