import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { PrivacyZonePickerModal } from './PrivacyZonesSection.js';
import type { CenterMethod } from './privacyZones.js';

vi.mock('leaflet', () => ({ default: {} }));

function picker(joinMethod: CenterMethod) {
  return renderToStaticMarkup(
    <PrivacyZonePickerModal
      eventId="test" riderToken="private-token" joinMethod={joinMethod}
      title="住家／出發地隱私區" region="TW" route={null} existingZones={[]}
      initialLocation={null} fallbackCenter={null} initialRadiusM={500} initialLabel="家"
      busy={false} onConfirm={vi.fn()} onCancel={vi.fn()}
    />,
  );
}

describe('join privacy center picker', () => {
  it('opens a map with a required center, private label and four radius choices', () => {
    const html = picker('map');
    expect(html).toContain('移到目前位置');
    expect(html).toContain('value="家"');
    for (const m of [300, 500, 800, 1000]) expect(html).toContain(`>${m} m</button>`);
    expect(html).toContain('aria-pressed="true">500 m');
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>儲存隱私區/);
    expect(html).not.toContain('private-token');
  });

  it('distinguishes submitted address searches from local coordinate input', () => {
    const address = picker('address');
    expect(address).toContain('Nominatim');
    expect(address).toContain('aria-label="搜尋地址"');
    const coordinates = picker('coordinates');
    expect(coordinates).toContain('aria-label="輸入座標"');
    expect(coordinates).not.toContain('Nominatim');
    for (const html of [address, coordinates]) {
      expect(html).toContain('autoComplete="off"');
      expect(html).not.toContain('移到目前位置');
      expect(html).toMatch(/<button[^>]*disabled=""[^>]*>儲存隱私區/);
    }
  });
});
