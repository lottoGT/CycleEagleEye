import { generateKeyPairSync } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { macPackageConfig, MAC_APP_ID } from '../../apps/desktop/src/packageConfig.js';
import { verifyManifest } from '../../apps/desktop/src/update/manifest.js';
import { assertKeyMatches, loadSigningKey, MIN_MACOS, readUpdateNotes, signingKeyPath, signUpdateManifest } from './updateManifest.js';

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cgel-sign-'));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

function tempKey() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const file = path.join(dir, 'key.pem');
  fs.writeFileSync(file, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
  return { file, publicKey: publicKey.export({ type: 'spki', format: 'der' }).toString('base64') };
}

const input = () => ({
  version: '0.2.0',
  size: 123,
  sha256: 'c'.repeat(64),
  notes: '第一點\n第二點',
  publishedAt: new Date('2026-12-25T01:02:03Z'),
});

describe('signUpdateManifest', () => {
  it('簽出的清單能被 App 用同一把公鑰驗過', () => {
    const k = tempKey();
    const { raw, signature } = signUpdateManifest(input(), loadSigningKey(k.file), k.publicKey);
    expect(verifyManifest(raw, signature, k.publicKey)).toMatchObject({
      appId: MAC_APP_ID,
      version: '0.2.0',
      arch: 'arm64',
      minMacOS: MIN_MACOS,
      dmgName: 'CycleEagleEye-0.2.0-arm64.dmg',
      size: 123,
      notes: '第一點\n第二點',
    });
  });
  it('私鑰和內建公鑰不是一對：中止', () => {
    const k = tempKey();
    const other = generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
    expect(() => signUpdateManifest(input(), loadSigningKey(k.file), other)).toThrow(/簽章/);
  });
  it('打包前就能檢查私鑰和內建公鑰是不是一對', () => {
    const k = tempKey();
    const other = generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
    expect(() => assertKeyMatches(loadSigningKey(k.file), k.publicKey)).not.toThrow();
    expect(() => assertKeyMatches(loadSigningKey(k.file), other)).toThrow(/不是一對/);
  });
  it('找不到私鑰或不是 Ed25519：中止，訊息不含檔案內容', () => {
    expect(() => loadSigningKey(path.join(dir, 'nope.pem'))).toThrow(/CGEL_UPDATE_SIGNING_KEY/);
    const file = path.join(dir, 'rsa.pem');
    const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
    fs.writeFileSync(file, rsa.export({ type: 'pkcs8', format: 'pem' }));
    expect(() => loadSigningKey(file)).toThrow(/Ed25519/);
  });
  it('私鑰路徑：環境變數優先', () => {
    expect(signingKeyPath({ CGEL_UPDATE_SIGNING_KEY: '/x/k.pem' }, '/home/u')).toBe('/x/k.pem');
    expect(signingKeyPath({}, '/home/u')).toBe('/home/u/.cycleeagleeye/update_signing_key.pem');
  });
  it('最低系統版本和安裝包設定一致', () => {
    const config = macPackageConfig({
      appDir: 'a',
      resourcesDir: 'r',
      outputDir: 'o',
      electronDist: 'd',
      electronVersion: '1',
      iconFile: 'i',
    });
    expect((config.mac as { minimumSystemVersion: string }).minimumSystemVersion).toBe(MIN_MACOS);
  });
});

describe('readUpdateNotes', () => {
  const write = (text: string) => {
    fs.mkdirSync(path.join(dir, 'docs/release-notes'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'docs/release-notes/0.2.0.md'), text);
  };
  it('讀出該版本的更新重點', () => {
    write('- 修正\n');
    expect(readUpdateNotes(dir, '0.2.0')).toBe('- 修正');
  });
  it('沒有檔案、空白、太長都中止並說明', () => {
    expect(() => readUpdateNotes(dir, '0.2.0')).toThrow(/docs\/release-notes\/0\.2\.0\.md/);
    write('  \n');
    expect(() => readUpdateNotes(dir, '0.2.0')).toThrow(/空/);
    write('a'.repeat(5000));
    expect(() => readUpdateNotes(dir, '0.2.0')).toThrow(/4000/);
  });
});
