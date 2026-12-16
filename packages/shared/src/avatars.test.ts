import { describe, expect, it } from 'vitest';
import {
  DEFAULT_BIKE_KG,
  DEFAULT_RIDER_WEIGHT_KG,
  LETTER_AVATAR_ID,
  estimateCdA,
  riderInitial,
} from './avatars.js';
import { ClientMessage, UpdateRiderSettingsRequest } from './schemas.js';

describe('avatar constants', () => {
  it('defines expected defaults', () => {
    expect(LETTER_AVATAR_ID).toBe('letter');
    expect(DEFAULT_RIDER_WEIGHT_KG).toBe(70);
    expect(DEFAULT_BIKE_KG).toBe(8);
  });
});

describe('estimateCdA', () => {
  it('returns 0.32 when height is null', () => {
    expect(estimateCdA(null, 70)).toBe(0.32);
    expect(estimateCdA(null, 55)).toBe(0.32);
  });

  it('uses the Bassett frontal-area formula (0.88 * A) rounded to 3 decimals', () => {
    // A = 0.0293 * 1.7^0.725 * 65^0.425 + 0.0604 ≈ 0.31416, 0.88 * A ≈ 0.27646 -> 0.276
    expect(estimateCdA(170, 65)).toBe(0.276);
    // Larger rider has larger CdA
    expect(estimateCdA(185, 85)).toBeGreaterThan(estimateCdA(170, 65));
    expect(estimateCdA(160, 50)).toBeLessThan(estimateCdA(170, 65));
    // Rounded to 3 decimal places
    const val = estimateCdA(174, 68);
    expect(Math.round(val * 1000) / 1000).toBe(val);
  });
});

describe('riderInitial', () => {
  it('returns uppercased Latin initial, first CJK character, or ? for blank strings', () => {
    expect(riderInitial('lottoGT')).toBe('L');
    expect(riderInitial(' 小明')).toBe('小');
    expect(riderInitial('  alice ')).toBe('A');
    expect(riderInitial('Zoe')).toBe('Z');
    expect(riderInitial('')).toBe('?');
    expect(riderInitial('   ')).toBe('?');
    expect(riderInitial('99號')).toBe('9');
  });
});

describe('rider profile schemas', () => {
  it('requires at least one field in UpdateRiderSettingsRequest', () => {
    expect(UpdateRiderSettingsRequest.safeParse({}).success).toBe(false);
    expect(UpdateRiderSettingsRequest.safeParse({ shareHeartRate: false }).success).toBe(true);
    expect(UpdateRiderSettingsRequest.safeParse({ heightCm: null }).success).toBe(true);
    expect(UpdateRiderSettingsRequest.safeParse({ heightCm: 119 }).success).toBe(false);
    expect(UpdateRiderSettingsRequest.safeParse({ weightKg: 201 }).success).toBe(false);
  });

  it('parses set_privacy and preserves set_share_metrics in ClientMessage', () => {
    expect(ClientMessage.safeParse({ type: 'set_privacy', shareHeartRate: false }).success).toBe(true);
    expect(ClientMessage.safeParse({ type: 'set_privacy', sharePower: true }).success).toBe(true);
    expect(ClientMessage.safeParse({ type: 'set_share_metrics', shareMetrics: true }).success).toBe(true);
  });
});
