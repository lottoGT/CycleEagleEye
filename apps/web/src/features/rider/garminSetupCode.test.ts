import { describe, expect, it } from 'vitest';
import {
  formatGarminSetupCode,
  normalizeGarminPairingCode,
  normalizeGarminServerUrl,
  parseGarminSetupCode,
} from './garminSetupCode.js';

describe('garminSetupCode', () => {
  it('formats origin and 6-digit pairing code into <origin>#<code>', () => {
    expect(formatGarminSetupCode('https://demo-mac.example.ts.net', '071713')).toBe(
      'https://demo-mac.example.ts.net#071713',
    );
    expect(formatGarminSetupCode('  https://demo-mac.example.ts.net/// ', ' 071713 ')).toBe(
      'https://demo-mac.example.ts.net#071713',
    );
    expect(formatGarminSetupCode('http://127.0.0.1:3901/', '123456')).toBe('http://127.0.0.1:3901#123456');
  });

  it('returns empty string when origin or pairing code is invalid', () => {
    expect(formatGarminSetupCode('', '071713')).toBe('');
    expect(formatGarminSetupCode('https://demo-mac.example.ts.net', '12345')).toBe('');
    expect(formatGarminSetupCode('ftp://demo-mac.example.ts.net', '071713')).toBe('');
  });

  it('parses standard, trailing-slash, whitespace-padded, and full-width hash setup codes', () => {
    expect(parseGarminSetupCode('https://demo-mac.example.ts.net#071713')).toEqual({
      serverUrl: 'https://demo-mac.example.ts.net',
      pairingCode: '071713',
    });
    expect(parseGarminSetupCode('  https://host/#123456  ')).toEqual({
      serverUrl: 'https://host',
      pairingCode: '123456',
    });
    expect(parseGarminSetupCode('https://host///#000123')).toEqual({
      serverUrl: 'https://host',
      pairingCode: '000123',
    });
    expect(parseGarminSetupCode('　https://demo-mac.example.ts.net＃071713　')).toEqual({
      serverUrl: 'https://demo-mac.example.ts.net',
      pairingCode: '071713',
    });
    expect(parseGarminSetupCode('http://127.0.0.1:3905 # 654321')).toEqual({
      serverUrl: 'http://127.0.0.1:3905',
      pairingCode: '654321',
    });
  });

  it('rejects malformed setup codes', () => {
    expect(parseGarminSetupCode('')).toBeNull();
    expect(parseGarminSetupCode('071713')).toBeNull();
    expect(parseGarminSetupCode('https://demo-mac.example.ts.net')).toBeNull();
    expect(parseGarminSetupCode('https://demo-mac.example.ts.net#')).toBeNull();
    expect(parseGarminSetupCode('https://demo-mac.example.ts.net#12345')).toBeNull();
    expect(parseGarminSetupCode('https://demo-mac.example.ts.net#1234567')).toBeNull();
    expect(parseGarminSetupCode('https://demo-mac.example.ts.net#12a456')).toBeNull();
    expect(parseGarminSetupCode('ftp://demo-mac.example.ts.net#123456')).toBeNull();
    expect(parseGarminSetupCode('https://#123456')).toBeNull();
    expect(parseGarminSetupCode('#123456')).toBeNull();
    expect(parseGarminSetupCode('https://demo-mac.example.ts.net#123#456')).toBeNull();
  });

  it('normalizes server URLs and pairing codes directly', () => {
    expect(normalizeGarminServerUrl('https://ride.example.com///')).toBe('https://ride.example.com');
    expect(normalizeGarminServerUrl('https://ride.example.com#123456')).toBeNull();
    expect(normalizeGarminPairingCode(' 012345 ')).toBe('012345');
    expect(normalizeGarminPairingCode('12345')).toBeNull();
  });
});
