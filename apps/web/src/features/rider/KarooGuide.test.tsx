import { statSync } from 'node:fs';
import { resolve } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { DeviceChoice } from './DeviceChoice.js';
import { KAROO_GUIDE_IMAGES, KarooInstallDetails, KarooPairingSteps } from './KarooGuide.js';

describe('KarooGuide', () => {
  it('renders all steps, pairing code, images, and alt texts when APK is available', () => {
    const html = renderToStaticMarkup(<KarooPairingSteps pairingCode="482913" apkAvailable />);

    expect(html).toContain('第 1 步：安裝 App');
    expect(html).toContain('第一次才需要');
    expect(html).not.toContain('<details class="rd-details rd-karoo-install" open');
    expect(html).toContain('分享到 Hammerhead 安裝');

    expect(html).toContain('第 2 步：在車錶打開「擴充功能 → CycleEagleEye」');
    expect(html).toContain('第 3 步：輸入配對碼');
    expect(html).toContain('<strong class="tg-code">482913</strong>');
    expect(html).toContain('配對新活動');
    expect(html).toContain('完成：確認已配對');
    expect(html).toContain('建議在騎乘設定檔新增一頁，放一格「儀表板＋聊天」');
    expect(html).toContain('約騎儀表板（縮放功率）');
    expect(html).toContain('建議放在地圖頁上半部、大約半個畫面高');
    expect(html).not.toContain('快速回話');
    expect(html).not.toContain('AXS');
    expect(html).not.toContain('Configure Controls');

    for (const img of Object.values(KAROO_GUIDE_IMAGES)) {
      expect(html).toContain(`src="${img.src}"`);
      expect(html).toContain(`alt="${img.alt}"`);
    }
    expect(html).not.toContain('看圖解');
  });

  it('omits step 1 and renumbers steps when APK is unavailable', () => {
    const html = renderToStaticMarkup(<KarooPairingSteps pairingCode="654321" apkAvailable={false} />);

    expect(html).not.toContain('分享到 Hammerhead 安裝');
    expect(html).toContain('第 1 步：在車錶打開「擴充功能 → CycleEagleEye」');
    expect(html).toContain('第 2 步：輸入配對碼');
    expect(html).toContain('<strong class="tg-code">654321</strong>');
    expect(html).toContain('完成：確認已配對');
  });

  it('collapses guide images under 看圖解 in compact mode (including DeviceChoice)', () => {
    const html = renderToStaticMarkup(<KarooPairingSteps pairingCode="482913" compact apkAvailable />);

    expect(html).toContain('rd-karoo-steps-compact');
    expect(html).toContain('<summary>看圖解</summary>');
    expect(html).not.toContain('<details class="rd-details rd-karoo-fig-toggle" open');
    for (const img of Object.values(KAROO_GUIDE_IMAGES)) {
      expect(html).toContain(`src="${img.src}"`);
      expect(html).toContain(`alt="${img.alt}"`);
    }

    const deviceHtml = renderToStaticMarkup(
      <DeviceChoice eventId="e1" value="karoo" pairingCode="482913" garminStoreUrl="" onChange={() => {}} />,
    );
    expect(deviceHtml).toContain('rd-karoo-steps-compact');
    expect(deviceHtml).toContain('<summary>看圖解</summary>');
    expect(deviceHtml).toContain('<strong class="tg-code">482913</strong>');
  });

  it('renders KarooInstallDetails collapsed by default with Hammerhead share button', () => {
    const html = renderToStaticMarkup(<KarooInstallDetails />);
    expect(html).toContain('第 1 步：安裝 App');
    expect(html).toContain('分享到 Hammerhead 安裝');
    expect(html).not.toContain('<details class="rd-details rd-karoo-install" open');
  });

  it('ships all guide image files under apps/web/public/guide/karoo within 150 KB', () => {
    const publicDir = resolve(process.cwd(), 'apps/web/public');
    for (const img of Object.values(KAROO_GUIDE_IMAGES)) {
      const fullPath = resolve(publicDir, img.src.replace(/^\//, ''));
      const stat = statSync(fullPath);
      expect(stat.size).toBeGreaterThan(0);
      expect(stat.size).toBeLessThanOrEqual(150 * 1024);
    }
  });
});
