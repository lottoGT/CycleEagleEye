import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { GarminGuide } from './GarminGuide.js';

describe('GarminGuide', () => {
  it('renders all three setup steps, pairing code with tg-code, copy button, and reminder', () => {
    const html = renderToStaticMarkup(
      <GarminGuide pairingCode="123456" garminStoreUrl="https://apps.garmin.com/apps/test" />,
    );

    expect(html).toContain('第 1 步：安裝欄位');
    expect(html).toContain('第一次才需要');
    expect(html).not.toContain('<details class="rd-details rd-karoo-install" open');
    expect(html).toContain('href="https://apps.garmin.com/apps/test"');
    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="noopener"');
    expect(html).toContain('到 Garmin 商店安裝');
    expect(html).toContain('舊款 530／830／1030 不支援');

    expect(html).toContain('第 2 步：填配對碼');
    expect(html).toContain('<strong class="tg-code">123456</strong>');
    expect(html).toContain('複製配對碼');

    expect(html).toContain('第 3 步：加到資料頁');
    expect(html).toContain('車錶上 騎乘設定檔 → 資料頁 → 選一格 → Connect IQ → CycleEagleEye');
    expect(html).toContain('騎車時手機要帶著、藍牙開著，Garmin Connect App 不要關。');
  });

  it('omits step 1 install details when garminStoreUrl is empty', () => {
    const html = renderToStaticMarkup(<GarminGuide pairingCode="654321" garminStoreUrl="" compact />);

    expect(html).toContain('rd-karoo-steps-compact');
    expect(html).not.toContain('到 Garmin 商店安裝');
    expect(html).toContain('<strong class="tg-code">654321</strong>');
  });
});
