import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { DeviceChoice, LegacyDeviceNotice, deviceChoiceOrder, parseGarminStoreUrl } from './DeviceChoice.js';

describe('DeviceChoice', () => {
  it('omits garmin when garminStoreUrl is empty and appends it after karoo when set', () => {
    expect(deviceChoiceOrder('')).toEqual(['traccar', 'karoo']);
    expect(deviceChoiceOrder('   ')).toEqual(['traccar', 'karoo']);
    expect(deviceChoiceOrder('https://apps.garmin.com/apps/test')).toEqual([
      'traccar',
      'karoo',
      'garmin',
    ]);
  });

  it('parses garminStoreUrl safely from config payloads', () => {
    expect(parseGarminStoreUrl(null)).toBe('');
    expect(parseGarminStoreUrl({})).toBe('');
    expect(parseGarminStoreUrl({ garminStoreUrl: 123 })).toBe('');
    expect(parseGarminStoreUrl({ garminStoreUrl: ' https://apps.garmin.com/apps/test ' })).toBe(
      'https://apps.garmin.com/apps/test',
    );
  });

  it('hides the Garmin option in rendered markup when garminStoreUrl is empty', () => {
    const html = renderToStaticMarkup(
      <DeviceChoice eventId="e1" value="web" pairingCode="123456" garminStoreUrl="" onChange={() => {}} />,
    );
    expect(html).toContain('Karoo 車錶');
    expect(html).not.toContain('這支手機的網頁');
    expect(html).toContain('關掉螢幕也會持續回報，不用一直開著網頁');
    expect(html).not.toContain('Garmin 車錶');
  });

  it('shows the Garmin option in rendered markup when garminStoreUrl is set', () => {
    const html = renderToStaticMarkup(
      <DeviceChoice
        eventId="e1"
        value="web"
        pairingCode="123456"
        garminStoreUrl="https://apps.garmin.com/apps/test"
        onChange={() => {}}
      />,
    );
    expect(html).toContain('Garmin 車錶');
    expect(html).toContain('Edge 540／840／1040／1050 等新款，要帶手機');
  });

  it('renders GarminGuide inline when value is garmin unless guide is hidden, even without garminStoreUrl', () => {
    const withGuide = renderToStaticMarkup(
      <DeviceChoice
        eventId="e1"
        value="garmin"
        pairingCode="123456"
        garminStoreUrl="https://apps.garmin.com/apps/test"
        onChange={() => {}}
      />,
    );
    expect(withGuide).toContain('到 Garmin 商店安裝');
    expect(withGuide).toContain('複製 Garmin 設定碼');
    expect(withGuide).toContain('複製配對碼');

    const withoutStoreUrl = renderToStaticMarkup(
      <DeviceChoice
        eventId="e1"
        value="garmin"
        pairingCode="123456"
        garminStoreUrl=""
        onChange={() => {}}
      />,
    );
    expect(withoutStoreUrl).not.toContain('到 Garmin 商店安裝');
    expect(withoutStoreUrl).toContain('複製 Garmin 設定碼');

    const withoutGuide = renderToStaticMarkup(
      <DeviceChoice
        eventId="e1"
        value="garmin"
        pairingCode="123456"
        showKarooGuide={false}
        garminStoreUrl="https://apps.garmin.com/apps/test"
        onChange={() => {}}
      />,
    );
    expect(withoutGuide).not.toContain('到 Garmin 商店安裝');
    expect(withoutGuide).not.toContain('複製 Garmin 設定碼');
  });
});

it('舊 web 車手看到停用提示並能直接切換至同場 Traccar 教學', () => {
  const html = renderToStaticMarkup(<LegacyDeviceNotice device="web" eventId="e1" />);
  expect(html).toContain('手機網頁定位已停用，請改用 Traccar');
  expect(html).toContain('href="/ride/e1/traccar"');
  expect(renderToStaticMarkup(<LegacyDeviceNotice device="traccar" eventId="e1" />)).toBe('');
});
