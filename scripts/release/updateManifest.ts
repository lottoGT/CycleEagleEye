/**
 * 程式內更新的發布檔：update.json（清單）與 update.json.sig（Ed25519 簽清單的原始位元組）。
 * 簽完一定用 App 內建的公鑰驗一次；對不上就中止，不產出使用者裝不了的發布檔。
 */
import { createPrivateKey, createPublicKey, sign, verify, type KeyObject } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MAC_APP_ID } from '../../apps/desktop/src/packageConfig.js';
import { verifyManifest } from '../../apps/desktop/src/update/manifest.js';
import {
  UPDATE_NOTES_MAX_CHARS,
  UPDATE_SCHEMA_VERSION,
  updateDmgName,
} from '../../packages/shared/src/update.js';

/** 和 apps/desktop/src/packageConfig.ts 的 minimumSystemVersion 一致（有測試比對） */
export const MIN_MACOS = '13.0';

export function signingKeyPath(env: Record<string, string | undefined>, home = os.homedir()): string {
  return env.CGEL_UPDATE_SIGNING_KEY || path.join(home, '.cycleeagleeye/update_signing_key.pem');
}

export function loadSigningKey(file: string): KeyObject {
  let pem: Buffer;
  try {
    pem = fs.readFileSync(file);
  } catch {
    throw new Error(`讀不到更新簽章私鑰：${file}\n請用 CGEL_UPDATE_SIGNING_KEY 指定位置。沒有私鑰就不能產出發布檔。`);
  }
  let key: KeyObject;
  try {
    key = createPrivateKey(pem);
  } catch {
    // 不把解析器的訊息帶出來，避免夾帶金鑰內容
    throw new Error(`${file} 不是可讀的 Ed25519 私鑰（PEM）`);
  }
  if (key.asymmetricKeyType !== 'ed25519') throw new Error(`${file} 不是 Ed25519 私鑰`);
  return key;
}

/** 打包前先確認：這把私鑰簽出來的東西，App 內建的公鑰驗得過 */
export function assertKeyMatches(key: KeyObject, publicKeyB64: string): void {
  const probe = Buffer.from('cgel-update-key-check');
  const publicKey = createPublicKey({ key: Buffer.from(publicKeyB64, 'base64'), format: 'der', type: 'spki' });
  if (!verify(null, probe, publicKey, sign(null, probe, key))) {
    throw new Error('簽章私鑰和 App 內建的公鑰不是一對，簽出來的更新會被拒絕');
  }
}

export function readUpdateNotes(repoRoot: string, version: string): string {
  const relative = `docs/release-notes/${version}.md`;
  let text: string;
  try {
    text = fs.readFileSync(path.join(repoRoot, relative), 'utf8').trim();
  } catch {
    throw new Error(`找不到 ${relative}。先寫好這一版的更新重點（純文字），它會顯示在使用者的更新通知裡。`);
  }
  if (!text) throw new Error(`${relative} 是空的`);
  if (text.length > UPDATE_NOTES_MAX_CHARS) throw new Error(`${relative} 超過 ${UPDATE_NOTES_MAX_CHARS} 字`);
  return text;
}

export interface ManifestInput {
  version: string;
  size: number;
  sha256: string;
  notes: string;
  publishedAt: Date;
}

export function signUpdateManifest(
  input: ManifestInput,
  key: KeyObject,
  publicKeyB64: string,
): { raw: Buffer; signature: string } {
  const raw = Buffer.from(
    `${JSON.stringify(
      {
        schemaVersion: UPDATE_SCHEMA_VERSION,
        appId: MAC_APP_ID,
        version: input.version,
        arch: 'arm64',
        minMacOS: MIN_MACOS,
        dmgName: updateDmgName(input.version, 'arm64'),
        size: input.size,
        sha256: input.sha256,
        publishedAt: input.publishedAt.toISOString(),
        notes: input.notes,
      },
      null,
      2,
    )}\n`,
  );
  const signature = sign(null, raw, key).toString('base64');
  verifyManifest(raw, signature, publicKeyB64);
  return { raw, signature: `${signature}\n` };
}
