import { describe, expect, it } from 'vitest';
import { evaluateUpdate, updateUrls, verifyManifest } from './manifest.js';
import { manifestFor, testKeys } from './testSupport.js';

const keys = testKeys();
const dmg = Buffer.from('dmg');
const env = { currentVersion: '0.1.0', arch: 'arm64', osVersion: '14.5' };
const parse = (raw: Buffer) => verifyManifest(raw, keys.signRaw(raw), keys.publicKey);

describe('verifyManifest', () => {
  it('簽章正確就回清單（簽章檔尾端換行可接受）', () => {
    const raw = manifestFor('0.1.1', dmg);
    expect(verifyManifest(raw, `${keys.signRaw(raw)}\n`, keys.publicKey).version).toBe('0.1.1');
  });
  it('拒絕：別人的金鑰', () => {
    const raw = manifestFor('0.1.1', dmg);
    expect(() => verifyManifest(raw, testKeys().signRaw(raw), keys.publicKey)).toThrow(/簽章/);
  });
  it('拒絕：內容被改過一個位元組', () => {
    const raw = manifestFor('0.1.1', dmg);
    const sig = keys.signRaw(raw);
    const tampered = Buffer.from(raw.toString().replace('0.1.1', '0.1.2'));
    expect(() => verifyManifest(tampered, sig, keys.publicKey)).toThrow(/簽章/);
  });
  it.each(['', 'not base64!!', 'AAAA'])('拒絕：簽章格式 %j', (sig) => {
    expect(() => verifyManifest(manifestFor('0.1.1', dmg), sig, keys.publicKey)).toThrow(/簽章/);
  });
  it('簽章先驗：內容不是 JSON 且簽章錯時回簽章錯，不去解析', () => {
    expect(() => verifyManifest(Buffer.from('{{{'), 'AAAA', keys.publicKey)).toThrow(/簽章/);
    expect(() => parse(Buffer.from('{{{'))).toThrow(/格式/);
  });
  it('拒絕：有簽章但 dmg 檔名帶路徑', () => {
    expect(() => parse(manifestFor('0.1.1', dmg, { dmgName: '../../x.dmg' }))).toThrow(/格式/);
  });
  it('拒絕：過大的清單', () => {
    expect(() => parse(Buffer.alloc(70 * 1024, 32))).toThrow(/太大/);
  });
});

describe('evaluateUpdate', () => {
  const run = (version: string, patch: Record<string, unknown> = {}) =>
    evaluateUpdate(parse(manifestFor(version, dmg, patch)), env);
  it('較新的版本可更新', () => expect(run('0.1.1')).toEqual({ kind: 'update' }));
  it('同版與降版不更新', () => {
    expect(run('0.1.0')).toEqual({ kind: 'current' });
    expect(run('0.0.9')).toEqual({ kind: 'current' });
  });
  it('appId、架構、最低系統版本不符就拒絕', () => {
    expect(run('0.2.0', { appId: 'com.example.other' }).kind).toBe('incompatible');
    expect(run('0.2.0', { arch: 'x64', dmgName: 'CycleEagleEye-0.2.0-x64.dmg' }).kind).toBe('incompatible');
    expect(run('0.2.0', { minMacOS: '15.0' }).kind).toBe('incompatible');
    expect(run('0.2.0', { minMacOS: '14.5' }).kind).toBe('update');
  });
});

describe('updateUrls', () => {
  it('dmg 網址由程式用 base、tag、檔名組出', () => {
    expect(updateUrls('https://github.com/o/r').manifest).toBe('https://github.com/o/r/releases/latest/download/update.json');
    expect(updateUrls('https://github.com/o/r').signature).toBe('https://github.com/o/r/releases/latest/download/update.json.sig');
    expect(updateUrls('https://github.com/o/r').dmg('0.1.1', 'arm64')).toBe(
      'https://github.com/o/r/releases/download/v0.1.1/CycleEagleEye-0.1.1-arm64.dmg',
    );
  });
});
