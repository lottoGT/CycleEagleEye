import { describe, expect, it } from 'vitest';
import {
  PRIVACY_RADIUS_MAX_M,
  PRIVACY_RADIUS_MIN_M,
  clampPrivacyRadius,
  parsePrivacyCoordinates,
  joinPrivacyAction,
  sameZone,
  endpointPrivacyCopy,
  privacyExplanation,
  removePrivacyZone,
  upsertPrivacyZone,
  validatePrivacyZoneDraft,
  zoneDisplayName,
} from './privacyZones.js';

describe('rider privacyZones helpers', () => {
  it('formats endpoint switch copy and explanation text according to event.privacyEndpointM', () => {
    const def = endpointPrivacyCopy({});
    expect(def.endpointM).toBe(300);
    expect(def.disabled).toBe(false);
    expect(def.disabledNotice).toBeNull();
    expect(def.startLabel).toBe('隱藏我的起點（前 300 公尺）');
    expect(def.endLabel).toBe('隱藏我的終點（最後 300 公尺）');

    const custom = endpointPrivacyCopy({ privacyEndpointM: 500 });
    expect(custom.endpointM).toBe(500);
    expect(custom.disabled).toBe(false);
    expect(custom.startLabel).toBe('隱藏我的起點（前 500 公尺）');
    expect(custom.endLabel).toBe('隱藏我的終點（最後 500 公尺）');

    const off = endpointPrivacyCopy({ privacyEndpointM: 0 });
    expect(off.endpointM).toBe(0);
    expect(off.disabled).toBe(true);
    expect(off.disabledNotice).toBe('主辦人已關閉起終點隱藏');
    expect(off.startLabel).toBe('隱藏我的起點');
    expect(off.endLabel).toBe('隱藏我的終點');

    expect(privacyExplanation({})).toBe(
      '區內的位置不會給其他人看，也不會出現在影片和回顧；即使關閉上方的起終點隱藏也會持續生效。',
    );
    expect(privacyExplanation({ privacyEndpointM: 0 })).toBe(
      '區內的位置不會給其他人看，也不會出現在影片和回顧。',
    );
  });

  it('validates draft location, radius (100..1000), and label trimming', () => {
    expect(validatePrivacyZoneDraft({ location: null, radiusM: 300, label: '家' }).ok).toBe(false);
    expect(validatePrivacyZoneDraft({ location: { lat: 25.03, lng: 121.56 }, radiusM: 50, label: '' }).ok).toBe(false);
    expect(validatePrivacyZoneDraft({ location: { lat: 25.03, lng: 121.56 }, radiusM: 1200, label: '' }).ok).toBe(false);
    expect(
      validatePrivacyZoneDraft({ location: { lat: 25.03, lng: 121.56 }, radiusM: 300, label: 'a'.repeat(21) }).ok,
    ).toBe(false);

    const ok = validatePrivacyZoneDraft({
      location: { lat: 25.033123456, lng: 121.565987654 },
      radiusM: 400,
      label: '  住家  ',
    });
    expect(ok).toEqual({
      ok: true,
      zone: { lat: 25.033123, lng: 121.565988, radiusM: 400, label: '住家' },
    });

    const blankLabel = validatePrivacyZoneDraft({
      location: { lat: 25.03, lng: 121.56 },
      radiusM: 200,
      label: '   ',
    });
    expect(blankLabel.ok && blankLabel.zone.label).toBeUndefined();
  });

  it('enforces max 3 zones, supports edit/remove, clamps radius, and formats fallback names', () => {
    expect(clampPrivacyRadius(50)).toBe(PRIVACY_RADIUS_MIN_M);
    expect(clampPrivacyRadius(1500)).toBe(PRIVACY_RADIUS_MAX_M);
    expect(clampPrivacyRadius(349.6)).toBe(350);

    const z1 = { lat: 25.01, lng: 121.51, radiusM: 200, label: '家' };
    const z2 = { lat: 25.02, lng: 121.52, radiusM: 300 };
    const z3 = { lat: 25.03, lng: 121.53, radiusM: 400, label: '公司' };
    const z4 = { lat: 25.04, lng: 121.54, radiusM: 500 };

    expect(upsertPrivacyZone([z1, z2, z3], z4, null)).toBeNull();
    const replaced = upsertPrivacyZone([z1, z2, z3], z4, 1);
    expect(replaced).toEqual([z1, z4, z3]);
    expect(removePrivacyZone([z1, z2, z3], 0)).toEqual([z2, z3]);

    expect(zoneDisplayName(z1, 0)).toBe('家');
    expect(zoneDisplayName(z2, 1)).toBe('隱私區 2');
  });
});

describe('private coordinate paste', () => {
  it('accepts Google Maps decimal, signed, full-width and DMS coordinates', () => {
    for (const text of ['24.15, 120.67', ' (24.15，120.67) ', '24.15 120.67', '24°09\'00.0"N 120°40\'12.0"E']) {
      const pos = parsePrivacyCoordinates(text);
      expect(pos?.lat).toBeCloseTo(24.15);
      expect(pos?.lng).toBeCloseTo(120.67);
    }
    expect(parsePrivacyCoordinates('−1.25, -2.5')).toEqual({ lat: -1.25, lng: -2.5 });
  });
  it('rejects incomplete, non-finite, ambiguous and out-of-range coordinates', () => {
    for (const text of ['', '12', 'NaN,0', '91,1', '0,181', '1,2,3', '1,2 測試', '1°60′0″N 2°0′0″E']) {
      expect(parsePrivacyCoordinates(text)).toBeNull();
    }
  });
});

it('requires a loaded zone or an explicit skip followed by confirmation, even without endpoint hiding', () => {
  expect(joinPrivacyAction(null, true)).toBe('blocked');
  expect(joinPrivacyAction([], false)).toBe('blocked');
  expect(joinPrivacyAction([], true)).toBe('confirm');
  const zone = { lat: 1, lng: 2, radiusM: 500 };
  expect(joinPrivacyAction([zone], false)).toBe('continue');
  expect(sameZone(zone, { ...zone })).toBe(true);
  expect(sameZone(zone, { ...zone, radiusM: 300 })).toBe(false);
});
