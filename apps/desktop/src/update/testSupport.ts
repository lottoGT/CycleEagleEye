/** 測試共用：自己產生的暫時 Ed25519 金鑰與清單（不碰任何真正的發布私鑰） */
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { UPDATE_APP_ID, updateDmgName } from '@cgel/shared';

export function testKeys() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  return {
    publicKey: publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
    signRaw: (raw: Buffer) => sign(null, raw, privateKey).toString('base64'),
  };
}

export function manifestFor(version: string, dmg: Buffer, patch: Record<string, unknown> = {}): Buffer {
  return Buffer.from(
    JSON.stringify({
      schemaVersion: 1,
      appId: UPDATE_APP_ID,
      version,
      arch: 'arm64',
      minMacOS: '12.0',
      dmgName: updateDmgName(version, 'arm64'),
      size: dmg.length,
      sha256: createHash('sha256').update(dmg).digest('hex'),
      publishedAt: '2026-12-25T00:00:00.000Z',
      notes: '修正一些問題',
      ...patch,
    }),
  );
}
