/**
 * Garmin Connect IQ 資料欄位安裝與配對步驟元件，供 DeviceChoice（騎乘頁）與 JoinPage（加入成功頁）共用。
 * 「安裝欄位」與「進階／手動填寫」預設收合，避免每次活動重複設定。
 */
import { useEffect, useRef, useState } from 'react';
import { Button, toast } from '../../ui/index.js';
import { formatGarminSetupCode, normalizeGarminServerUrl } from './garminSetupCode.js';
import { copyText } from './KarooGuide.js';

export const GARMIN_PASTE_SHOT_SRC = '/garmin-guide/paste-setup-code.png';

type CopiedTarget = 'setup' | 'code' | 'server' | null;

function selectElementText(el: HTMLElement | null): void {
  if (!el || typeof window === 'undefined' || typeof document === 'undefined') return;
  try {
    const selection = window.getSelection();
    if (!selection) return;
    const range = document.createRange();
    range.selectNodeContents(el);
    selection.removeAllRanges();
    selection.addRange(range);
  } catch {
    /* 瀏覽器不支援選取時靜默忽略 */
  }
}

export function GarminInstallDetails({ garminStoreUrl }: { garminStoreUrl: string }) {
  const trimmedUrl = garminStoreUrl.trim();
  return (
    <details className="rd-details rd-karoo-install">
      <summary>
        第 1 步：安裝欄位（<strong>第一次才需要</strong>，已經裝過請跳過）
      </summary>
      <div className="rd-karoo-install-body">
        {trimmedUrl ? (
          <a className="ui-btn ui-btn-primary rd-big" href={trimmedUrl} target="_blank" rel="noopener">
            到 Garmin 商店安裝
          </a>
        ) : null}
        <p className="rd-hint">
          安裝後車錶連上手機就會同步。支援 Edge 530、540、550、830、840、850、1030 Plus、1040、1050、1060、Explore 2／3、MTB；530／830／1030 Plus 每 15 秒取樣、每 5 分鐘批次上傳一次軌跡（新款機型每 2.5 秒取樣、約每 10 秒即時上傳）。
        </p>
      </div>
    </details>
  );
}

function GarminPasteFigure({ compact }: { compact: boolean }) {
  const [hidden, setHidden] = useState(false);
  const imgRef = useRef<HTMLImageElement | null>(null);

  useEffect(() => {
    const img = imgRef.current;
    if (img && img.complete && img.naturalWidth === 0) {
      setHidden(true);
    }
  }, []);

  if (hidden) return null;

  const figure = (
    <figure className="rd-garmin-figure">
      <img
        ref={imgRef}
        className="rd-garmin-shot"
        src={GARMIN_PASTE_SHOT_SRC}
        alt="Garmin Connect App 設定畫面示意：把 Garmin 設定碼貼到「配對碼」欄，伺服器欄留空即可"
        onError={() => setHidden(true)}
      />
      <figcaption className="rd-karoo-caption">把設定碼貼到「配對碼」欄，伺服器欄留空即可</figcaption>
    </figure>
  );

  if (compact) {
    return (
      <details className="rd-details rd-karoo-fig-toggle">
        <summary>看圖解</summary>
        {figure}
      </details>
    );
  }
  return figure;
}

export function GarminGuide({
  pairingCode,
  garminStoreUrl,
  compact = false,
  serverOrigin,
}: {
  pairingCode: string;
  garminStoreUrl: string;
  compact?: boolean;
  serverOrigin?: string;
}) {
  const [copied, setCopied] = useState<CopiedTarget>(null);
  const setupCodeRef = useRef<HTMLElement | null>(null);
  const pairingCodeRef = useRef<HTMLElement | null>(null);
  const serverUrlRef = useRef<HTMLElement | null>(null);

  const rawOrigin = serverOrigin ?? (typeof window !== 'undefined' ? window.location.origin : '');
  const serverUrl = normalizeGarminServerUrl(rawOrigin) ?? rawOrigin.trim();
  const setupCode = formatGarminSetupCode(rawOrigin, pairingCode);
  const displaySetupCode = setupCode || pairingCode;

  const handleCopy = async (
    target: Exclude<CopiedTarget, null>,
    text: string,
    label: string,
    el: HTMLElement | null,
  ) => {
    const ok = await copyText(text);
    if (ok) {
      setCopied(target);
      toast(`已複製${label}`, 'ok');
    } else {
      setCopied(null);
      selectElementText(el);
      toast(`無法自動複製${label}，已選取文字，請長按複製`, 'error');
    }
  };

  return (
    <div className={compact ? 'rd-karoo-steps rd-karoo-steps-compact' : 'rd-karoo-steps'}>
      <GarminInstallDetails garminStoreUrl={garminStoreUrl} />
      <div className="rd-karoo-step">
        <h3>第 2 步：貼上 Garmin 設定碼</h3>
        <p className="rd-karoo-flow">
          到 Garmin Connect App（或電腦的 Garmin Express）→ 裝置 → 你的 Edge → Connect IQ 應用程式 → CycleEagleEye → 設定，把設定碼<strong>貼到「配對碼」欄</strong>，伺服器欄留空即可。
        </p>
        <div className="rd-garmin-setup-row">
          <Button
            type="button"
            variant="primary"
            className="rd-garmin-setup-btn"
            onClick={() => void handleCopy('setup', displaySetupCode, 'Garmin 設定碼', setupCodeRef.current)}
          >
            {copied === 'setup' ? '已複製 Garmin 設定碼' : '複製 Garmin 設定碼'}
          </Button>
          <code ref={setupCodeRef} className="rd-garmin-setup-code">
            {displaySetupCode}
          </code>
        </div>
        <GarminPasteFigure compact={compact} />
        <details className="rd-details rd-garmin-manual">
          <summary>進階／手動填寫</summary>
          <div className="rd-garmin-manual-body">
            <p className="rd-hint">也可以分開填入 6 位數配對碼與伺服器網址：</p>
            <div className="rd-garmin-manual-row">
              <div className="rd-garmin-manual-meta">
                <span className="rd-hint">配對碼</span>
                <code ref={pairingCodeRef} className="tg-code">
                  {pairingCode}
                </code>
              </div>
              <Button
                type="button"
                size="sm"
                onClick={() => void handleCopy('code', pairingCode, '配對碼', pairingCodeRef.current)}
              >
                {copied === 'code' ? '已複製' : '複製配對碼'}
              </Button>
            </div>
            {serverUrl ? (
              <div className="rd-garmin-manual-row">
                <div className="rd-garmin-manual-meta">
                  <span className="rd-hint">伺服器網址</span>
                  <code ref={serverUrlRef} className="rd-garmin-manual-url">
                    {serverUrl}
                  </code>
                </div>
                <Button
                  type="button"
                  size="sm"
                  onClick={() => void handleCopy('server', serverUrl, '伺服器網址', serverUrlRef.current)}
                >
                  {copied === 'server' ? '已複製' : '複製伺服器網址'}
                </Button>
              </div>
            ) : null}
          </div>
        </details>
      </div>
      <div className="rd-karoo-step">
        <h3>第 3 步：加到資料頁（第一次設定）</h3>
        <p className="rd-karoo-flow">在上一步的設定中選「版面」並儲存。</p>
        <p className="rd-karoo-flow">車錶上 騎乘設定檔 → 資料頁 → 選一格 → Connect IQ → CycleEagleEye</p>
        <ul className="rd-karoo-flow">
          <li><strong>儀表板＋聊天</strong>（預設）建議用 1 格整頁，上方看數據，下方看訊息。</li>
          <li><strong>只有聊天</strong>建議用約 3/4 頁，小格優先顯示最新一則。</li>
          <li><strong>只有儀表板</strong>建議用半頁，方便搭配其他欄位。</li>
          <li><strong>儀表板（縮放功率）</strong>建議用約半頁（支援的機型可放地圖頁上方），左邊看自動縮放 90 秒功率圖與 2×2 數據，右邊看風向、心率與踏頻。</li>
        </ul>
        <p className="rd-hint">四種版面都會回報位置。Edge 530、830、1030 Plus 的聊天每 5 分鐘隨位置批次上傳更新。</p>
      </div>
      <p className="rd-hint rd-garmin-reminder">騎車時手機要帶著、藍牙開著，Garmin Connect App 不要關。</p>
    </div>
  );
}
