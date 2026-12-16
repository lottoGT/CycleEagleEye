/**
 * Garmin Connect IQ 資料欄位安裝與配對步驟元件，供 DeviceChoice（騎乘頁）與 JoinPage（加入成功頁）共用。
 * 「安裝欄位」預設收合並標註第一次才需要，避免每次活動重複設定。
 */
import { useState } from 'react';
import { Button, toast } from '../../ui/index.js';
import { copyText } from './KarooGuide.js';

export function GarminInstallDetails({ garminStoreUrl }: { garminStoreUrl: string }) {
  return (
    <details className="rd-details rd-karoo-install">
      <summary>
        第 1 步：安裝欄位（<strong>第一次才需要</strong>，已經裝過請跳過）
      </summary>
      <div className="rd-karoo-install-body">
        <a className="ui-btn ui-btn-primary rd-big" href={garminStoreUrl} target="_blank" rel="noopener">
          到 Garmin 商店安裝
        </a>
        <p className="rd-hint">
          安裝後車錶連上手機就會同步。支援 Edge 540、550、840、850、1040、1050、1060、Explore 2／3、MTB；舊款 530／830／1030 不支援。
        </p>
      </div>
    </details>
  );
}

export function GarminGuide({
  pairingCode,
  garminStoreUrl,
  compact = false,
}: {
  pairingCode: string;
  garminStoreUrl: string;
  compact?: boolean;
}) {
  const [copied, setCopied] = useState(false);

  const handleCopyCode = async () => {
    const ok = await copyText(pairingCode);
    setCopied(ok);
    toast(ok ? '已複製配對碼' : '無法複製配對碼，請手動輸入', ok ? 'ok' : 'error');
  };

  return (
    <div className={compact ? 'rd-karoo-steps rd-karoo-steps-compact' : 'rd-karoo-steps'}>
      {garminStoreUrl ? <GarminInstallDetails garminStoreUrl={garminStoreUrl} /> : null}
      <div className="rd-karoo-step">
        <h3>第 2 步：填配對碼</h3>
        <p className="rd-karoo-flow">
          打開 Garmin Connect App → 裝置 → 你的 Edge → Connect IQ 應用程式 → CycleEagleEye → 設定 → 配對碼填{' '}
          <span className="rd-garmin-code-inline">
            <strong className="tg-code">{pairingCode}</strong>
            <Button type="button" size="sm" onClick={() => void handleCopyCode()}>
              {copied ? '已複製' : '複製配對碼'}
            </Button>
          </span>
        </p>
      </div>
      <div className="rd-karoo-step">
        <h3>第 3 步：加到資料頁（只第一次）</h3>
        <p className="rd-karoo-flow">車錶上 騎乘設定檔 → 資料頁 → 選一格 → Connect IQ → CycleEagleEye</p>
      </div>
      <p className="rd-hint rd-garmin-reminder">騎車時手機要帶著、藍牙開著，Garmin Connect App 不要關。</p>
    </div>
  );
}
