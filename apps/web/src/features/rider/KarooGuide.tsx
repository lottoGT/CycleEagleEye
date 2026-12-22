/**
 * Karoo 擴充安裝與配對步驟元件，供 DeviceChoice（騎乘頁）與 JoinPage（加入成功頁）共用。
 * 「安裝 App」預設收合並標註第一次才需要，避免每次活動都誤以為要重新下載 APK。
 * 步驟圖解放於 apps/web/public/guide/karoo/，compact 模式將圖解收合成「看圖解」。
 */
import { useEffect, useState } from 'react';
import { Button, toast } from '../../ui/index.js';
import { riderApi } from './api.js';
import { buildApkShareData, KAROO_APK_COPIED_MESSAGE } from './karooShare.js';

export const KAROO_GUIDE_IMAGES = {
  extensions: {
    src: '/guide/karoo/step-extensions.svg',
    alt: 'Karoo 擴充功能畫面示意：列表找到「CycleEagleEye ✓ 已安裝」，點右側的「開啟」按鈕',
    caption: '在「擴充功能」清單找到 CycleEagleEye，點「開啟」',
  },
  pair: {
    src: '/guide/karoo/step-pair.webp',
    alt: 'Karoo CycleEagleEye 未配對畫面：輸入伺服器網址與 6 位數配對碼後點「配對」',
    caption: '輸入 6 位數配對碼（圖中網址與配對碼為示意）',
  },
  paired: {
    src: '/guide/karoo/step-paired.webp',
    alt: 'Karoo CycleEagleEye 已配對畫面：顯示活動名稱、車手顏色與名稱、以及「回傳中」狀態',
    caption: '出現活動名稱與「回傳中」代表配對成功',
  },
} as const;

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  }
}

export function isShareAbortError(err: unknown): boolean {
  return err instanceof DOMException && err.name === 'AbortError';
}

export function useKarooApkAvailable(active: boolean): boolean {
  const [apkAvailable, setApkAvailable] = useState(false);

  useEffect(() => {
    if (!active) return;
    let alive = true;
    void riderApi.hasKarooApk().then((ok) => {
      if (alive) setApkAvailable(ok);
    });
    return () => {
      alive = false;
    };
  }, [active]);

  return apkAvailable;
}

export function KarooInstallDetails() {
  const [apkNote, setApkNote] = useState<string | null>(null);

  const handleShareApk = async () => {
    setApkNote(null);
    const shareData = buildApkShareData(window.location.origin);
    if (typeof navigator.share === 'function') {
      try {
        await navigator.share(shareData);
        return;
      } catch (err) {
        if (isShareAbortError(err)) return;
      }
    }
    const copied = await copyText(shareData.url);
    const msg = copied ? KAROO_APK_COPIED_MESSAGE : `無法複製連結，請手動複製：${shareData.url}`;
    setApkNote(msg);
    toast(copied ? KAROO_APK_COPIED_MESSAGE : '無法複製連結', copied ? 'ok' : 'error');
  };

  return (
    <details className="rd-details rd-karoo-install">
      <summary>
        第 1 步：安裝 App（<strong>第一次才需要</strong>，已經裝過請跳過）
      </summary>
      <div className="rd-karoo-install-body">
        <Button variant="primary" className="rd-big" onClick={() => void handleShareApk()}>
          分享到 Hammerhead 安裝
        </Button>
        {apkNote ? (
          <p className="rd-karoo-note" role="status">
            {apkNote}
          </p>
        ) : null}
        <p className="rd-hint">
          在分享選單選 Hammerhead，車錶連上 Wi-Fi 後會自動安裝。已經裝過請跳過這一步。
        </p>
      </div>
    </details>
  );
}

function KarooGuideFigure({
  src,
  alt,
  caption,
  compact,
}: {
  src: string;
  alt: string;
  caption: string;
  compact: boolean;
}) {
  const figure = (
    <figure className="rd-karoo-figure">
      <img className="rd-karoo-shot" src={src} alt={alt} width={480} height={800} loading="lazy" />
      <figcaption className="rd-karoo-caption">{caption}</figcaption>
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

export function KarooPairingSteps({
  pairingCode,
  showInlineCode = true,
  compact = false,
  apkAvailable: apkAvailableOverride,
}: {
  pairingCode?: string;
  showInlineCode?: boolean;
  compact?: boolean;
  apkAvailable?: boolean;
}) {
  const fetchedApkAvailable = useKarooApkAvailable(apkAvailableOverride === undefined);
  const apkAvailable = apkAvailableOverride ?? fetchedApkAvailable;
  const openStepNum = apkAvailable ? 2 : 1;
  const pairStepNum = apkAvailable ? 3 : 2;
  const trimmedCode = pairingCode?.trim() ?? '';

  return (
    <div className={compact ? 'rd-karoo-steps rd-karoo-steps-compact' : 'rd-karoo-steps'}>
      {apkAvailable ? <KarooInstallDetails /> : null}

      <div className="rd-karoo-step">
        <h3>第 {openStepNum} 步：在車錶打開「擴充功能 → CycleEagleEye」</h3>
        <p className="rd-karoo-flow">
          在 Karoo 主畫面進入「應用程式 → 擴充功能」（依車錶版本也可能直接顯示「擴充功能」），找到列表中的「CycleEagleEye」並點「開啟」。
        </p>
        <KarooGuideFigure
          src={KAROO_GUIDE_IMAGES.extensions.src}
          alt={KAROO_GUIDE_IMAGES.extensions.alt}
          caption={KAROO_GUIDE_IMAGES.extensions.caption}
          compact={compact}
        />
      </div>

      <div className="rd-karoo-step">
        <h3>第 {pairStepNum} 步：輸入配對碼</h3>
        <p className="rd-karoo-flow">
          如果畫面上還是上一場活動，先點「配對新活動」（或「換活動」）；接著輸入
          {showInlineCode && trimmedCode ? (
            <>
              配對碼 <strong className="tg-code">{trimmedCode}</strong>
            </>
          ) : (
            '上面的 6 位數配對碼'
          )}
          並點「配對」。
        </p>
        <KarooGuideFigure
          src={KAROO_GUIDE_IMAGES.pair.src}
          alt={KAROO_GUIDE_IMAGES.pair.alt}
          caption={KAROO_GUIDE_IMAGES.pair.caption}
          compact={compact}
        />
      </div>

      <div className="rd-karoo-step">
        <h3>完成：確認已配對</h3>
        <p className="rd-karoo-flow">
          看到活動名稱、你的名字與顏色，以及狀態顯示「待開始」或「回傳中」，就代表配對成功。開始記錄騎乘就會自動回報位置。
        </p>
        <KarooGuideFigure
          src={KAROO_GUIDE_IMAGES.paired.src}
          alt={KAROO_GUIDE_IMAGES.paired.alt}
          caption={KAROO_GUIDE_IMAGES.paired.caption}
          compact={compact}
        />
      </div>

      <div className="rd-karoo-step">
        <h3>建議：資料頁版面</h3>
        <p className="rd-karoo-flow">
          建議在騎乘設定檔新增一頁，放一格「儀表板＋聊天」（上半為約騎儀表板、下半為大字聊天）。若想在地圖頁看功率走勢，可選「約騎儀表板（縮放功率）」，建議放在地圖頁上半部、大約半個畫面高。騎乘中 Karoo 會關閉 Wi-Fi，請保持手機的 Hammerhead App 連線才能接收聊天與回報位置。
        </p>
      </div>
    </div>
  );
}
