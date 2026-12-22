import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { GARMIN_PASTE_SHOT_SRC, GarminGuide } from './GarminGuide.js';

describe('GarminGuide', () => {
  it('renders setup code copy button, instructions, screenshot slot, manual details, and corrected CIQ 3.3 hint', () => {
    const html = renderToStaticMarkup(
      <GarminGuide
        pairingCode="071713"
        garminStoreUrl="https://apps.garmin.com/apps/test"
        serverOrigin="https://demo-mac.example.ts.net"
      />,
    );

    expect(html).toContain('第 1 步：安裝欄位');
    expect(html).toContain('第一次才需要');
    expect(html).not.toContain('<details class="rd-details rd-karoo-install" open');
    expect(html).toContain('href="https://apps.garmin.com/apps/test"');
    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="noopener"');
    expect(html).toContain('到 Garmin 商店安裝');
    expect(html).toContain('530／830／1030 Plus 每 15 秒取樣、每 5 分鐘批次上傳一次軌跡');

    expect(html).toContain('第 2 步：貼上 Garmin 設定碼');
    expect(html).toContain('Garmin Connect App（或電腦的 Garmin Express）');
    expect(html).toContain('貼到「配對碼」欄');
    expect(html).toContain('伺服器欄留空即可');
    expect(html).toContain('複製 Garmin 設定碼');
    expect(html).toContain('https://demo-mac.example.ts.net#071713');

    // Reserved screenshot placeholder
    expect(html).toContain(`src="${GARMIN_PASTE_SHOT_SRC}"`);
    expect(html).toContain('/garmin-guide/paste-setup-code.png');

    // Collapsed manual entry section with separate copy buttons
    expect(html).toContain('<details class="rd-details rd-garmin-manual">');
    expect(html).not.toContain('<details class="rd-details rd-garmin-manual" open');
    expect(html).toContain('進階／手動填寫');
    expect(html).toContain('<code class="tg-code">071713</code>');
    expect(html).toContain('複製配對碼');
    expect(html).toContain('https://demo-mac.example.ts.net');
    expect(html).toContain('複製伺服器網址');

    expect(html).toContain('第 3 步：加到資料頁');
    expect(html).toContain('車錶上 騎乘設定檔 → 資料頁 → 選一格 → Connect IQ → CycleEagleEye');
    expect(html).toContain('儀表板（縮放功率）');
    expect(html).toContain('四種版面都會回報位置');
    expect(html).toContain('騎車時手機要帶著、藍牙開著，Garmin Connect App 不要關。');
  });

  it('hides only the store install button when garminStoreUrl is empty while keeping step 2 setup code visible', () => {
    const html = renderToStaticMarkup(
      <GarminGuide
        pairingCode="654321"
        garminStoreUrl=""
        serverOrigin="https://demo-mac.example.ts.net"
        compact
      />,
    );

    expect(html).toContain('rd-karoo-steps-compact');
    expect(html).toContain('第 1 步：安裝欄位');
    expect(html).not.toContain('到 Garmin 商店安裝');
    expect(html).toContain('第 2 步：貼上 Garmin 設定碼');
    expect(html).toContain('複製 Garmin 設定碼');
    expect(html).toContain('https://demo-mac.example.ts.net#654321');
    expect(html).toContain('<code class="tg-code">654321</code>');
  });
});
